/**
 * LLM 流停滞看门狗(fix-hang-and-feedback P1-7)+ 流总时长上限(stream-max-duration)
 *
 * 缺口:连接活着但对端不吐 chunk(黑洞/假死)时,`for await` 永转,loading 永不结束,
 * 唯一出路是手动 abort。本模块给 AsyncIterable 包一层「chunk 间隔超时」:
 * 相邻 chunk 间隔(含等首个 chunk)超过 stallMs → 抛 StreamStalledError(带 status=408,isRetryable 不当网络错重试)。
 *
 * 总时长上限(2026-08-17 直连鉴别实验驱动):间隔看门狗存在盲区 —— 中转站黑洞实测
 * 返回 200+SSE 头后以 keepalive/空帧无限空转,每帧都重置间隔计时但永无实质内容(冻结
 * 417s+ 无 StreamStalledError)。maxMs 从流开始记绝对截止:不论 chunk 到得多勤,单次
 * 调用总时长超限即抛 StreamMaxDurationError(继承 StreamStalledError 的 408 不重试语义,
 * 上层重委派/用户重发即自愈 —— 同 key 新流实测秒级正常)。
 *
 * 设计要点:
 *  - 纯函数包装,可单测;ms<=0 且 maxMs<=0 透传(全关闭)
 *  - 超时后**不调** iterator.return():黑洞流的 return() 同样可能永挂,会阻塞 for-await 的异常传播;
 *    底层流的清理交给调用方的内部 AbortController(超时时 abort),pending next() 的拒绝由 catch 吞掉防 unhandled
 *  - abort 语义透传:外层 abort → 底层流 AbortError → race 带出 → 调用方按 isAbort 收口(保留 partial)
 */

/** 流停滞错误(status=408:isRetryable 判 4xx 不重试,避免把停滞当网络错空烧重试) */
export class StreamStalledError extends Error {
  readonly waitedMs: number
  constructor(waitedMs: number) {
    super(`LLM 流停滞:${waitedMs}ms 无数据,已中断(可调 streamStallMs 放宽或设 0 关闭)`)
    this.name = 'StreamStalledError'
    this.waitedMs = waitedMs
    ;(this as { status?: number }).status = 408
  }
}

/** 流总时长超限(空转帧黑洞):继承 StreamStalledError 沿用 408 不重试与既有 catch 分支,名字区分日志归因 */
export class StreamMaxDurationError extends StreamStalledError {
  constructor(totalMs: number) {
    super(totalMs)
    this.name = 'StreamMaxDurationError'
    this.message = `LLM 流总时长超限:${totalMs}ms(keepalive 空转黑洞特征:chunk 不断但无实质内容,可调 streamMaxDurationMs 放宽或设 0 关闭)`
  }
}

/** 默认停滞阈值 90s:大上下文 prefill 实测 30-60s(1M 窗口),留裕量;正常生成 chunk 间隔 <5s */
export const DEFAULT_STREAM_STALL_MS = 90_000

/**
 * LLM 空响应错误:流正常结束但零有效 chunk(网关回 200 + 错误 JSON 体非 SSE,LLM 代理黑洞实测形态)。
 * 3.42 曾在 coreModelCall 降级为空 AI 消息防 tool_calls 崩溃,但 editor 诊断(2026-08-22)实证:
 * 用户只见沉默空回复气泡,无任何错误提示。现升级为显式抛错(coreModelCall 自动重试 1 次仍空后抛),
 * 与 StreamStalledError 同款传播路径:send reject + error 事件(UI 可见);子 agent 上下文变 error
 * result,主 agent 可自愈(回落直写,实测 use_html 超时自愈同款)。
 */
export class EmptyLLMResponseError extends Error {
  constructor() {
    super('LLM 返回空响应:流正常结束但零内容(网关可能返回了错误体;已自动重试 1 次仍为空),请重发或稍后重试')
    this.name = 'EmptyLLMResponseError'
    ;(this as { status?: number }).status = 502 // 上游网关问题(非客户端错);抛出点在流结束后,不进 withRetry,此标记仅供归因
  }
}

/** 默认流总时长上限 30min(行内注记为 2026-08-28 抬升的缘由;此前注释写的 10min 已过期) */
export const DEFAULT_STREAM_MAX_DURATION_MS = 1_800_000  // 30min(2026-08-28 抬升:100K+ token 输出生成需 20min+,600s 会掐死合法长生成;空转仍由 stall 看门狗 90s 主防)

/**
 * 包一层 chunk 间隔超时 + 可选总时长上限。ms<=0 且 maxMs<=0 → 原样透传(全关闭)。
 * startedAt:总时量的起点时刻(可选)。调用方在包一层之前还有启动阶段(等 stream() 返回首个 chunk)时传入
 * 更早的起点,让启动阶段耗时计入单次调用总时长;缺省从包一层那一刻起计。
 * 每收到一个 chunk 重置间隔计时(首个 chunk 同样受控,防 prefill 后黑洞);
 * maxMs 不随 chunk 重置(绝对截止,防空转帧喂饱间隔看门狗)。
 */
export async function* withStallTimeout<T>(iterable: AsyncIterable<T>, ms: number, maxMs?: number, startedAt?: number): AsyncGenerator<T> {
  if (!(ms > 0) && !(maxMs! > 0)) {
    yield* iterable
    return
  }
  const it = iterable[Symbol.asyncIterator]()
  const deadline = maxMs! > 0 ? (startedAt ?? Date.now()) + maxMs! : Infinity
  for (;;) {
    // 本轮 race 时长 = min(间隔阈值, 距截止剩余);间隔关闭(ms<=0)时只剩截止约束
    const remain = deadline - Date.now()
    if (remain <= 0) throw new StreamMaxDurationError(maxMs!)
    // 本轮 race 受哪个约束收口,排定时器时就定死错误类型(stall-attribution,2026-12-23):
    // 旧实现在回调里用 Date.now() >= deadline 重读时钟决定错误类型,但定时器时钟与 Date.now()
    // 粒度不一致,定时器可早于 deadline 所指的墙钟整毫秒点火(实测第 99ms / deadline 第 100ms),
    // 总时长超限被误报成普通停滞(sec-69 间歇失败根因)。任何「到点后再读时钟」的判定都要在
    // 不到 1ms 的窗口里做选择,本身不可靠;而「race 时长等于剩余时间 → 到点即截止,否则到点即
    // 停滞」在排定时器那一刻是确定的。勿在回调里重读时钟比对 deadline。
    const byDeadline = !(ms > 0) || remain <= ms
    const raceMs = byDeadline ? remain : ms
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(byDeadline ? new StreamMaxDurationError(maxMs!) : new StreamStalledError(ms)), raceMs)
    })
    const nextP = it.next()
    nextP.catch(() => { /* 超时后底层才 reject 的 next():吞掉防 unhandled rejection(清理走 abort) */ })
    let next: IteratorResult<T>
    try {
      next = await Promise.race([nextP, timeout])
    } finally {
      clearTimeout(timer)
    }
    if (next.done) return
    yield next.value
  }
}
