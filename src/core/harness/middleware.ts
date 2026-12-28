/**
 * 中间件契约 —— 对齐 Deep Agents 的 agent middleware
 *
 * 生命周期(createAgent 内执行顺序):
 *   beforeAgent(正序) → 循环{ beforeModel(正序) → wrapModelCall(洋葱) → afterModel(逆序)
 *     → (有 tool_calls) wrapToolCall(洋葱) } → afterAgent(逆序)
 *
 * before 类正序,after 类逆序,wrap 类洋葱(reduceRight 包裹)。
 * 中间件可贡献工具、维护 state 字段、增强 system prompt、包裹模型/工具调用。
 *
 * 错误契约(unify-error-model):**规划中,未实现** —— 中间件抛普通 Error 当前按原状冒泡(fatal 语义);
 *   未来计划在 `wrapToolCall` 执行器实现 `AgentError(recoverable)→feedback` 自动路由(消费 `routeError`,
 *   见 toolError.ts)。当前集成方需自行在中间件 catch 处理。observable 错误(清理/副作用)由各 catch 点
 *   `asAgentError` 归一化不中断。
 */
import type { BaseMessage } from '@langchain/core/messages'
import type { StructuredToolInterface } from '@langchain/core/tools'
import type { HarnessState } from './state'
import type { AgentMessage, StreamEvent } from '../types'
import { ensureToolOutcome } from '../tools/toolError'

/** 模型调用请求 */
export interface ModelRequest {
  messages: BaseMessage[]
  state: HarnessState
}

/** 模型调用响应 */
export interface ModelResponse {
  message: BaseMessage
  toolCalls: Array<{ id?: string; name: string; args: Record<string, unknown> }>
  content: string
  /** 模型流被 abort(用户停止):true 时 content 为已累积的 partial,应保留并结束本轮(不再执行工具) */
  aborted?: boolean
}

/** beforeReturn 钩子上下文:agent 即将返回最终结果前(无 tool_calls 收口处) */
export interface BeforeReturnContext {
  messages: BaseMessage[]
  state: HarnessState
  response: ModelResponse
  /** 日志下沉:写主 debugLogs(verify 对抗审查等用它记录可观察日志) */
  log?: (type: string, data: unknown) => void
}

/**
 * beforeReturn 钩子:agent 即将返回最终结果前(正序)执行。
 * - 返回 feedback 字符串 → 回灌为 user 消息,继续循环(自纠)
 * - 返回 null/undefined → 放行 return
 */
export type BeforeReturnHook = (ctx: BeforeReturnContext) => Promise<string | null> | string | null

/** 中间件返回的 state 更新(last-writer 合并) */
export type StateUpdate = Partial<HarnessState>

/** 工具调用上下文 */
export interface ToolCallContext {
  id: string
  name: string
  args: Record<string, unknown>
  /** 被调用的工具对象(由执行器填充;守卫经 describeToolEffect 取效果,不读 args 提取路径) */
  tool?: StructuredToolInterface
  state: HarnessState
  /** 当前 agent 循环的 abort signal(中间件可据此感知用户停止,如 subagent 透传给子 agent) */
  signal?: AbortSignal
  /** 主循环事件转发(供 spawn 工具把子 agent 进度冒泡到 UI;不进入主 LLM 上下文) */
  emit?: (event: StreamEvent) => void
  /** 日志下沉(供 spawn 工具把子 agent 的 debugLog 转发到主;子日志带 source 标签) */
  logSink?: (entry: any) => void
  /**
   * per-call 注入 bag(CA 并发修复):中间件在 wrapToolCall 往 ctx 写键值,coreExecTool 经
   * RunnableConfig.configurable 透传到工具 fn 第二参(config.configurable.<key>)。
   * 并发工具各持独立 ctx → 闭包单变量互相覆盖的并发缺陷不再(实测 zod 校验重建 args 对象,args 注入通道不可行)。
   * 键名约定 `__pg` 前缀(框架内部标记)
   */
  callConfig?: Record<string, unknown>
}

/** 工具执行结果 */
export interface ToolExecResult {
  content: string
  status: 'done' | 'error'
  /**
   * 结构化成败(structure-tool-outcomes):执行器收口处统一补全 —— 显式上报优先,缺省按 status 与 `ERROR:` 前缀派生。
   * 中间件短路返回的结果同样会补全;框架内所有成败判定只读它(不对 content 做前缀/子串/关键词匹配)。
   * `written` 仅写工具上报:数据真的被改动为真(dryRun / 冲突保留外部 / 被拒为假);不上报的写工具按 ok 推定。
   */
  outcome?: { ok: boolean; code?: string; written?: boolean }
}

export interface Middleware {
  name: string
  /** 该中间件贡献的工具,合并进工具集 */
  tools?: StructuredToolInterface[]
  /** 追加到 system prompt 的段(每轮模型调用前由 createAgent 收集渲染) */
  augmentPrompt?: (state: HarnessState) => string | undefined
  /** 构建上下文前压缩历史消息(summarization 中间件用,链式) */
  compressInput?: (
    messages: AgentMessage[],
  ) => Promise<{ messages: AgentMessage[]; stats?: unknown }> | AgentMessage[]
  /** agent 启动时(正序) */
  beforeAgent?: (state: HarnessState) => StateUpdate | void | Promise<StateUpdate | void>
  /** 每次模型调用前(正序),可更新 state(随后重渲染 system) */
  beforeModel?: (req: ModelRequest) => StateUpdate | void
  /** 包裹模型调用(洋葱,可改 messages / 拦截) */
  wrapModelCall?: (req: ModelRequest, next: (req: ModelRequest) => Promise<ModelResponse>) => Promise<ModelResponse>
  /** 模型返回后(逆序) */
  afterModel?: (res: ModelResponse, state: HarnessState) => StateUpdate | void
  /** 包裹工具执行(洋葱) */
  wrapToolCall?: (ctx: ToolCallContext, next: (ctx: ToolCallContext) => Promise<ToolExecResult>) => Promise<ToolExecResult>
  /** agent 结束时(逆序) */
  afterAgent?: (state: HarnessState) => StateUpdate | void | Promise<StateUpdate | void>
  /** agent 即将返回最终结果前(正序):返回 feedback 触发自纠(回灌 user 消息继续循环);null 放行 return。受 createAgent 的 maxVerifyAttempts 约束 */
  beforeReturn?: BeforeReturnHook
}

// ===== 载体形状(F0b 2026-09-10,拆分前置):工厂把 controller/hooks 以 defineProperty/字面量挂到返回的 Middleware 上 =====
// (duck 通道)。修前装配层全靠 `(mw as any).controller` 消费,改名/改类型零编译反馈;类型化后消费点直读字段。
/** 控制器载体(createSkillsMiddleware/createSubagentsMiddleware 的 controller 通道) */
export interface ControllerCarrier<T> { controller: T }
/** 运行时重配置钩子载体(createSubagentsMiddleware:set/add/remove 后触发 rebind) */
export interface ReconfigureHookCarrier { setReconfigureHook(hook: () => void): void }
/** getController 注入槽载体(htmlSubagent validate/verify 中间件:装配期注入同源 dataOpsController) */
export interface GetControllerCarrier<G extends (getter: never) => unknown = (getter: () => unknown) => void> { _setGetController: G }
/** 运行时 duck 判定型守卫(_setGetController 为可选挂载:仅 validate/verify 中间件带,普通 Middleware 返 false) */
export function hasGetController(m: Middleware): m is Middleware & GetControllerCarrier {
  return typeof (m as Partial<GetControllerCarrier>)._setGetController === 'function'
}

/** 合并 state 更新 */
export function applyUpdate(state: HarnessState, update: StateUpdate | void): HarnessState {
  if (!update) return state
  return { ...state, ...update }
}

/** beforeAgent:正序执行,逐步合并更新 */
export async function runBeforeAgent(middlewares: Middleware[], state: HarnessState): Promise<HarnessState> {
  let s = state
  for (const m of middlewares) {
    if (m.beforeAgent) s = applyUpdate(s, await m.beforeAgent(s))
  }
  return s
}

/** beforeModel:正序执行,逐步合并更新 */
export function runBeforeModel(middlewares: Middleware[], req: ModelRequest): HarnessState {
  let s = req.state
  for (const m of middlewares) {
    if (m.beforeModel) s = applyUpdate(s, m.beforeModel({ messages: req.messages, state: s }))
  }
  return s
}

/** afterModel:逆序执行 */
export function runAfterModel(middlewares: Middleware[], res: ModelResponse, state: HarnessState): HarnessState {
  let s = state
  for (let i = middlewares.length - 1; i >= 0; i--) {
    const m = middlewares[i]
    if (m.afterModel) s = applyUpdate(s, m.afterModel(res, s))
  }
  return s
}

/** afterAgent:逆序执行 */
export async function runAfterAgent(middlewares: Middleware[], state: HarnessState): Promise<HarnessState> {
  let s = state
  for (let i = middlewares.length - 1; i >= 0; i--) {
    const m = middlewares[i]
    if (m.afterAgent) s = applyUpdate(s, await m.afterAgent(s))
  }
  return s
}

/** beforeReturn:正序执行,拼接所有非 null feedback(任一中间件给 feedback 即触发自纠);全 null 返回 null(放行 return) */
export async function runBeforeReturn(middlewares: Middleware[], ctx: BeforeReturnContext): Promise<string | null> {
  const feedbacks: string[] = []
  for (const m of middlewares) {
    if (!m.beforeReturn) continue
    const fb = await m.beforeReturn(ctx)
    if (fb) feedbacks.push(fb)
  }
  return feedbacks.length ? feedbacks.join('\n\n') : null
}

/** wrapModelCall 洋葱包裹(reduceRight,最内层是 core) */
export function composeModelCall(
  middlewares: Middleware[],
  core: (req: ModelRequest) => Promise<ModelResponse>
): (req: ModelRequest) => Promise<ModelResponse> {
  return middlewares.reduceRight<(req: ModelRequest) => Promise<ModelResponse>>(
    (next, m) => (req) => (m.wrapModelCall ? m.wrapModelCall(req, next) : next(req)),
    core,
  )
}

/** wrapToolCall 洋葱包裹 */
export function composeToolCall(
  middlewares: Middleware[],
  core: (ctx: ToolCallContext) => Promise<ToolExecResult>,
): (ctx: ToolCallContext) => Promise<ToolExecResult> {
  // 每层中间件返回前补全 outcome(structure-tool-outcomes / design D1):外层中间件读 next() 的结果时
  // outcome 已在;短路返回的结果(守卫族不调 next)同样经过。执行器收口处再兜一次
  return middlewares.reduceRight<(ctx: ToolCallContext) => Promise<ToolExecResult>>(
    (next, m) => (ctx) => (m.wrapToolCall ? Promise.resolve(m.wrapToolCall(ctx, next)).then(ensureToolOutcome) : next(ctx)),
    core,
  )
}
