/**
 * Harness 核心 —— 可插拔中间件的 ReAct 循环
 *
 * 对齐 Deep Agents 的 createAgent:不绑定具体工具/能力,工具与能力以"中间件"注入。
 *
 * 流程:
 *   beforeAgent → while(rounds < max){ beforeModel → wrapModelCall → afterModel
 *     → (有 tool_calls) wrapToolCall(逐个) } → afterAgent
 */
import { shallowRef, triggerRef } from 'vue'
import { ChatOpenAI } from '@langchain/openai'
import { stripStainlessFetch, normalizeBaseUrl, ensureAnthropicShaping } from '../llm/constructLlm'  // 兜底构造(散字段,子 agent 路径)同样剥 x-stainless-* 头 + 相对 baseUrl 归一
import {
  HumanMessage,
  AIMessage,
  SystemMessage,
  AIMessageChunk,
  ToolMessage,
  type BaseMessage,
} from '@langchain/core/messages'
import type { StructuredToolInterface } from '@langchain/core/tools'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { AgentMessage, StreamHandler } from '../types'
import { asAgentError, toolError, TOOL_OUTCOME_KEY, ensureToolOutcome, outcomeOf, type ToolOutcome } from '../tools/toolError'
import { describeToolEffect, isWriteCapableTool, hasToolEffectAnnotation } from './toolEffect'
import { localizeToolDescriptions, resolveModelLocale } from './modelText'
import { buildImageContentParts, appendImageDescriptions } from '../tools/imageInput'
import { appendQuoteContext } from '../tools/quoteInput'
import { offloadLargeResult } from '../utils/offload'
import { runPool } from '../utils/pool'
import { DEFAULT_TOOL_TIMEOUT_MS, ToolTimeoutError, isWatchdogTool, withToolWatchdog } from './toolWatchdog'
import { resolveModelCaps, estimateTokens, estimateContentTokens, offloadThresholdChars, offloadPassThroughChars, type ModelCaps } from '../utils/modelCaps'
import { extractTextDelta, extractReasoningDelta, normalizeUsage } from '../utils/contentParts'
import { createInitialState, type HarnessState, type LoopProgress } from './state'
import { withRetry, isAbort, isRetryable, type RetryOptions } from './retry'
import { withStallTimeout, StreamStalledError, StreamMaxDurationError, EmptyLLMResponseError, DEFAULT_STREAM_STALL_MS, DEFAULT_STREAM_MAX_DURATION_MS } from '../utils/stallTimeout'
import { isContextLengthError, decorateModelUnavailable } from './errors'
import { type TurnToolUsage, DELEGATION_TOOL_RE } from './actionGate'
import { isSuccessfulWriteResult } from './writeGate'
import { invalidateStaleReads, effectiveWritePaths, type StaleWriteRecord } from './readInvalidation'
import { runFinishGates, createGateChainState, auditEvidenceOffenders } from './gateChain'
import {
  type Middleware,
  type ModelRequest,
  type ModelResponse,
  type ToolCallContext,
  type ToolExecResult,
  runBeforeAgent,
  runBeforeModel,
  runAfterModel,
  runAfterAgent,
  runBeforeReturn,
  composeModelCall,
  composeToolCall,
} from './middleware'

export interface DebugLog {
  timestamp: number
  type: 'context' | 'llm_request' | 'llm_response' | 'tool_call' | 'tool_result' | 'error' | 'middleware'
  data: any
  /** 日志来源(主 agent 省;子 agent 转发时为 '子:label',便于区分) */
  source?: string
}

/** 清洗后的说明性 AIMessage 文案:原消息的工具调用参数不是合法 JSON(含被截断),未被系统执行 */
const INVALID_TOOL_CALL_NOTICE = '（上一轮我发起了一次工具调用,但参数不完整或不是合法 JSON,未被系统执行。）'

/**
 * SDK 自己的格式自纠回灌消息(标 `additional_kwargs.__pgSdkFeedback`,不进请求体)。
 * 收口门禁链定位「用户最新指令」时跳过它:回灌文案不是用户指令 —— 修前被当成最新指令,问句场景里
 * 自纠成功后仍被零工具门禁误判(多烧 2 次模型调用 + 假 ZERO_TOOL_GATE_EXHAUSTED;fix-common-path-failures 评审 P2-2)。
 */
function sdkFeedback(text: string): HumanMessage {
  return new HumanMessage({ content: text, additional_kwargs: { __pgSdkFeedback: true } })
}

/** 检测模型把工具调用写成文本(伪 XML/标签/DeepSeek 内部标记)而非走标准 tool_calls 通道的异常格式。导出供测试。
 *  实测:DeepSeek-v4 在长 tool-call 链(10+ 轮连续工具调用)下,function-calling 会退化成正文里的
 *  <｜｜DSML｜｜>invoke 等内部标记(系统识别不到 → 未执行 → 静默当 final);此处一并捕获,触发格式自纠。 */
export function detectGarbledToolCall(content: string): boolean {
  if (!content) return false
  // 仅匹配明确的"伪工具调用标签 / DeepSeek 内部 tool 标记",避免误判正常文本:
  //  - <｜tool_calls｜> / <｜｜xxx tool_call:DeepSeek tool_calls 标记
  //  - <｜｜?DSML｜｜?>:DeepSeek-v4 DSML(内部 function-calling 格式)标记,长链下易退化泄漏
  //  - <｜tool[_a-z]*｜>:DeepSeek tool 段标记变体(<｜tool｜>/<｜tool_begin｜> 等)
  //  - <invoke name=> / <tool_call> / <function_call>:通用伪 XML 工具调用
  return /<｜tool_calls｜>|<｜｜[^>]*tool_call|<｜｜?DSML|<｜｜?tool[_a-z]*｜?>|<invoke\s+name=|<\/?tool_call>|<function_call>/i.test(content)
}

/** 剥离 garbled 工具调用文本,只保留首个标记出现前的正常 prose。导出供测试。
 *  实测(3.11 真 LLM 复测):wrap-up/重试耗尽路径曾把未解析的 DSML 块(单竖线 + 截断的任务规格)原样当
 *  最终答复返回 —— 对用户是乱码且暗示已执行,实为零执行(use_html 委派从未跑)。
 *  规则:强守卫标记(单/双竖线 DSML / <｜tool*｜> / <function_call> / <invoke name=)首次出现处截断 ——
 *  标记后的正文几乎必是工具调用规格(参数值可含多行长文),不是给用户的话;无标记返回原串(去首尾空白)。 */
export function sanitizeGarbledContent(content: string): string {
  if (!content) return ''
  const re = /<｜tool_calls｜>|<｜｜[^>]*tool_call|<｜｜?DSML|<｜｜?tool[_a-z]*｜?>|<function_call>|<invoke\s+name=/i
  const m = content.search(re)
  return (m >= 0 ? content.slice(0, m) : content).trim()
}

// 过渡性收口/行动叙述检测已迁 actionGate.ts(evidence-audit-gate Phase 0 随 gateChain 抽取);此处 re-export 保持既有导出面(sec-25 / index.ts)
export { detectTransitionalReply, detectActionNarration } from './actionGate'

/** 强守卫标记(DeepSeek 内部 token,模型正文不会随意产生)—— fix-write-safety-bypass P0-2:
 *  parseGarbledToolCalls 仅当 content 匹配到强守卫标记才自动解析执行;纯伪 XML `<invoke>`(无守卫)→ 返回 null,
 *  交 garbled-retry 回灌让模型用标准 function calling 重发,防「模型贴的示例 / 用户让示范写法」被当真执行写入数据。 */
const DSML_GUARD_RE = /<｜tool_calls｜>|<｜｜[^>]*tool_call|<｜｜?DSML|<｜｜?tool[_a-z]*｜?>/i

/** 剥离代码围栏(```...```)区块内容 —— fix-write-safety-bypass P0-2:模型在正文贴的工具调用示例多在围栏内,不应当真执行。 */
function stripCodeFences(content: string): string {
  return content.replace(/```[\w-]*\n?[\s\S]*?```/g, '')
}

/** 解析 garbled 工具调用文本(DSML/伪 XML)为标准 tool_calls 数组。
 *  DeepSeek-v4 等模型把工具调用写成正文标签(<｜｜DSML｜｜invoke name="X"><｜｜DSML｜｜parameter name="Y">值</…>)
 *  而非标准 tool_calls 通道;此处解析为 [{id,name,args}] 让 agent 直接执行(免重试)。
 *  - 变体:<｜｜DSML｜｜invoke name=> / <invoke name=> / <｜tool_calls｜>…<invoke>
 *  - 参数 <｜｜DSML｜｜parameter name="Y"[…]>值</…> / <parameter name="Y">值</parameter>;值 try JSON.parse
 *  - 截断(参数未闭合 / 值不完整) → 跳过该 invoke;全部失败 → null(交重试)
 *  返回 null:无 garbled / 无 invoke / 全截断。 */
export function parseGarbledToolCalls(content: string): { id: string; name: string; args: Record<string, unknown> }[] | null {
  if (!content || !detectGarbledToolCall(content)) return null
  // fix-write-safety-bypass(P0-2):① 剥离代码围栏(模型贴的示例不当真执行);② 仅强守卫标记(DeepSeek 内部 token)才解析执行,
  // 无守卫的纯伪 XML `<invoke>` → null(交 garbled-retry 回灌让模型用标准 function calling 重发,防示例被当真写入数据)
  let stripped = stripCodeFences(content)
  // 守卫判定用原串(单竖线变体 <｜DSML｜/<｜tool｜> 也算强守卫)
  if (!DSML_GUARD_RE.test(stripped)) return null
  // 变体剥离(真 LLM 实测):flash 泄漏形态可为单竖线 `<｜DSML｜invoke>`/`<｜DSML｜/parameter>` ——
  // 直接删掉单竖线标记前缀,归一成纯 XML 形态(<invoke>/<parameter>/</parameter>)走原解析
  // (修前:闭合标记形态对不上 → 解析 null → 重试耗尽 → DSML 文本当结论返回主 agent,子 agent 工具白做)
  stripped = stripped.replace(/<｜(?!｜)[^｜<>]*?｜>/g, '')
  const invokeRe = /<(?:｜｜?DSML｜｜?)?\s*invoke\s+name=["']([^"']+)["'][^>]*>/gi
  const starts: { name: string; tagStart: number; after: number }[] = []
  let m: RegExpExecArray | null
  while ((m = invokeRe.exec(stripped)) !== null) {
    starts.push({ name: m[1], tagStart: m.index, after: invokeRe.lastIndex })
  }
  if (!starts.length) return null
  const closeInvokeRe = /<\/?\s*(?:｜｜?DSML｜｜?)?\/?\s*invoke\s*>/i
  const paramRe = /<(?:｜｜?DSML｜｜?)?\s*parameter\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/?\s*(?:｜｜?DSML｜｜?)?\/?\s*parameter\s*>/gi
  const openParamRe = /<(?:｜｜?DSML｜｜?)?\s*parameter\s+name=["'][^"']+["'][^>]*>/gi
  const closeParamRe = /<\/?\s*(?:｜｜?DSML｜｜?)?\/?\s*parameter\s*>/gi
  const calls: { id: string; name: string; args: Record<string, unknown> }[] = []
  for (let i = 0; i < starts.length; i++) {
    const segEnd = i + 1 < starts.length ? starts[i + 1].tagStart : stripped.length
    let seg = stripped.slice(starts[i].after, segEnd)
    const closeM = seg.match(closeInvokeRe)
    if (closeM && closeM.index !== undefined) seg = seg.slice(0, closeM.index)
    // 截断检查:开参数 > 闭参数(有未闭合 = 值被 max_tokens 截断) → 跳过该 invoke(值不完整不可用)
    const openCount = (seg.match(openParamRe) || []).length
    const closeCount = (seg.match(closeParamRe) || []).length
    if (openCount > closeCount) continue
    const args: Record<string, unknown> = {}
    paramRe.lastIndex = 0
    let pm: RegExpExecArray | null
    while ((pm = paramRe.exec(seg)) !== null) args[pm[1]] = parseDsmlValue(pm[2].trim())
    calls.push({ id: `dsml_${i}_${Date.now().toString(36)}`, name: starts[i].name, args })
  }
  return calls.length ? calls : null
}

/** DSML 参数值解析:try JSON.parse(失败保留 string;支持 boolean/null) */
function parseDsmlValue(s: string): unknown {
  if (s === 'true') return true
  if (s === 'false') return false
  if (s === 'null') return null
  try { return JSON.parse(s) } catch { return s }
}

export interface CreateAgentOptions {
  /** 预构造的 LLM 实例(任意 provider,provider 抽离);提供则优先于 apiKey/model 配置 */
  llm?: BaseChatModel
  apiKey?: string
  baseUrl?: string
  model?: string
  temperature?: number
  maxTokens?: number
  /** 集成方显式声明模型上下文窗口(token);缺省按 model 名查表,再缺省 32K。影响 offload 阈值与压缩触发 */
  contextWindow?: number
  /** 集成方显式声明模型最大输出(token);缺省按 model 名查表,再缺省 4K。maxTokens 未传时作其缺省 */
  maxOutputTokens?: number
  /** 透传 ChatOpenAI 的 modelKwargs:额外请求 body 参数(如 deepseek thinking)。仅 llm 未传实例(按配置构造 ChatOpenAI)时生效 */
  extraBody?: Record<string, any>
  /** 透传 ChatOpenAI configuration 的额外字段(如 headers/timeout/customFetch),与 baseUrl 合并。仅按配置构造时生效 */
  extraConfig?: Record<string, any>
  systemPrompt?: string
  /** 用户自定义工具(与中间件贡献的工具合并) */
  tools?: StructuredToolInterface[]
  /** 中间件栈(顺序:内置在前,用户在后) */
  middleware?: Middleware[]
  maxToolRounds?: number
  /**
   * 会话是否具备子 agent 委派能力(section-orchestrator 0a:createChatSdk 装配期传入;
   * 轮次预算提醒 70% 档的委派教学按此感知 —— false 不点名 spawn_agent 等不存在的工具)
   */
  hasSubagent?: boolean
  /** 循环总迭代硬上限(防自纠死循环;默认 max(maxToolRounds*3, 30);harden-react-loop-budget) */
  maxIterations?: number
  /** 模型调用失败自动重试次数(默认 2;网络/429/5xx 重试,4xx 与 abort 不重试) */
  maxRetries?: number
  /** 重试退避基数 ms(默认 500,第 n 次重试等待 = base*2^n + jitter) */
  retryDelayMs?: number
  /** LLM 流停滞看门狗(fix-hang-and-feedback P1-7):chunk 间隔(含等首个)超此 ms → 中断抛错。默认 90s;0 = 关闭 */
  stallMs?: number
  /** 单次模型调用流总时长上限(stream-max-duration):防空转帧黑洞(keepalive 不断喂饱间隔看门狗,实测冻结 7min+ 无报错)。默认 1800s(2026-08-28 抬升对齐流总时长,100K+ 长生成需 20min+);0 = 关闭 */
  streamMaxMs?: number
  /**
   * per-tool 看门狗(flow-robustness P0#1):单工具执行超此 ms → 放弃等待,recoverable 错误结果回灌自纠。
   * 只对集成方注入工具生效(defineTool/actions/skill 工厂/rag retriever,toolWatchdog.ts 打标);内置/MCP/
   * 委派(use_<id> / spawn_*)与 conflict ask 挂起是设计内等待,一律豁免。默认 120s;0 = 关闭。
   */
  toolTimeoutMs?: number
  /** 同轮多个工具调用的并发上限(默认 1 = 串行,保持现有工具语义);>1 时并发执行 */
  maxParallelTools?: number
  /** beforeReturn 自纠上限(默认 0 = 关闭,纯放行);>0 时 agent 返回前跑 beforeReturn 钩子,有 feedback 则回灌 user 消息继续循环,达上限强制 return 防死循环 */
  maxVerifyAttempts?: number
  /**
   * 单次 invoke 的 token 预算上限(opt-in;context-economy-phase2 C4):每轮模型调用前检查本次 invoke 累计
   * total_tokens,超限 → 中断收口(observable emit + 友好收口文本,已完成部分保留)。与 automation 的全局
   * tokenBudget 正交:后者跨整个会话累计、需 automation 能力;本项单 invoke、无条件可用(防单轮死循环烧钱)。
   */
  roundTokenBudget?: number
  /** 日志下沉:每条 debugLog 产生时回调(子 agent 经此把日志转发到主 debugLogs) */
  onLog?: (entry: DebugLog) => void
  /** 子 agent 标记(subagent.ts 建子循环时置 true):imperative-zero-tool-gate 等主栈门禁据此豁免(子纯文本收口是正常形态) */
  __pgIsSubagent?: boolean
  /**
   * S3 页面断言门禁装配开关(host-integration-contract 17b):createChatSdk 按 `capabilities.domInspect`
   * 传入(仅页面问答形态装配 —— 数据槽场景「页面上已改成…」误伤路径从结构上切断);false/缺省 = 门禁层不进判定。
   */
  pageAssertionGate?: boolean
  /** 有效页面读集扩展(action-host-semantics S1-C):宿主标记 readsHostState 的 action 名 —— 进页面断言门禁
   *  的「页面依据」计数(与 S2 占位失效共用 effectivePageReadTools);缺省 = 仅默认五工具 */
  pageReadTools?: Set<string>
  /** 延迟生效写 action 名集(action-host-semantics S1-D):零工具门禁事实清单对其调用注记「待用户确认后才生效」;
   *  等效写计数不含此类(调用成功 ≠ 已写入);缺省 = 清单与现行为逐字节一致 */
  deferredWriteTools?: Set<string>
  /** LLM 运行时切换回调(setLlm 后触发,供 createChatSdk 重解析模型能力 contextWindow/maxOutputTokens) */
  onLlmChange?: (newLlm: BaseChatModel) => void
  /**
   * 显式声明主模型是否多模态识图(image-input-vision;声明 > model 名查表 > 缺省 false)。
   * true 时 user 消息 images 在 toLC 组装 content parts 直发;vision 能力随 setModelCaps 回灌(setLlm 链)。
   */
  vision?: boolean
  /** content parts 协议形态(默认 'openai' 即 LangChain 标准多模态格式,ChatAnthropic 亦兼容转换;'anthropic' 原生 image block) */
  imageContentFormat?: 'openai' | 'anthropic'
  /**
   * 写驱动过期读失效(stale-read-invalidation,默认 true):单次 invoke 窗口内,本批成功写(writeCapable
   * 四重门槛判定)之后,此前被击中路径(等值/祖先/后代;remove/move/del 追加父数组)的旧 read/query/search
   * 结果替换为失效占位(防模型凭旧快照答状态/继续用错位索引)。false = 主/子一致关闭零变化。
   */
  staleReadInvalidation?: boolean
  debug?: boolean
}

// 默认工具轮预算(3.43 再调:10→15(3.28)后 editor 实测 12 组件整页搭建仍触顶 —— 9 轮查文档 + 12 组件写入 + 3 次委派
//   天然 >15 轮,计划规模与预算错配致任务中途断;30 覆盖典型复杂任务且 maxIterations = max(*3, 30)=90 总闸仍防自纠死循环。
//   配合轮次预算感知提示(轮次预算告急注入 system),模型撞墙前自适应而非触顶被打断)
const DEFAULT_MAX_TOOL_ROUNDS = 30
/** debugLogs 条目上限:超限丢最旧,防异常多轮/子 agent 大量转发日志撑爆内存(纯内存,每轮重置,此为单轮兜底) */
const MAX_DEBUG_LOGS = 300
/** 单条日志内 message content 截断阈值:llm_request 每轮记录完整 messages(O(N²) 增长),截断既保可读又控内存 */
const MAX_LOG_CONTENT_CHARS = 6000

// ===== debugLogs 单条体积守卫(B7,2026-09-09 六路审计 stability)=====
// 条数有界(300 FIFO)但单条字节无界:大 read 结果 / 整页 HTML write args / 长 tool 回灌单条可数 MB,
// 300 × MB 级 = 内存 / DebugDrawer 渲染 / exportDiagnostics 导出全失控。chokepoint 收敛在 log()/pushLog()
// 两个唯一写入点(浅两层:字符串级截断 + 整条序列化上限),诊断保真度变化(1200 字符内字符串原样,
// 超长保前缀 + 截断标记)随 CHANGELOG Changed 段明示。
/** 单条 debugLog 序列化后的总字符上限 */
export const MAX_DEBUG_ENTRY_CHARS = 8000
/** 单个字符串字段截断阈值(保前缀 1000 + 截断标记) */
export const MAX_DEBUG_STR_CHARS = 1200

/** 递归截断超长字符串/超长数组(保前缀 + 截断标记);环与深对象安全(seen + 深度上限),纯函数 */
export function truncateLogValue(v: unknown, depth = 0, seen = new Set<object>()): unknown {
  if (typeof v === 'string') return v.length > MAX_DEBUG_STR_CHARS ? v.slice(0, 1000) + `…(截断 ${v.length - 1000} 字符)` : v
  if (v === null || typeof v !== 'object' || depth > 6) return v
  if (seen.has(v as object)) return '[Circular]'
  seen.add(v as object)
  if (Array.isArray(v)) {
    return v.length > 50 ? [...v.slice(0, 50).map((x) => truncateLogValue(x, depth + 1, seen)), `[…共 ${v.length} 项,截断]`] : v.map((x) => truncateLogValue(x, depth + 1, seen))
  }
  const out: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = truncateLogValue(val, depth + 1, seen)
  return out
}

/** debugLog data 单条守卫:字符串级截断后仍超整条上限(海量小字段)→ 整体截断为前缀字符串;不可序列化 → String 兜底 */
export function sanitizeDebugData(data: unknown): unknown {
  if (data === null || data === undefined) return data
  if (typeof data === 'string') {
    return data.length > MAX_DEBUG_ENTRY_CHARS ? data.slice(0, MAX_DEBUG_ENTRY_CHARS) + `…(截断 ${data.length - MAX_DEBUG_ENTRY_CHARS} 字符)` : data
  }
  try {
    const truncated = truncateLogValue(data)
    const s = JSON.stringify(truncated)
    if (s.length <= MAX_DEBUG_ENTRY_CHARS) return truncated
    return { __truncated: s.slice(0, MAX_DEBUG_ENTRY_CHARS) + `…(单条日志超 ${MAX_DEBUG_ENTRY_CHARS} 字符整体截断,原 ${s.length})` }
  } catch {
    return { __unserializable: String(data).slice(0, MAX_DEBUG_ENTRY_CHARS) }
  }
}

/**
 * 逐轮上下文保底压缩(纯函数,可单测):循环内每轮 tool 结果累积,单条已由 offload 限制,多条累积仍可能超。
 * 当总字符超过放行上限(maxChars)时,从最早的 ToolMessage 起截断为占位摘要,
 * 保留 tool_call_id(结构完整,模型仍能对应),不动对话/system/ai 消息。大模型阈值高几乎不触发。
 */
export function trimContextIfNeededImpl(messages: BaseMessage[], maxTokens: number): BaseMessage[] {
  // H1(harden-context-resilience):token 口径(原字符数,中文 1 字符≈1.5token 致 CJK+小窗口 trim 完仍超窗口)
  const msgTokens = (m: BaseMessage) =>
    estimateContentTokens((m as any).content) // 图片段按视觉成本(1.3),不再把 base64 当文本
  const total = messages.reduce((s, m) => s + msgTokens(m), 0)
  if (total <= maxTokens) return messages
  let trimmed = 0
  const need = total - maxTokens
  // 保留首段字符数按 token 预算自适应:大预算→400,小预算→100;clamp [100,400](预览长度,非计量)
  const keep = Math.max(100, Math.min(400, Math.round(maxTokens / 500)))
  const result = messages.map((m) => {
    if (trimmed >= need) return m
    if (!(m instanceof ToolMessage)) return m
    const c = typeof m.content === 'string' ? m.content : JSON.stringify((m as any).content)
    if (c.length <= 400) return m // 太短不值得压
    const summary = `…[已自动压缩 ${c.length} 字符,保留首 ${keep}]\n` + c.slice(0, keep)
    trimmed += estimateTokens(c) - estimateTokens(summary) // token 口径计量裁剪量
    return new ToolMessage({ tool_call_id: (m as any).tool_call_id, content: summary, ...((m as any).additional_kwargs?.__pgOutcome ? { additional_kwargs: { __pgOutcome: (m as any).additional_kwargs.__pgOutcome } } : {}) })
  })
  // H1 over-window 复查:裁完仍超(system/history/不可裁部分超预算)→ observable warn(Phase 5 系统段截断 / P3 反应性重试兜底)
  const afterTotal = result.reduce((s, m) => s + msgTokens(m), 0)
  if (afterTotal > maxTokens) {
    console.warn(`[page-agent-sdk] trim 后仍超窗口:${afterTotal} > ${maxTokens} tokens(系统段/历史超预算,见 Phase 5/P3)`)
  }
  return result
}

/**
 * 推导循环总迭代硬上限(防自纠死循环的总闸):max(maxToolRounds*3, 30)。
 * 工具轮每轮可能伴自纠(format 2 + verify maxAttempts),*3 留余量;下限 30 防小 maxToolRounds 时自纠空间不足。
 * 正常自纠有界(formatRetries<=2、verifyAttempts<maxVerifyAttempts)不会触顶,触顶即模型异常(反复格式错/verify 反复拒)强制退出。
 * 纯函数,可白盒单测。harden-react-loop-budget
 */
export function computeMaxIterations(maxToolRounds: number, userMax?: number): number {
  return userMax ?? Math.max(maxToolRounds * 3, 30)
}

/**
 * 轮次预算感知提示(round-budget-awareness):已用轮次占 maxToolRounds 比例高时返回注入 system 的提示段,
 * 让模型在撞墙**前**自适应(砍非必要查询/直奔核心写入/如实标记未完成项),而非触顶被 react_call_limit 强制打断。
 * 3.43 editor 实测驱动:12 组件整页计划(min ~25 轮)撞 15 轮上限,任务断在「查文档查到一半」。
 * 两档:剩余 ≤2 轮告急(优先级高,先判);已用 ≥70% 提醒。零开销纯函数,可白盒单测。
 */
export function roundBudgetHintText(usedRounds: number, maxToolRounds: number, hasSubagent?: boolean): string {
  if (maxToolRounds <= 0 || usedRounds < 0) return ''
  const remaining = maxToolRounds - usedRounds
  if (remaining <= 0) return '' // 已触顶(收口路径),不打扰
  if (remaining <= 2) {
    return `⚠️ 轮次预算告急:本轮任务已用 ${usedRounds}/${maxToolRounds} 轮工具调用,仅剩 ${remaining} 轮。立即停止扩展性操作(查询/重读/优化),完成手头最关键的一步写入或委派,然后用纯文本给出诚实结论:哪些已完成、哪些未做(用 update_todo 如实标记),用户可回复「继续」续跑。`
  }
  if (usedRounds >= Math.ceil(maxToolRounds * 0.7)) {
    // section-orchestrator 0a:委派教学按能力感知(hasSubagent=false 不点名不存在的工具,泛化措辞)
    const delegate = hasSubagent
      ? '剩余任务多且重时,可并行分段委派(多个 spawn_agent 各带 writablePaths=段前缀,task 写明改动目标与验收),子 agent 过程隔离不占你的轮次与上下文;'
      : '剩余任务多且重时优先做最关键的部分;'
    return `⚠️ 轮次预算提醒:本轮任务已用 ${usedRounds}/${maxToolRounds} 轮工具调用,剩余 ${remaining} 轮。${delegate}砍掉非必要的查询与重复读;若预估剩余步骤超出预算,先做最重要的部分并如实标记未完成项,不要等被打断。`
  }
  return ''
}

/** C2 写失败计数认定的写工具集(dataOps 高层 + 底层写路径;draft_commit 视为根路径写) */
const WRITE_TOOL_NAMES = new Set(['write', 'draft_commit'])

/**
 * 从写工具 args 提取目标 path(计数聚合键;提取不出 → 根 '')。纯函数。
 * 覆盖:jsonPath 直传(eval_script 子树)/ patch.jsonPath(write 增量)/ patches[0].jsonPath(write 批量)/ 其余(整体 set)= 根
 */
export function extractWriteTargetPath(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const a = args as Record<string, unknown>
  if (typeof a.jsonPath === 'string') return a.jsonPath
  const patch = a.patch as Record<string, unknown> | undefined
  if (patch && typeof patch.jsonPath === 'string') return patch.jsonPath
  const patches = a.patches
  if (Array.isArray(patches) && patches.length && patches[0] && typeof (patches[0] as any).jsonPath === 'string') {
    return (patches[0] as any).jsonPath
  }
  return ''
}

/** 跨压缩锚定段:系统段超预算时永不 drop(目标/工作记忆/长期指令 memory 丢了 agent 跑偏;裁决结局段 proposalNotice/
 *  actionNotice 同族保活 —— 「以此为准」的裁决覆盖被裁掉即失效,两者不得区别对待〔4.28 修 actionNotice 缺席的不对称〕;
 *  memory 于 memory-architecture-fixes D5 并入)。
 *  模块级导出供测试断言(不经 src/core/index.ts,非公共面) */
export const PIN_SEGMENT_NAMES = new Set(['memory', 'mission', 'workingMemory', 'intentGuard', 'resumeNotice', 'pageContext', 'hostNotice', 'proposalNotice', 'actionNotice'])

export function createAgent(options: CreateAgentOptions) {
  const {
    apiKey,
    baseUrl,
    model = 'deepseek-v4-flash',
    temperature = 0.7,
    maxTokens, // 不设默认:缺省由模型能力(maxOutputTokens)推导,避免设错被截断
    extraBody,
    extraConfig,
    systemPrompt,
    tools: extraTools = [],
    middleware: middlewares = [],
    maxToolRounds: initMaxToolRounds,
    maxIterations: userMaxIterations,
    maxRetries = 2,
    retryDelayMs = 500,
    stallMs = DEFAULT_STREAM_STALL_MS,
    streamMaxMs = DEFAULT_STREAM_MAX_DURATION_MS,
    toolTimeoutMs, // per-tool 看门狗(默认在 coreExecTool 内取 DEFAULT_TOOL_TIMEOUT_MS;显式 0 = 关)
    maxParallelTools = 1,
    maxVerifyAttempts = 0,
    roundTokenBudget = 0, // C4 单 invoke token 预算(opt-in;0=关)
    onLog,
    onLlmChange,
    imageContentFormat = 'openai' as 'openai' | 'anthropic',
    staleReadInvalidation = true,
    debug = false,
  } = options

  // 装配期配置校验(audit-five-dimensions CO-P1 / CA-P1)
  let maxToolRounds = initMaxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS
  if (!Number.isFinite(maxToolRounds) || maxToolRounds < 1) {
    console.warn(`[page-agent-sdk] maxToolRounds=${maxToolRounds} 非法(须 ≥1 正整数),已 clamp 到 1(0/负数致主循环 while 不进 → agent 不调 LLM 静默返回兜底文案)`)
    maxToolRounds = 1
  }
  // (原 maxParallelTools>1 并发写不互锁 warn 已撤 —— write-conflict-final-hash C 形态:dataOps 闭包级
  //  mutex 接管,armed(conflictWatchFields 声明)自动串行化写工具;未武装时 createDataOps 装配期给精化提示)

  // 模型能力:声明优先 > model 名查表 > 缺省。
  // maxTokens 缺省 = maxOutputTokens(DeepSeek 8192 等,避免固定 16384 被截断);
  // offload 外存阈值按上下文窗口自适应(1M→20000,32K→2000)
  let caps = resolveModelCaps({
    model,
    contextWindow: options.contextWindow,
    maxOutputTokens: options.maxOutputTokens,
    vision: options.vision,
  })
  const resolvedMaxTokens = maxTokens ?? caps.maxOutputTokens
  let offloadThreshold = offloadThresholdChars(caps.contextWindow)
  // vfs 不可用时的放行上限:大模型(1M)→ 200000 几乎不截断,小模型按上下文 20% 推导
  let offloadPassThrough = offloadPassThroughChars(caps.contextWindow)

  /**
   * 运行时更新模型能力(setLlm 后由 createChatSdk onLlmChange 集中回灌)。
   * 重算 offload 阈值(随新 contextWindow 自适应);maxTokens 缺省随新 maxOutputTokens(见 setLlm 链)。
   */
  function setModelCaps(newCaps: ModelCaps): void {
    caps = newCaps
    offloadThreshold = offloadThresholdChars(caps.contextWindow)
    offloadPassThrough = offloadPassThroughChars(caps.contextWindow)
  }

  // shallowRef:浅响应式,不深度代理 push 进来的 data 对象,避免与 currentMessages 共享引用污染日志快照
  const debugLogs = shallowRef<DebugLog[]>([])
  // stale-read-invalidation 会话累计(跨 invoke;inspect().staleReadsInvalidated 反射,类比 debugLogs 闭包真相源)
  let staleReadsInvalidated = 0
  /**
   * A9 观测面(host-integration-contract):收口门禁会话累计(stage → { retries 回灌次数, exhausted 耗尽放行次数 })。
   * 修前四层门禁的回灌/EXHAUSTED 只能从 debugLogs/onEvent 事后拼;`page_assertion_gate` 键仅在装配时存在
   * (S3 17b「装了/没装」反射:键在 = domInspect 开启装配,键缺 = 未装配)。
   */
  const zeroGate = () => ({ retries: 0, exhausted: 0 })
  const gateStats: Record<string, { retries: number; exhausted: number }> = {
    transitional_retry: zeroGate(),
    // 格式自纠(模型输出格式不对 → 回灌重发):DSML/伪标签文本与非法 JSON 工具参数共用此计数
    // (fix-common-path-failures 1.1:inspect().gates.format_retry 可见)
    format_retry: zeroGate(),
    completion_gate: zeroGate(),
    evidence_audit_gate: zeroGate(),
    zero_tool_gate: zeroGate(),
    status_query_gate: zeroGate(),
    ...(options.pageAssertionGate === true ? { page_assertion_gate: zeroGate() } : {}),
  }
  /** EXHAUSTED observable code → 所属门禁 stage(计数归并) */
  const EXHAUSTED_CODE_TO_GATE: Record<string, string> = {
    ZERO_TOOL_GATE_EXHAUSTED: 'zero_tool_gate',
    AUDIT_GATE_EXHAUSTED: 'evidence_audit_gate',
    COMPLETION_GATE_EXHAUSTED: 'completion_gate',
    PAGE_ASSERTION_GATE_EXHAUSTED: 'page_assertion_gate',
  }
  /** A9 观测面:最近一次拼装的 system 段构成(段名/字节/超预算 drop 标记;修前 drop 仅 console.warn 零可观察) */
  let lastSystemSegments: Array<{ name: string; tokens: number; dropped: boolean }> = []
  // 模型调用重试/终败会话累计(跨 invoke;inspect().llmRetries/llmCallFailures 反射)。retry-visibility(2026-09-09):
  // 网关断流事故实测「msgs 恒定 + debugLogs 静默」的黑洞假象排障 1h —— 重试/失败可见性是「环境故障 vs SDK 回归」的第一判据
  let llmRetries = 0
  let llmCallFailures = 0
  // evidence-audit-gate A2 会话级累计写路径集(每成功写并入 effectiveWritePaths 全量展开;整体写 = ROOT = 全覆盖)。
  // 跨 invoke 持续累积 —— 「上一轮写入、本轮标 completed」是正常节奏,只对本轮核对必误伤(评审 A-5)。
  // 陈旧性说明:集合只增不清(resetSession 后残留旧路径只会造成「漏报」方向的退化,宁漏勿误,可接受)
  const auditWritePaths = new Set<string>()
  function log(type: DebugLog['type'], data: any) {
    // 始终记录到 debugLogs(供日志抽屉查看请求上下文历史);debug 时额外输出到 console
    const entry: DebugLog = { timestamp: Date.now(), type, data: sanitizeDebugData(data) }
    debugLogs.value.push(entry)
    // 条目上限兜底:超限丢最旧(单轮内异常多 tool/子 agent 转发时防失控)
    if (debugLogs.value.length > MAX_DEBUG_LOGS) debugLogs.value.splice(0, debugLogs.value.length - MAX_DEBUG_LOGS)
    triggerRef(debugLogs)
    onLog?.(entry) // 日志下沉(子 agent 经 ctx.logSink → onLog 转发到主)
    if (debug) console.log(`%c[Agent] ${type}`, 'color:#667eea;font-weight:bold', data)
  }
  /** push 一条外部 debugLog 到主日志(供子 agent 经 ctx.logSink 转发) */
  const pushLog = (entry: DebugLog) => {
    // S10 根因修(2026-09-10):透传 spread 曾把缺 timestamp 的上游字面量(approval/humanConfirm logSink)
    // 原样入库 → 真 LLM 套件 idle 判定 quietMs=NaN 永不成立(S10 960s 假败)。chokepoint 归一兜底:
    // 缺/坏 timestamp 补当前时间(键存在但 undefined 也覆盖),data 仍走 B7 单条体积守卫
    debugLogs.value.push({ ...entry, timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : Date.now(), data: sanitizeDebugData(entry.data) })
    if (debugLogs.value.length > MAX_DEBUG_LOGS) debugLogs.value.splice(0, debugLogs.value.length - MAX_DEBUG_LOGS)
    triggerRef(debugLogs)
  }

  // 合并工具:中间件贡献的工具 + 用户工具
  // let + rebindTools:支持运行时 setTools 动态增删用户工具(类比 setData/setSkills)
  let allTools: StructuredToolInterface[] = [
    ...middlewares.flatMap((m) => m.tools || []),
    ...extraTools,
  ]
  // model-text-i18n(D3):装配期 locale(经 CreateAgentOptions 内部扩展字段传入;公共类型不失真)
  // 工具 description 在 en-US 下按目录覆盖(主栈/子栈都经 createAgent,天然一致);zh 不触碰(零漂移)
  const modelLocale = resolveModelLocale((options as { locale?: string }).locale)
  localizeToolDescriptions(allTools, modelLocale)

  // provider 抽离:优先用预构造实例(任意 provider);否则按 apiKey/model 配置构造 ChatOpenAI(向后兼容)
  // let:支持运行时 setLlm 切换模型(配额耗尽切便宜模型 / 复杂任务切强模型 / 切 provider)
  // Anthropic 实例路径的消息整形统一在入口做(fix-common-path-failures 评审 P2-1):主模型、预声明子 agent
  // (subagents[i].llm / createHtmlSubagent({ llm }))、spawn 出去的子 agent 都经 createAgent —— 一处覆盖全部路径
  // (幂等:补丁带 __pgAnthropicShaped 标记,已在 sdk 层打过的实例为 no-op)
  let llm = (options.llm ? ensureAnthropicShaping(options.llm) : undefined) ?? new ChatOpenAI({
    apiKey,
    model,
    temperature,
    maxTokens: resolvedMaxTokens,
    // retry-visibility:内层重试关闭,SDK withRetry(coreModelCall)独占重试且每次留痕(debugLogs model_retry)
    maxRetries: 0,
    configuration: { ...(baseUrl ? { baseURL: normalizeBaseUrl(baseUrl) } : {}), fetch: stripStainlessFetch, ...extraConfig },
    ...(extraBody ? { modelKwargs: extraBody } : {}),
  })
  let llmWithTools = allTools.length > 0 ? (llm.bindTools?.(allTools) ?? llm) : llm

  /**
   * 日志用的实际模型名:优先取当前 llm 实例的 .model/.modelName(setLlm 切换后仍是真值)。
   * createChatSdk 路径只传 llm 实例不传 model 选项,旧逻辑直接用选项值 → 恒落 'deepseek-v4-flash'
   * 兜底串,diagnostics 的 llm_request/context 日志两度误导排障(实际线上模型是 deepseek-v4-flash)。
   * 取值口径与 llmResolver.resolveModelCaps 同源(llm?.model ?? llm?.modelName)。
   */
  const liveModel = (): string => {
    const inst = llm as unknown as { model?: unknown; modelName?: unknown }
    const fromInst = typeof inst.model === 'string' && inst.model
      ? inst.model
      : typeof inst.modelName === 'string' && inst.modelName
        ? inst.modelName
        : ''
    return fromInst || model
  }

  /** 重新绑定工具到当前 llm(setTools/setLlm 后调用;bindTools 缺失时退回裸 llm) */
  function rebindTools(): void {
    llmWithTools = allTools.length > 0 ? (llm.bindTools?.(allTools) ?? llm) : llm
  }

  let state: HarnessState = createInitialState()
  if (options.__pgIsSubagent) state.__pgIsSubagent = true  // 子 agent 循环:主栈门禁(zero-tool-gate)豁免标记

  /** 系统段 token 预算占比(harden-context-resilience Phase 5):system 段最多占窗口 25%,余 75% 留对话+工具结果+输出 */
  const SYSTEM_BUDGET_RATIO = 0.25

  /** 组装 system prompt:base + 各中间件 augmentPrompt 段。
   *  超系统段预算时按「非 pin 段从大到小 drop」收敛(丢最大段优先 = 丢最少段数;dataHint 巨型 schema 常最大先丢),
   *  保 base + pin 段(mission/workingMemory)。base 本身超预算由 stream 入口 fatal 拦截(此处截不掉 base)。
   *  ⚠️ 按轮 memoize 已考察并否决(host-integration-contract S1 实施注记):inspect().systemPrompt 是宿主侧
   *  实时视图契约(setData/applySnapshot 后须反映新 state,既有 e2e 定义),跨轮缓存与其冲突;且请求路径
   *  本就每轮单次拼装(toLC 每 invoke 一次 + replaceSystem 每轮一次),缓存命中率趋零 —— 见 change tasks #8 退回条款。 */
  function buildSystemPrompt(): string {
    const base = systemPrompt || '你是一个智能助手。'
    const segs: Array<{ name: string; text: string; tokens: number; pin: boolean }> = []
    for (const m of middlewares) {
      if (m.augmentPrompt) {
        const text = m.augmentPrompt(state)
        if (text) segs.push({ name: m.name, text, tokens: estimateTokens(text), pin: PIN_SEGMENT_NAMES.has(m.name) })
      }
    }
    const budget = Math.max(2000, Math.round(caps.contextWindow * SYSTEM_BUDGET_RATIO))
    const baseTokens = estimateTokens(base)
    let total = baseTokens + segs.reduce((s, x) => s + x.tokens, 0)
    // 超预算:非 pin 段从大到小 drop(丢最大段优先 = 丢最少段数;dataHint 巨型 schema 常最大先丢)
    const droppedNames = new Set<string>()
    if (total > budget) {
      const before = total
      const dropped: string[] = []
      for (const d of segs.filter((x) => !x.pin).sort((a, b) => b.tokens - a.tokens)) {
        if (total <= budget) break
        dropped.push(`${d.name}(${d.tokens})`)
        droppedNames.add(d.name)
        total -= d.tokens
        d.text = ''
      }
      if (dropped.length) console.warn(`[page-agent-sdk] 系统段超预算(${before} > ${budget} tokens,窗口 ${caps.contextWindow} 的 ${SYSTEM_BUDGET_RATIO * 100}%),drop 非核心段:${dropped.join(', ')}(保 base + pin 段)`)
    }
    // A9 观测面:段构成快照(含 dropped 标记)—— 集成方的 augmentSystem/pageContext 段被 drop 时零可观察的盲区
    lastSystemSegments = segs.map((s) => ({ name: s.name, tokens: s.tokens, dropped: droppedNames.has(s.name) }))
    return [base, ...segs.filter((x) => x.text).map((x) => x.text)].join('\n\n')
  }

  /** AgentMessage[] → BaseMessage[](注入 system prompt) */
  function toLC(messages: AgentMessage[]): BaseMessage[] {
    const lc: BaseMessage[] = [new SystemMessage(buildSystemPrompt())]
    for (const msg of messages) {
      if (msg.role === 'user') {
        // page-quote:引用块前缀(引用是问题指向的语境,故前缀;images description 是补充说明故后缀,互见);
        // content 保持干净(消息侧字段持久化/UI 气泡结构化渲染),拼装只发生在发给 LLM 的瞬间
        const text = msg.quote ? appendQuoteContext(msg.content, msg.quote) : msg.content
        // image-input-vision:多模态主模型(caps.vision)把 images 组装成 content parts 直发;
        // 非 vision 主模型走 describe 旁路的转述文本(有 description 拼附加段,不改原消息);
        // 无 parts 且无 description(旁路未配/失败且入口闸未拦住)兜底纯文本 —— 不误发 parts 吃 400
        const parts = caps.vision && msg.images?.length ? buildImageContentParts(text, msg.images, imageContentFormat) : null
        if (parts) lc.push(new HumanMessage({ content: parts as any })) // content parts(LangChain 多模态标准形态;Record 结构跨 provider 收敛,类型层宽松)
        else if (msg.images?.some((im) => im.description)) lc.push(new HumanMessage(appendImageDescriptions(text, msg.images)))
        else lc.push(new HumanMessage(text))
      } else if (msg.role === 'assistant') lc.push(new AIMessage(msg.content))
      else if (msg.role === 'system') lc.push(new SystemMessage(msg.content))
    }
    return lc
  }

  /** 重新渲染消息列表首部的 system 段(state 变化后)。
   *  只替换首部 system(主 prompt,每轮重渲染),保留其余 SystemMessage ——
   *  压缩摘要 / trim 累积摘要经 toLC 转成 SystemMessage 落在 index≥1;旧实现 filter 掉所有 system,
   *  会把这些摘要首轮即剥光 → 长对话跨轮摘要从未送达模型(主流程审查 P0-1)。
   *  循环内无新增 system(工具结果/模型回复均非 system),messages[0] 由 toLC 保证恒为主 prompt。
   *  extra 追加到主 prompt 尾部(轮次预算感知等每轮变化的横切提示;只进本轮请求,不污染历史)。 */
  function replaceSystem(messages: BaseMessage[], extra?: string): BaseMessage[] {
    const rest = messages[0] && typeOf(messages[0]) === 'system' ? messages.slice(1) : messages.slice()
    const base = buildSystemPrompt()
    return [new SystemMessage(extra ? `${base}\n\n${extra}` : base), ...rest]
  }

  /**
   * 核心模型调用(stream,洋葱最内层):聚合 chunk、emit text/reasoning
   * - 可恢复错误(网络/429/5xx)经 withRetry 自动重试;abort 不重试
   * - abort 时不抛,返回 { aborted:true, content: 已累积 partial }(保留已生成内容,等同 ChatGPT 停止)
   */
  async function coreModelCall(req: ModelRequest, onEvent?: StreamHandler, signal?: AbortSignal, caller?: BaseChatModel): Promise<ModelResponse> {
    // caller 默认 llmWithTools(绑工具);收口综合传裸 llm,避免模型再触发工具调用
    const streamer = caller ?? llmWithTools
    const retryOpts: RetryOptions = {
      signal,
      maxRetries,
      baseDelayMs: retryDelayMs,
      onRetry: ({ attempt, error, waitMs }) => {
        const reason = (error as any)?.message ?? String(error)
        llmRetries += 1
        log('error', { stage: 'model_retry', at: 'launch', attempt, waitMs, error: reason })
        console.warn(`[Agent] 模型调用失败,第 ${attempt}/${maxRetries} 次重试(等 ${waitMs}ms):${reason}`)
      },
    }
    // P1-d:仅 stream「启动」(连接建立)走重试;迭代中失败时已 emit 文本 delta,withRetry 重跑 run 会从头再 emit
    // → UI 文本重复两遍。故启动失败(连接)可重试,迭代失败(已吐字)不重试,直接抛。
    // P1-7(fix-hang-and-feedback):内部 AbortController —— 流停滞超时时 abort 清理底层流(外层 signal 联动传入)
    const inner = new AbortController()
    if (signal) {
      if (signal.aborted) inner.abort()
      else signal.addEventListener('abort', () => inner.abort(), { once: true })
    }
    const callStart = Date.now()  // 单次模型调用起点:总时长上限从这里计(含启动阶段)
    let stream: AsyncIterable<AIMessageChunk> | undefined
    try {
      // P1-7b(真 LLM 实测补漏):stream「启动」Promise 本身也要有闸 —— streamer.stream() 挂在等响应头
      // (modelverse 假死:fetch 默认无超时)时永不 resolve/reject,stall 看门狗(包的是已返回的迭代器)根本没开始
      // → 子 agent/主 agent 永挂(use_html 委派实测挂 17 分钟)。与 stall 同阈值同语义(超时 → StreamStalledError,
      // status=408 不当网络错空烧重试;abort 清理)
      // E3(code-review):stallMs=0 语义应为真·关闭,而非被 falsy 判定回退到 DEFAULT_STREAM_STALL_MS(90s)
      let launchTimer: ReturnType<typeof setTimeout> | undefined
      try {
        stream = await withRetry(() => {
          clearTimeout(launchTimer)  // 重试间隙清旧计时器
          const promise = streamer.stream(req.messages, { signal: inner.signal })
          // 启动闸 = 间隔阈值 / 总时长上限里生效且先到的那一个;两者都关(<=0)才是真·关闭
          // (E3:stallMs=0 不再回退默认阈值)。stall-launch-max(4.29.2):streamer.stream() 的 Promise 要等
          // 首个 chunk 产出才 resolve,总时长看门狗包在其后的迭代阶段 —— 修前只在 stallMs > 0 时套 race,
          // 关掉间隔看门狗只留总时长上限时首 chunk 之前就挂死的流永挂;间隔阈值大于总时长上限时,
          // 启动阶段的挂死也等满间隔阈值、报成「停滞」
          const stallOn = stallMs > 0
          const maxOn = streamMaxMs > 0
          if (stallOn || maxOn) {
            const byMax = maxOn && (!stallOn || streamMaxMs <= stallMs)
            const launchMs = byMax ? streamMaxMs : stallMs
            return Promise.race([
              promise,
              new Promise<never>((_, rej) => {
                launchTimer = setTimeout(() => rej(byMax ? new StreamMaxDurationError(streamMaxMs) : new StreamStalledError(stallMs)), launchMs)
              }),
            ])
          }
          return promise
        }, retryOpts)
      } finally { clearTimeout(launchTimer) }
    } catch (err) {
      // 启动阶段 abort:带空 partial(等同未开始);其他错误透传(withRetry 已对可重试类重试过)
      if (isAbort(err, signal)) return { message: new AIMessage(''), toolCalls: [], content: '', aborted: true }
      // 启动闸按总时长上限切断:abort 底层流请求 + 按类型留痕(与迭代段同口径),不落下面的通用
      // 「模型调用失败」分支 —— 归因必须是总时长超限
      if (err instanceof StreamMaxDurationError) {
        inner.abort()
        llmCallFailures += 1
        log('error', { stage: 'stream_max_duration', at: 'launch', waitedMs: err.waitedMs, stallMs, streamMaxMs })
        throw err
      }
      // P2(harden-context-resilience):启动阶段超限(BaseChatModel.stream/_streamIterator 同步抛,未 emit)→ 激进 trim 重试一次
      if (isContextLengthError(err) && !(req as any)._ctxRetry) {
        ;(req as any)._ctxRetry = true // 单次防死循环
        const tokOf = (m: BaseMessage) => estimateContentTokens((m as any).content)
        const beforeTokens = req.messages.reduce((s, m) => s + tokOf(m), 0)
        const trimmed = trimContextIfNeeded(req.messages, Math.round(caps.contextWindow * 0.3))
        const afterTokens = trimmed.reduce((s, m) => s + tokOf(m), 0)
        log('error', { stage: 'context_overflow_retry', at: 'launch', beforeTokens, afterTokens, window: caps.contextWindow })
        console.warn(`[page-agent-sdk] 上下文超限(启动)→ 激进 trim 重试:${beforeTokens} → ${afterTokens} tokens`)
        return coreModelCall({ ...req, messages: trimmed }, onEvent, signal, caller)
      }
      // model-offline-guidance:网关/厂商下线模型面 → 打码 + message 附引导留痕(severity/重试语义不变,4xx 本就不重试)
      if (decorateModelUnavailable(err)) {
        llmCallFailures += 1 // 终败计数(审查补:离线模型是终态失败)
        log('error', { stage: 'model_unavailable', at: 'launch', status: (err as { status?: number })?.status })
      }
      else {
        // retry-visibility:启动阶段最终失败(重试耗尽/不可重试类)进 debugLogs + 计数 —— 修前此处直接 throw 零留痕,
        // 网关断流形态排障只能靠手动 probe(黑洞假象:msgs 恒定 + 日志静默)
        llmCallFailures += 1
        log('error', { stage: 'model_call_failed', at: 'launch', retries: maxRetries, error: (err as any)?.message ?? String(err) })
      }
      throw err
    }
    // catch 已 return/throw,此处 stream 必已赋值;narrow 防 TS 报 possibly undefined
    if (!stream) return { message: new AIMessage(''), toolCalls: [], content: '', aborted: true }
    let aggregated: AIMessageChunk | null = null
    let content = ''
    try {
      // P1-7:停滞看门狗 —— chunk 间隔(含等首个)超 stallMs 抛 StreamStalledError(stallMs<=0 透传关闭)
      // + 总时长上限 streamMaxMs:空转帧黑洞实测 chunk 不断但无实质内容,间隔计时被无限重置 → 绝对截止兜底
      for await (const chunk of withStallTimeout(stream, stallMs, streamMaxMs, callStart)) {
        aggregated = aggregated ? aggregated.concat(chunk) : chunk
        const textDelta = extractTextDelta(chunk)
        if (textDelta && onEvent) {
          content += textDelta
          onEvent({ type: 'text', delta: textDelta })
        }
        // reasoning 兼容:DeepSeek/OpenAI additional_kwargs.reasoning_content + Anthropic thinking parts(extractReasoningDelta 统一)
        const rDelta = extractReasoningDelta(chunk)
        if (rDelta && onEvent) onEvent({ type: 'reasoning', delta: rDelta })
      }
    } catch (err) {
      // P1-7:流停滞/总时长超限 → abort 清理底层流 + 上抛(status=408 不被当网络错重试;UI 显错误,send 路径 throw)
      if (err instanceof StreamStalledError) {
        inner.abort()
        llmCallFailures += 1 // 终败计数(审查补:迭代段停滞是终态,与启动段同错误同计数 —— 口径一致性)
        log('error', { stage: err instanceof StreamMaxDurationError ? 'stream_max_duration' : 'stream_stalled', waitedMs: err.waitedMs, stallMs, streamMaxMs })
        throw err
      }
      // abort:不抛,带出已累积 partial;迭代中其他失败不重试(已 emit,重发会重复)→ 直接抛
      if (isAbort(err, signal)) {
        const message = (aggregated as unknown as BaseMessage) ?? new AIMessage(content)
        return { message, toolCalls: [], content, aborted: true }
      }
      // P2(harden-context-resilience):上下文超限 + 未 emit(首个 chunk 抛,provider 校验输入后即报)→ 激进 trim 重试一次
      // 红队核实:ContextOverflowError 落在此迭代 catch(非 withRetry 启动处);首个 chunk 时 aggregated===null && content==='' 未 emit,重试安全(不重复 emit)
      if (isContextLengthError(err) && aggregated === null && content === '' && !(req as any)._ctxRetry) {
        ;(req as any)._ctxRetry = true // 单次防死循环
        const tokOf = (m: BaseMessage) => estimateContentTokens((m as any).content)
        const beforeTokens = req.messages.reduce((s, m) => s + tokOf(m), 0)
        const trimmed = trimContextIfNeeded(req.messages, Math.round(caps.contextWindow * 0.3)) // 更激进(0.3 vs 默认 0.6)
        const afterTokens = trimmed.reduce((s, m) => s + tokOf(m), 0)
        log('error', { stage: 'context_overflow_retry', beforeTokens, afterTokens, window: caps.contextWindow })
        console.warn(`[page-agent-sdk] 上下文超限 → 激进 trim 重试:${beforeTokens} → ${afterTokens} tokens(窗口 ${caps.contextWindow})`)
        return coreModelCall({ ...req, messages: trimmed }, onEvent, signal, caller)
      }
      // body 阶段瞬时错 + 零 emit(首 chunk 前抛,如网关 SSE error 事件先于任何数据帧):等同启动失败,
      // 重发安全 —— P1-d 忌讳的是已 emit 后重发(文本双份),零 emit 无此问题(与 _ctxRetry/_emptyRetry
      // 同款递归重试)。inner maxRetries:0 后这是 body 阶段唯一的重试通道(retry-visibility:每次尝试都进
      // debugLogs/inspect)。退避与启动段同式(base * 2^n,signal 可打断);预算与启动段各自独立 ——
      // 同段失败合计 maxRetries+1 次尝试,交替段失败最坏 (maxRetries+1)² 次但全程可见可计数
      const iterAttempt = ((req as any)._iterRetries ?? 0) + 1
      if (aggregated === null && content === '' && iterAttempt <= maxRetries && isRetryable(err, signal)) {
        ;(req as any)._iterRetries = iterAttempt
        llmRetries += 1
        const waitMs = retryDelayMs * Math.pow(2, iterAttempt - 1)
        log('error', { stage: 'model_retry', at: 'iterate', attempt: iterAttempt, of: maxRetries, waitMs, error: (err as any)?.message ?? String(err) })
        if (waitMs > 0) {
          try {
            await new Promise<void>((resolve, reject) => {
              const onAbort = () => { clearTimeout(timer); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })) }
              const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, waitMs)
              if (signal?.aborted) { clearTimeout(timer); onAbort(); return }
              signal?.addEventListener('abort', onAbort, { once: true })
            })
          } catch {
            // 退避等待中用户 abort:与启动段 abort 同语义收口(零 emit ⇒ 空 partial 等同未开始)
            return { message: new AIMessage(''), toolCalls: [], content: '', aborted: true }
          }
        }
        return coreModelCall(req, onEvent, signal, caller)
      }
      // model-offline-guidance:迭代中撞离线模型(已 emit,不重试)→ 同款打码 + 引导
      if (decorateModelUnavailable(err)) {
        llmCallFailures += 1 // 终败计数(审查补:离线模型是终态失败)
        log('error', { stage: 'model_unavailable', at: 'iterate', status: (err as { status?: number })?.status })
      }
      else {
        // retry-visibility:迭代阶段最终失败进 debugLogs + 计数(修前直接 throw 零留痕;emitted 标记供
        // 排障区分「已出字后断流」vs「零 chunk 即断」—— 前者重发有双份风险故不重试)
        llmCallFailures += 1
        log('error', { stage: 'model_call_failed', at: 'iterate', emitted: aggregated !== null || content !== '', error: (err as any)?.message ?? String(err) })
      }
      throw err
    }
    // 流正常结束但零有效 chunk(网关回 200 + 错误 JSON 体非 SSE:LLM 代理黑洞实测形态,6003 error_code
    // 无 data: 前缀,SSE 解析零 chunk 即 end)→ aggregated 为 null。
    // 3.42 曾构造空 AI 消息降级(防循环层读 tool_calls 崩 TypeError),但 editor 诊断(2026-08-22)实证:
    // 用户只见沉默空回复气泡,无任何提示。现升级:① 自动重试 1 次(零 chunk = 未 emit 任何 delta,
    // 重发安全不重复;_emptyRetry 单次防死循环,同 _ctxRetry 模式);② 重试仍空 → 抛 EmptyLLMResponseError
    // 走 StreamStalledError 同款通道(send reject + error 事件 → UI 显错;子 agent 变 error result,
    // 主 agent 可自愈),不再静默空泡。
    if (aggregated === null) {
      if (!(req as any)._emptyRetry) {
        ;(req as any)._emptyRetry = true
        log('error', { stage: 'empty_llm_response_retry', hint: '流正常结束但零 chunk(网关 200+错误体形态),自动重试 1 次' })
        return coreModelCall(req, onEvent, signal, caller)
      }
      log('error', { stage: 'empty_llm_response', retried: true, hint: '重试后仍零 chunk,抛 EmptyLLMResponseError 显式报错' })
      llmCallFailures += 1 // 终败计数(审查补:网关 200+错误体形态是 LLM 代理黑洞的典型终态)
      throw new EmptyLLMResponseError()
    }
    const message = aggregated as unknown as BaseMessage
    const toolCalls = ((message as any).tool_calls || []) as ModelResponse['toolCalls']
    return { message, toolCalls, content }
  }

  /** 核心工具执行(洋葱最内层):find + invoke */
  async function coreExecTool(ctx: ToolCallContext): Promise<ToolExecResult> {
    const target = allTools.find((t) => t.name === ctx.name)
    if (!target) {
      // C2 错误即向导(2026-08-23 补漏):幻觉工具名/子 agent 白名单外工具 → 附当前可用工具清单,
      // 模型一眼改用正确工具(省「猜名再试」轮;子栈委派 task 提到组件时 flash 常幻觉 list_components)
      const names = allTools.map((t) => t.name).filter((n) => !n.startsWith('__'))
      return { content: `工具 "${ctx.name}" 不存在(当前上下文可用工具:${names.join(', ')})`, status: 'error', outcome: { ok: false, code: 'TOOL_NOT_FOUND' } }
    }
    try {
      // per-call config 通道(CA 并发修复):中间件经 ctx.callConfig 注入的键值透传到工具 fn 第二参
      // (config.configurable.__pgXxx);zod 校验会重建 args 对象,这是唯一的 per-call 干净通道。
      // 主栈 scope 锚定(rv-core F1):默认注入 __pgDataScope=''(MAIN),主 agent 数据工具不再落
      // ambient activeScope 闭包兜底 —— 并行委派下子 agent wrapWithScope 的 enter/exit 窗口会改写
      // ambient,并发主栈工具读到子 scope(子基线 undefined → autoLock 静默放行 / 主 read 误判子
      // scope 全文灌上下文)。子栈 wrapWithScope 在 invoke 时用子 scope 覆盖此键(dataOps scopeOf
      // per-call token 优先),不受默认值影响
      const callConfig = { __pgDataScope: '', ...(ctx.callConfig ?? {}) }
      // per-tool 看门狗(flow-robustness P0#1):只兜集成方注入工具(带 __pgWatchdog 标记,定义见
      // toolWatchdog.ts)—— 永不 settle 时 race 超时返回 recoverable 错误,runPool/stream 不再被拖死
      // (loading 永转 + stop 无效的唯一无闸缺口)。超时 ≠ abort:不杀流,回灌让 LLM 自纠/收口
      const wdMs = isWatchdogTool(target, toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS) ? (toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS) : 0
      let result: unknown
      if (wdMs > 0) {
        try {
          result = await withToolWatchdog(Promise.resolve().then(() => (target.invoke as any)(ctx.args, { configurable: callConfig })), wdMs)
        } catch (terr) {
          if (terr instanceof ToolTimeoutError) {
            log('error', { stage: 'tool_timeout', name: ctx.name, timeoutMs: wdMs, hint: '集成方工具超时,看门狗兜底(底层调用无法取消,可能仍在后台执行)' })
            return {
              content: `工具执行超时：${ctx.name} 超过 ${wdMs}ms 未返回,已放弃等待。该工具可能卡住(底层调用无法取消,或仍在后台执行),请勿原样重试;请改用其他方式完成,或向用户如实说明该工具当前不可用。`,
              status: 'error',
              outcome: { ok: false, code: 'TOOL_TIMEOUT' },
            }
          }
          throw terr
        }
      } else {
        result = await (target.invoke as any)(ctx.args, { configurable: callConfig })
      }
      // 显式上报形态(structure-tool-outcomes / design D2):工具返回 { __pgToolOutcome, content } → 取出正文与 outcome
      let reported: ToolOutcome | undefined
      if (result && typeof result === 'object' && !Array.isArray(result) && TOOL_OUTCOME_KEY in (result as object)) {
        reported = (result as Record<string, unknown>)[TOOL_OUTCOME_KEY] as ToolOutcome
        // 上报形态是挂了键的 String 对象 → 正文用 String(result);兼容普通对象 { content }
        result = (result as { content?: unknown }).content !== undefined ? (result as { content?: unknown }).content : String(result)
      }
      let content = typeof result === 'string' ? result : JSON.stringify(result)
      // 大结果外存:经 ctx.state.files(vfs 中间件注入的共享引用),超阈值转存 vfs 只留预览+引用
      // files 非空决定「能存」,vfs_read 工具在场决定「能读」(外存引用文案引导模型 vfs_read 回读,
      // 工具不在场该引用成死路),两者都在才外存;否则退回 passThrough/截断路径(信息可达性不受损)
      const mainVfsReadAvailable = allTools.some((t) => t.name === 'vfs_read')
      content = offloadLargeResult(content, {
        files: ctx.state.files,
        vfsAvailable: !!ctx.state.files && mainVfsReadAvailable,
        toolName: ctx.name,
        threshold: offloadThreshold,
        passThroughChars: offloadPassThrough,
      }).content
      // 没上报 → 由收口处的 ensureToolOutcome 按 content 派生(ERROR: 前缀 → ok:false + 错误码)
      return { content, status: 'done', ...(reported ? { outcome: reported } : {}) }
    } catch (err) {
      // 工具执行错 = recoverable(回灌 LLM 自纠);asAgentError 归一化提取 message(已是 AgentError 不覆盖)
      return { content: `工具执行出错：${asAgentError(err, 'recoverable').message}`, status: 'error', outcome: { ok: false, code: 'TOOL_ERROR' } }
    }
  }

  /** 消息类型字符串(避免使用已弃用的 _getType()) */
  function typeOf(m: BaseMessage): string {
    if (m instanceof HumanMessage) return 'human'
    if (m instanceof AIMessage) return 'ai'
    if (m instanceof SystemMessage) return 'system'
    if (m instanceof ToolMessage) return 'tool'
    return 'unknown'
  }

  /**
   * 逐轮上下文保底压缩(模块级纯函数 trimContextIfNeeded 的薄封装,复用其 typeOf)
   */
  function trimContextIfNeeded(messages: BaseMessage[], maxTokens: number): BaseMessage[] {
    return trimContextIfNeededImpl(messages, maxTokens)
  }

  /** 格式化消息为接近实际请求体的结构(role 用接口名 user/assistant/tool/system,含 tool_calls/tool_call_id),按发送顺序 */
  function formatForLog(messages: BaseMessage[]) {
    // short-circuit:生产(debug=false 且无 onLog 下沉)不 stringify,省长任务每轮 O(context) → O(1)
    // (debugLogs 仍 push llm_request entry 供 round/model/tools 诊断,只是 messages 字段为空数组;
    //  debug 或 onLog 时全量格式化 —— 这两个标志在闭包内,formatForLog 可直接访问)
    if (!debug && !onLog) return []
    // map 返回独立对象;配合外层 shallowRef(不深度代理),快照天然独立,无需深拷贝
    return messages.map((m) => {
      const t = typeOf(m)
      const entry: Record<string, unknown> = {
        role: t === 'human' ? 'user' : t === 'ai' ? 'assistant' : t,
      }
      const raw = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
      // 截断超长 content:llm_request 每轮记录完整 messages(O(N²) 增长),大 JSON 场景单轮可数 MB;截断保可读控内存
      if (raw) entry.content = raw.length > MAX_LOG_CONTENT_CHARS ? raw.slice(0, MAX_LOG_CONTENT_CHARS) + `…(截断 ${raw.length - MAX_LOG_CONTENT_CHARS} 字符)` : raw
      const toolCalls = (m as any).tool_calls
      if (Array.isArray(toolCalls) && toolCalls.length) {
        entry.tool_calls = toolCalls.map((tc: any) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args) },
        }))
      }
      const toolCallId = (m as any).tool_call_id
      if (toolCallId) entry.tool_call_id = toolCallId
      return entry
    })
  }

  /**
   * 流式入口 —— ReAct 循环 + 中间件
   * 兼容现有 useChat 的 fetchStream 签名。
   */
  async function stream(messages: AgentMessage[], onEvent: StreamHandler, signal?: AbortSignal): Promise<string> {
    // 调试日志跨 stream 累积不清(MAX_DEBUG_LOGS=300 FIFO 上限自兜底):原每次 stream 清空 → 抽屉只剩最后一轮,
    // 上一轮的提示词/工具调用详情无法回看(调试场景核心诉求)。会话级清理归 switchSession/resetSession;
    state = createInitialState()
    if (options.__pgIsSubagent) state.__pgIsSubagent = true  // 每次循环重建 state 保持子 agent 标记
    state.messages = messages

    // beforeAgent(正序):初始化中间件状态(todos/skills/memory 等)
    state = await runBeforeAgent(middlewares, state)

    // B5(2026-09-09 六路审计 stability):try 边界上移至 runBeforeAgent 之后 —— compressInput 抛错 /
    // systemPrompt 超预算 fatal 早退等**所有**后续路径都跑 afterAgent(中间件清理/flush 不被跳过;
    // invokeFocuses 等泄漏面收敛)。beforeAgent 自身抛错不补跑:半初始化栈上跑 afterAgent 语义更错(宁漏不半跑)
    try {

      // 输入压缩(summarization 中间件,链式:每个中间件依次压缩)
      let input = messages
      for (const m of middlewares) {
        if (m.compressInput) {
          const r = await m.compressInput(input)
          input = Array.isArray(r) ? r : r.messages
          // 捕获最近一次压缩统计写入 state,供 DebugDrawer 可观测
          if (r && !Array.isArray(r) && r.stats) {
            state = { ...state, lastCompression: r.stats as any }
          }
        }
      }

      // Phase 5(harden-context-resilience):systemPrompt(base)本身超系统段预算 → fatal 早退
      // buildSystemPrompt 截断只 drop 非 pin 段,base 截不掉;base 超窗 = 集成方传了过大 systemPrompt,无解
      {
        const baseTokens = estimateTokens(systemPrompt || '你是一个智能助手。')
        const sysBudget = Math.max(2000, Math.round(caps.contextWindow * SYSTEM_BUDGET_RATIO))
        if (baseTokens > sysBudget) {
          const errMsg = `[page-agent-sdk] systemPrompt 本身(${baseTokens} tokens)超过系统段预算(${sysBudget} tokens,窗口 ${caps.contextWindow} 的 ${SYSTEM_BUDGET_RATIO * 100}%);请缩减 systemPrompt 或换更大窗口模型`
          console.error(errMsg)
          onEvent({ type: 'error', message: errMsg, severity: 'fatal', code: 'SYSTEM_PROMPT_OVER_BUDGET' } as any)
          onEvent({ type: 'done', content: '' })
          return ''
        }
      }
      let currentMessages = toLC(input)
      log('context', { model: liveModel(), tools: allTools.map((t) => t.name), middleware: middlewares.map((m) => m.name) })

      const modelHandler = composeModelCall(middlewares, (req) => coreModelCall(req, onEvent, signal))
      const toolHandler = composeToolCall(middlewares, coreExecTool)

      // 自感知预算进度(context-economy-phase2 C1/C2):每 invoke 新建;state 经 runBeforeModel/runAfterModel 的 spread
      // 更新不会丢嵌套引用,augmentPrompt(state) 每轮可读到最新值(轮次/累计 usage/写失败计数)
      const progress: LoopProgress = {
        rounds: 0,
        maxToolRounds,
        invokeUsage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        writeFailures: {},
        // budgetHinted 已废弃(A1):token 预算提示改纯函数 tokenBudgetHintText 持续注入,零状态
      }
      state.loopProgress = progress

      // imperative-zero-tool-gate:本轮工具用量(事实清单原料;每 invoke 新建,门禁局部消费)
      const turnUsage: TurnToolUsage = { counts: {}, writePaths: [], failures: 0 }
      // 收口门禁链预算(gateChain,evidence-audit-gate Phase 0 抽取;每 invoke 新建,transitional/completion/zeroTool/audit 四独立池由门禁内部自增)
      const gateChainState = createGateChainState()
      // evidence-audit-gate A2 审计面锚点:invoke 起点 todos status 快照(收口时 diff 出「本 invoke 翻转 completed」的项)
      // 值含 content:id 复用防线 —— write_todos 不传 id 时框架按位置重生成 t-N,新任务会撞旧 id,
      // 只比 status 会把「同 id 新任务」误判为跨轮遗留(2026-08-23 真 LLM 探针 S2 实证:审计面被清空)
      const todosStatusAtStart = new Map((state.todos ?? []).map((t) => [t.id, { status: t.status, content: t.content }]))
      // tool-call-economy C2:同工具同参连续失败 streak(每 invoke 新建;成功清零)
      const failStreaks = new Map<string, number>()
      // read 多路径引导(read-multi-path-nudge):同 invoke 单路径 read 连读计数,≥2 起成功结果尾附
      // jsonPaths 批量引导(治「多次调用 read」烧轮次;真 LLM 实测高频);jsonPaths 批量读清零。
      let singleReadCount = 0
      /** 写能力判定(统一效果描述;条件写无 args 保守计写;无标注/未知名退 WRITE_TOOL_NAMES 名单) */
      const isWriteToolByName = (name: string): boolean => {
        const t = allTools.find((x) => x.name === name)
        if (t && (hasToolEffectAnnotation(t) || typeof (t as unknown as Record<string, unknown>).writeCapable !== 'undefined')) return isWriteCapableTool(t)
        return WRITE_TOOL_NAMES.has(name)
      }

      let rounds = 0
      let iterations = 0 // 总循环计数(含自纠轮),受 maxIterations 硬上限约束防死循环(harden-react-loop-budget)
      const maxIterations = computeMaxIterations(maxToolRounds, userMaxIterations)
      let lastFinalContent: string | null = null // 自纠路径缓存:verify 拒掉的最终答,供 rounds 耗尽兜底优先返回
      let formatRetries = 0 // 格式异常自纠计数:模型把工具调用写成文本(伪 XML/标签)时回灌反馈重生成,限次防死循环
      let truncRetried = false // 截断自纠已用标记(completion_truncated 单次防死循环)
      let reasonExhaustedRetried = false // 思考耗尽自纠已用标记(reasoning_exhausted 单次防死循环;与截断独立计数,极端形态两者最多各回灌一次)
      let pendingFormatRetry = false // 上一轮触发了格式自纠(已 push feedback 待 LLM 重发):让 while 暂时绕过 rounds 预算给重试机会——重试是格式修正、非工具轮次,不该被 maxToolRounds 挡。实测痛点:DSML 在 rounds 耗尽后出现,重试被 while 挡致未发生 → 仍静默死亡。maxIterations(maxToolRounds*3) 仍作死循环硬上限
      const maxFormatRetries = 2
      while ((rounds < maxToolRounds || pendingFormatRetry) && iterations < maxIterations) {
        iterations++ // 总循环计数(含自纠轮),触顶 maxIterations 强制退出防死循环
        // 每轮开始检查 abort(用户停止)
        if (signal?.aborted) break
        // C4 单 invoke token 预算(opt-in):模型调用前查本次累计 total_tokens,超限 → 友好收口
        // (observable emit + 中断;已完成部分保留,与用户停止同 abort 语义;不走 wrap-up 追加 LLM 调用防预算超了再烧)
        if (roundTokenBudget > 0 && progress.invokeUsage.total_tokens > roundTokenBudget) {
          const budgetMsg = `本轮 token 预算(约 ${roundTokenBudget})已用尽:任务在 ${rounds} 轮工具调用后中断,已完成的部分均保留。可继续对话,指定下一步(如「继续完成」/「只改 X」/「提高预算重试」)。`
          log('error', { stage: 'round_token_budget_exceeded', used: progress.invokeUsage.total_tokens, budget: roundTokenBudget, rounds })
          onEvent({ type: 'error', message: budgetMsg, severity: 'observable', code: 'ROUND_TOKEN_BUDGET_EXCEEDED', context: { used: progress.invokeUsage.total_tokens, budget: roundTokenBudget } } as any)
          onEvent({ type: 'done', content: budgetMsg })
          return budgetMsg
        }
        onEvent({ type: 'round_start', round: iterations })  // 迭代号(含自纠轮,每轮新号);log 的 round 仍用工具轮号(rounds)便于调试追踪(harden-react-loop-budget)

        // beforeModel(正序):中间件更新 state(todos 推进等),随后重渲染 system
        state = runBeforeModel(middlewares, { messages: currentMessages, state })
        // 轮次预算感知(round-budget-awareness):预算吃紧时把提示段注入本轮 system(只在 [0] 重渲染,不污染历史消息)
        currentMessages = replaceSystem(currentMessages, roundBudgetHintText(rounds, maxToolRounds, options.hasSubagent))
        // 逐轮上下文保底压缩:tool 结果累积超放行上限时,从最早的 ToolMessage 起截断为占位摘要(大模型阈值高几乎不触发)
        currentMessages = trimContextIfNeeded(currentMessages, Math.round(caps.contextWindow * 0.6)) // H1:token 口径,单轮 currentMessages ≤60% 窗口(留输出+schema)

        log('llm_request', {
          round: rounds + 1,
          model: liveModel(),
          tools: allTools.map((t) => t.name),
          messages: formatForLog(currentMessages),
        })

        const response = await modelHandler({ messages: currentMessages, state })
        currentMessages.push(response.message)

        // usage 兼容:OpenAI/DeepSeek additional_kwargs.usage + Anthropic response_metadata.usage(extractUsage 统一;主链 usage 累加已在 sdk-events 多 provider fallback)
        // llm_response 日志 data 带归一 usage(含 reasoning_tokens):激活 DebugDrawer 既有 per-log 用量行(此前 data 不带 usage 是死路径)
        const nuLog = normalizeUsage(response.message)
        log('llm_response', { round: rounds + 1, content: response.content, toolCalls: response.toolCalls, ...(nuLog ? { usage: nuLog } : {}) })
        // C1 自感知预算:本 invoke 累计 usage(normalizeUsage 归一 camelCase 兼容;主链会话级累加不受影响;reasoning 不进预算)
        {
          if (nuLog) {
            progress.invokeUsage.prompt_tokens += nuLog.prompt_tokens ?? 0
            progress.invokeUsage.completion_tokens += nuLog.completion_tokens ?? 0
            progress.invokeUsage.total_tokens += nuLog.total_tokens ?? 0
          }
        }

        state = runAfterModel(middlewares, response, state)

        // 模型被 abort(用户停止):保留已累积 partial,正常结束(不执行后续工具)
        if (response.aborted) {
          onEvent({ type: 'done', content: response.content })
          return response.content
        }

        if (!response.toolCalls.length) {
          // fix-common-path-failures 1.1(#44):工具调用参数不是合法 JSON —— LangChain 把解析失败的调用放进
          // message.invalid_tool_calls(修前 SDK 只读 tool_calls、全仓库没有这个分支 → 用户得到空气泡:无报错、
          // 无日志、无自纠)。这里先清洗刚 push 的那条 AIMessage:OpenAI 转换器在 tool_calls 为空时会回放
          // additional_kwargs.tool_calls(原始非法调用)→ 悬空 tool_calls(400),Anthropic 侧是空 text 块。
          // 必须排在截断 / reasoning 耗尽两个兄弟分支之前 —— 被截断的参数同样落在 invalid_tool_calls,
          // 它们随后 `continue` 时留下的原始调用也会被回放(评审 P3-3)。无合法调用时的回灌与耗尽收口在下方。
          const invalidCalls = (((response.message as any)?.invalid_tool_calls ?? []) as Array<{ id?: string; name?: string; args?: unknown; error?: string }>)
          if (invalidCalls.length && currentMessages[currentMessages.length - 1] === (response.message as unknown as BaseMessage)) {
            currentMessages[currentMessages.length - 1] = new AIMessage({ content: INVALID_TOOL_CALL_NOTICE })
          }
          // 截断检测(completion-truncated,2026-08-25 实测事故驱动):模型把完整大段内容(如整页 HTML)
          // 塞进一次工具调用参数,生成途中撞 max_tokens 上限 → content 空 + 零 tool_calls,静默空收口
          // (子 agent 变空结果 → 主 agent 无限重委派,每次从头再生成再撞墙)。信号:stop_reason 'length'
          // 或(空输出 + completion tokens 达 4000+ 启发阈);单次回灌分步指引,重试仍空则放行(原空回复语义)
          {
            const stopMeta = (response.message as any)?.response_metadata ?? (response.message as any)?.responseMetadata
            const stopReason: unknown = stopMeta?.stop_reason ?? stopMeta?.finish_reason
            const nuTrunc = normalizeUsage(response.message)
            const truncated = stopReason === 'length'
              || (!response.content && (nuTrunc?.completion_tokens ?? 0) >= 4000)
            if (truncated && !truncRetried) {
              truncRetried = true // 单次防死循环(同 formatRetries 模式)
              pendingFormatRetry = true // 绕过 rounds 预算给 LLM 重发机会(同 garbled 重试;maxIterations 兜底)
              log('error', { stage: 'completion_truncated_retry', completionTokens: nuTrunc?.completion_tokens, stopReason: stopReason ?? null, maxTokens: (llm as any)?.maxTokens ?? null, hint: '空输出且 completion 达上限,疑似 max_tokens 截断;回灌分步写入指引' })
              currentMessages.push(sdkFeedback('⚠️ 你上一轮输出为空(疑似被 max_tokens 截断:单次输出过长,常见于把完整大段代码塞进一次工具调用参数)。必须改用分块输出,不要一次性输出完整大段内容:① 先写小体积骨架 —— 大 code 场景先 write 组件、code 字段只含开头一小段(≤800 字符);② 用增量追加逐块补全 —— write({ patch:{ op:"append", jsonPath:"<该组件 code 的路径>", value:"<后续代码块,每段 ≤1500 字符>" } })(append 对字符串是尾接,可连续多次直至完整);③ 已写入部分勿在后续调用重传全文。其他大内容同理:先骨架后增量。'))
              continue
            }

            // reasoning-exhausted(2026-09-28 诊断驱动):思考型模型(deepseek-flash 实测)把全部 completion
            // 耗在 reasoning 上直接停 —— 空 content + 零 toolCalls + reasoning_tokens>0(实测 643/643 全思考,
            // 远低于 4000 截断阈且 stop_reason 非 length → 截断检测不覆盖)→ 静默空气泡收口。正常回答总有正文,
            // completion 全为 reasoning 必异常;单次回灌「直接给正文」,重试仍空放行(原空回复语义)。
            // reasoning=0 的纯空输出(网关空回/模型无话)不触发 —— 本检测只治「思考了但没答」
            if (!response.content && (nuTrunc?.reasoning_tokens ?? 0) > 0 && !reasonExhaustedRetried) {
              reasonExhaustedRetried = true // 单次防死循环(与截断独立计数)
              pendingFormatRetry = true // 绕过 rounds 预算给 LLM 重发机会(同上;maxIterations 兜底)
              log('error', { stage: 'reasoning_exhausted_retry', completionTokens: nuTrunc?.completion_tokens ?? null, reasoningTokens: nuTrunc?.reasoning_tokens ?? null, hint: '空输出且 completion 全为 reasoning,疑似思考耗尽未答;回灌直接作答' })
              currentMessages.push(sdkFeedback('⚠️ 你上一轮把全部输出都花在了思考(reasoning)上,没有产出任何正文,用户看到的是空回复。请直接输出对用户问题的回答正文;可以有少量必要思考,但本轮必须给出正文。'))
              continue
            }
          }
          // 无合法调用(且不是截断 / reasoning 耗尽):按格式自纠回灌(复用 formatRetries 预算),耗尽如实报错收口
          if (invalidCalls.length) {
            const brief = invalidCalls.map((c) => `${c.name ?? '(未知工具)'}${c.id ? `(id ${c.id})` : ''}: ${typeof c.args === 'string' ? c.args.slice(0, 120) : String(c.args ?? '')}`).join('; ')
            if (formatRetries < maxFormatRetries) {
              formatRetries += 1
              pendingFormatRetry = true
              gateStats.format_retry.retries += 1
              log('middleware', {
                stage: 'format_retry', attempt: formatRetries, reason: 'invalid_tool_args',
                invalid: invalidCalls.map((c) => ({ name: c.name, id: c.id, error: c.error, args: typeof c.args === 'string' ? c.args.slice(0, 200) : c.args })),
                content: response.content.slice(0, 200),
              })
              currentMessages.push(sdkFeedback(`⚠️ 你刚才的工具调用参数不是合法 JSON,未被解析,因此没有执行(页面/数据无变化)。出错的调用:${brief}。请重新发起该工具调用,确保参数是合法的 JSON 对象:键名和字符串值都要用双引号,不要尾随逗号或注释。`))
              continue
            }
            // 预算耗尽:不无限重试,以明确的错误收口并留痕(observable error + debugLogs)
            const msg = `模型连续 ${maxFormatRetries} 次输出的工具调用参数不是合法 JSON,无法执行,任务未完成。请重试或换模型。`
            gateStats.format_retry.exhausted += 1
            log('error', { stage: 'invalid_tool_args_exhausted', retries: formatRetries, invalid: invalidCalls.map((c) => ({ name: c.name, id: c.id, error: c.error })) })
            onEvent({ type: 'error', message: msg, severity: 'observable', code: 'INVALID_TOOL_ARGS_EXHAUSTED', context: { invalid: invalidCalls.map((c) => ({ name: c.name, id: c.id })) } } as any)
            pendingFormatRetry = false
            onEvent({ type: 'done', content: msg })
            return msg
          }
          const garbled = detectGarbledToolCall(response.content)
          // 升级(#95):garbled 时先尝试解析 DSML/伪 XML → 标准 tool_calls(免重试,直接执行)
          const parsed = garbled ? parseGarbledToolCalls(response.content) : null
          if (parsed && parsed.length) {
            // 解析成功:补 response.toolCalls(下面 484 执行)+ message.tool_calls(消息历史 / ToolMessage tool_call_id 关联)
            response.toolCalls = parsed
            const msgAny = response.message as any
            if (msgAny) msgAny.tool_calls = parsed.map((p) => ({ id: p.id, name: p.name, args: p.args, type: 'tool_call' }))
            log('middleware', { stage: 'dsml_parsed', count: parsed.length, names: parsed.map((p) => p.name) })
            // 补成功 → 跳过下面的 garbled 重试 / done,落到 484 执行工具(本轮走工具执行分支,清 pendingFormatRetry 由 481 统一)
          } else {
            // 解析失败(无 invoke / 截断不完整)/ 非 garbled:原 #73 逻辑(重试 → 耗尽 emit error → done)
            // 格式异常自纠:模型把工具调用写成文本(DeepSeek <｜tool_calls｜> / <｜｜DSML｜｜> / 伪 XML <invoke> 等)
            // 而非标准 tool_calls,系统未识别 → 未执行。回灌 feedback 让模型用标准 function calling 重新发起,限次防死循环。
            // pendingFormatRetry=true 让 while 暂时绕过 rounds 预算给 LLM 重发机会(重试是格式修正,非工具轮次;
            // 实测:DSML 在 rounds 耗尽后出现,重试被 while 挡致未发生 → 仍静默死亡;maxIterations 兜底防死循环)
            if (garbled && formatRetries < maxFormatRetries) {
              formatRetries += 1
              pendingFormatRetry = true
              gateStats.format_retry.retries += 1
              log('middleware', { stage: 'format_retry', attempt: formatRetries, content: response.content.slice(0, 200) })
              currentMessages.push(sdkFeedback('⚠️ 你刚才把工具调用写成了文本(伪 XML/标签/DSML 标记,如 <｜tool_calls｜>、<｜｜DSML｜｜>、<invoke name=...>),未被系统识别为工具调用,因此未执行,页面无变化。请直接用标准 function calling(工具调用)格式重新发起工具调用,不要在回复正文里输出这些标签或 JSON 文本。'))
              continue
            }
            // 重试耗尽仍 garbled:不静默 final——emit observable error 让用户/集成方知晓任务可能未完成。
            // 实测痛点:DeepSeek 长 tool-call 链持续退化,重试 maxFormatRetries 次仍 DSML,此前直接 done 无任何提示,
            // UI 以为 agent "答完了"但其实没干活。此处 emit error(observable 不中断,仍 return content 让 UI 显示原文)。
            if (garbled) {
              const msg = `模型连续 ${maxFormatRetries} 次输出无法解析的工具调用格式(DSML/伪标签),任务可能未完成。请重试或换模型。`
              gateStats.format_retry.exhausted += 1
              log('error', { stage: 'garbled_exhausted', retries: formatRetries, content: response.content.slice(0, 200) })
              onEvent({ type: 'error', message: msg, severity: 'observable', code: 'GARBLED_TOOL_CALL_EXHAUSTED', context: { content: response.content.slice(0, 200) } } as any)
            }
            // 收口门禁链(gateChain,evidence-audit-gate Phase 0 抽取):transitional(过程性收口/行动叙述)→
            // 完结门禁(todos 未完成项双出口)→ 零工具门禁(操作指令零写收尾,fact-sheet 对账)→ 状态询问门禁
            // (零核实断言)→ EXHAUSTED observable(预算耗尽谎报放行留痕)。判定/文案/三预算池(transitional/
            // completion/zeroTool 独立池,zeroTool 与 status_query 共用防连环)集中 gateChain.ts,主循环只消费结果;
            // 回灌统一 pendingFormatRetry 语义(绕过 rounds 预算给补完机会;maxIterations 硬闸兜底)。
            // 行为与抽取前逐条等价,除:完结门禁补子栈豁免(html 子 agent planning=true 装 todos,旧「子栈无
            // todos」假设不成立,2026-08-23 评审修 —— 子 agent 正常收口曾被误回灌)。
            const gateOutcome = runFinishGates({
              state: gateChainState, garbled, rounds, finalContent: response.content,
              todos: state.todos, isSubagent: !!state.__pgIsSubagent,
              turnUsage, isWriteToolByName, messages: currentMessages,
              sessionWritePaths: auditWritePaths, todosStatusAtStart,
              pageGate: options.pageAssertionGate === true,
              pageReadTools: options.pageReadTools,
              deferredWriteTools: options.deferredWriteTools,
              locale: modelLocale,
            })
            if (gateOutcome?.kind === 'feedback') {
              pendingFormatRetry = true
              // A9:门禁回灌会话累计(inspect().gates 反射)
              const gs = gateStats[gateOutcome.gate.stage]
              if (gs) gs.retries += 1
              log('middleware', { stage: gateOutcome.gate.stage, attempt: gateOutcome.gate.attempt, ...(gateOutcome.gate.logData ?? {}), content: response.content.slice(0, 160) })
              currentMessages.push(new HumanMessage(gateOutcome.gate.feedback))
              continue
            }
            if (gateOutcome?.kind === 'observable') {
              // observable 统一落 debugLogs(B2,2026-09-09):修前只 onEvent 不进日志,
              // ZERO_TOOL/AUDIT/COMPLETION 三类 EXHAUSTED 在 debugLogs 侧零感知(排障时只看日志会漏)
              // A9:耗尽放行同样计数(exhausted 口径;wrap-up 补跑路径在下方 auditEvidenceOffenders 段)
              const exGate = EXHAUSTED_CODE_TO_GATE[gateOutcome.obs.code]
              if (exGate && gateStats[exGate]) gateStats[exGate].exhausted += 1
              log('error', { stage: gateOutcome.obs.code, ...gateOutcome.obs.context, content: response.content.slice(0, 160) })
              onEvent({ type: 'error', message: gateOutcome.obs.message, severity: 'observable', code: gateOutcome.obs.code, context: gateOutcome.obs.context } as any)
            }
            // beforeReturn 钩子(正序):agent 返回前可拦截自纠(回灌 user 消息继续循环)。
            // garbled 时不跑 verify(garbled content 跑 verify 无意义);预算检查前置(verifyAttempts < maxVerifyAttempts):避免预算耗尽仍跑钩子(尤其 adversarial 子 agent 烧 token),框架级防御不靠中间件自觉
            if (!garbled && maxVerifyAttempts > 0 && state.verifyAttempts < maxVerifyAttempts) {
              const feedback = await runBeforeReturn(middlewares, { messages: currentMessages, state, response, log: (t, d) => log(t as DebugLog['type'], d) })
              if (feedback) {
                lastFinalContent = response.content // 缓存最终答:自纠若耗尽 rounds 预算,兜底优先返回它(而非误导性"请简化问题")
                state.verifyAttempts += 1
                currentMessages.push(new HumanMessage(`⚠️ 验证未通过,请修正:${feedback}`))
                log('middleware', { stage: 'verify_retry', attempt: state.verifyAttempts, feedback })
                continue // 回灌反馈,继续循环让模型修正(不 return)
              }
            }
            pendingFormatRetry = false // 收口:正常 final 或 garbled 重试耗尽(已 emit error)→ 清 flag
            // garbled 重试耗尽:原文里的 DSML/伪 XML 块对用户是乱码(且工具未执行)——剥离标记前 prose 返回 + 注记;
            // 剥离后无剩余 → 诚实兜底文案(3.11 真 LLM 实测:截断的 DSML 任务规格被当结论返回,委派零落地零提示)
            let finalContent = response.content
            if (garbled) {
              const prose = sanitizeGarbledContent(finalContent)
              finalContent = prose
                ? `${prose}\n\n(注:此后模型输出了无法解析的工具调用文本,该调用未执行,任务可能未完成。)`
                : '模型多次输出无法解析的工具调用格式,本次任务可能未完成。请重试或继续指示。'
            }
            onEvent({ type: 'done', content: finalContent })
            return finalContent
          }
        }
        pendingFormatRetry = false // 走到这里 = 本轮有标准 tool_call(重试成功或正常),清 flag

        // fix-common-path-failures 1.1(#44)混合形态:合法与非法工具调用并存 —— 合法的照常执行;非法的以该调用的
        // id 回一条结构化错误结果,模型下一轮自纠。LangChain 只把合法调用放进 message.tool_calls,OpenAI 转换器
        // 在有 tool_calls 时只回放合法的 → 必须把非法调用补成同 id 的合成 tool_call,否则 ToolMessage 悬空
        // (两种协议都 400)。args 用空对象(原始非法串只进错误结果,不污染回放的 arguments);执行处见 invalidCallInfo
        // 直接回错、不真调工具。
        const invalidCallInfo = new Map<string, { raw: string; error: string }>()
        {
          const inv = (((response.message as any)?.invalid_tool_calls ?? []) as Array<{ id?: string; name?: string; args?: unknown; error?: string }>)
          if (inv.length) {
            const msgAny = response.message as any
            if (!Array.isArray(msgAny?.tool_calls)) msgAny.tool_calls = response.toolCalls
            for (const ic of inv) {
              const nid = ic.id || `call_invalid_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
              const name = ic.name || '(unknown)'
              const raw = typeof ic.args === 'string' ? ic.args : JSON.stringify(ic.args ?? null)
              invalidCallInfo.set(nid, { raw, error: ic.error ?? 'invalid JSON' })
              const call = { id: nid, name, args: {} as Record<string, unknown> }
              response.toolCalls.push(call)
              if (msgAny?.tool_calls && !(msgAny.tool_calls as unknown[]).includes(call)) (msgAny.tool_calls as unknown[]).push({ id: nid, name, args: {}, type: 'tool_call' })
            }
            gateStats.format_retry.retries += 1
            log('middleware', { stage: 'invalid_tool_args_result', attempt: formatRetries, count: inv.length, calls: inv.map((c) => ({ id: c.id, name: c.name, error: c.error })) })
          }
        }
        // 执行工具(经 wrapToolCall 洋葱;按 maxParallelTools 并发,默认 1 串行保持原语义)
        const calls = response.toolCalls
        const ctxs = calls.map((call) => {
          const id = call.id || `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
          return { id, call, ctx: { id, name: call.name, args: call.args, tool: allTools.find((t) => t.name === call.name), state, signal, emit: onEvent, logSink: pushLog } as ToolCallContext }
        })
        // flow-robustness P1#9:provider 不回 tool_call id 时,兜底 id 回写 AIMessage.tool_calls(照 DSML 解析路径同款)。
        // 原实现只回填 ToolMessage(tool_call_id=ctxs[i].id):下轮请求带「无 id 的 tool_call + 有 id 的 ToolMessage」
        // → 协议 400(4xx 不重试,单轮 fatal)。response.toolCalls 即 message.tool_calls 引用(:713),索引对齐
        if (calls.some((c) => !c.id)) {
          const msgAny = response.message as any
          if (msgAny?.tool_calls) {
            msgAny.tool_calls = msgAny.tool_calls.map((tc: any, i: number) =>
              (tc && tc.id) ? tc : { ...tc, id: ctxs[i]?.id, type: tc?.type ?? 'tool_call' })
          }
        }
        // 并发池执行(emit tool_call/result 在 fn 内,串行时保持交替 UX;结果按原顺序收集)
        const results = await runPool(
          ctxs,
          maxParallelTools,
          async (c) => {
            if (signal?.aborted) return undefined // 双保险:abort 不启动新工具
            const t0 = Date.now()   // 独立计时(durationMs 供 tool_result 事件,不依赖 tracing)
            const badArgs = invalidCallInfo.get(c.id)
            if (badArgs) {
              // 参数不是合法 JSON 的调用:不执行工具,以该调用 id 回结构化错误结果(模型下一轮自纠)
              const content = toolError({
                code: 'INVALID_TOOL_ARGS',
                message: `工具调用 ${c.call.name} 的参数不是合法 JSON,未执行(${badArgs.error}):${badArgs.raw.slice(0, 200)}`,
                hint: '重新发起该工具调用,确保参数是合法的 JSON 对象(键名与字符串值都要双引号,无尾随逗号/注释)',
              })
              // 先发 tool_call 事件(评审 P3-2):否则 UI 看不到这次被拒的调用,并行时 error 结果还会按
              // 「同名 + running」退回匹配到合法调用的步骤上,瞬态标红
              onEvent({ type: 'tool_call', name: c.call.name, args: { invalidArgs: badArgs.raw.slice(0, 200) }, id: c.id })
              log('tool_call', { round: rounds + 1, name: c.call.name, args: { invalidArgs: badArgs.raw.slice(0, 200) }, id: c.id })
              log('tool_result', { round: rounds + 1, name: c.call.name, result: content, status: 'error', durationMs: 0 })
              onEvent({ type: 'tool_result', name: c.call.name, result: content, status: 'error', durationMs: 0, id: c.id })
              return { content, status: 'error' as const, outcome: { ok: false, code: 'INVALID_TOOL_ARGS', written: false } }
            }
            onEvent({ type: 'tool_call', name: c.call.name, args: c.call.args, id: c.id })
            log('tool_call', { round: rounds + 1, name: c.call.name, args: c.call.args, id: c.id })
            let result: ToolExecResult
            try {
              result = await toolHandler(c.ctx)
            } catch (err) {
              // E1(arch P1-1):wrapToolCall 洋葱外层 catch → 普通Error转recoverable错误结果回灌
              // (与 coreExecTool 内部 asAgentError(err,'recoverable') 语义对齐)
              // abort 保留语义:不吞,直接抛(让外层 abort 检查处理)
              if (isAbort(err, signal)) throw err
              const agentErr = asAgentError(err, 'recoverable')
              result = { content: `工具执行出错：${agentErr.message}`, status: 'error', outcome: { ok: false, code: 'TOOL_ERROR' } }
            }
            // 执行器收口:结果缺 outcome 时按 status 与 ERROR: 前缀派生(中间件洋葱每层已补,这里兜底)
            result = ensureToolOutcome(result)
            const durationMs = Date.now() - t0
            onEvent({ type: 'tool_result', name: c.call.name, result: result.content, status: result.status, durationMs, id: c.id })
            log('tool_result', { round: rounds + 1, name: c.call.name, result: result.content, status: result.status, durationMs })
            return result
          },
          signal,
        )
        // 按原 tool_calls 顺序回填 ToolMessage(跳过 abort 未执行的)
        for (let i = 0; i < ctxs.length; i++) {
          const r = results[i]
          if (!r) continue
          // tool-call-economy C2 同参重复检测(deferred 循环/终止面 #1 并入):同工具同参连续失败 ≥2 →
          // 结果尾附提醒,治「报错后原样死磕」烧轮次(schema 误解/前置不满足时 LLM 常见行为,实测可烧满 maxToolRounds)。
          // 追加在 content 尾部:ERROR: 前缀首位不动(writeGate 判定兼容);成功即清零 streak;文案不含
          // 「未写入/无需删除」活性词(防写成功结果被误判为失败)。
          // 3.44.1 收紧:参数键排序后再序列化 —— 模型把同参字段重排即绕过检测的口子堵上(数组顺序保留:顺序不同语义确不同)
          const _canonArgs = (v: unknown): unknown =>
            v && typeof v === 'object' && !Array.isArray(v)
              ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, _canonArgs((v as Record<string, unknown>)[k])]))
              : v
          const _streakKey = `${ctxs[i].call.name}|${JSON.stringify(_canonArgs(ctxs[i].call.args ?? {}))}`
          const _failed = !outcomeOf(r).ok  // 成败只读 outcome(读回验证见 verify;不再对文本嗅探)
          let _content = r.content
          if (_failed) {
            // 组件锁忙拒(B1 显式决策):COMPONENT_BUSY 的正确动作恰是「等锁释放后原样重试」,
            // streak 提示「检查参数/换路径/换方法」是错误引导 → 不计入 streak(toolError 化后该回灌
            // 才进入 _failed 口径,排除防新噪声;既有真实失败 streak 不受影响)
            const _busyReject = typeof r.content === 'string' && r.content.includes('COMPONENT_BUSY')
            if (!_busyReject) {
              const n = (failStreaks.get(_streakKey) ?? 0) + 1
              failStreaks.set(_streakKey, n)
              if (n >= 2) _content = `${r.content}\n(提示:同参数已连续失败 ${n} 次,原样重试大概率仍失败;请检查参数/换路径/换方法,或向用户如实说明困难)`
            }
          } else failStreaks.delete(_streakKey)
          // read 多路径引导:第 2 次起单路径 read 成功结果尾附批量提示(仅成功附,失败由 C2 同参提醒接管)
          if (ctxs[i].call.name === 'read' && !_failed) {
            const _ra = (ctxs[i].call.args ?? {}) as { jsonPath?: unknown; jsonPaths?: unknown[] }
            if (_ra.jsonPath && !_ra.jsonPaths?.length) {
              singleReadCount++
              if (singleReadCount >= 2) _content = `${_content}\n(提示:还需读多个路径时,用 read({jsonPaths:["路径1","路径2",…]}) 一次取回省轮次;多路径单项标错不整批失败)`
            } else if (_ra.jsonPaths?.length) singleReadCount = 0
          }
          // outcome 随 ToolMessage 带下去(写后读回验证读它判「写被合法拒绝」,不再对文本做关键词匹配)
          // 放 additional_kwargs(两种协议的消息转换器都不会把它序列化进请求)
          currentMessages.push(new ToolMessage({ tool_call_id: ctxs[i].id, content: _content, additional_kwargs: { __pgOutcome: outcomeOf(r) } }))
        }
        // C2 写失败计数:写工具同路径连续失败 +1 / 成功清零(达 ≥2 由 usageHints 注入提醒;纯确定性,零 LLM 成本)
        // 成败只读 outcome(structure-tool-outcomes,评审 #49):修前只认 status==='error'(仅 throw 路径),
        // dataOps 的业务失败(SCHEMA_INVALID / PATH_DENIED / VERSION_CONFLICT… 是 return ERROR: 字符串、status 仍
        // 为 done)永不计数 → 「同一路径已连续写失败」提醒对最常见的失败形态永不触发
        for (let i = 0; i < ctxs.length; i++) {
          const r = results[i]
          if (!r || !WRITE_TOOL_NAMES.has(ctxs[i].call.name)) continue
          const key = extractWriteTargetPath(ctxs[i].call.args)
          if (!outcomeOf(r).ok) progress.writeFailures[key] = (progress.writeFailures[key] ?? 0) + 1
          else delete progress.writeFailures[key]
        }
        // imperative-zero-tool-gate:本轮工具用量捕获(事实清单原料 —— 按名计数/成功写路径/失败数)
        // stale-read-invalidation:同循环收集本批成功写记录(name/args/callIndex),批后做一次失效占位
        const batchWrites: StaleWriteRecord[] = []
        for (let i = 0; i < ctxs.length; i++) {
          const r = results[i]
          if (!r) continue
          const name = ctxs[i].call.name
          turnUsage.counts[name] = (turnUsage.counts[name] ?? 0) + 1
          if (r.status === 'error') turnUsage.failures += 1
          // 被拒委派计数(4.9.1 ③):委派工具返回 ERROR: 回灌(COMPONENT_BUSY/COMPONENT_LOCKED 组件锁等)
          // —— 不 throw、status 非 error,但实际零写入;记数供零工具门禁等效写判定与事实清单如实呈现
          if (DELEGATION_TOOL_RE.test(name) && !outcomeOf(r).ok) {
            turnUsage.rejectedDelegations = turnUsage.rejectedDelegations ?? {}
            turnUsage.rejectedDelegations[name] = (turnUsage.rejectedDelegations[name] ?? 0) + 1
          }
          // stale-read-invalidation Phase 0:写成功判定改 isSuccessfulWriteResult 四重门槛
          // (writeCapable args-aware + 非 dryRun + 非 throw + 非 ERROR: 字符串)—— dataOps 业务失败
          // 是 return toolError 字符串不 throw,旧口径只看 status 会把 SCHEMA_INVALID 的写计入
          // fact-sheet「成功写入路径」,零工具门禁的事实清单失真(评审 A1 同源缺陷)
          if (isSuccessfulWriteResult(allTools.find((t) => t.name === name) as (Record<string, unknown> & { name: string }) | undefined, ctxs[i].call.args, r)) {
            const p = extractWriteTargetPath(ctxs[i].call.args)
            turnUsage.writePaths.push(p || '(整体)')
            batchWrites.push({ name, args: ctxs[i].call.args, callIndex: i })
            // evidence-audit-gate A2:会话累计写路径集 —— 用 effectiveWritePaths 全量展开(patches 批写不只记
            // 首个 jsonPath,评审 P0-1:turnUsage.writePaths 是有损记录不能做核对基线)
            const eff = effectiveWritePaths({ name, args: ctxs[i].call.args, callIndex: i })
            if (eff) for (const wp of eff.paths) auditWritePaths.add(wp)
          }
        }
        // stale-read-invalidation(写驱动过期读失效):本批成功写 → 此前被击中路径的旧 read/query/search
        // 结果替换为失效占位(路径提取自 AIMessage.tool_calls,幂等;同批串行序:写后读不失效)
        if (staleReadInvalidation && batchWrites.length) {
          const inv = invalidateStaleReads(currentMessages, batchWrites, { round: rounds + 1, maxParallelTools })
          if (inv.invalidatedCount > 0) {
            currentMessages = inv.messages
            staleReadsInvalidated += inv.invalidatedCount
            log('middleware', {
              stage: 'stale_read_invalidated',
              round: rounds + 1,
              writtenPaths: batchWrites.map((w) => extractWriteTargetPath(w.args) || '(整体)'),
              invalidatedCount: inv.invalidatedCount,
            })
          }
        }
        if (signal?.aborted) break // 中止则不进入下一轮
        rounds++
        progress.rounds = rounds
      }

      // 循环退出:abort(用户停止)或达到最大轮次
      if (signal?.aborted) {
        onEvent({ type: 'done', content: '' })
        return ''
      }
      // 非 abort 退出 while = maxToolRounds/maxIterations 触顶被强制收口(正常完成在循环内 return)。
      // 修「莫名停了」痛点:observable 留痕(DebugDrawer/集成方 onEvent 可观测)+ 可见提示附到各收口出口,
      // 明确告知「调用次数到上限、任务可能未完成、可回复继续」。
      const limitNote = `\n\n(提示:工具调用次数已达上限(${maxToolRounds} 轮 / ${maxIterations} 次迭代),以上为基于已完成操作的阶段性结果,任务可能未完成。回复「继续」或告诉我下一步重点,即可接着做。)`
      log('error', { stage: 'react_call_limit_exceeded', rounds, maxToolRounds, iterations, maxIterations })
      onEvent({ type: 'error', message: `ReAct 循环达到调用上限(rounds=${rounds}/${maxToolRounds},iterations=${iterations}/${maxIterations}),已强制收口,可回复「继续」。`, severity: 'observable', code: 'REACT_CALL_LIMIT_EXCEEDED', context: { rounds, maxToolRounds, iterations, maxIterations } } as any)
      // evidence-audit-gate A2 wrap-up 补跑(2026-08-23):轮次耗尽强制收口不走收口门禁(直接 return),
      // 而预算压力下的收口恰是谎报高发区 —— 此处零 LLM 本地补跑审计,违例 observable 留痕(不回灌:循环已尽)
      const wrapOffenders = auditEvidenceOffenders(state.todos ?? [], todosStatusAtStart, auditWritePaths)
      if (wrapOffenders.length) {
        // A9:wrap-up 补跑路径的 EXHAUSTED 同样计数(与主收口口径一致)
        gateStats.evidence_audit_gate.exhausted += 1
        const offenders = wrapOffenders.map((t) => ({ id: t.id, evidence: t.evidence }))
        log('middleware', { stage: 'evidence_audit_flagged', offenders })
        onEvent({ type: 'error', message: `轮次耗尽收口:${wrapOffenders.length} 项已完成任务的 evidence 路径与写入记录不符,最终回复中的完成声明可能不实`, severity: 'observable', code: 'AUDIT_EVIDENCE_SUSPECT', context: { offenders } } as any)
      }
      // 自纠耗尽 rounds 预算 → 优先返回最近一次缓存的有效最终答
      if (lastFinalContent != null) {
        const c = lastFinalContent + limitNote
        onEvent({ type: 'done', content: c })
        return c
      }
      // 工具轮耗尽且未综合:末尾是 ToolMessage → 强制收口综合(裸 llm 不绑工具,注入「工具已用尽,直接作答」提示),
      // 保证最终一定有综合输出,而非白费全部工具产出后丢一句「请简化问题」
      const last = currentMessages[currentMessages.length - 1]
      if (last && typeOf(last) === 'tool') {
        // E2(code-review):只移除首条 system(主 prompt),保留中部压缩摘要 SystemMessage(由 summarization 中间件注入)
        // 旧实现 filter 掉所有 system → 长对话跨轮摘要首轮即剥光 → 从未送达模型(P0-1 修复的对立面)
        const rest = currentMessages[0] && typeOf(currentMessages[0]) === 'system' ? currentMessages.slice(1) : currentMessages.slice()
        const wrapUpMessages = [
          new SystemMessage(
            buildSystemPrompt() + '\n\n工具调用次数已达上限,请基于已有工具结果直接给出最终回答,不要再调用工具。',
          ),
          ...rest,
        ]
        log('llm_request', { round: 'wrap_up', model: liveModel(), tools: [], messages: formatForLog(wrapUpMessages) })
        // P1-1(arch-review):wrap-up 经中间件 wrapModelCall 洋葱 + afterModel,与主循环 modelHandler 对齐。
        // 此前直接调 coreModelCall 绕过中间件栈 → 收口轮 token 不计入 sdk-events afterModel 的 usage 累加(漏计 sdk.usage),
        // 且 budget 预算闸 / 用户自定义 wrapModelCall(埋点/缓存)在收口轮失效。裸 llm(不绑工具)防收口再触发工具调用。
        // 不跑 beforeModel:收口轮不需 todos 推进等 state 变更,且避免重渲染 system 覆盖上方收口提示。
        const wrapUpHandler = composeModelCall(middlewares, (req) => coreModelCall(req, onEvent, signal, llm))
        const resp = await wrapUpHandler({ messages: wrapUpMessages, state })
        state = runAfterModel(middlewares, resp, state)
        log('llm_response', { round: 'wrap_up', content: resp.content })
        if (resp.aborted) {
          onEvent({ type: 'done', content: resp.content })
          return resp.content
        }
        if (resp.content) {
          // wrap-up 同样可能泄漏 DSML(3.11 真 LLM 实测:轮次耗尽收口时模型仍试图以文本委派,裸 llm 无工具可解析,
          // 原文直接返回 = 未解析的任务规格当结论)——同款剥离 + observable error(与主循环 garbled_exhausted 对齐)
          let wrapUpText = resp.content
          if (detectGarbledToolCall(wrapUpText)) {
            const prose = sanitizeGarbledContent(wrapUpText)
            log('error', { stage: 'garbled_wrapup', content: wrapUpText.slice(0, 200) })
            onEvent({ type: 'error', message: '模型在收口(工具轮耗尽)时输出无法解析的工具调用格式,任务可能未完成。请重试或换模型。', severity: 'observable', code: 'GARBLED_TOOL_CALL_EXHAUSTED', context: { content: wrapUpText.slice(0, 200) } } as any)
            wrapUpText = prose
              ? `${prose}\n\n(注:工具调用次数已达上限,模型最后试图发起的调用未执行,任务可能未完成。)`
              : '我已完成本轮能做的部分操作,但最后的计划未能执行(工具调用次数已达上限)。请重试或继续指示。'
          }
          onEvent({ type: 'done', content: wrapUpText + limitNote })
          return wrapUpText + limitNote
        }
      }
      // 收口也无文本(极端)→ 兜底文案
      const fallback = '我已完成本轮能做的操作,但未能综合出最终结论。请基于上方已完成的工具操作结果继续,或告诉我下一步重点。'
      onEvent({ type: 'done', content: fallback + limitNote })
      return fallback + limitNote
    } finally {
      // afterAgent 必跑(含异常路径):中间件清理/flush 不因模型或中间件抛错被跳过;其自身错误吞掉不影响主流程
      try {
        await runAfterAgent(middlewares, state)
      } catch (e) {
        // afterAgent 清理错 = observable(不中断主流程);归一化 + warn(显式 severity,为 trace 预留)
        const ae = asAgentError(e, 'observable')
        console.warn(`[Agent] afterAgent 清理出错(observable,已忽略):`, ae.message)
      }
    }
  }

  /** 非流式入口(复用 stream,聚合最终文本;透传 signal 支持停止;onEvent 可选监听过程事件 —— fix-hang-and-feedback P1-1:send/batch 经此收口 approval_request) */
  async function invoke(messages: AgentMessage[], signal?: AbortSignal, onEvent?: StreamHandler): Promise<string> {
    let final = ''
    await stream(
      messages,
      (e) => {
        if (e.type === 'done') final = e.content
        onEvent?.(e)
      },
      signal,
    )
    return final
  }

  /**
   * 运行时替换用户工具集(内置工具由中间件贡献,不动)。
   * 重算 allTools = [中间件贡献工具 + userTools] + rebindTools();下一轮 LLM 调用即用新工具集。
   * 不调用 = 现状行为(创建时 tools 固定)。
   */
  function setTools(userTools: StructuredToolInterface[]): void {
    allTools = [...middlewares.flatMap((m) => m.tools || []), ...userTools]
    localizeToolDescriptions(allTools, modelLocale)
    rebindTools()
  }

  /**
   * 运行时切换 LLM 实例(配额耗尽切便宜模型 / 复杂任务切强模型 / 切 provider)。
   * 替换 llm + rebindTools + onLlmChange 回调(供 createChatSdk 重解析模型能力 contextWindow/maxOutputTokens)。
   * 新模型若不支持 tool calling(bindTools 缺失),rebindTools 退回裸 llm —— 工具调用会失效但 agent 不崩。
   */
  function setLlm(newLlm: BaseChatModel): void {
    llm = ensureAnthropicShaping(newLlm) as BaseChatModel // 入参非空 → 原样返回同一实例(类型上剔除 null)
    rebindTools()
    onLlmChange?.(newLlm)
  }

  return {
    invoke,
    stream,
    getState: () => state,
    // getter:setTools/setLlm 后 allTools 重赋值,getter 始终取最新(inspect().tools 动态反映)
    get allTools() { return allTools },
    /** stale-read-invalidation 会话累计失效数(getInfo/inspect 反射;createChatSdk 经 AgentInfo.staleReadsInvalidated 暴露) */
    getStaleReadsInvalidated: () => staleReadsInvalidated,
    /** 模型调用重试/终败会话累计(inspect().llmRetries/llmCallFailures 反射;环境故障 vs SDK 回归的第一判据) */
    getLlmRetries: () => llmRetries,
    getLlmCallFailures: () => llmCallFailures,
    /** A9 观测面:收口门禁会话累计(inspect().gates;page_assertion_gate 键存在性 = S3 装配反射) */
    getGateStats: () => gateStats,
    /** A9 观测面:最近一次拼装的 system 段构成(inspect().systemSegments;dropped = 超预算被 drop) */
    getLastSystemSegments: () => lastSystemSegments,
    /** 会话切换/重置时清零(与 debugLogs 清空同点位调用,防旧会话计数带进新会话;含 stale-read + 重试/终败 + 门禁计数) */
    resetSessionCounters: () => {
      staleReadsInvalidated = 0; llmRetries = 0; llmCallFailures = 0
      for (const k of Object.keys(gateStats)) gateStats[k] = zeroGate()
    },
    setTools,
    setLlm,
    setModelCaps,
    debugLogs,
    // 复用内部权威拼装(base + Σ augmentPrompt),供 getInfo/inspect 收敛为单一真相源(fix-introspection-consistency)
    getEffectiveSystemPrompt: () => buildSystemPrompt(),
  }
}

/** createAgent 返回实例类型别名(E1 API 面收口:供 types/ 对齐导出;结构 = 上述 return 对象) */
export type AgentInstance = ReturnType<typeof createAgent>
