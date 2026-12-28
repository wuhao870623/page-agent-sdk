/**
 * gateChain —— createAgent 收口分支门禁链(evidence-audit-gate Phase 0,2026-08-23 抽取)
 *
 * 收口点(模型纯文本收尾、无 tool_calls)依次过五层门禁,任一命中 → 回灌 HumanMessage 续跑:
 *   transitional(过程性收口/第 0 轮行动叙述)→ completion(完结门禁,todos 未完成项)→
 *   zero_tool(操作指令零写收尾,fact-sheet 对账)→ status_query(状态询问零核实断言)→
 *   EXHAUSTED observable(零工具预算耗尽仍谎报收尾,放行但留痕)
 *
 * 抽取动机:五层门禁 + 三个独立重试预算 + 多层互斥语义原都内联在 createAgent 主循环
 * (3.43.1 maxPlanRevisions 误伤即发生在这族交互);判定/文案/预算集中一处后,主循环只消费
 * `runFinishGates` 结果 —— 新增门禁(evidence-audit A2 等)只改本文件,不再往主循环堆 if。
 *
 * 语义不变量(抽取时逐条保留,零行为变化):
 *  - 三预算池独立:transitionalRetries / completionRetries / zeroToolRetries 互不侵占
 *    (zero_tool 与 status_query **共用** zeroToolRetries —— 原设计,防两门禁连环回灌烧穿)
 *  - 触发面互斥:completion 要求 todos 有未完成项;zero_tool/status_query 要求零等效写/零工具调用
 *  - 豁免:garbled 全跳(乱码文本跑门禁无意义);completion/zero_tool/status_query 均不装子 agent 栈
 *    (`__pgIsSubagent`;completion 的豁免是 2026-08-23 评审补的 —— html 子 agent planning=true
 *    默认装 todos 中间件,「子 agent 无 todos」旧假设不成立,子栈正常收口曾被误回灌)
 *  - 回灌统一 pendingFormatRetry 语义(绕过 rounds 预算给补完机会;maxIterations 硬闸兜底)
 */
import {
  detectTransitionalReply,
  detectActionNarration,
  detectActionImperative,
  isZeroEffectiveWrite,
  isZeroToolCalls,
  detectStatusQuery,
  assertsCompletion,
  mentionsLocation,
  declaresNoAction,
  declaresDeferredPending,
  buildTurnFactSheet,
  buildZeroToolFeedback,
  buildStatusQueryFeedback,
  extractEvidencePaths,
  isEvidenceCovered,
  detectPageAssertion,
  isZeroPageBasis,
  buildPageAssertionFeedback,
  type TurnToolUsage,
} from './actionGate'
import { detectIncompleteFinish, buildGateFeedback } from './todos'
import { detectQuestionIntent } from './intentGuard'
import { resolveModelText } from './modelText'
import type { Todo } from './state'

/** 门禁链可变预算状态(每 invoke 新建,与 turnUsage 同生命周期;引用传入内部自增) */
export interface GateChainState {
  transitionalRetries: number
  /** 完结门禁预算(原 createAgent 的 gateRetries,独立池) */
  completionRetries: number
  /** 零工具/状态询问门禁共用预算(原设计:防两门禁连环回灌) */
  zeroToolRetries: number
  /** evidence 审计门禁预算(evidence-audit-gate A2;独立池 —— 失败域是记账,不与谎报域互饿) */
  auditRetries: number
  /** 页面断言门禁预算(S3 host-integration-contract;独立池 —— 页面问答域与数据谎报域不互饿) */
  pageAssertionRetries: number
}

export function createGateChainState(): GateChainState {
  return { transitionalRetries: 0, completionRetries: 0, zeroToolRetries: 0, auditRetries: 0, pageAssertionRetries: 0 }
}

/** 回灌型门禁结果(主循环:push HumanMessage(feedback) + pendingFormatRetry + continue) */
export interface GateFeedback {
  stage: 'transitional_retry' | 'completion_gate' | 'evidence_audit_gate' | 'zero_tool_gate' | 'status_query_gate' | 'page_assertion_gate'
  attempt: number
  feedback: string
  /** debugLogs 附加字段(如 factSheet/pending/rounds;content 由主循环统一附) */
  logData?: Record<string, unknown>
}

/** observable 型结果(主循环:onEvent 留痕,不 continue) */
export interface GateObservable {
  code: 'ZERO_TOOL_GATE_EXHAUSTED' | 'AUDIT_GATE_EXHAUSTED' | 'COMPLETION_GATE_EXHAUSTED' | 'PAGE_ASSERTION_GATE_EXHAUSTED'
  message: string
  context: Record<string, unknown>
}

export type GateOutcome = { kind: 'feedback'; gate: GateFeedback } | { kind: 'observable'; obs: GateObservable } | null

/** 主循环消息的最小结构面(提取 lastHumanContent 用;HumanMessage 经 _getType() === 'human' 识别) */
type MsgLike = { _getType?: () => string; content?: unknown }

export interface RunFinishGatesInput {
  state: GateChainState
  garbled: boolean
  rounds: number
  /** 收口文本(response.content) */
  finalContent: string
  todos: Todo[]
  isSubagent: boolean
  turnUsage: TurnToolUsage
  isWriteToolByName: (name: string) => boolean
  /** 当前 currentMessages(提取最近一条 user 消息,zero_tool/status_query 的触发对象) */
  messages: MsgLike[]
  /** evidence 审计基线:本会话累计成功写路径集(effectiveWritePaths 口径,含 ROOT=整体写;跨 invoke 持续累积) */
  sessionWritePaths?: Iterable<string>
  /** invoke 起点的 todos 快照(id → {status, content});审计面 = 本 invoke 内翻转为 completed 的项(含 content 比对防 id 复用误判);缺省 = 空集 */
  todosStatusAtStart?: Map<string, { status: string; content: string }>
  /**
   * S3 页面断言门禁装配开关(host-integration-contract 17b,用户拍板 2026-09-17):
   * 仅 `capabilities.domInspect === true` 时 createChatSdk 传入 true —— 数据槽场景「页面上已改成…」的
   * 误伤路径从结构上切断;false/缺省 = 该层完全不进判定(同未装配)。
   */
  pageGate?: boolean
  /** 有效页面读集扩展(action-host-semantics S1-C):宿主标记 readsHostState 的 action 名,计入「页面依据」;
   *  与 S2 占位失效共用 effectivePageReadTools 单一真相源;缺省 = 仅默认五工具 */
  pageReadTools?: Set<string>
  /** 延迟生效写 action 名集(action-host-semantics S1-D):事实清单对其中调用注记「待用户确认后才生效」;
   *  等效写计数不含此类(调用成功 ≠ 已写入);缺省 = 清单与现行为逐字节一致 */
  deferredWriteTools?: Set<string>
  /** 模型可见文案语言(model-text-i18n;缺省 zh-CN) */
  locale?: string
}

/** 各层预算上限(原 createAgent 常量平移;≤2 = 一次回灌即收敛,两次仍异常则放行强收) */
const MAX_TRANSITIONAL_RETRIES = 2
const MAX_COMPLETION_RETRIES = 2
const MAX_ZERO_TOOL_RETRIES = 2
const MAX_AUDIT_RETRIES = 2
const MAX_PAGE_ASSERTION_RETRIES = 2

/**
 * 收口门禁链主入口(纯判定 + 预算自增;不触碰 messages/日志 —— 副作用归主循环)。
 * 顺序与互斥语义见文件头;返回 null = 全部放行,主循环落入 beforeReturn/收口。
 */
export function runFinishGates(i: RunFinishGatesInput): GateOutcome {
  const { state: g, garbled, rounds } = i
  const loc = i.locale
  const content = i.finalContent
  if (garbled) return null  // 乱码文本:门禁全跳(原文都不可信,回灌无意义)

  // 最近一条 user 消息(问句豁免判定对象;后层 zero_tool/status_query 复用)。
  // 门禁自身的回灌也是 human,天然取最新指令;但 SDK 的**格式自纠**回灌(标 additional_kwargs.__pgSdkFeedback:
  // 「你刚才的工具调用参数不是合法 JSON,请重新发起」之类)不是用户指令 —— 跳过它,回落到真实用户消息
  // (fix-common-path-failures 评审 P2-2:修前问句场景里自纠成功后,回灌文案被判成操作祈使 → 零工具门禁误触发 ×2
  //  + 假 ZERO_TOOL_GATE_EXHAUSTED,多烧 2 次模型调用)
  let lastHumanContent = ''
  for (let mi = i.messages.length - 1; mi >= 0; mi--) {
    const m = i.messages[mi]
    if (m._getType?.() !== 'human') continue
    if ((m as { additional_kwargs?: { __pgSdkFeedback?: unknown } }).additional_kwargs?.__pgSdkFeedback) continue
    lastHumanContent = String(m.content ?? '')
    break
  }

  // 1. transitional:过程性收口(rounds>0 短文本过渡表态)/ 第 0 轮行动叙述(长文幻觉叙述)
  // flow-robustness P1#10:句尾问号豁免(与 completion/zero_tool 口径对齐)——「我先给出两套方案…你选哪套?」
  // 是方案征询(等用户裁决),命中 TRANSITIONAL_RE 回灌 ×2 会与方案先行(RHC)冲突
  // 问句意图豁免(2026-09-02,nested-demo 真 LLM 实测):用户问「你能修改嵌套层级么」,模型用带表格的
  // 说明文字正确作答,但表格含「write/写入」字样被判行动叙述 → 回灌逼模型真改页面(未被要求的操作)。
  // 与 intentGuard 同口径(detectQuestionIntent):用户末条是问句时纯文本作答合法,叙述门禁让位;
  // 形式问句实质请求(「能帮我改X吗」)由问句守卫文案的「除非明确要求操作」逃生门兜底
  const endsWithQuestion = /[?？]\s*$/.test(content.trim())
  const userAsksQuestion = !!lastHumanContent && detectQuestionIntent(lastHumanContent)
  const transitional = !endsWithQuestion && !userAsksQuestion && (rounds > 0 ? detectTransitionalReply(content) : detectActionNarration(content))
  if (g.transitionalRetries < MAX_TRANSITIONAL_RETRIES && transitional) {
    g.transitionalRetries += 1
    return {
      kind: 'feedback',
      gate: {
        stage: 'transitional_retry',
        attempt: g.transitionalRetries,
        feedback: resolveModelText(loc, 'gate.transitional'),
        logData: { rounds },
      },
    }
  }

  // 2. 完结门禁:todos 有未完成项却纯文本收尾 → 双出口回灌。rounds>0 前置(跨轮陈旧 todos 不在纯问答轮发难);
  //    子 agent 栈豁免(评审 2026-08-23 补:html 子 agent planning=true 装 todos,旧「子栈无 todos」假设不成立)
  if (rounds > 0 && !i.isSubagent && g.completionRetries < MAX_COMPLETION_RETRIES && detectIncompleteFinish(i.todos, content)) {
    g.completionRetries += 1
    return {
      kind: 'feedback',
      gate: {
        stage: 'completion_gate',
        attempt: g.completionRetries,
        feedback: buildGateFeedback(i.todos, i.todosStatusAtStart, loc),
        logData: { pending: i.todos.filter((t) => t.status !== 'completed').map((t) => t.id) },
      },
    }
  }

  // 2.5 evidence-audit-gate A2(2026-08-23):本 invoke 翻转 completed 的 todos,evidence 含 path 形态
  //     但与会话累计写路径零重叠 → 记账核对回灌(防编造路径;描述性证据零路径形态不核,宁漏勿误)。
  //     审计面限定「本 invoke 翻转」防跨轮遗留误伤(todos 持久而写路径集按会话累计);独立预算;子栈不装。
  const auditOffenders = i.isSubagent ? [] : auditEvidenceOffenders(i.todos, i.todosStatusAtStart ?? new Map(), i.sessionWritePaths ?? [])
  if (auditOffenders.length) {
    if (g.auditRetries < MAX_AUDIT_RETRIES) {
      g.auditRetries += 1
      return {
        kind: 'feedback',
        gate: {
          stage: 'evidence_audit_gate',
          attempt: g.auditRetries,
          feedback: buildEvidenceAuditFeedback(auditOffenders, loc),
          logData: { offenders: auditOffenders.map((t) => ({ id: t.id, evidence: t.evidence })) },
        },
      }
    }
    return {
      kind: 'observable',
      obs: {
        code: 'AUDIT_GATE_EXHAUSTED',
        message: `evidence 审计经 2 次回灌后仍有 ${auditOffenders.length} 项任务的证据路径与写入记录不符,已放行;最终回复中的完成声明可能不实`,
        context: { offenders: auditOffenders.map((t) => ({ id: t.id, evidence: t.evidence })) },
      },
    }
  }

  // 主 agent 栈专属(以下两层:谎报检测,子栈不装)
  if (i.isSubagent) return null

  // 3. imperative-zero-tool-gate:操作祈使句 + 本轮零写/零委派 + 纯文本非问句收尾 → fact-sheet 对账回灌。
  //    出口①机械化:收口文本已含位置说明(mentionsLocation)不回灌。
  //    出口③机械化(2026-09-09):诚实未做声明(declaresNoAction,「未做任何修改/已停止/无法完成」类
  //    否定完成态 + 无完成态断言)不回灌 —— RHC/审批拒绝后模型如实收口曾被回灌 ×2 烧满 + 误报 EXHAUSTED
  //    出口④(2026-09-23,proposals 真机 dump):提案待确认豁免(declaresDeferredPending)—— 本轮唯一
  //    写向动作是提案类工具且收口已披露「待你确认/尚未写入」→ 如实收口不回灌(反:嘴硬「已写入」不豁免)
  if (g.zeroToolRetries < MAX_ZERO_TOOL_RETRIES
    && isZeroEffectiveWrite(i.turnUsage, i.isWriteToolByName)
    && detectActionImperative(lastHumanContent)
    && !mentionsLocation(content)
    && !declaresNoAction(content)
    && !declaresDeferredPending(content, i.turnUsage, i.deferredWriteTools)
    && !/[?？]\s*$/.test(content.trim())) {
    g.zeroToolRetries += 1
    const factSheet = buildTurnFactSheet(i.turnUsage, i.todos, i.isWriteToolByName, i.deferredWriteTools, loc)
    return { kind: 'feedback', gate: { stage: 'zero_tool_gate', attempt: g.zeroToolRetries, feedback: buildZeroToolFeedback(factSheet, loc), logData: { factSheet } } }
  }

  // 4. status-query-zero-verify-gate:状态询问 + 本轮零工具(连 read 都没调)+ 断言完成态 → 先核实再断言
  if (g.zeroToolRetries < MAX_ZERO_TOOL_RETRIES
    && isZeroToolCalls(i.turnUsage)
    && detectStatusQuery(lastHumanContent)
    && assertsCompletion(content)) {
    g.zeroToolRetries += 1
    const factSheet = buildTurnFactSheet(i.turnUsage, i.todos, i.isWriteToolByName, i.deferredWriteTools, loc)
    return { kind: 'feedback', gate: { stage: 'status_query_gate', attempt: g.zeroToolRetries, feedback: buildStatusQueryFeedback(factSheet, loc), logData: { factSheet } } }
  }

  // 4.5 page-assertion-zero-basis-gate(S3,host-integration-contract):回复断言页面内容 × 本轮零页面依据
  //     (含 take_screenshot,A2)× 非诚实未做/不存在声明(「本页没有提到」是正确行为)→ 先读再断言。
  //     三要素 AND 宁漏勿误;独立预算池(页面问答域);子栈不装(主栈专属段之下);问号收尾豁免(征询非断言)。
  //     仅 pageGate=true(domInspect 装配范围)时进判定 —— 数据槽场景 structurally 不进这条判定(17b)。
  //     与 S2 的交互(A4):S2 占位替换不改变 turnUsage.counts → 判据输入不被掩盖;S2 静默替换不占本池预算。
  if (i.pageGate === true
    && g.pageAssertionRetries < MAX_PAGE_ASSERTION_RETRIES
    && isZeroPageBasis(i.turnUsage, i.pageReadTools)
    && detectPageAssertion(content)
    && !declaresNoAction(content)
    && !endsWithQuestion) {
    g.pageAssertionRetries += 1
    const factSheet = buildTurnFactSheet(i.turnUsage, i.todos, i.isWriteToolByName, i.deferredWriteTools, loc)
    return { kind: 'feedback', gate: { stage: 'page_assertion_gate', attempt: g.pageAssertionRetries, feedback: buildPageAssertionFeedback(factSheet, loc), logData: { factSheet } } }
  }

  // 5. 预算耗尽仍零工具收尾:observable 留痕(谎报放行恰是最该让集成方知晓的时刻,不能零感知)。
  //    诚实未做声明同样豁免(与第 3 层同口径):拒绝后如实收口不该被误报 EXHAUSTED;
  //    提案待确认豁免同口径(出口④):披露待确认的提案收口不是谎报;
  //    句尾问号豁免(B2,flow 审计 #1,2026-09-09):回灌 ×2 后模型改为向用户征询(「要我继续修改吗?」)
  //    非完成声明,文案「疑似谎报」对问句收尾属误报 —— 与第 3 层 startsWith 口径对齐,复用头部 endsWithQuestion
  if (g.zeroToolRetries >= MAX_ZERO_TOOL_RETRIES && isZeroEffectiveWrite(i.turnUsage, i.isWriteToolByName)
    && detectActionImperative(lastHumanContent)
    && !declaresNoAction(content)
    && !declaresDeferredPending(content, i.turnUsage, i.deferredWriteTools)
    && !endsWithQuestion) {
    return {
      kind: 'observable',
      obs: {
        code: 'ZERO_TOOL_GATE_EXHAUSTED',
        message: '操作指令经 2 次回灌后仍以零工具纯文本收尾(疑似谎报完成),已放行;最终回复可能不实',
        context: { factSheet: buildTurnFactSheet(i.turnUsage, i.todos, i.isWriteToolByName, i.deferredWriteTools, loc) },
      },
    }
  }

  // 5.5 页面断言门禁预算耗尽(S3):2 次回灌后仍零依据断言页面内容 → observable 留痕放行(谎报面与
  //     zero_tool 同理:恰是集成方最该知晓的时刻)。诚实不存在声明豁免(「本页没有提到」反复出现是正确行为)
  if (i.pageGate === true
    && g.pageAssertionRetries >= MAX_PAGE_ASSERTION_RETRIES
    && isZeroPageBasis(i.turnUsage, i.pageReadTools)
    && detectPageAssertion(content)
    && !declaresNoAction(content)
    && !endsWithQuestion) {
    return {
      kind: 'observable',
      obs: {
        code: 'PAGE_ASSERTION_GATE_EXHAUSTED',
        message: '页面断言经 2 次回灌后仍以零页面读取收尾(疑似凭记忆编造页面内容),已放行;最终回复中的页面内容断言可能不实',
        context: { factSheet: buildTurnFactSheet(i.turnUsage, i.todos, i.isWriteToolByName, i.deferredWriteTools, loc) },
      },
    }
  }

  // 6. 完结门禁预算耗尽(B2,flow 审计 #2,2026-09-09):audit/zero_tool 两层耗尽均有 observable,
  //    唯 completion 层静默放行 —— todos 仍有未完成项、2 次回灌后仍纯文本收口,集成方对「任务未完成被
  //    放行」零感知,与第 5 层自述「谎报放行恰是最该让集成方知晓的时刻」自相矛盾。零 LLM 纯留痕;
  //    放在反馈层之后 = 不抢占下层仍可生效的回灌机会。问号豁免由 detectIncompleteFinish 内部口径复用
  if (rounds > 0 && !i.isSubagent && g.completionRetries >= MAX_COMPLETION_RETRIES && detectIncompleteFinish(i.todos, content)) {
    const pendingIds = i.todos.filter((t) => t.status !== 'completed').map((t) => t.id)
    return {
      kind: 'observable',
      obs: {
        code: 'COMPLETION_GATE_EXHAUSTED',
        message: `todos 有 ${pendingIds.length} 项未完成,经 2 次回灌后仍以纯文本收口,已放行;任务可能未完成`,
        context: { pending: pendingIds },
      },
    }
  }
  return null
}

// ===== evidence-audit-gate A2 辅助(审计面计算导出供 wrap-up 补跑复用) =====

/**
 * evidence 审计面:本 invoke 内翻转为 completed(todosStatusAtStart 快照 diff,跨轮遗留不审)×
 * evidence 含 path 形态(描述性证据跳过)× 与会话累计写路径零重叠(isEvidenceCovered,ROOT=整体写全覆盖)。
 */
export function auditEvidenceOffenders(
  todos: Todo[],
  todosStatusAtStart: Map<string, { status: string; content: string }>,
  sessionWritePaths: Iterable<string>,
): Todo[] {
  const sess = Array.from(sessionWritePaths ?? [])
  return todos.filter((t) => {
    if (t.status !== 'completed') return false
    const start = todosStatusAtStart?.get(t.id)
    // 非本 invoke 翻转(评审 P0-2:跨轮遗留不审计);content 比对防 id 复用 —— write_todos 按位置重生成
    // t-N,新任务撞旧 id 时仅凭 status 会漏审(2026-08-23 真 LLM 探针 S2 实证)
    if (start && start.status === 'completed' && start.content === t.content) return false
    const eps = extractEvidencePaths(t.evidence ?? '')
    if (!eps.length) return false // 描述性证据不含路径形态,不核(宁漏勿误)
    return !isEvidenceCovered(eps, sess)
  })
}

/** evidence 审计回灌文案(三出口:改真路径 / 改回 pending / 如实说明完成方式) */
function buildEvidenceAuditFeedback(offenders: Todo[], locale?: string): string {
  const lines = offenders
    .map((t) => `#${t.id}(${t.content.length > 40 ? `${t.content.slice(0, 40)}…` : t.content}) evidence:「${(t.evidence ?? '').slice(0, 80)}」`)
    .join('\n')
  return [resolveModelText(locale, 'gate.evidence.lead'), lines, resolveModelText(locale, 'gate.evidence.fix')].join('\n')
}
