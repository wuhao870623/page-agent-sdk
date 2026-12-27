/**
 * 对话状态管理 composable(通用)
 *
 * 管理消息列表、loading 状态、错误信息,并提供发送消息的入口。
 * 支持流式(fetchStream)与非流式(fetchResponse)两种模式。纯状态管理,不耦合任何业务工具。
 *
 * messages/onPersist/onClear 为持久化集成预留(由 createChatSdk 注入):
 *  - messages:外部共享响应式数组,与父级共用同一引用(刷新恢复时灌入)
 *  - onPersist:一轮完成后回调(落盘)
 *  - onClear:清空时回调(新建会话)
 *
 * sendMessage / regenerate / editAndResend 共用 runAssistantStream:send 先 push user;regenerate 移除旧
 * assistant 后以历史重发(尾消息是 user 的未答态则不截断直接补答);editAndResend 改写任意位置 user
 * 消息(保留附带字段)截断其后重跑。
 */
import { reactive, ref } from 'vue'
import type { AgentMessage, AgentState, StreamHandler, ToolStep, AgentImage, MessageQuote } from '../types'
import { IMAGE_ONLY_PLACEHOLDER } from '../tools/imageInput'
import type { Focus } from '../harness/state'
import { isAbort } from '../harness/retry'

/**
 * 思考过程(reasoning)渲染尾部上限:超出则只保留最近 N 字(滑窗)。
 * 防 LLM 输出超长思考(实测 75000 字)时,每 delta 重渲染巨大字符串 → 主线程卡死页面无响应。
 * reasoning 仅用于 UI 展示(不回灌 LLM),截尾无副作用;主 agent 记 reasoningTotal / 子 agent记
 * subReasonFull(完整串),总数计数照涨不随截尾冻结。
 */
const REASON_TAIL_CAP = 4000

type FetchFn = (messages: AgentMessage[], signal?: AbortSignal) => Promise<string>
type StreamFn = (messages: AgentMessage[], onEvent: StreamHandler, signal?: AbortSignal) => Promise<string>

/** 待确认的工具调用(approval_request 事件挂起,等用户点「允许/拒绝/选方案」) */
export interface PendingApproval {
  toolName: string
  args: any
  resolve: (approved: boolean | string | import('../harness/approval').ApprovalGrantResolve) => void
  /** write 审批 diff 预览(ui-quick-wins Q3;approval_request 载荷透传;无则 undefined 走 args JSON 兜底呈现) */
  preview?: import('../harness/approval').ApprovalWritePreview
  /** 一次性授权入口可见(approval.remember 开启时载荷透传;确认条据此显示「允许并不再询问(本会话)」) */
  remember?: boolean
}

/** useChat 选项(E1 API 面收口:抽为命名接口供 types/ 对齐导出) */
export interface UseChatOptions {
  fetchResponse?: FetchFn
  fetchStream?: StreamFn
  /** 外部共享的消息数组(持久化恢复时传入,与父级共用同一响应式引用) */
  messages?: AgentMessage[]
  /** 一轮对话完成后回调(用于持久化);可返回 Promise,sendMessage 会 await 确保落盘后再关 loading */
  onPersist?: (messages: AgentMessage[]) => void | Promise<void>
  /** 清空对话时回调(用于新建会话) */
  onClear?: () => void
  /** stop() 清空排队任务时回调(fix-hang-and-feedback P1-5 可见性:丢弃条数与内容由消费方记日志,防无声丢失) */
  onQueuedCleared?: (dropped: string[]) => void
  /** regenerate 前回调(清代码资产复用缓存,强制子 agent 重新生成而非复用工作副本) */
  onBeforeRegenerate?: () => void
  /** 取当前实时焦点(排队任务开始执行时快照进 user 消息;与 invoke-freeze 生效口径一致 —— 排队 invoke 的实际作用域 = 启动那一刻的实时焦点) */
  getFocuses?: () => Focus[]
}

export function useChat(opts: UseChatOptions = {}) {
  const { fetchResponse, fetchStream, onPersist, onClear, onQueuedCleared, onBeforeRegenerate } = opts

  /** 对话状态:消息列表 + loading + 错误(messages 可与父级共享同一引用) */
  const state = reactive<AgentState>({
    messages: (opts.messages ?? []) as AgentMessage[],
    loading: false,
    error: null,
  })

  /** 消息列表容器 DOM 引用,用于自动滚动 */
  const scrollContainer = ref<HTMLElement | null>(null)

  /** 是否"吸附底部":用户向上滚查看历史时停止自动跟随,滚回底部附近恢复跟随 */
  const isStickyBottom = ref(true)
  /** 距底部多少像素内视为"在底部"(吸附判定阈值,用于滚回底部恢复跟随) */
  const STICKY_THRESHOLD = 64

  /** 当前生成的 AbortController(stop() 中止用;每次 sendMessage/regenerate/editAndResend 新建,停止不影响后续发送) */
  let currentController: AbortController | null = null
  /** 轮次代次号(edit-and-resend 竞态守卫):runAssistantStream 入口自增,finishRound 前后比对;
   * 编辑重跑 stop 旧轮后同步开新轮,旧轮的 finally 在异步收口途中到达时 seq 已过气 → 整体 no-op,
   * 不再拆新轮的 loading/controller/确认条(单靠入口时序检查封不住 onPersist 挂起窗口) */
  let roundSeq = 0
  /** 排队待发的任务内容(生成中用户又发消息 → 入队显示在排队区,生成完依次自动 addMessage+执行;
   * 不先进 messages 避免多条排队时打乱"最后 user"定位;可撤销/修改;stop 清空) */
  const queuedTasks = ref<string[]>([])
  /** 排队项随行的附件(与 queuedTasks 按索引平行;fix-common-path-failures 4.1 / D8)。queuedTasks 对外仍是
   *  string[](公共类型不变),附件单独存在这里:生成中再发消息时图片与划词引用随队保留,轮到它时完整发出
   *  (修前 loading 分支只 push 文本 → 图片与引用被 chatContext.send 清掉,静默丢弃)。纯图入队文本取
   *  IMAGE_ONLY_PLACEHOLDER(同非排队路径) */
  const queuedPayloads: Array<{ images?: AgentImage[]; quote?: MessageQuote }> = []

  /** 待确认的工具调用(人工确认挂起中);一次只挂一个,确认完清空 */
  const pendingApproval = ref<PendingApproval | null>(null)

  // stick-to-bottom 完全由 onWheel(用户滚轮意图)管;onScroll 不再改 isStickyBottom ——
  // 否则程序 scrollToBottom(流式跟随)触发 onScroll 会把 isStickyBottom 重设为 true,
  // 覆盖用户上滑设的 false,致"生成中上滑被拉回底部"震颤。
  function onScroll() { /* no-op:保留给 @scroll 绑定;sticky 由 onWheel 管 */ }

  /** wheel 事件处理:用户滚轮意图驱动 stick-to-bottom。
   *  上滑(deltaY<0)→ 立即停止跟随(看历史);下滑(deltaY>0)→ 接近底部时恢复跟随(滚回底部重新吸附)。 */
  function onWheel(e: WheelEvent) {
    const el = scrollContainer.value
    if (e.deltaY < 0) {
      isStickyBottom.value = false
    } else if (el) {
      isStickyBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD
    }
  }

  /** 滚到底部:仅在用户吸附底部时跟随;用 rAF 确保 DOM 增量已渲染,且执行前二次检查 sticky(用户可能在此期间上滑) */
  function scrollToBottom() {
    if (!scrollContainer.value) return
    requestAnimationFrame(() => {
      const el = scrollContainer.value
      if (!el || !isStickyBottom.value) return
      el.scrollTop = el.scrollHeight
    })
  }

  function addMessage(role: AgentMessage['role'], content: string, focuses?: Focus[], images?: AgentImage[], quote?: MessageQuote) {
    state.messages.push({ role, content, timestamp: Date.now(), ...(focuses && focuses.length ? { focuses } : {}), ...(images?.length ? { images } : {}), ...(quote ? { quote } : {}) })
    // 新消息默认跟随到底部(addMessage 用于 user 消息 + 非流式 assistant 回复)
    isStickyBottom.value = true
    scrollToBottom()
  }

  /**
   * 跑一轮 assistant 生成(sendMessage / regenerate 共用)。
   * 历史已含待回复的最后一条 user;占位 assistant push 到末尾,fetchStream 传 slice(0,-1) = 历史。
   * 流式优先,否则非流式 fallback。abort 不计入 error;失败移除空占位。
   */
  async function runAssistantStream(signal: AbortSignal) {
    const seq = ++roundSeq // 本轮代次号:finishRound 据此识别过气轮(见 roundSeq 声明注释)
    // 新一轮生成默认跟随到底部(sendMessage 经 addMessage 已设;regenerate/retry 路径在此补设)
    isStickyBottom.value = true
    if (fetchStream) {
      const assistantMsg = reactive({
        role: 'assistant' as const,
        content: '',
        timestamp: Date.now(),
        reasoning: '',
        reasoningTotal: 0,  // 思考总字数(不受渲染截尾影响,计数照涨;UI 计数用)
        steps: [] as ToolStep[],
      })
      // 轮次分隔:多轮工具循环中模型每轮的 text/reasoning 直接拼接会连成一段("我来查一下根据结果…"),
      // 在 round>1 的首个 delta 前插一个换行,保持轮次边界可读
      let pendingSep = false
      state.messages.push(assistantMsg)
      try {
        await fetchStream(state.messages.slice(0, -1), (event) => {
          switch (event.type) {
            case 'round_start':
              if (event.round > 1 && (assistantMsg.content || assistantMsg.reasoning)) pendingSep = true
              break
            case 'done':
              // 流里没有出现任何文字增量时(模型只发了工具调用,最后由 SDK 的说明文案收口 —— 如非法工具
              // 参数重试耗尽、乱码工具调用的诚实兜底),把收口文案写进占位:否则空 assistant 气泡不渲染、
              // 空消息落盘,用户看到的仍是「提问后什么都没发生」(fix-common-path-failures 评审 P2-4)
              if (!assistantMsg.content && event.content) assistantMsg.content = event.content
              break
            case 'reasoning':
              if (pendingSep) { assistantMsg.reasoning += '\n'; pendingSep = false }
              // 总量计数照涨(渲染截尾只影响展示文本,计数不该随之冻结 —— 主 agent 与子 agent subReasonFull 口径对齐)
              assistantMsg.reasoningTotal += event.delta.length
              // 截尾上限:防超长思考卡死(reasoning 仅 UI 展示,不回灌 LLM)
              assistantMsg.reasoning = (assistantMsg.reasoning + event.delta).slice(-REASON_TAIL_CAP)
              break
            case 'text':
              if (pendingSep) { assistantMsg.content += '\n'; pendingSep = false }
              assistantMsg.content += event.delta
              break
            case 'tool_call':
              assistantMsg.steps.push({ name: event.name, args: event.args, status: 'running', id: event.id })
              break
            case 'tool_result': {
              // 匹配归属 step:优先按事件 id 精确匹配(并行同轮同名工具各归各),降级 name 反向扫(旧自定义 fetchStream 无 id)
              let idx = -1
              if (event.id !== undefined) idx = assistantMsg.steps.findIndex((s) => s.id === event.id)
              if (idx < 0) {
                for (let i = assistantMsg.steps.length - 1; i >= 0; i--) {
                  if (assistantMsg.steps[i].name === event.name && assistantMsg.steps[i].status === 'running') { idx = i; break }
                }
              }
              if (idx >= 0) {
                const step = assistantMsg.steps[idx]
                step.result = event.result
                step.status = event.status
                step.durationMs = event.durationMs
                if (event.image) step.image = event.image // page-screenshot 观察面:步骤行缩略图
                // 子 agent 思考细节:步骤完成后丢弃细节(只留短预览)—— 生成期间可展开看全文,
                // 收口后不再堆积长 reasoning(省 UI 内存;细节已无回看价值,结论在 result)
                const sr = step.subReason
                if (sr && sr.length > 80) step.subReason = sr.slice(0, 80) + '…'
              }
              break
            }
            case 'subagent': {
              // 归属解析:优先 toolCallId 精确匹配(并行同轮双 use_html 各归各 step,思考流不混流);
              // 降级最后一步(旧路径/spawn_agents 多任务共用一个 step,label 区分 children)
              const spawnStep = event.toolCallId !== undefined
                ? assistantMsg.steps.find((s) => s.id === event.toolCallId)
                : assistantMsg.steps[assistantMsg.steps.length - 1]
              if (!spawnStep) break
              // 子 agent 思考过程增量(reasoning)→ 累积到 spawnStep.subReason(UI 折叠展示"在想什么")
              // subReason 截尾(防卡死);subReasonFull 存完整(不渲染,仅供复制全量排查)
              if (event.kind === 'reasoning') {
                const delta = event.delta || ''
                spawnStep.subReasonFull = (spawnStep.subReasonFull || '') + delta
                const next = (spawnStep.subReason || '') + delta
                spawnStep.subReason = next.length > REASON_TAIL_CAP ? next.slice(-REASON_TAIL_CAP) : next
                break
              }
              if (!spawnStep.children) spawnStep.children = []
              const fullName = event.label ? `[${event.label}] ${event.name}` : event.name
              if (event.kind === 'tool_call') {
                spawnStep.children.push({ name: fullName, args: event.args, status: 'running' })
              } else {
                for (let i = spawnStep.children.length - 1; i >= 0; i--) {
                  if (spawnStep.children[i].status === 'running' && spawnStep.children[i].name === fullName) {
                    spawnStep.children[i].result = event.result
                    spawnStep.children[i].status = event.status || 'done'
                    break
                  }
                }
              }
              break
            }
            case 'approval_request': {
              // 挂起等用户确认;resolve 由 resolveApproval 调用,清空后 agent 继续
              // hold(flow-robustness P1#3):UI 接管确认 → 取消中间件的无响应自动拒计时,等用户不限时
              event.hold?.()
              pendingApproval.value = {
                toolName: event.toolName,
                args: event.args,
                resolve: event.resolve,
                ...(event.preview ? { preview: event.preview } : {}),
                ...(event.remember ? { remember: true } : {}),
              }
              break
            }
          }
          scrollToBottom()
        }, signal)
      } catch (err: any) {
        if (!isAbort(err, signal)) state.error = err.message || '请求失败,请重试'
        // 失败/abort 时移除空占位(已生成内容则保留)
        if (!assistantMsg.content && !assistantMsg.reasoning) {
          const idx = state.messages.indexOf(assistantMsg)
          if (idx >= 0) state.messages.splice(idx, 1)
        }
      } finally {
        await finishRound(seq)
        // 流结束清残留确认条(frozen-approval-bar,2026-08-28):流到达 finally 时仍挂起的 approval 定义上已死 ——
        // 主级 approval 会阻塞流本身(工具 await),能走到收口的必是已被 abort 自动拒/子委派超时收口的;
        // 不清则 ApprovalBar 残留到用户手点(点了也 resolve 到已 settle 的 promise,无害但困惑)。
        // seq 守卫:过气轮(编辑重跑后)不得清新轮挂起的确认条(续跑/编辑轮各自的 finally 自清)
        if (seq === roundSeq) pendingApproval.value = null
      }
      return
    }

    // 非流式模式
    try {
      const fetchFn = fetchResponse || defaultFetch
      const response = await fetchFn(state.messages, signal)
      addMessage('assistant', response)
    } catch (err: any) {
      if (!isAbort(err, signal)) state.error = err.message || '请求失败,请重试'
    } finally {
      await finishRound(seq)
    }
  }

  /** 把消息里所有遗留 running 的步骤(含子 agent children 递归)收口为 error —— finishRound 兜底扫尾 */
  function settleRunningSteps(messages: { role?: string; steps?: ToolStep[] }[]): void {
    const settle = (steps: ToolStep[] | undefined): void => {
      if (!steps?.length) return
      for (const s of steps) {
        if (s.status === 'running') {
          s.status = 'error'
          if (!s.result) s.result = '(本轮已结束,该步骤未收到结果 —— 子 agent 中断/异常)'
        }
        if (s.children?.length) settle(s.children)
      }
    }
    // 只扫本轮:从末尾找最后一条 assistant(历史轮早被各自 finishRound 扫过)
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') { settle(messages[i].steps); break }
    }
  }

  /** 一轮结束收口:持久化 + 关 loading + 排队续跑(生成中用户又发了消息,可能多条 → 依次自动执行,每条是独立后续任务)。
   *  seq 代次守卫:过气轮(编辑重跑 stop 旧轮后异步收口途中)不动共享态 —— 否则旧 finally 会拆掉新轮的
   *  loading/controller、settle 掉新轮真正 running 的步骤;入口 + onPersist 之后各查一次(挂起窗口) */
  async function finishRound(seq: number) {
    if (seq !== roundSeq) return
    // 兜底收口遗留 running 步骤(真 LLM 实测发现):子 agent 中途异常(如网络断在 LLM 流上)时,
    // 其 tool_call 子步骤没有配对 tool_result 事件 → status 永停 'running'(UI spinner 永转 + 外部 idle 判定失效)
    settleRunningSteps(state.messages)
    // 持久化当前轮(失败/慢不阻塞排队续跑 —— onPersist 抛错时仍 shift 续跑下一轮,防生成中排队被持久化故障卡死)
    try { await onPersist?.(state.messages) } catch { /* onPersist 抛错忽略,不阻塞续跑 */ }
    if (seq !== roundSeq) return // onPersist 挂起期间被新轮跨越:后续共享态归新轮管
    state.loading = false
    currentController = null
    // 取队首任务:此时才 addMessage 进 messages(保证它是"最后 user",runAssistantStream 正确定位,不被后续排队任务干扰)
    // 焦点快照取执行时刻的实时焦点(排队路径曾把发送时的 focuses 丢弃 → 排队任务开始后消息气泡无 🎯 标识;
    // 与 invoke-freeze 口径一致:排队 invoke 的实际作用域 = 启动那一刻的实时焦点,展示与真实作用域对齐)
    const nextContent = queuedTasks.value.shift()
    if (nextContent !== undefined) {
      const nextPayload = queuedPayloads.shift()
      addMessage('user', nextContent, opts.getFocuses?.(), nextPayload?.images, nextPayload?.quote)
      state.loading = true
      state.error = null
      currentController = new AbortController()
      await runAssistantStream(currentController.signal)
    }
  }

  /** 撤销排队中的任务(未执行,从排队区移除;已执行的在 messages 里,不在此) */
  function removeQueuedTask(idx: number) {
    queuedTasks.value.splice(idx, 1)
    queuedPayloads.splice(idx, 1)
  }

  /**
   * 发送消息:添加用户消息 → 跑 assistant 生成。
   * 每次新建 AbortController;stop() 可中止,abort 不计入 error。
   * images(image-input-vision):user 消息附带图片(压缩后 AgentImage);多模态校验/vfs 入库在 core.stream 收口。
   * quote(page-quote 划词引用):user 消息附带引用(消息侧字段,持久化 + toLC 前缀注入)。
   * 排队路径(loading 中再发):图片与引用随队保留(fix-common-path-failures 4.1),轮到它时完整发出;
   * 修改排队项只回填文本(QueuedBar 的 editQueued),附件仍随原排队项保留。
   */
  async function sendMessage(content: string, focuses?: Focus[], images?: AgentImage[], quote?: MessageQuote) {
    if (!content.trim() && !images?.length) return
    // 生成中(loading):入排队区(不先进 messages,避免多条排队时打乱"最后 user"定位);生成完 finishRound 依次自动执行。
    // 修 bug:旧版 loading 时直接 return 不发,但 ChatDialog 已清空 inputText → 输入内容丢失 + 无反馈。排队区可撤销/修改
    if (state.loading) {
      // 纯图(无文字)入队取纯图占位文本(同非排队路径的 addMessage),不入队空串 → 不会发出空 user 消息
      queuedTasks.value.push(content.trim() || (images?.length ? IMAGE_ONLY_PLACEHOLDER : ''))
      queuedPayloads.push({ ...(images?.length ? { images: [...images] } : {}), ...(quote ? { quote } : {}) })
      return
    }
    addMessage('user', content.trim() || IMAGE_ONLY_PLACEHOLDER, focuses, images, quote)
    state.loading = true
    state.error = null
    currentController = new AbortController()
    await runAssistantStream(currentController.signal)
  }

  /** 重新生成最后一条 assistant 回复:移除它(及尾部)→ 以当前历史(含最后 user)重发。
   *  尾消息是 user(停止/失败后未答)时历史已以待答 user 结尾,不截断直接补答 —— 底部刷新按钮
   *  的直接重生成入口(无需编辑消息);此时若走截断分支会误删该提问(从上一条 assistant 起全清)。 */
  async function regenerate() {
    if (state.loading) return
    onBeforeRegenerate?.()  // 清代码资产复用缓存:用户主动重新生成 → 强制子 agent 重生成而非复用工作副本
    const msgs = state.messages
    if (msgs[msgs.length - 1]?.role !== 'user') {
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === 'assistant') {
          msgs.splice(i) // 移除该 assistant 及其后所有
          break
        }
      }
    }
    // 需有 user 可重发
    if (!msgs.some((m) => m.role === 'user')) return
    state.loading = true
    state.error = null
    currentController = new AbortController()
    await runAssistantStream(currentController.signal)
  }

  /**
   * 编辑任意位置的 user 消息并从该点重跑:改写 content(保留原 focuses/images/quote 附带字段)→
   * 截断该消息及之后全部历史 → 重发。生成中调用 = 先 stop()(partial 随截断移除,挂起自动收口)。
   * 不复用 sendMessage:stop 后旧轮 finally 到达前 loading 短暂为 true,走 sendMessage 会掉排队分支;
   * 旧轮 finally 由 roundSeq 代次守卫失效,不会拆本轮回设的状态。
   */
  async function editAndResend(index: number, newContent: string) {
    const original = state.messages[index]
    if (!original || original.role !== 'user') return
    const hasImages = !!original.images?.length
    const content = newContent.trim()
    // 空文本且无图拒绝(纯图消息允许空文本,落回占位符保持图片-only 语义)
    if (!content && !hasImages) return
    if (state.loading) stop()
    // 附带字段保留重发(焦点/图片/引用随编辑后的消息原样再进历史,retry 同口径)
    const { focuses, images, quote } = original
    onBeforeRegenerate?.() // 同 regenerate:清子 agent 代码复用缓存,防重跑复用旧工作副本
    state.messages.splice(index)
    addMessage('user', content || IMAGE_ONLY_PLACEHOLDER, focuses, images, quote)
    // 截断即刻落盘:不等新轮完成(finishRound 才持久化)—— 防编辑后、新轮完成前刷新丢掉本次编辑;
    // 失败不阻塞重跑(后续 finishRound 仍会尝试)
    try { await onPersist?.(state.messages) } catch { /* 落盘失败忽略,重跑继续 */ }
    state.loading = true
    state.error = null
    currentController = new AbortController()
    await runAssistantStream(currentController.signal)
  }

  /** 内置模拟回复(开发调试用,未接入 API 时的 fallback) */
  async function defaultFetch(messages: AgentMessage[]): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 800 + Math.random() * 1200))
    const lastUserMsg = messages.filter((m) => m.role === 'user').pop()
    return `收到你的消息:"${lastUserMsg?.content}"。这是一个模拟回复,请接入实际的 AI API。`
  }

  function clearMessages() {
    onClear?.()
    state.messages.splice(0, state.messages.length)
    state.error = null
  }

  /** 停止当前生成(abort) + 清空排队(用户主动停,不再续跑后续排队任务);丢弃经 onQueuedCleared 留痕(P1-5) */
  function stop() {
    if (queuedTasks.value.length) onQueuedCleared?.([...queuedTasks.value])
    queuedTasks.value = []
    queuedPayloads.length = 0
    currentController?.abort()
  }

  /** 重置生成状态(切会话/新建会话前调):停止 ghost 流 + 清 loading/排队/错误/待确认,
   *  防切会话时进行中的流继续烧 token、loading 残留、排队任务/待确认跨会话泄漏(P1-b)。
   *  不清 messages(switchSession 由 snapshot 恢复新会话;onClear 由 clearMessages 清)。 */
  function reset() {
    queuedTasks.value = []
    queuedPayloads.length = 0
    currentController?.abort()
    currentController = null
    state.loading = false
    state.error = null
    pendingApproval.value = null
  }

  /** 人工确认:用户点「允许」(true) / 「拒绝」(false) / 选某方案(string) /
   *  「允许并不再询问(本会话)」({approved:true, remember:true},4.26 一次性授权)→ 收口挂起的 approval_request */
  function resolveApproval(approved: boolean | string | import('../harness/approval').ApprovalGrantResolve) {
    const p = pendingApproval.value
    if (!p) return
    pendingApproval.value = null
    p.resolve(approved)
  }

  /** 重试最后一条用户消息:移除其后所有消息(失败占位),清错误,重发。
   *  附带字段原样随行(focuses/images/quote)—— 修「重试把划词引用标签弄没了」:重建 user 消息
   *  只带 content 会丢选中内容的引用标签/聚焦/图片(editAndResend 已保留,retry 同口径补全)。 */
  async function retry() {
    if (!state.error) return // 仅出错时重试
    const msgs = state.messages
    let lastUserIdx = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') {
        lastUserIdx = i
        break
      }
    }
    if (lastUserIdx < 0) return
    const { content, focuses, images, quote } = msgs[lastUserIdx]
    msgs.splice(lastUserIdx) // 移除该 user 及其后所有消息(失败的 assistant 占位)
    state.error = null
    await sendMessage(content, focuses, images, quote)
  }

  const api = { state, scrollContainer, pendingApproval, queuedTasks, sendMessage, removeQueuedTask, clearMessages, stop, reset, retry, regenerate, editAndResend, resolveApproval, onScroll, onWheel }
  // 内部通道(不进公共类型;chatContext 的「编辑排队项」用它取回附件,fix-common-path-failures 评审 P3-1):
  // 第 idx 个排队项随行的图片 / 引用。只读,移除仍走 removeQueuedTask(两者同步维护)
  ;(api as unknown as Record<string, unknown>).__pgQueuedPayload = (idx: number) => queuedPayloads[idx]
  return api
}

/** useChat 返回类型别名(E1 API 面收口:供 types/ 对齐导出;结构 = 上述 return 对象) */
export type UseChatReturn = ReturnType<typeof useChat>
