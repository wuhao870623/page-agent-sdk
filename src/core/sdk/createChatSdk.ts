/**
 * 框架无关 SDK 入口 —— createChatSdk
 *
 * 组装:harness(createAgent)+ 内置中间件(todos/skills/vfs/memory/permissions)
 *   + 内置工具(数据操作/fetch 文档)+ 用户工具/skills/memory/data
 *   + 持久化(IndexedDB,降级内存;多 agent id 隔离;全局配额/LRU 淘汰)
 * 对外命令式 API:mount(container) / unmount() / send(message) / switchSession()。
 * 内部用 Vue 渲染 ChatDialog(打包进 SDK,使用者无需安装 Vue)。
 *
 * 持久化模型:三层命名空间 DB→agentId→sessionId。
 *   - send() 与 mount()(经 useChat)共享同一响应式 messages 数组(唯一来源)。
 *   - mount 异步:await 持久化恢复 → 构造 agent → 渲染。
 *
 * 共享上下文(shareContext):同 agentId 的多个 createChatSdk 实例可复用同一 AgentCore
 *   (messages/agent/vfsStore/store/todos/memory 全共享 = 「同一 agent 的多个对话框视图」)。
 *   模块级 sharedCores 注册表 + 引用计数;mount/unmount 各自渲染到不同 container。
 */
import { reactive, ref, triggerRef, type Ref } from 'vue'
import { tool, type StructuredToolInterface } from '@langchain/core/tools'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { createAgent } from '../harness/createAgent'
import { asAgentError, outcomeOf } from '../tools/toolError'
import { decorateModelUnavailable } from '../harness/errors'
import { isAbort } from '../harness/retry'
import { z, type ZodType } from 'zod'
import { getSchemaAtPath, schemaHasCodeField, inferWritablePaths, getSchemaTopKeys } from '../tools/schemaUtils'
import { systemPromptHelpers } from '../presets'
import { createTodosMiddleware } from '../harness/todos'
import { createMissionMiddleware } from '../harness/mission'
import { createIntentGuardMiddleware } from '../harness/intentGuard'
import { createResumeNoticeMiddleware } from '../harness/resumeNotice'
import { createFocusMiddleware, captureFocusAnchor } from '../harness/focus'
import { createWorkingMemoryMiddleware } from '../harness/workingMemory'
import { createSkillsMiddleware, type SkillSpec } from '../harness/skills'
import { createMemoryMiddleware } from '../harness/memory'
import { createPermissionsMiddleware, createReadPathPolicy } from '../harness/permissions'
import { createApprovalMiddleware } from '../harness/approval'
import { createHumanConfirmTool, createHumanConfirmMiddleware, HUMAN_CONFIRM_TOOL_NAME } from '../harness/humanConfirm'
import {
  createCheckpointManager,
  createCheckpointMiddleware,
  restoreInPlace,
  type CheckpointManager,
} from '../harness/checkpoint'
import { hasGetController, type Middleware } from '../harness/middleware'
import { createSubagentMiddleware, createSubagentsMiddleware, createSubagentTracker, type SubagentConfig, type SubagentRunState } from '../harness/subagent'
import { createVerifyMiddleware, createWriteBackCheck } from '../harness/verify'
import { createContextInspectorMiddleware } from '../harness/contextInspector'
import { connectAllMcpServers } from '../mcp/connectAll'
import { createSummarizationMiddleware } from '../harness/summarization'
import { buildDataPrompt, buildSystemPrompt } from './promptBuilder'
import { createCodeAssetMiddleware, collectComponentNames } from './codeAssetMiddleware'
import { createComponentLock, resolveTargetComponents, createComponentWriteGuardMiddleware, codeFieldIndexPaths } from './componentLock'
import { createSubtreeWriteGuardMiddleware } from './subtreeGuard'
import { createDelegateNudgeMiddleware } from '../harness/delegateNudge'
import { createBaselineGuardMiddleware } from './baselineGuard'
import { buildDiagnosticsReport, stringifyDiagnosticsReport, type DiagnosticsDataSummary } from './diagnostics'
import { createHtmlSubagent } from './htmlSubagent'
import { isChatModel, resolveLlm, flagInstanceInnerRetries, ensureAnthropicShaping } from './llmResolver'
import { constructLlmFromConfig, constructOpenLlmSync } from '../llm/constructLlm'
import { createConflictManager } from './conflictManager'
import { resolveStorage, resolveDialogConfig } from './optionsResolver'
import { resolveCapabilities } from '../capabilities'
import { createSdkEvents } from './events'
import { createOutcomeNoticeMiddleware } from './outcomeNotice'
import { wireContentTelemetry, type InjectionHint } from '../tools/untrustedContent'
import { resolveContextOptions, PRESET_PRESERVE } from './contextPreset'
import { composeMiddlewareStack } from './middlewareStack'
import { createSessionVars, createSessionLifecycle } from './sessionLifecycle'
import { createToolRebuilder } from './toolAssembly'
import { createImagePipeline, buildImageContentParts } from '../tools/imageInput'
import { createScreenshotTool, createViewImageTool } from '../tools/screenshot'
import { createDomEditTools } from '../tools/domEdit'
import { createHostWatcher, buildHostWatchReason, type HostWatchEvent, type HostWatcherHandle, type HostWatcherTarget, type HostWatchHistory, type HostWatchDocument } from './hostWatcher'
import { createProposalChannel } from './proposals'
import { HumanMessage } from '@langchain/core/messages'
import { createVfs, createVfsMiddleware, VFS_TOOL_NAMES, normalize as normalizeVfsPath, type VfsStore } from '../backends/vfs'
import type { VfsFile, Mission, Focus } from '../harness/state'
import { createDataOps, type DataConfig, type DataOpsController, type ConflictResolution } from '../tools/dataOps'
import { hashValue, watchFieldsHash } from '../tools/jsonUtils'
import { fetchDocTools } from '../tools/fetchDoc'
import { domTools, makeDomInspectSkill, domInspectSkillName, makePageAnalysisSkill, pageAnalysisSkillName, domSearchTool, domInfoTool } from '../tools/domTool'
import { inspectTools } from '../tools/envTool'
import { createBudgetMiddleware } from '../harness/budget'
import { actionsToTools, actionsToInspectInfo } from './actions'
import { createActionOutcomeChannel } from './actionOutcome'
import { selectBuiltinTools } from '../toolsets'
import { createUsageHintsMiddleware } from '../harness/usageHints'
import { invalidatePageReads } from '../harness/readInvalidation'
import { createPageContextMiddleware } from '../harness/pageContext'
import { createResourcesPinMiddleware } from '../harness/resourcesPin'
import { type SessionStore, type SessionSnapshot, type SessionMeta, drainSessionStoreSync, cancelSessionStoreSyncDebounce, subscribeSessionStoreDebug } from '../backends/storage'
import { createSkillStore, type SkillStore, type PersistedSkill } from '../backends/skillStore'
import { makeId } from '../utils/id'
import { resolveModelCaps, MIN_CONTEXT_WINDOW, tableMaxOutputTokens, lowCapsHint } from '../utils/modelCaps'
import { trimMemoryMessagesImpl, composeTrimSummary } from '../utils/rounds'
import { indexSummarize, resolvePromptSoftCap } from '../composables/contextIndex'
import { extractVfsRefs, gcVfsLargeResults } from '../utils/vfsGc'
import { DEFAULT_STREAM_STALL_MS, DEFAULT_STREAM_MAX_DURATION_MS } from '../utils/stallTimeout'
import { createSerialRunner } from '../utils/serialRunner'
import { normalizeUsage } from '../utils/contentParts'
import type { AgentMessage, StreamHandler, AgentInfo, SdkEvent, SdkEventHandler, TokenUsage, BatchResult, BatchProgress, MessageQuote, AgentImage } from '../types'
import { normalizeQuoteText, normalizeQuoteAnchor } from '../tools/quoteInput'
import { hydrateImages, MAX_IMAGES_PER_ROUND } from '../tools/imageInput'
import type { ToolCallContext } from '../harness/middleware'
import { rawRead } from '../utils/rawRead'

import type { LLMConfig, ChatSdkOptions, I18nOptions, DialogConfig, ChatSdk, SendOptions, PendingConflict } from './options'
export type { LLMConfig, SessionOptions, SystemAugmentContext, ChatSdkOptions, I18nOptions, HostWatchConfig, ProposalsConfig, QuickActionItem, DialogConfig, ChatSdk, SendOptions, PendingConflict } from './options'

/** 内存中保留的对话轮数上限(超限压缩为摘要,防 OOM);0 表示关闭 */
const DEFAULT_MAX_MEMORY_ROUNDS = 30


// ===== AgentCore:可被多实例共享的核心上下文 =====
type AgentInstance = ReturnType<typeof createAgent>
type TodosMw = ReturnType<typeof createTodosMiddleware>
type MemoryMw = ReturnType<typeof createMemoryMiddleware>
type MissionMw = ReturnType<typeof createMissionMiddleware>
type WorkingMemoryMw = ReturnType<typeof createWorkingMemoryMiddleware>
type FocusMw = ReturnType<typeof createFocusMiddleware>

export interface AgentCore {
  agentId: string
  store: SessionStore | null
  messages: AgentMessage[]
  vfsStore: VfsStore
  /** SDK 事件监听器集合(sdk.hook 注册;shareContext 时多实例共享同一 core,故合并于此) */
  listeners: Set<SdkEventHandler>
  todosMw: TodosMw
  memoryMw: MemoryMw
  /** mission 中间件实例(switchSession/onClear 调 reset;capabilities.missionAnchor 关闭仍创建但不装载) */
  missionMw: MissionMw
  /** workingMemory 中间件实例(switchSession/onClear 调 reset;capabilities.workingMemory 关闭仍创建但不装载) */
  workingMemoryMw: WorkingMemoryMw
  /** focus 中间件实例(switchSession/onClear 调 reset;capabilities.focus 关闭仍创建但不装载) */
  focusMw: FocusMw
  agent: AgentInstance | null
  initDone: Promise<void>
  /** 当前会话 id(可变;共享时多实例同步) */
  sessionId: string
  /** 引用计数(shareContext 时多实例共用一个 core) */
  refCount: number
  /** MCP client closers(unmount/release 时关闭) */
  mcpClosers: Array<() => Promise<void>>
  /** 已连 MCP server 元信息(getInfo 展示;失败的 server 不进) */
  mcpServers: { name: string; url: string; toolCount: number }[]
  /** 连接失败的 MCP server(握手超时/网络拒连降级;getInfo 反射 + MCP_CONNECT_FAILED 事件,集成方可提示用户) */
  mcpFailed: { name: string; url: string; error: string }[]
  /** 会话级 checkpoint 管理器(未开启 checkpoint → null) */
  checkpoint: CheckpointManager | null
  /** dataOps 控制器(运行时替换配置;dataOps 关闭 → null) */
  dataOpsController: DataOpsController | null
  /** skills 控制器(运行时 setSkills/invalidateSkillCache;skills 关闭 → null) */
  skillsController: import('../harness/skills').SkillsController | null
  /** 卸载 skill 附带工具(setSkills 替换整个列表清全部 / invalidateSkillCache 指定 skill;skill-external-scripts §5) */
  unloadSkillTools?: (name?: string) => void
  /** Agent 信息刷新 tick(setSkills/setData 后 ++);经 ChatDialog 传给 DebugDrawer 触发 agentInfo 重新拉取,实时反映动态 skill/data */
  infoTick: Ref<number>
  /** 乐观锁冲突挂起(等用户决定保留外部/强制覆盖/回退);UI 经此 ref 渲染冲突对话框,无冲突时为 null */
  pendingConflict: Ref<PendingConflict | null>
  /** 待发引用(page-quote;划词捕获/宿主 API 挂起,下一条 send 消费即清;UI chip 与 setQuote/clearQuote 共享。输入区态,切/重置会话不清 —— 同 inputText) */
  pendingQuote: Ref<MessageQuote | null>
  /** 历史会话列表(响应式;switchSession/deleteSession/onClear/init 后自动 refresh;storage 未开启 → []) */
  sessions: Ref<SessionMeta[]>
  /** 刷新历史会话列表到 sessions(内部 switchSession/deleteSession/onClear/init 调;集成方一般无需手动调,直接消费 sessions) */
  refreshSessions: () => Promise<void>
  /** 当前主数据配置(反映运行时替换;供 inspect/verify/getData 读最新状态) */
  liveData: () => DataConfig | undefined
  /** 累计 token 用量(每轮 LLM 调用累加;供 sdk.usage 暴露) */
  usage: import('../types').TokenUsage
  /** 事件分发/外发(经 onEvent + listeners;供 return 对象 importData 等手动发事件复用 + UI 交互如 chip 点击触发 focus_chip_click,集成方可订阅) */
  emit: SdkEventHandler
  applySnapshot(snap: SessionSnapshot): void
  afterRound(): void
  flushStorage(opts?: { sync?: boolean; timeoutMs?: number; syncTimeoutMs?: number }): Promise<void>
  clearCodeReuse(): void
  send(message: string, options?: SendOptions): Promise<string>
  switchSession(sessionId?: string): Promise<string>
  exportSession(sessionId?: string): Promise<Record<string, unknown>>
  importSession(data: unknown): Promise<{ sessionId: string }>
  /** 新建/清空会话:重置内存态 + 新 sessionId + emit session_restored(onClear 调;P0-4 收编,原 onClear 闭包越界引用 buildCore 局部致 ReferenceError) */
  resetSession(): void
  stream: (messages: AgentMessage[], onEvent: StreamHandler, signal?: AbortSignal) => Promise<string>
  /** 添加用户创建的 skill(持久化 + 入 controller;同名覆盖) */
  addSkill(skill: SkillSpec): void
  /** 删除用户创建的 skill(仅删用户创建的);返回是否删除成功 */
  removeSkill(name: string): boolean
  /** 列出用户创建的 skill 名(仅用户创建的,不含集成方 initialSkills) */
  listUserSkills(): string[]
  /** 读取用户创建的 skill 详情(返回 {name, description, content};不存在返回 undefined) */
  getUserSkill(name: string): { name: string; description: string; content: string } | undefined
  /** 实例 unmount 时调;引用计数归零才真销毁(store.dispose + 移出注册表) */
  release(): void
  /** 串行闸(P1-11 fix-data-integrity:建在 core 级,shareContext 多实例共享同一链;send/batch/switchSession/stream 一律经此串行,防共享 state 并发竞态) */
  runSerial: <T>(fn: () => Promise<T>) => Promise<T>
  /** 登记在途流(P1-11:core 级注册表;建内部 controller + 联动外部 signal;返回 controller 与注销函数) */
  trackActive(outer?: AbortSignal): { controller: AbortController; untrack: () => void }
  /** 中止全部在途流(P1-11:core 级注册表;unmount/switchSession/resetSession/release 收口路径调用) */
  abortAllActive(): void
  /** 冲突解决:用户点「保留外部」/「强制覆盖」/「回退」→ 收口挂起的 conflict,工具继续 */
  resolveConflict(action: ConflictResolution['action']): void
  /** 检视 agent 详情(inspect() 与 debug 窗口消费) */
  getInfo(): AgentInfo
  /** 导出诊断报告 JSON 字符串(debugLogs/messages/inspect/usage/conflict/数据摘要聚合;DebugDrawer「复制诊断报告」与集成方排查共用) */
  exportDiagnostics(): string
  /** 读取当前 mission(capture 或 setMission;capabilities.missionAnchor:false → undefined) */
  getMission(): Mission | undefined
  /** 显式设置/覆盖 mission(传 {goal} 重设;传 {goal,criteria} 整体替换;传 {} 清空);capabilities 关时 warn 不抛 */
  setMission(mission: Partial<Mission>): void
  /** 读取当前聚焦焦点(兼容:返回首个;未聚焦 / capabilities.focus:false → undefined) */
  getFocus(): Focus | undefined
  /** 读取全部聚焦焦点(multi-focus;空数组=未聚焦;capabilities.focus:false → []) */
  getFocuses(): Focus[]
  /** 设置聚焦焦点(替换全部;path 经 getSchemaAtPath 校验在 schema 内才可聚焦);非法返回 {ok:false,error};capabilities.focus:false 返回 {ok:false} 不抛 */
  setFocus(focus: Focus): { ok: boolean; error?: string }
  /** 追加聚焦焦点(multi-focus 累积,去重 by path;校验同 setFocus);capabilities.focus:false 返回 {ok:false} */
  addFocus(focus: Focus): { ok: boolean; error?: string }
  /** 移除单个聚焦焦点(by path);capabilities.focus:false → no-op */
  removeFocus(path: string): void
  /** 清除全部聚焦焦点(退出精修模式) */
  clearFocus(): void
  /** 挂「待发引用」(page-quote):下一条 send 附带并消费;空文本 = 清除;文本归一 + 截 2000 */
  setQuote(text: string, source?: string, anchor?: MessageQuote['anchor']): void
  /** 清除待发引用 */
  clearQuote(): void
  /** 撤销全部一次性授权(4.26):清空会话级授权集,后续调用恢复逐次确认;授权随 switchSession/resetSession 自动失效 */
  revokeApprovalGrants(): void
  /** S2 宿主变更通知:SPA 换文/路由切换/tab 切换后调用 —— 流内页面读结果置过期占位 + 下一 invoke 注入一次性重读提示段 */
  notifyHostChange(opts?: { reason?: string }): void
  /** content-proposals:宿主裁决回传(用户点「应用/放弃」后调)→ 出队 + proposal_resolved 事件 + 下轮结局注入;false = id 未知/已裁决 */
  resolveProposal(id: string, outcome: 'applied' | 'discarded', detail?: string): boolean
  /** deferredWrite 动作裁决回传(action-resolve-outcome):结局入队 → 下轮一次性段 + action_resolved 事件;名字键/幂等/严格罩 deferredWrite 名集 */
  resolveAction(name: string, outcome: 'applied' | 'discarded', detail?: string): boolean
  /** content-proposals:只读状态投射(未配置 proposals 恒 null) */
  getProposals(): { pending: Array<{ id: string; summary: string; createdAt: number; added: number; removed: number }>; applied: number; discarded: number; lastResolved: { id: string; outcome: 'applied' | 'discarded'; summary: string; detail?: string; at: number } | null } | null
  /** 运行时替换用户工具集(内置不动);立即 rebind + infoTick 刷新 */
  setTools(tools: StructuredToolInterface[]): void
  /** 运行时追加用户工具(去重 by name) */
  addTool(tool: StructuredToolInterface): void
  /** 运行时移除用户工具(by name;内置不动);返回是否移除成功 */
  removeTool(name: string): boolean
  /** 运行时切换 LLM(BaseChatModel 或 LLMConfig);rebind + 重解析能力 + infoTick */
  setLlm(llm: BaseChatModel | LLMConfig): void
  /** 运行时更新 memory;支持 string 与同步/异步函数 */
  setMemory(source: string | (() => string | Promise<string>)): void
  /** 重新求值当前 memory 函数 source;返回最新文本 */
  refreshMemory(): Promise<string>
  /** 运行时替换预声明子 agent 列表(重新生成委派工具 + rebind) */
  setSubagents(configs: SubagentConfig[]): void
  /** 运行时追加预声明子 agent */
  addSubagent(config: SubagentConfig): void
  /** 运行时移除预声明子 agent(by id);返回是否移除成功 */
  removeSubagent(id: string): boolean
  /** 运行中子 agent 列表(观察层;空=无在跑;capabilities.subagent 关闭 → 空数组) */
  getActiveSubagents(): SubagentRunState[]
  /** 子 agent 委派历史(观察层 getter;LRU≤20,最新在前) */
  readonly subagentHistory: SubagentRunState[]
  /** 批处理(automation):逐任务跑 agent,每任务前 checkpoint,任务间错误隔离 */
  batch(tasks: string[], onProgress?: (p: BatchProgress) => void, signal?: AbortSignal): Promise<BatchResult[]>
}

/**
 * 依赖反转契约:把 UI 渲染(ChatDialog 挂载)从 createChatSdk 解耦为可注入实现。
 * 主入口(index.ts)注入 mountChatDialog(含 UI);headless 入口(index.headless.ts)不注入(不含 UI)。
 *
 * _createChatSdk 在 mount() 时构造此 ctx 传给 mounter —— core 直接传入(避免在 ctx 枚举 30+ props 字段致漂移),
 * 其余为渲染所需最小集(streaming/runSerial/hide/unmount/onDialogUnmounted)。
 */
export interface DialogMountContext {
  el: HTMLElement
  /** 直接传 core,mounter 内部从 core.* 读全部 props(InfoTick/pendingConflict/sessions/skillsController...) */
  core: AgentCore
  dialogCfg: DialogConfig
  /** 调试入口门控(「更多」菜单调试项 + 日志 badge;true = options.debug) */
  debug: boolean
  /** 国际化配置(顶层 i18n 透传 → ChatDialog props;文案包 + formatTime/autoTitle 语言) */
  i18n?: I18nOptions
  streaming: boolean
  /** 实例级操作串行化器(会话切换等经此防并发 state 竞态);传给 ChatDialog 会话管理回调 */
  runSerial: <T>(fn: () => Promise<T>) => Promise<T>
  /** 传给 ChatDialog onClose:抽屉模式关 → hide(保留 agent/历史/生成进程) */
  hide: () => void
  /** 传给 ChatDialog onClose:非抽屉关 → unmount */
  unmount: () => void
  /** 退出动画完成后回调(createChatSdk 闭包内 = dialogController 置 null + core.release()) */
  onDialogUnmounted: () => void
}

/** mounter 返回的 UI 生命周期控制器;createChatSdk 闭包持 dialogController 并委托 mount/unmount/show/hide */
export interface DialogController {
  /** 启动退出动画;transitionend/320ms 兜底后调 ctx.onDialogUnmounted */
  unmount(): void
  /** 移除 .chat-dialog/.chat-mask 的 cs-hidden */
  show(): void
  /** 添加 cs-hidden(opacity:0 + visibility:hidden) */
  hide(): void
}

/** 依赖反转口:UI 渲染(ChatDialog 挂载 + props 透传 + 退出动画 + show/hide class 切换)的可注入实现 */
export type DialogMounter = (ctx: DialogMountContext) => DialogController

/** shareContext 注册表:agentId → AgentCore(同页同 id 复用) */
const sharedCores = new Map<string, AgentCore>()

/**
 * 数据写工具名 → operation 映射(供 onEvent 的 data_change 推断操作类型)。
 * 非数据写工具返回 null。write 高层入口按 args 推断(del→delete,patch/patches→edit,否则 set;
 * dryRun 显式不落地 → 不发);eval_script 仅 transform 模式落地主数据(query 只读不发);
 * draft_commit 走 commitSetToBind、resource_update setByPath 同步 verbatim 真值进 bind,均为 bind 写。
 * (修前漏发:eval_script transform / draft_commit / resource_update 改了 bind 却无 data_change →
 * 非 reactive bind 宿主依赖 data_change 驱动重渲染〔page-demo :key=tick〕,数据变了页面不动
 * —— 2026-08-26 用户实测「打乱布局没变化」)
 */
function matchDataOp(name: string, args?: any): 'set' | 'edit' | 'delete' | 'restore' | null {
  if (name === 'restore_data') return 'restore'
  if (name === 'write') {
    if (args?.dryRun) return null // 探演不落地(优先级最高:del/patch 组合的 dryRun 同样不发)
    if (args?.del) return 'delete'
    if (args?.patch || args?.patches) return 'edit'
    return 'set'
  }
  if (name === 'eval_script') return args?.mode === 'transform' ? 'edit' : null
  if (name === 'draft_commit') return 'edit'
  if (name === 'resource_update') return 'edit'
  return null
}

/** 委派类工具(子 agent 执行入口):子 agent 的数据写发生在这些工具内部,主循环侧无独立工具调用可匹配 */
function isDelegationTool(name: string): boolean {
  return name === 'spawn_agent' || name === 'spawn_agents' || name.startsWith('use_')
}

/**
 * 内部事件中间件:把常用时机经 onEvent 外发给集成方。
 * - wrapToolCall:数据写工具(write 四意图 / restore_data / eval_script transform / draft_commit / resource_update)
 *   执行后发 data_change(operation/value);
 *   委派类工具(spawn_agent / spawn_agents / use_<id>)成功收口后也补发 —— 子 agent 写 data(如 html 子 agent 写 code 字段)
 *   经主循环的 use_<id> 内部落地,非 reactive bind 宿主只监听 data_change 时无从感知刷新(修前漏发)
 * - afterModel:每轮 LLM 调用后提取 usage 累加到 core.usage,发 usage 事件(单轮 + 累计)
 * - afterAgent:每轮 agent 结束发 message_update(消息数)
 * stream 事件(round_start/text/tool_call/done 等)由 core.stream 包装层转发(见下)。
 */
function createSdkEventMiddleware(emit: SdkEventHandler, messages: AgentMessage[], liveData: () => DataConfig | undefined, usage: TokenUsage): Middleware {
  let roundCounter = 0
  return {
    name: 'sdk-events',
    wrapToolCall: async (ctx: ToolCallContext, next) => {
      const result = await next(ctx)
      const op = matchDataOp(ctx.name, ctx.args)
      // team-audit P2#8:失败写不发 data_change —— dataOps 业务失败(SCHEMA_INVALID/PATH_DENIED/VERSION_CONFLICT/
      // freeze 拒绝)不 throw 而返回 `ERROR: {...}` 字符串且到达此处时 status 恒 'done'。
      // structure-tool-outcomes 起成败只读 outcome(执行器收口已补全),不再对 content 做前缀匹配。
      // operation 语义收敛为「数据已落地」;dryRun 不发(4.4.1)保持不变。
      const failed = !outcomeOf(result).ok
      if (op && !failed) {
        emit({ type: 'data_change', operation: op, value: liveData()?.bind } as any)
      } else if (result.status === 'done' && !failed && isDelegationTool(ctx.name)) {
        // 委派工具内部可能改 data(读多写少,误报仅多一次无害刷新;operation 统一 edit;失败委派同口径不发)
        emit({ type: 'data_change', operation: 'edit', value: liveData()?.bind } as any)
      }
      return result
    },
    afterModel: (res) => {
      // 从 LLM 响应消息提取 usage 归一(normalizeUsage:OpenAI/DeepSeek additional_kwargs.usage + Anthropic response_metadata.usage + camelCase 兼容;
      // fix-main-sub-isolation P1-17a:与子栈 sub-usage 中间件共用同一归一函数)
      const roundUsage = normalizeUsage(res.message)
      if (roundUsage) {
        usage.prompt_tokens = (usage.prompt_tokens ?? 0) + (roundUsage.prompt_tokens ?? 0)
        usage.completion_tokens = (usage.completion_tokens ?? 0) + (roundUsage.completion_tokens ?? 0)
        usage.total_tokens = (usage.total_tokens ?? 0) + (roundUsage.total_tokens ?? 0)
        // reasoning 是 completion 子集,单独累计(有值才携带,不占位不加数;invokeUsage 预算判定不涉此字段)
        if (roundUsage.reasoning_tokens) usage.reasoning_tokens = (usage.reasoning_tokens ?? 0) + roundUsage.reasoning_tokens
        roundCounter++
        emit({ type: 'usage', round: roundCounter, usage: roundUsage, cumulative: { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens, total_tokens: usage.total_tokens, ...(usage.reasoning_tokens ? { reasoning_tokens: usage.reasoning_tokens } : {}) } })
      }
    },
    afterAgent: async () => {
      emit({ type: 'message_update', count: messages.length })
    },
  }
}

/** setFocus/addFocus 共享的 path 校验(4 道:useFocus 守卫 / path 非空 / schema 存在 / getSchemaAtPath 命中)。
 *  返回 {ok:true} 或 {ok:false,error};debug 模式各拒绝路径 console.warn 防静默(schema 拒绝最易踩坑:数组须 z.array 包裹,裸 discriminatedUnion 致 getSchemaAtPath 降级返 null)。 */
function validateFocusInput(
  focus: Focus,
  op: string,
  useFocus: boolean,
  getSchema: () => ZodType | null | undefined,
  debug?: boolean,
): { ok: true } | { ok: false; error: string } {
  if (!useFocus) {
    if (debug) console.warn(`[page-agent-sdk][focus] capabilities.focus 关闭,${op} 忽略`)
    return { ok: false, error: 'capabilities.focus 关闭' }
  }
  if (!focus || !focus.path) {
    if (debug) console.warn(`[page-agent-sdk][focus] ${op} 拒绝:path 必填且非空`)
    return { ok: false, error: 'path 必填且非空' }
  }
  const schema = getSchema()
  if (!schema) {
    if (debug) console.warn(`[page-agent-sdk][focus] ${op} 拒绝:当前无主数据 schema`)
    return { ok: false, error: '当前无主数据 schema,无法聚焦' }
  }
  if (!getSchemaAtPath(schema, focus.path)) {
    if (debug) console.warn(`[page-agent-sdk][focus] ${op} 拒绝:path "${focus.path}" 不在 schema 内(getSchemaAtPath 返 null;数组组件须 z.array(...) 包裹,裸 discriminatedUnion/Union 会降级)`)
    return { ok: false, error: `path "${focus.path}" 不在 schema 内` }
  }
  return { ok: true }
}

/** 构建一个独立的核心上下文(含持久化恢复 + agent 构造 + 操作函数) */
function buildCore(options: ChatSdkOptions, agentId: string, hostWatchState?: { enabled: boolean; url: boolean; pushState: boolean; title: boolean; autoNotified: number }): AgentCore {
  // ===== 累计 token 用量(每轮 LLM 调用经 sdk-events 中间件 afterModel 提取累加;供 sdk.usage 暴露 + onEvent('usage') 单轮外发) =====
  const usage: TokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  // ===== 乐观锁冲突人工介入(dataOps 写入时检测到主数据已被外部改过 → 挂起等用户决定保留外部/强制覆盖/回退) =====
  // ===== 乐观锁冲突人工介入管理器(emit getter 延迟求值:emit 在下方 listeners 后定义,set 运行时才调) =====
  const conflictMgr = createConflictManager(() => emit, () => options.conflictPolicy ?? 'ask', () => core.agent?.debugLogs?.value)
  // Agent 信息刷新 tick:setSkills/setData 等运行时变更后 ++,经 ChatDialog 传给 DebugDrawer 触发 agentInfo 重新拉取(实时反映动态 skill/data)
  const infoTick = ref(0)

  // ===== 持久化(默认关闭;赋值后端字符串或配置对象开启)=====
  /**
   * 初始化期的 debugLogs 留痕:会话恢复降级/存储事件发生在 agent 构造之前,直接 push 不进 debugLogs ——
   * 先缓冲,agent 建好后补写(声明前移到 store 订阅之前,storage-backend-hardening)。
   */
  const initLogs: Array<{ timestamp: number; type: 'middleware'; data: Record<string, unknown> }> = []
  const store = resolveStorage(options.storage)
  if (store) {
    if (options.debug) store.onEvent((e) => console.log('[page-agent-sdk][storage]', e))
    // 存储事件统一接入:quota/degraded/evicted/write_failed 写 debugLogs(stage storage_*) + 外发 SdkEvent storage(不含高频 flush)
    store.onEvent((e) => {
      if (e.type === 'flush') return
      let entry: { timestamp: number; type: 'middleware'; data: Record<string, unknown> } | undefined
      if (e.type === 'quota') {
        entry = { timestamp: Date.now(), type: 'middleware', data: { stage: 'storage_quota', sessionBytes: e.sessionBytes, limit: e.limit === Infinity ? 'Infinity' : e.limit } }
      } else if (e.type === 'degraded') {
        entry = { timestamp: Date.now(), type: 'middleware', data: { stage: 'storage_degraded', reason: e.reason } }
      } else if (e.type === 'evicted') {
        entry = { timestamp: Date.now(), type: 'middleware', data: { stage: 'storage_evicted', agentId: e.agentId, sessionId: e.sessionId, bytes: e.bytes } }
      } else if (e.type === 'write_failed') {
        entry = { timestamp: Date.now(), type: 'middleware', data: { stage: 'storage_write_failed', target: e.target, agentId: e.agentId, sessionId: e.sessionId, kind: e.kind, error: e.error, ...(e.timeout ? { timeout: true } : {}) } }
      }
      if (entry) {
        if (core.agent?.debugLogs) core.agent.debugLogs.value.push(entry)
        else initLogs.push(entry)
      }
      try { emit({ type: 'storage', event: e } as unknown as SdkEvent) } catch { /* 事件面异常不炸存储通道 */ }
    })
  }

  // ===== 模型能力 + 摘要 LLM invoke(统一由 resolveLlm 解析;声明优先 > model 名查表 > 缺省)=====
  // let modelCaps:setLlm 后经 onLlmChange 重解析(影响 offload 阈值/压缩触发/maxTokens 缺省)
  const { modelCaps: initialModelCaps, summaryLlmInvoke, titleLlmInvoke, compressDecisionInvoke } = resolveLlm(options)
  let modelCaps = initialModelCaps
  if (options.debug) console.log('[page-agent-sdk][modelCaps]', modelCaps)
  // harden-context-resilience:最小窗口校验(<200K throw,排除小窗口模型;设计假设 ≥200K)
  if (modelCaps.contextWindow < MIN_CONTEXT_WINDOW) {
    throw new Error(
      `[page-agent-sdk] 模型上下文窗口 ${modelCaps.contextWindow} 小于最小支持 ${MIN_CONTEXT_WINDOW}(需 ≥200K 窗口模型,如 GLM-5.2/Claude/Kimi/Qwen-1M/DeepSeek-v4)`,
    )
  }
  // low-caps-hint(2026-08-28):上下文已有 200K 硬闸,此处主要提示**输出维度**低于基线(<32K)——
  // 典型形态:网关模型名不匹配能力表 + 未显式配 maxTokens → 请求不带 max_tokens 落 provider/网关缺省(常 4K),
  // 静默低输出是复杂任务最隐蔽的瓶颈。装配期 warn 一次,集成方必见(实测 flash 整页生成撞 4K 截断即此形态)
  {
    const llmOpt = options.llm as unknown
    const modelName = isChatModel(llmOpt) ? ((llmOpt as any).model ?? (llmOpt as any).modelName ?? '') : ((llmOpt as LLMConfig).model ?? '')
    const reqMax = isChatModel(llmOpt)
      ? ((llmOpt as any).maxTokens ?? modelCaps.maxOutputTokens)
      : ((llmOpt as LLMConfig).maxTokens ?? tableMaxOutputTokens((llmOpt as LLMConfig).model) ?? modelCaps.maxOutputTokens)
    const hint = lowCapsHint(modelName || undefined, modelCaps, reqMax)
    if (hint) console.warn(hint)
  }
  // recall-and-trim-llm 方向2:trim 异步 LLM 增强的配置门 + preserveSet(复用于 summarization 装配,消除重复 resolveContextOptions 调用)
  const resolvedCtxOpts = resolveContextOptions(options, modelCaps.contextWindow)
  const enableTrimLlm = resolvedCtxOpts.enableLLMSummary !== false
  const trimPreserveArr: string[] =
    (options.contextOptions && (options.contextOptions as any).preserveLastToolResults) ??
    PRESET_PRESERVE[options.contextPreset ?? 'auto']
  const trimPreserveSet = new Set<string>(trimPreserveArr)
  // 当前 LLM 实例/配置:setLlm 后更新(inspect().model 读最新);主 LLM 实例化由 createAgent/setLlm 处理
  let currentLlm: BaseChatModel | LLMConfig = options.llm
  if (options.debug && !summaryLlmInvoke) console.warn('[page-agent-sdk][summarization] 未构造 llmInvoke(apiKey 缺失?),摘要回退零成本索引摘要')

  // ===== 共享 messages(send/mount 唯一来源)=====
  const messages = reactive<AgentMessage[]>([])

  // ===== vfs + 中间件(保留可 reset 的引用以便恢复注入)=====
  const vfsStore = createVfs(options.vfs?.initialFiles, {
    persist: store
      ? { save: (files: Record<string, VfsFile>): void => {
          sl.persistSave({ vfs: files })   // fire-and-forget 统一出口(吞错防 unhandled rejection;函数声明提升,定义在后可调用)
        } }
      : undefined,
    maxBytes: options.vfs?.maxBytes,
    poolBytes: options.vfs?.poolBytes,
  })

  const todosMw = createTodosMiddleware([], { maxPlanRevisions: options.maxPlanRevisions })
  const missionMw = createMissionMiddleware()
  // 问句意图守卫(instruction-adherence B):逐消息动态定性,防问句被误路由成操作(长对话实测事故驱动)。
  // 默认开无开关(3.30/3.31 配置面收敛方向);pin 段跨压缩存活;onHit 留痕去重(闭包引用 core,运行时已初始化)
  const intentGuardMw = createIntentGuardMiddleware((preview) => {
    core.agent?.debugLogs?.value?.push({ timestamp: Date.now(), type: 'middleware', data: { stage: 'intent_guard', preview } })
  })
  // 会话恢复提示(resume-notice):恢复非空历史(刷新/切会话)后的首轮注入「数据可能已变,先核实再断言已完成」。
  // 实测事故:生成完成未保存 → 刷新回退,但会话恢复的 todos 全 completed → 用户「重新生成」agent 直接答「完毕」。
  // markResumed 由 applySnapshot(唯一灌入历史入口)触发;一次性,afterAgent 清除。默认开无开关(同 intentGuard)
  const resumeNoticeMw = createResumeNoticeMiddleware(() => {
    core.agent?.debugLogs?.value?.push({ timestamp: Date.now(), type: 'middleware', data: { stage: 'resume_notice' } })
  })
  // 方案确认留痕(save-and-plan-gates 3c):RHC 带 options 的方案被用户点选 → 记录(时间戳+question 摘要+选择);
  // 供 ApprovalBar 上下文提示行(本会话已确认过方案)+ bulk-change-guard 豁免(三 change 公共接口)。
  // 随 SessionSnapshot 持久化(editor storage:'indexed' 跨刷新恢复会话,内存态刷新即丢会断豁免链);切/重置会话清除。
  // 口径:仅方案类确认记录 —— 单组件删除确认(true/false)不写入(评审 2-5:防低敏感确认烧掉批量门禁豁免)
  // F2a:会话级可变状态收敛单对象(散 let 跨作用域赋值是 P0-4 根因形态;详见 sdk/sessionLifecycle.ts)
  const sessionVars = createSessionVars()
  // flow-robustness P1#3:approval/humanConfirm 中间件本体默认 30s 无响应自动拒(全路径统一,替代原 send/batch
  // 事件级 approvalWatch)。响应方接管机制:事件携带 hold(),内置 UI(useChat)收到即调 → 计时取消、无限等人;
  // 无人调 hold(headless 任意入口 / send·batch / streaming:false 裸 invoke —— approval_request 不外发,
  // 这些路径集成方无法应答)→ 30s 自动拒 + observable。approval.timeoutMs 显式覆盖:正值生效;
  // Infinity/负数 = 关(stream onEvent 自建确认通道的集成方留口)。
  // emit 延迟求值(同 conflictMgr 模式:emit 在下方定义,中间件运行时才调)。
  const rawApprovalMs = options.approval?.timeoutMs
  const approvalNoRespMs =
    rawApprovalMs !== undefined && Number.isFinite(rawApprovalMs) && rawApprovalMs > 0 ? rawApprovalMs
    : rawApprovalMs !== undefined && (!Number.isFinite(rawApprovalMs) || rawApprovalMs < 0) ? 0
    : 30_000
  const onApprovalAutoReject = (info: { toolName: string; waitedMs: number }): void => {
    emit({ type: 'error', message: `确认请求(${info.toolName})${Math.round(info.waitedMs / 1000)}s 无响应已自动拒绝 —— 当前路径无 UI 响应方;可传 approval.timeoutMs 调整(Infinity = 无限等)`, severity: 'observable', code: 'APPROVAL_AUTO_REJECTED', context: info } as any)
  }
  const humanConfirmMw = createHumanConfirmMiddleware((record) => {
    sessionVars.lastPlanConfirmation = record
    sl.persistSave({ planConfirmation: record })
    core.agent?.debugLogs?.value?.push({ timestamp: Date.now(), type: 'middleware', data: { stage: 'plan_confirmation', summary: record.summary, choice: record.choice } })
  }, { timeoutMs: approvalNoRespMs, onAutoReject: onApprovalAutoReject })
  // 上下文聚焦(focus-context):指定组件精修,目标/视野/范围三层收敛。getSchema 延迟引用 liveData(适配 setData 运行时替换,同 checkpointMgr.getData 模式)
  // 焦点变更统一 emit focus_change(所有入口:API/agent 工具/dialog chip/reset;闭包引用 emit,运行时已初始化)
  const focusMw = createFocusMiddleware({ getSchema: () => liveData()?.schema, getBind: () => liveData()?.bind, onChange: (focuses) => emit({ type: 'focus_change', focuses }) })
  // A1 focus-anchor(4.9.2):焦点入栈统一捕获元素稳定锚(最近数组元素祖先 __pgId,codeAsset 模式 SDK 注入);
  // 非 codeAsset 数据恒 undefined → 原对象透传,零行为面。五个入栈点共用(API setFocus/addFocus、工具 set_focus/add_focus、applySnapshot 恢复)
  const anchoredFocus = (f: Focus): Focus => {
    const pgId = captureFocusAnchor(liveData()?.bind, f.path)
    return pgId ? { ...f, pgId } : f
  }
  const workingMemoryMw = createWorkingMemoryMiddleware()
  const memoryMw = createMemoryMiddleware(options.memory || '')
  // memory 为函数(同步/异步)时,后台预求值,首次 beforeAgent 前尽量就绪(不阻塞 mount)
  if (typeof options.memory === 'function') void memoryMw.refresh()

  // agent 实例引用 holder(checkpoint manager 需读 agent.getState 取 todos,但 agent 在 initDone 内才创建;闭包延后读取)
  const agentRef: { current: any } = { current: null }

  // data:单主对象配置(schema + bind 直连,工具直接读写 bind,不挂 window;集成方按需自己挂 window)
  const finalDataConfig: DataConfig | undefined = options.data
    ? { ...options.data, description: options.data.description ?? '主数据对象' }
    : undefined

  // HTML 子 agent 自动装配(3.9+,浏览器端页面搭建主场景开箱即用,无开关):
  // 无显式 html 子 agent + subagent 能力开 + schema 推断命中「数组元素含 code 字段」→ 自动加一个默认
  // createHtmlSubagent()(vfs 工作副本 + 格式校验 + 增量 commit + 委派编排全套,info 留痕)。
  // 显式 createHtmlSubagent(...) 优先不重复装;无 code 数组(纯数据应用)零变化;
  // 推断不出的形态(顶层 code 字段/开放 schema)不装 → 主 agent 自己写(降级直写编排)。
  const autoHtmlAgent = !(options.subagents ?? []).some((s) => (s as SubagentConfig)._codeAsset)
    && resolveCapabilities(options.capabilities).subagent
  let declaredSubagents: SubagentConfig[] | undefined = options.subagents
  if (autoHtmlAgent && finalDataConfig?.schema && inferWritablePaths(finalDataConfig.schema).length) {
    declaredSubagents = [...(options.subagents ?? []), createHtmlSubagent()]
    console.info('[page-agent-sdk] 检测到 schema 含代码组件数组(如 components[].code),已自动装配 HTML 代码子 agent(委派编排 + vfs 工作副本 + 格式校验 + 增量 commit)。需定制(codeField/formatCheck/craftNotes 等)请显式传 createHtmlSubagent(...)')
  }

  // code-as-data-asset:检测 htmlSubagent 单模式(_codeAsset 标记)→ 提取 pgIdPaths(schema extend 加 __pgId + afterWrite 补)/ largeTextPaths(主 scope read 摘要挡代码灌主上下文)
  // 装配期识别(集成商 createHtmlSubagent 时设标记;本工厂调用时 data 尚未传,故延迟到此处)
  const allCodeAssetConfigs = (declaredSubagents ?? []).filter(
    (s): s is SubagentConfig & { _codeAsset: NonNullable<SubagentConfig['_codeAsset']> } => !!s._codeAsset,
  )
  // writablePaths 装配期推断:工厂调用时 schema 尚未传,未传 writablePaths(空数组)在此回填。
  // 就地回填 config 对象 → 下方 pgIdPaths/largeTextPaths 与 subagentsForAssemble(middleware)三处下游自然拿回填值。
  // 推断不出(开放 schema/嵌套容器/点路径 codeField)→ warn + 剔除该子 agent(优雅降级,不 throw):
  //   preset 默认注入(pageBuilder)或集成方空调用时,schema 无 code 数组 = 该能力不适用,不该崩整个集成;
  //   剔除后编排注入自然走「无 html agent」分支(schema 另有顶层 code 字段 → 降级直写 fallback),行为自洽。
  //   「宁失败不猜错路径」不受损 —— 不猜路径,只不装不适用的能力,console.warn 留痕。
  const droppedCodeAsset = new Set<SubagentConfig>()
  for (const s of allCodeAssetConfigs) {
    if (s._codeAsset.writablePaths.length) continue
    const inferred = inferWritablePaths(finalDataConfig?.schema, s._codeAsset.codeField)
    if (inferred.length) {
      s._codeAsset.writablePaths = inferred
      // 同步 SubagentConfig 顶层 writablePaths(spawn 自授剥离写工具后经它授予写权限)
      if (Array.isArray(s.writablePaths)) s.writablePaths = inferred
      // 重建 systemPrompt/skill 示例路径:工厂调用时 root 未知用 'components' 占位,推断回填后
      // 按 real root 重建,防占位示例误导非 components 命名(blocks/sections 等)的集成(手搓 config 无钩子,防御跳过)
      ;(s as any)._rebuildCodeAssetPaths?.(inferred[0])
      console.info(`[page-agent-sdk][createHtmlSubagent] 未传 writablePaths,已从 schema 推断: [${inferred.map((p) => `'${p}'`).join(', ')}]`)
    } else {
      console.warn('[page-agent-sdk][createHtmlSubagent] 未能从 schema 推断 writablePaths(开放 schema(z.any()/z.record())/嵌套容器(如 sections[].children[])/点路径 codeField(如 props.html_code)不支持自动推断),已跳过该 html 子 agent(整体不受影响);如确需代码资产机制(vfs + 格式校验 + 增量 commit),请显式传 writablePaths(代码组件 data 区,如 [\'components\'])')
      droppedCodeAsset.add(s)
    }
  }
  const codeAssetConfigs = droppedCodeAsset.size ? allCodeAssetConfigs.filter((s) => !droppedCodeAsset.has(s)) : allCodeAssetConfigs
  // effective 列表 = 剔除被跳过子 agent 后的实际装配面(subagentsForAssemble / inspect 反射同源)
  const effectiveSubagents = droppedCodeAsset.size
    ? (declaredSubagents ?? []).filter((s) => !droppedCodeAsset.has(s))
    : declaredSubagents
  const hasCodeAsset = codeAssetConfigs.length > 0
  const codeAssetPgIdPaths = codeAssetConfigs.flatMap((s) => s._codeAsset.writablePaths)
  const codeAssetLargeTextPaths = codeAssetConfigs.flatMap((s) => s._codeAsset.writablePaths.map((wp) => `${wp}.${s._codeAsset.codeField}`))

  // 会话级 checkpoint(默认关;传 options.checkpoint 开启):每轮自动存 + 一键回滚到上次正常时
  const checkpointOpts = options.checkpoint
  const useCheckpoint = checkpointOpts !== undefined && checkpointOpts !== false
  const checkpointMgr: CheckpointManager | null = useCheckpoint
    ? createCheckpointManager({
        getData: () => liveData()?.bind,  // 单对象 data 模式:快照/回滚主数据 bind(getter 适配 sdk.setData 运行时替换)
        consumeDataDirty: () => dataOpsController?.consumeDataDirty?.() ?? true,  // bind 脏标记增量(dataOpsController 在下方声明,闭包延迟引用同 getData→liveData;无 controller 返 true=整体 clone 向后兼容)
        slotPaths: finalDataConfig ? [''] : [],
        vfsStore,
        todosMw,
        getTodos: () => agentRef.current?.getState?.()?.todos ?? [],
        messages,
        maxCheckpoints:
          checkpointOpts && typeof checkpointOpts === 'object' ? checkpointOpts.maxCheckpoints : undefined,
        // 回滚后 bind 已回退:workingMemory 的 lastHashes 是回退前的 hash,清掉(dropped 定位 path 可保留)
        onRestore: () => workingMemoryMw.clearHashes(),
      })
    : null
  const checkpointAuto = !checkpointOpts || typeof checkpointOpts !== 'object' || checkpointOpts.auto !== false

  // 内置能力开关(默认全开;false 则对应中间件/工具不装载)
  const caps = resolveCapabilities(options.capabilities)  // 单一解析(消除 !==false/===true 混;opt-in/out 经注册表 defaultOn,requires 表达依赖)
  const useDataOps = caps.dataOps
  const useDraft = caps.draftWrite  // draft_write/commit 分块构建大 JSON(opt-in,默认关;需 dataOps + vfs)
  const useAutomation = caps.automation  // 无人值守自动化(预算闸+错误恢复;opt-in,最远)

  // 最终 systemPrompt 的 base 段(不含数据段):用户 systemPrompt(或默认)+ 可选 reliableWriteRules 追加,统一由 buildSystemPrompt 处理
  // 数据段移交 dataHint 中间件每轮从 liveData() 动态重算(修 setData 不同步 Bug);inspect 与 createAgent 共用 baseSystemPrompt 保持一致
  // dialog-i18n Phase 2:locale='en-US' 时默认 prompt/追加规则段用英文版(与 UI 同语言;自定义 systemPrompt 不受影响)
  // 4.16 能力感知默认身份:传 dataOps/domInspect/screenshot —— dataOps:false 时默认身份不再是「JSON 操作助手」、
  // 也不追加写入规则(写入工具不在池,勿教不存在的工具);screenshotCapable 在此前置(只依赖 caps/modelCaps/options)
  const screenshotCapable = caps.domInspect && (modelCaps.vision === true || typeof options.images?.describe === 'function')
  const baseSystemPromptRaw = buildSystemPrompt({
    ...options,
    locale: options.i18n?.locale,
    dataOps: useDataOps && !!finalDataConfig,
    domInspect: caps.domInspect === true,
    screenshot: screenshotCapable,
  })
  // 主 agent 编排自适应注入(集成方零配置):有 html 子 agent→委派编排 / 无 agent+schema 有 code 字段→自己写编排+warn / 无 code 字段→不注入
  let baseSystemPrompt = baseSystemPromptRaw
  if (hasCodeAsset) {
    // 有 html 子 agent:注入委派编排(每个 codeAsset 子 agent 的 orchestratorPrompt,含正确 use_<id>);opt-out(_codeAsset.orchestratorPrompt 缺)跳过
    const orch = codeAssetConfigs.map((s) => s._codeAsset.orchestratorPrompt).filter(Boolean).join('\n\n')
    if (orch) baseSystemPrompt += '\n\n' + orch
  } else if (finalDataConfig?.schema && schemaHasCodeField(finalDataConfig.schema)) {
    // 无 html 子 agent + schema 静态扫到 code 字段:注入「自己写」降级编排 + warn(开放 schema z.any() 扫不到时,集成方 opt-in spread systemPromptHelpers.htmlDirectWriteFallback)
    baseSystemPrompt += '\n\n' + systemPromptHelpers.htmlDirectWriteFallback
    console.warn('[page-agent-sdk] 检测到 schema 含 code 字段但未注册 html 子 agent:已自动注入「主 agent 自己写 HTML」编排(code 作普通字段直接 write,无 vfs 工作副本 / 无格式校验门禁)。如需代码资产机制(vfs + 格式校验 + 增量 commit + 主上下文 code 摘要),注册 createHtmlSubagent;若确为降级意图可忽略。')
  }

  // 工具:数据操作 + 文档抓取 + 用户自定义(子 agent 中间件据此筛选只读子集)
  // dataOps/fetch 可经 capabilities 关闭(默认开,保持零配置;关则不进工具池,省 token/上下文);筛选经纯函数 selectBuiltinTools(可单测)
  const dataOpsTools = useDataOps && finalDataConfig
    ? createDataOps(finalDataConfig, {
        onAudit: options.onAudit ?? (options.debug ? (e) => console.log('[page-agent-sdk][data audit]', e) : undefined),
        maxSnapshots: options.maxSnapshots,
        onConflict: conflictMgr.set,
        conflictWatchFields: options.conflictWatchFields,
        // write-conflict C 形态装配条件:>1 且 conflictWatchFields 武装 → dataOps 闭包级写互锁
        maxParallelTools: options.maxParallelTools,
        vfsStore: (useDraft || !!finalDataConfig?.resources?.length) ? vfsStore : undefined,  // draft 工具 / 受保护资源(opt-in):vfsStore 提供 → createDataOps 装 draft_write/draft_commit + resource_*
        // code-as-data-asset:htmlSubagent writablePaths → pgIdPaths(schema extend 加 __pgId:safeParse 不剥离 + afterWrite 补 __pgId)+ largeTextPaths(主 scope read code 摘要)
        ...(codeAssetPgIdPaths.length ? { pgIdPaths: codeAssetPgIdPaths } : {}),
        ...(codeAssetLargeTextPaths.length ? { largeTextPaths: codeAssetLargeTextPaths } : {}),
        // 读侧过滤(enforce-write-authorization D3):存在 permissions 读 deny 规则时注入路径策略
        ...(options.permissions?.length ? { readPolicy: createReadPathPolicy(options.permissions) } : {}),
      })
    : []
  const dataOpsFiltered = useDataOps ? dataOpsTools : []
  // 数据操作控制器(运行时替换配置;dataOps 关闭时为 null)
  const dataOpsController = useDataOps && finalDataConfig
    ? (dataOpsTools as StructuredToolInterface[] & { controller?: DataOpsController }).controller ?? null
    : null
  // write 审批 diff 预览通道(ui-quick-wins Q3):createDataOps 闭包内只读预览函数(defineProperty 附挂,同 controller 模式)
  const dataOpsPreviewWrite = useDataOps && finalDataConfig
    ? (dataOpsTools as StructuredToolInterface[] & { previewWrite?: (args: Record<string, unknown>) => import('../harness/approval').ApprovalWritePreview }).previewWrite
    : undefined
  // 受保护资源跨压缩 pin(augmentPrompt 每轮注入「受保护资源」段;资源清单天然跨压缩,无需持久化)
  const resourcesPinMw = (useDataOps && finalDataConfig?.resources?.length && dataOpsController?.getResourcesSnapshot)
    ? createResourcesPinMiddleware({
        getResourcesSnapshot: () => dataOpsController?.getResourcesSnapshot?.() ?? [],
      })
    : undefined
  /** 当前主数据配置(反映运行时替换;供 inspect/verify 等读最新状态) */
  const liveData = (): DataConfig | undefined => dataOpsController?.get() ?? finalDataConfig
  // baseline-guard(editor_fangzhou「自冲突」根因修):非 dataOps 内置工具(集成方 defineTool 结构性工具/
  // actions/checkpoint restore/skill exec/委派等)在 SDK 写路径之外改 bind → 乐观锁基线不刷新 →
  // agent 下一次 write(autoLock 拿基线当 effHash)与实时 hash 不匹配,触发「自己跟自己冲突」。
  // wrapToolCall 调用前后 hash 比对,变化则全 scope 基线一次刷新;dataOps 内置工具自管基线跳过。
  const dataOpsManagedNames = new Set(dataOpsTools.map((t) => t.name))
  // 守卫 hash 与 dataOps 基线口径同源:白名单模式仅监听字段参与前后比对;['*']/未声明走全量
  const gw = options.conflictWatchFields ?? []
  const guardWatchKeys: ReadonlySet<string> | undefined = !gw.includes('*') && gw.length ? new Set(gw) : undefined
  // C1(2026-09-09 perf):guardHash 输入先经 rawRead 解包 —— 非托管工具每调用前后各一次全 bind hash,
  // reactive 形态 watchFieldsHash 放大 9.7×(Bench A);hash 值对 raw 与 proxy 恒等,比对语义零变化
  const guardHash = (v: unknown): string => guardWatchKeys ? watchFieldsHash(rawRead(v), guardWatchKeys) : hashValue(rawRead(v))
  const baselineGuardMw = dataOpsController
    ? createBaselineGuardMiddleware({
        getBind: () => liveData()?.bind,
        recomputeAll: () => dataOpsController!.recomputeAllBaselines?.(),
        hasBaselines: () => dataOpsController!.hasBaselines?.() ?? false,
        isManaged: (n) => dataOpsManagedNames.has(n),
        hash: guardHash,
        log: (_type, data) => {
          const logs = core.agent?.debugLogs
          if (!logs) return
          logs.value.push({ timestamp: Date.now(), type: 'middleware', data: { stage: 'baseline_guard', ...(data as Record<string, unknown>) } })
          triggerRef(logs)
        },
      })
    : undefined
  // 工具来源标注(builtin / mcp:<name> / user),供 getInfo 展示(DebugDrawer 区分内置/MCP/用户工具)
  const toolSources = new Map<string, string>()
  // ===== take_screenshot 条件注入(page-screenshot)=====
  // 条件 = domInspect 开 && (主模型多模态 || images.describe 已配):screenshotCapable 常量已上移到
  // buildSystemPrompt 调用前(能力感知默认身份要用);此处只留装配 warn。满足 → sdk 层工厂(闭包 vfs
  // stow/识图旁路/事件富化/渲染钩子)。setLlm 运行时降级由工具内 getVision 活值守卫(诚实拒绝文案);升级不动态补装(v1 重建生效)
  if (caps.domInspect && !screenshotCapable) {
    console.warn('[page-agent-sdk][take_screenshot] domInspect 已开启但主模型不支持图片(vision=false)且未配 images.describe,截图工具未装载(视觉验证退回 get_dom/dom_info 结构推断;换多模态模型 / llm.vision:true / 配 images.describe 后重建 SDK 生效)')
  }
  /** 截图产出队列:wrapModelCall 消费为「合成 user 消息带图 parts」(req.messages 即循环 currentMessages
   *  同引用 → 本轮 invoke 内存活、随 invoke 消亡;免疫 trimContextIfNeeded 只裁 ToolMessage 与 offload 字符串化) */
  const pendingShots: Array<{ image: AgentImage; meta: { mode: string; selector?: string; vfsRef?: string }; eventConsumed?: boolean }> = []
  /** tool_result 事件富化(page-screenshot 观察面):事件消费侧打标不复用,消息消费侧整队列 drain */
  const enrichToolResultEvent = <T extends { type: string; name?: string }>(e: T): T => {
    if (e.type === 'tool_result' && e.name === 'take_screenshot') {
      const shot = pendingShots.find((s) => !s.eventConsumed)
      if (shot) {
        shot.eventConsumed = true
        return Object.assign(e, { image: { dataUri: shot.image.dataUri, vfsRef: shot.meta.vfsRef } })
      }
    }
    return e
  }
  // view_image(4.23,真机 dump 驱动:问「第 N 张图画的是啥」时模型手里有 slide URL 却无工具可看,
  // 只能截当前渲染帧 —— autoplay 已切帧则答非所问):视觉消费方在即装配(不要求 domInspect,纯图无 DOM 依赖)
  const visualCapable = modelCaps.vision === true || typeof options.images?.describe === 'function'
  const viewImageTool = visualCapable
    ? createViewImageTool({
        getVision: () => modelCaps.vision === true,
        describe: options.images?.describe,
        onShot: (image, meta) => { pendingShots.push({ image, meta }) },
      })
    : undefined
  const screenshotTool = screenshotCapable
    ? createScreenshotTool({
        render: options.screenshot?.renderer,
        // 聚焦取景锚定(2026-09-19):core.getFocus 运行时闭包(此处 core 未构造,工具调用晚于构造)
        getActiveFocus: () => core.getFocus(),
        focusSelector: options.screenshot?.focusSelector,
        stow: (image) => {
          if (!image.dataUri) return undefined
          try {
            const path = `userImages/${image.id}`
            vfsStore.files[path] = { content: image.dataUri, updatedAt: Date.now() } // VfsFile 形态对齐 stowImages
            return path
          } catch { return undefined }
        },
        getVision: () => modelCaps.vision === true,
        describe: options.images?.describe,
        onShot: (image, meta) => { pendingShots.push({ image, meta }) },
      })
    : undefined
  // 截图合成消息格式 + 通道中间件:每次模型调用前 drain pendingShots → 追加 user 消息带图 parts。
  // req.messages 即循环 currentMessages 同引用(:977 直传)→ 注入消息在本轮 invoke 内持续存活、随 invoke 消亡;
  // trimContextIfNeeded 只裁 ToolMessage(HumanMessage 免疫),offload 只作用于工具结果字符串 —— 双保险
  const imageContentFormat: 'openai' | 'anthropic' = (!isChatModel(options.llm) && ((options.llm as LLMConfig).provider ?? 'openai') === 'anthropic') ? 'anthropic' : 'openai'
  const screenshotChannelMw: Middleware | null = (screenshotTool || viewImageTool)
    ? {
        name: 'screenshotChannel',
        wrapModelCall: async (req, next) => {
          if (pendingShots.length) {
            const shots = pendingShots.splice(0)
            const text = shots
              .map((s, i) => s.meta.mode === 'url'
                ? `[图片 ${i + 1}] 原图直投 ${s.image.url ?? ''}(view_image,全分辨率非渲染态)`
                : `[截图 ${i + 1}] ${s.meta.mode}${s.meta.selector ? ` selector="${s.meta.selector}"` : ''}${s.meta.vfsRef ? `(原图 vfs:${s.meta.vfsRef})` : ''}`)
              .join('\n') + '\n(视觉内容如上,请结合图片回答/继续)'
            // dataUri 优先(截图),无则 url(view_image 原图直投;双协议 buildImageContentParts 均支持)
            const parts = buildImageContentParts(text, shots.map((s) => ({ dataUri: s.image.dataUri, url: s.image.url })), imageContentFormat)
            if (parts) req.messages.push(new HumanMessage({ content: parts as unknown as string }))
          }
          return next(req)
        },
      }
    : null
  // skills 关 + domInspect 开 → dom_search/dom_info 无法经 skill 注入,降级直接进工具池(功能可达优先,牺牲常驻 schema);
  // take_screenshot 常驻(装配态进池,与 get_dom/read_page 同级主力)
  // ===== dom-edit(capabilities.domEdit,opt-in,requires domInspect)=====
  // 宿主页面伴随场景的写通道:dom_edit 批量原子(唯一 selector/危险闸/SDK UI 保护/自动快照)+ dom_restore 回滚;
  // onEdit 留痕进 debugLogs(集成方可观察「页面被 agent 改了什么」);与数据写通道正交(数据驱动页面仍走 write)
  // auto-host-watch S2:落地成功(非 dryRun 且 applied>0 / restore restored>0)置待失效标记,
  // hostNotice 中间件在下一轮模型调用前把既有页面读置过期占位(改前状态)
  let selfPageEditPending = false
  const domEditTools = caps.domEdit
    ? createDomEditTools({
        onEdit: (info) => {
          core.agent?.debugLogs?.value?.push({ timestamp: Date.now(), type: 'middleware', data: { stage: 'dom_edit', ops: info.ops.join(','), applied: info.applied, dryRun: info.dryRun } })
          if (!info.dryRun && info.applied > 0) selfPageEditPending = true
        },
        onRestore: (info) => {
          if (info.restored > 0) selfPageEditPending = true
        },
      })
    : []
  const domToolsForPool = caps.domInspect
    ? [...domTools, ...domEditTools, ...(screenshotTool ? [screenshotTool] : []), ...(caps.skills ? [] : [domSearchTool, domInfoTool])]
    : []
  const builtinTools = [
    ...selectBuiltinTools(caps, dataOpsFiltered, fetchDocTools, domToolsForPool, inspectTools),
    ...(viewImageTool ? [viewImageTool] : []),
  ]
  if (viewImageTool) toolSources.set('view_image', 'builtin')
  builtinTools.forEach((t) => toolSources.set(t.name, 'builtin'))
  // userTools 可变:支持运行时 setTools/addTool/removeTool 动态增删用户工具
  // content-proposals 通道工具并入 user 面(回调是集成方代码:read/onProposal —— 看门狗已在工厂内打标)
  const proposalChannel = options.proposals
    ? createProposalChannel(options.proposals, {
        emit: (e) => { try { emit(e as unknown as import('../types').SdkEvent) } catch { /* 事件面异常不炸通道 */ } },
        log: (kind, data) => {
          core.agent?.debugLogs?.value?.push({
            timestamp: Date.now(), type: 'middleware',
            data: { stage: 'proposal', kind, ...data },
          })
        },
      })
    : null
  const userTools: StructuredToolInterface[] = [
    ...(options.tools || []),
    ...(proposalChannel?.tools ?? []),
  ]
  userTools.forEach((t) => toolSources.set(t.name, 'user'))
  // 宿主动作(actions):集成方注册的页面操作 → 自动包成命名 tool;异常隔离(run 抛错回灌 LLM 不崩,
  // 回执 toolError 结构化 ACTION_FAILED)。onError 留痕 debugLogs(proposal/dom_edit 同款直接 push,
  // 消息截 300 字与 read_failed 同口径 —— 修前失败零记录,集成方排障只能靠模型转述)
  const actionTools: StructuredToolInterface[] = actionsToTools(options.actions ?? {}, {
    onError: ({ name, message }) => {
      core.agent?.debugLogs?.value?.push({
        timestamp: Date.now(), type: 'middleware',
        data: { stage: 'action_failed', name, message: message.slice(0, 300) },
      })
    },
  })
  actionTools.forEach((t) => toolSources.set(t.name, 'action'))
  // action 语义标记收集(action-host-semantics):readsHostState → S2 宿主变更失效面(旧结果置占位,
  // 修前仅 reason 文案口头告知)+ 页面断言门禁依据计数;deferredWrite → 零工具门禁事实清单「待确认」口径。
  // 静态装配期收集(actions 不支持运行时增删);未标记 = 两集为空 = 现行为零变化。
  // content-proposals 同口径并入:read_content 进失效面(读宿主内容,随 notifyHostChange 过期)、
  // propose_content 进「待确认」口径(提案送达 ≠ 写入 —— 4.20 机制直接罩住新通道)
  const proposalReadName = proposalChannel ? (options.proposals?.readToolName || 'read_content') : null
  const proposalWriteName = proposalChannel ? (options.proposals?.toolName || 'propose_content') : null
  const hostReadActionNames = new Set([
    ...Object.entries(options.actions ?? {}).filter(([, def]) => def?.readsHostState === true).map(([name]) => name),
    ...(proposalReadName ? [proposalReadName] : []),
  ])
  const deferredWriteActionNames = new Set([
    ...Object.entries(options.actions ?? {}).filter(([, def]) => def?.deferredWrite === true).map(([name]) => name),
    ...(proposalWriteName ? [proposalWriteName] : []),
  ])
  // deferredWrite 动作结局回传(action-resolve-outcome,2026-10-16):通道恒建(零 deferred 动作的集成
  // resolveAction 对一切名字返 false + warn,sdk 方法面稳定);中间件只在确有 deferred 动作时装配。
  // 留痕/事件与 proposalChannel 同款闭包接线(stage 与 4.26.2 的 action_failed 同族)
  const actionOutcomeChannel = createActionOutcomeChannel({
    deferredNames: deferredWriteActionNames,
    emit: (e) => { try { emit(e as unknown as import('../types').SdkEvent) } catch { /* 事件面异常不炸通道 */ } },
    log: (name, outcome, detail) => {
      core.agent?.debugLogs?.value?.push({
        timestamp: Date.now(), type: 'middleware',
        data: { stage: 'action_resolved', name, outcome, ...(detail ? { detail: detail.slice(0, 200) } : {}) },
      })
    },
  })
  // mcpTools 可变:后台握手完成后收集,setTools 重建 extraTools 时纳入
  const mcpTools: StructuredToolInterface[] = []
  // MCP 后台连接释放标记:release 先行(握手完成前 unmount)→ 后台握手完成后直接关连接,
  // 不回填已释放 core 的 mcpClosers(防连接泄漏:mcp-e2e 真测发现的后台化伴生竞态)
  let mcpBackgroundReleased = false
  // 人工确认(主动侧):默认开启(不猜测,不确定/多方案/高风险时主动征询);顶层 humanConfirm:false 或 approval.humanConfirmTool:false 关闭
  const useHumanConfirm =
    options.humanConfirm !== false && (options.approval ? options.approval.humanConfirmTool !== false : true)
  const humanConfirmTool = useHumanConfirm ? createHumanConfirmTool() : null
  if (humanConfirmTool) toolSources.set(HUMAN_CONFIRM_TOOL_NAME, 'builtin')
  // 会话级 checkpoint 回滚工具(供 LLM 自纠:流程异常/走偏时回退到上次正常态)
  const checkpointTools: StructuredToolInterface[] = useCheckpoint && checkpointMgr
    ? [
        tool(
          async () => {
            const list = checkpointMgr.list()
            if (!list.length) return '无可用 checkpoint,无法回退。'
            const ok = checkpointMgr.restore()
            return ok
              ? `已回退到最近一次正常状态(checkpoint #${list[list.length - 1].id})。对话历史、主数据、vfs、todos 已整体还原。请基于回退后的状态重新判断并继续。`
              : '回退失败:无可用 checkpoint。'
          },
          { name: 'restore_last_checkpoint', description: '回退到最近一次正常状态(整体还原对话历史 + 主数据 + vfs + todos)。当本轮操作出错、页面被改坏、或走偏时调用,回到本轮起点重新来过。不传参数即回退最近一次。', schema: z.object({}).optional() },
        ),
        tool(
          async () => {
            const list = checkpointMgr.list()
            if (!list.length) return '无可用 checkpoint。'
            return '可用 checkpoint:\n' + list.map((c) => `#${c.id} [${c.label ?? 'auto'}] 消息数=${c.messageCount} 时间=${new Date(c.timestamp).toLocaleTimeString()}`).join('\n')
          },
          { name: 'list_checkpoints', description: '列出可用会话 checkpoint(回退点)。', schema: z.object({}).optional() },
        ),
      ]
    : []
  checkpointTools.forEach((t) => toolSources.set(t.name, 'builtin'))
  // 上下文聚焦工具 set_focus/clear_focus(focus-context;advanced 暴露,simple/minimal 经 UI/宿主 API 触发)。
  // set_focus 校验 path 在 schema 内(getSchemaAtPath 命中)才聚焦,非法回灌错误让 LLM 自纠(同 sdk.setFocus 校验逻辑)
  // focus 工具装配门(2026-09-21 收窄):无数据槽(dataOps:false)时 set_focus 系列是 jsonPath 幻影
  // —— 门户真机 dump:4 个 schema 死重/请求 + 教学误导;focusMw 实例仍建(UI chip/截图取景消费零影响)
  const useFocus = caps.focus && useDataOps
  const setFocusTool = tool(
    async ({ path, label }: { path: string; label?: string }) => {
      const schema = liveData()?.schema
      if (!schema) return '聚焦失败:当前无主数据 schema,无法聚焦。'
      if (!getSchemaAtPath(schema, path)) return `PATH_DENIED · 聚焦失败:path "${path}" 不在 schema 内。请先用 read 查看可操作路径再聚焦。`
      focusMw.setFocus(anchoredFocus({ path, ...(label ? { label } : {}) }), 'agent')
      return `已聚焦到 ${path}${label ? `(${label})` : ''}。后续仅可写该子树(越界被拒),每轮只看到该组件结构。完成精修后调 clear_focus 退出。`
    },
    {
      name: 'set_focus',
      description: '聚焦到指定组件子树(如 components.3)精修,替换全部已有焦点(非累积;要保留已有焦点追加用 add_focus)。聚焦后:仅可写该子树(越界 PATH_DENIED)+ 每轮只看到该组件结构。多组件页面精修其中一个时用,避免改到别处。先 read 定位 path 再聚焦;完成调 clear_focus。',
      schema: z.object({ path: z.string().describe('要聚焦的组件 jsonPath,如 components.3'), label: z.string().optional().describe('人类可读标签,如「导航栏」') }),
    },
  )
  const clearFocusTool = tool(
    async () => {
      focusMw.clearFocus('agent')
      return '已清除聚焦,恢复全量可操作范围(可读写所有组件)。'
    },
    { name: 'clear_focus', description: '清除当前聚焦,退出精修模式,恢复对全部组件的读写权限。', schema: z.object({}).optional() },
  )
  // add_focus:累积追加焦点(multi-focus;校验 path 在 schema 内 + 去重),用于同时精修多个相关组件
  const addFocusTool = tool(
    async ({ path, label }: { path: string; label?: string }) => {
      const schema = liveData()?.schema
      if (!schema) return '聚焦失败:当前无主数据 schema,无法聚焦。'
      if (!getSchemaAtPath(schema, path)) return `PATH_DENIED · 聚焦失败:path "${path}" 不在 schema 内。请先用 read 查看可操作路径再聚焦。`
      focusMw.addFocus(anchoredFocus({ path, ...(label ? { label } : {}) }), 'agent')
      const foci = focusMw.getFocuses()
      return `已聚焦 ${path}${label ? `(${label})` : ''}(当前共 ${foci.length} 个焦点:${foci.map((f) => f.path).join(', ')})。后续仅可写这些子树之一(越界被拒)。`
    },
    {
      name: 'add_focus',
      description: '追加聚焦一个组件子树(multi-focus,可同时聚焦多个相关组件)。校验 path 在 schema 内。聚焦后仅可写已聚焦的子树之一(越界 PATH_DENIED)。与 set_focus(替换全部)不同:本工具累积追加,不清除已有焦点。',
      schema: z.object({ path: z.string().describe('要追加聚焦的组件 jsonPath,如 components.3'), label: z.string().optional().describe('人类可读标签') }),
    },
  )
  // remove_focus:移除单个焦点(by path);移除最后一个等价退出精修
  const removeFocusTool = tool(
    async ({ path }: { path: string }) => {
      const before = focusMw.getFocuses().length
      focusMw.removeFocus(path, 'agent')
      const after = focusMw.getFocuses()
      if (after.length === before) return `path "${path}" 不在当前焦点列表中(当前:${after.map((f) => f.path).join(', ') || '无'})。`
      return after.length ? `已移除焦点 ${path}(剩余 ${after.length} 个:${after.map((f) => f.path).join(', ')})。` : `已移除焦点 ${path},聚焦已清空,恢复全量操作范围。`
    },
    {
      name: 'remove_focus',
      description: '移除单个聚焦焦点(by path),保留其他焦点。移除最后一个等价退出精修。全部退出用 clear_focus。',
      schema: z.object({ path: z.string().describe('要移除的焦点 jsonPath') }),
    },
  )
  const focusTools: StructuredToolInterface[] = useFocus ? [setFocusTool, clearFocusTool, addFocusTool, removeFocusTool] : []
  focusTools.forEach((t) => toolSources.set(t.name, 'builtin'))
  // skill 附带工具(load_skill 后动态注入;skill-external-scripts §5)。按 skill 名记录归属,便于 invalidate/setSkills 卸载
  let loadedSkillTools: StructuredToolInterface[] = []
  const skillToolOwner = new Map<string, string>()  // toolName → skillName(source 标 `skill:<skillName>`)
  // allTools 可变:setTools 后重建,inspect().tools 读最新值
  // tool-name-collision:装配期 dedupeTools 收敛「自定义与内置重名」为后注册覆盖先注册(对齐 page-agent),
  // 消除「绑定层重复定义 + 执行层 builtin 赢(find 取第一个)+ 标注层后注册来源」三者漂移;覆盖时 warn 告警集成方
  // F3:工具装配岛委托 sdk/toolAssembly(集合所有权留本文件,装配策略外移)
  const rebuildExtraTools = createToolRebuilder({
    builtinTools: () => builtinTools,
    userTools: () => userTools,
    actionTools: () => actionTools,
    humanConfirmTool: () => humanConfirmTool,
    checkpointTools: () => checkpointTools,
    focusTools: () => focusTools,
    mcpTools: () => mcpTools,
    loadedSkillTools: () => loadedSkillTools,
  })

  let allTools: StructuredToolInterface[] = rebuildExtraTools()
  /** 重建 extraTools(传 createAgent 的 tools):dedupeTools 收敛 builtin + userTools + actions + humanConfirm + checkpoint + mcp(后覆盖先,返回唯一集) */
  const usePlanning = caps.planning
  const useMission = caps.missionAnchor // mission 默认开(分层默认核心;长任务防跑偏)
  const useWorkingMemory = caps.workingMemory // workingMemory 默认开(pin 最近 path/hash,防压缩后丢定位)
  const useSkills = caps.skills
  // code-as-data-asset:htmlSubagent 单模式强依赖 vfs 工作副本 + vfs 工具(checkout/commit + 子 agent vfs_edit);集成商关了 vfs 也强制开(零感知)
  const useVfs = caps.vfs || hasCodeAsset
  // vfs 是内置中间件,其工具(createVfsMiddleware 注入)标 builtin(否则 inspect().tools 里会落到 'user',语义错)
  if (useVfs) {
    for (const n of VFS_TOOL_NAMES) toolSources.set(n, 'builtin')
  }
  // planning 是内置中间件,其工具(write_todos 整表替换 / update_todo 增量)标 builtin(否则落 'user',语义错;add-adaptive-planning)
  if (usePlanning) {
    for (const t of todosMw.tools ?? []) toolSources.set(t.name, 'builtin')
  }
  const useSummarization = caps.summarization
  const useAgentCompression = caps.agentCompression && !!compressDecisionInvoke // agentCompression 开 + summaryLlm 可用(支持工具)→ decide 驱动;否则降级静态
  if (options.debug && caps.agentCompression && !compressDecisionInvoke) {
    console.warn('[page-agent-sdk][agentCompression] agentCompression 开启但 summaryLlm 不可用(或缺 apiKey / 模型不支持工具),压缩决策不启用,回退静态压缩')
  }
  const useMemory = caps.memory
  const useSubagent = caps.subagent
  // 子 agent 观察层 tracker(会话级共享:spawn + 预声明中间件统一记录 active/history 运行态)
  const subagentTracker = useSubagent ? createSubagentTracker() : undefined
  // verify 默认关(烧 token);开启 = capabilities.verify:true **或** 传了 verify.check/maxAttempts/adversarial(配置意图推断,
  // 对齐 auto-html-agent 模式,治「两处都要配」集成摩擦);capabilities.verify 显式 false 不自动开(显式关闭优先)
  const verifyMaxAttempts = options.verify?.maxAttempts ?? 2
  const verifyIntent = !!(options.verify?.check || options.verify?.maxAttempts || options.verify?.adversarial)
  // capabilities.verify 显式 false 阻止自动开(caps 经 resolveCapabilities 归一,显式/默认 false 不可辨 → 回读原始配置)
  const verifyCapExplicitOff = options.capabilities?.verify === false
  const useVerify = (caps.verify || (verifyIntent && !verifyCapExplicitOff)) && options.verify?.enabled !== false && verifyMaxAttempts > 0
  const useContextInspector = caps.contextInspector  // 上下文检查(默认开,纯计算零 LLM 成本;inspectContext/进度条/tab)
  // 诊断:常见误用 warn(与 options.id/mcp 的 warn 惯例一致),避免"以为开了实际没开"
  if (verifyIntent && !useVerify && options.verify?.enabled !== false) {
    console.warn('[page-agent-sdk][verify] 检测到 verify 配置(check/maxAttempts/adversarial)但未装载(capabilities.verify:false 显式关闭 或 maxAttempts≤0)')
  }

  // 子 agent 中间件(capabilities.subagent 或 subagent.enabled 为 false 则关闭)
  const subOpts = options.subagent
  // 子 agent 工具:allowedTools(从主池按名选)
  const subAllowed = subOpts?.allowedTools ?? []
  // fix-authorization-surface P1-16:permissions/approval 提升具名 const,同实例注入子栈(childGuards)。
  // 修原「委派路径整体绕过把关」—— 子 agent 写操作同样过主 permissions 自动拒 + approval 人工确认
  const permissionsMw = options.permissions?.length
    ? createPermissionsMiddleware(options.permissions, { getTools: () => (core.agent?.allTools ?? allTools) as StructuredToolInterface[] })
    : undefined
  // 审批预览组合通道(approval-preview-fix,2026-09-20):集成方 approval.previewWrite **优先** ——
  // 修前被 spread 后的显式键无条件覆写丢弃(d.ts 声明的公共选项实际是死的):自定义工具(如宿主
  // annotate_selection 的「标哪段」由选区决定、不在 args 里)确认条永远拿不到预览 = 盲批。集成方返
  // null 再落 dataOps write 预览(approval.preview 显式开才接;仅 write 名命中,中间件保持通用)
  const dataOpsApprovalPreview = options.approval?.preview === true && dataOpsPreviewWrite
    ? (name: string, args: any) => (name === 'write' ? dataOpsPreviewWrite(args) : null)
    : undefined
  const approvalPreviewWrite = (options.approval?.previewWrite || dataOpsApprovalPreview)
    ? (name: string, args: any) => options.approval?.previewWrite?.(name, args) ?? dataOpsApprovalPreview?.(name, args) ?? null
    : undefined
  // timeoutMs 装配层归一:undefined → approvalNoRespMs(无 UI 默认 30s / UI 无限等);显式值(含 Infinity=0 无限等)原样透传
  // 一次性授权(4.26):approvalGrants 由装配层持有(switchSession/resetSession 清空、revokeApprovalGrants 撤销、
  // inspect().approvals 反射);remember 开启时中间件消费它 —— 已授权工具名免确认直通,UI 出现「允许并不再询问」入口
  const approvalGrants = new Set<string>()
  const approvalMw = options.approval && (options.approval.tools !== undefined || !!options.approval.confirm || options.approval.remember === true)
    ? createApprovalMiddleware({
        ...options.approval,
        remember: options.approval.remember === true,
        grants: approvalGrants,
        timeoutMs: options.approval.timeoutMs ?? approvalNoRespMs,
        onAutoReject: onApprovalAutoReject,
        previewWrite: approvalPreviewWrite,
        ...(options.i18n?.locale === 'en-US' ? { locale: 'en-US' } : {}),
      })
    : undefined
  const childGuards: Middleware[] = [...(permissionsMw ? [permissionsMw] : []), ...(approvalMw ? [approvalMw] : []), ...(baselineGuardMw ? [baselineGuardMw] : [])]  // 序同主栈:permissions 外层 → approval 内层;baseline-guard 子栈自定义工具改 bind 同样刷基线
  const subagentMw =
    !useSubagent || subOpts?.enabled === false
      ? undefined
      : createSubagentMiddleware({
          llm: subOpts?.llm ?? options.llm,
          allTools: () => core.agent?.allTools ?? allTools, // P0-1(getter→合并池):含中间件工具(vfs 等);原指向局部 rebuildExtraTools 池致能力包 allowedTools 恒落空
          allowedTools: subAllowed.length ? subAllowed : undefined,
          // stale-read-invalidation 透传(主/子一致;未设 = 子 createAgent 默认 true)
          ...(options.staleReadInvalidation !== undefined ? { staleReadInvalidation: options.staleReadInvalidation } : {}),
          ...(options.i18n?.locale === 'en-US' ? { locale: 'en-US' } : {}),
          // 子 agent 独立配置(自定义身份/温度/上下文上限/技能)
          systemPrompt: subOpts?.systemPrompt,
          temperature: subOpts?.temperature,
          maxTokens: subOpts?.maxTokens,
          skills: subOpts?.skills,
          maxDepth: subOpts?.maxDepth,
          maxParallel: subOpts?.maxParallel,
          // 思考深度锁定(subagent-thinking-mode-lock):顶层 subagent.thinkingMode 全局缺省,spawn 路径同样生效
          thinkingMode: subOpts?.thinkingMode,
          debug: options.debug,
          // focus-auto-switch:子 agent 继承主焦点;P1#5 读**生效快照**(invoke-freeze 口径)——
          // 宿主 mid-run 焦点不穿透委派(主/子写面一致);agent 主动变更经 mutate 同步快照,继承同样感知
          getFocuses: () => focusMw.getActiveFocuses(),
          getSchema: () => liveData()?.schema ?? null,
          tracker: subagentTracker,
          // fix-authorization-surface:子栈把关中间件(P1-16)+ 子 offload 桥接主 vfs 池(P1-15)
          guardMiddleware: childGuards.length ? childGuards : undefined,
          getVfsFiles: useVfs ? () => vfsStore.files : undefined,
          getBind: () => liveData()?.bind,
          ...(hasCodeAsset ? { getCodeAssetMap: () => codeAssetConfigs.map((s2) => ({ writablePaths: s2._codeAsset.writablePaths, codeVfsPrefix: s2._codeAsset.codeVfsPrefix })) } : {}),
          // fix-main-sub-isolation:per-scope 乐观锁基线(P1-13,子 read/write 不污染主基线)+ 子 usage 回传(P1-17a)+ 子执行超时(P1-17b,opt-in)
          enterDataScope: dataOpsController?.enterScope ? (id) => dataOpsController.enterScope!(id) : undefined,
          exitDataScope: dataOpsController?.exitScope ? (id) => dataOpsController.exitScope!(id) : undefined,
          onUsage: (u) => { usage.prompt_tokens = (usage.prompt_tokens ?? 0) + (u.prompt_tokens ?? 0); usage.completion_tokens = (usage.completion_tokens ?? 0) + (u.completion_tokens ?? 0); usage.total_tokens = (usage.total_tokens ?? 0) + (u.total_tokens ?? 0); if (u.reasoning_tokens) usage.reasoning_tokens = (usage.reasoning_tokens ?? 0) + u.reasoning_tokens },
          timeoutMs: subOpts?.timeoutMs,
        })

  // 预声明子 agent(subagents:[] → 每个 use_<id> 委派工具;与上面 spawn 中间件共存)
  // 支持运行时动态:经 controller.set/add/remove 重新生成委派工具 + 触发 rebind
  // 注:subagents:[](空数组)也创建 controller,支持「初始无子 agent,运行时动态 add」场景(不依赖 length 判定)
  // capabilities.subagent 关闭时不创建(与 spawn 中间件一致)
  //
  // code-as-data-asset:给 codeAsset 子 agent config 追加 checkout/commit 钩子(本工厂调用时集成商尚未传 data,
  //   故延迟到装配期;钩子闭包持 dataOpsController + vfsStore,经 config.middleware 透传到子 agent createAgent)
  const subagentsForAssemble: SubagentConfig[] | undefined = effectiveSubagents?.map((s) => {
    if (!s._codeAsset) return s
    const cc = s._codeAsset
    const codeAssetMw = createCodeAssetMiddleware({
      writablePaths: cc.writablePaths,
      codeVfsPrefix: cc.codeVfsPrefix,
      ext: cc.ext,
      codeField: cc.codeField,
      craftNotes: cc.craftNotes,
      onWarning: (msg) => console.warn(`[page-agent-sdk][code-asset] ${msg}`),
      getController: () => dataOpsController,
      vfsStore,
      // 提交被跳过(世代过期 / 半成品 / 保留人工版本)进主 agent 的 debugLogs(子 agent 的日志本就下沉到这里)
      onLog: (entry) => { core.agent?.debugLogs?.value?.push(entry) },
    })
    const newMiddleware = [...(s.middleware ?? []), codeAssetMw]
    // 注入 validate_code jsonPath 能力:遍历子 agent middleware 找带 _setGetController 的 validate 中间件,注入同源 getController(直读 data code 校验,零重传 content)
    for (const m of newMiddleware) {
      if (m && typeof m !== 'function' && hasGetController(m)) {  // 工厂条目没有可注入的句柄(委派时才实例化)
        m._setGetController(() => dataOpsController)
      }
    }
    return { ...s, middleware: newMiddleware }
  })
  // parallel-subagent-delegation Q2d/Q3:组件锁(同组件单委派互斥,按组件名)+ 主 agent 写检查中间件。
  // 有 codeAsset 子 agent(并行委派的目标场景)才装;锁空集时全部接缝 no-op(零拦截零回归)。
  // knownNames 与子 agent 文件地图同源(collectComponentNames 扫 bind 代码组件 name),委派时实时解析。
  const componentLock = hasCodeAsset && useSubagent ? createComponentLock() : undefined
  const componentWriteGuardMw = componentLock
    ? createComponentWriteGuardMiddleware({
        getBind: () => liveData()?.bind,
        writablePaths: codeAssetPgIdPaths,
        getLocked: () => componentLock!.locked(),
        tools: allTools,  // A3 按标注判定写能力
        // 主写恒守卫(m4-real-llm):已存在代码组件的 code 字段恒拒 —— flash 实测 3 次无视提示词禁令直写
        // (含读后写覆盖人工 keep_external 值),机制化回灌 CUSTOM_CODE_DELEGATION 引导委派
        getCodeFieldPaths: () => codeFieldIndexPaths(liveData()?.bind, codeAssetConfigs.map((s) => ({ writablePaths: s._codeAsset.writablePaths, codeField: s._codeAsset.codeField }))),
      })
    : undefined
  // subtree-summary Phase 1:read-before-write 守卫(dataOps 开即装;凭占位印象写 → 拦下引导窄读,非禁止)
  const subtreeWriteGuardMw = dataOpsController?.getSummarizedPaths && dataOpsController.clearSummarizedPaths
    ? createSubtreeWriteGuardMiddleware({ getSummarizedPaths: () => dataOpsController.getSummarizedPaths!(), clearSummarizedPaths: () => dataOpsController.clearSummarizedPaths!() })
    : undefined
  const subagentsMw = useSubagent && subagentsForAssemble !== undefined
    ? createSubagentsMiddleware(subagentsForAssemble, { llm: options.llm, thinkingModeDefault: options.subagent?.thinkingMode, staleReadInvalidation: options.staleReadInvalidation, ...(options.i18n?.locale === 'en-US' ? { locale: 'en-US' } : {}), allTools: () => core.agent?.allTools ?? allTools, debug: options.debug, getFocuses: () => focusMw.getActiveFocuses(), getSchema: () => liveData()?.schema ?? null, getBind: () => liveData()?.bind, tracker: subagentTracker, guardMiddleware: childGuards.length ? childGuards : undefined, getVfsFiles: useVfs ? () => vfsStore.files : undefined, ...(hasCodeAsset ? { getCodeAssetMap: () => codeAssetConfigs.map((s2) => ({ writablePaths: s2._codeAsset.writablePaths, codeVfsPrefix: s2._codeAsset.codeVfsPrefix })) } : {}), enterDataScope: dataOpsController?.enterScope ? (id) => dataOpsController.enterScope!(id) : undefined, exitDataScope: dataOpsController?.exitScope ? (id) => dataOpsController.exitScope!(id) : undefined, onUsage: (u) => { usage.prompt_tokens = (usage.prompt_tokens ?? 0) + (u.prompt_tokens ?? 0); usage.completion_tokens = (usage.completion_tokens ?? 0) + (u.completion_tokens ?? 0); usage.total_tokens = (usage.total_tokens ?? 0) + (u.total_tokens ?? 0); if (u.reasoning_tokens) usage.reasoning_tokens = (usage.reasoning_tokens ?? 0) + u.reasoning_tokens }, timeoutMs: options.subagent?.timeoutMs,
      ...(componentLock ? { componentLock, resolveComponents: (args: { components?: string[]; task: string }) => resolveTargetComponents(args, collectComponentNames(liveData()?.bind, codeAssetPgIdPaths)) } : {}) })
    : undefined

  // bulk-change-guard 已于 4.1.0 移除(config-surface-pruning round2;capabilities.bulkGuard/bulkGuard 残键静默忽略)
  const subagentsController = subagentsMw ? subagentsMw.controller : null

  /** 思考深度锁定反射(subagent-thinking-mode-lock):thinkingMode 解析(显式 > 顶层缺省)+ 实际生效状态。
   *  getInfo(AgentInfo.subagents)与 inspect().subagent.subagents 同源共用。
   *  'applied' = LLMConfig 构造路径可锁定;'inherited' = 未设继承现状;'instance-noop' = 预构造实例物理不可改 */
  const reflectSubagentThinking = (s: SubagentConfig) => {
    const tm = s.thinkingMode ?? options.subagent?.thinkingMode
    const thinkingApplied = tm ? (isChatModel(s.llm ?? options.llm) ? 'instance-noop' : 'applied') : 'inherited'
    return { ...s, ...(tm ? { thinkingMode: tm } : {}), thinkingApplied }
  }

  // 对抗子 agent 的只读工具(白名单筛选,让其能实证读回数据检查而非臆测;dataOps 关闭则不含数据工具)
  const READONLY_FOR_ADVERSARIAL = ['read', 'fetch_document']
  const readonlyTools = allTools.filter((t) => READONLY_FOR_ADVERSARIAL.includes(t.name))
  // verify 中间件(check 省略时默认 createWriteBackCheck 写后读回验证)。maxAttempts 经 maxVerifyAttempts 透传 createAgent,非中间件字段
  const verifyMw = useVerify
    ? createVerifyMiddleware({
        check: options.verify!.check ?? createWriteBackCheck({
          schemas: () => (liveData() ? { '': liveData()!.schema } : {}) as Record<string, any>,  // 动态取最新(适配 sdk.setData)
          root: () => liveData()?.bind,  // 单对象 data 模式:读回 root = bind(不挂 window);getter 适配 sdk.setData 运行时替换
        }),
        adversarial: options.verify?.adversarial ? { llm: options.llm, tools: readonlyTools } : undefined,
      })
    : undefined

  // 上下文检查中间件(context-inspector):每轮 wrapModelCall 快照实际消息构成(大小/分类/占比);默认开,纯计算零 LLM 成本
  const contextInspectorMw = useContextInspector
    ? createContextInspectorMiddleware({
        contextWindow: modelCaps.contextWindow,
        thresholdRatio: resolveContextOptions(options, modelCaps.contextWindow).summaryThresholdRatio,
      })
    : undefined

  // 能力用法提示(最前,紧跟 base systemPrompt;按 caps 注入,全关则不注入)
  const usageHintsMw = createUsageHintsMiddleware(
    {
      ...caps,
      humanConfirm: useHumanConfirm,
      screenshot: !!screenshotTool, // page-screenshot:非 capability(装配条件含 vision/describe,hints 直接访问)
      domEdit: caps.domEdit, // dom-edit:capability 开关(requires domInspect 已由注册表归一)
      hasActions: !!options.actions && Object.keys(options.actions).length > 0, // A8:闭环末环(宿主动作)装配态
      hasProposals: !!options.proposals, // content-proposals:read/propose 纪律(未装不教)
      viewImage: !!viewImageTool, // view_image:URL 原图直投引导(未装不教)
      // 预声明子 agent(供"规划-反思-执行"路由提示;只取 id/description/temperature 轻量字段)
      subagents: effectiveSubagents?.map(reflectSubagentThinking),
    },
    useDataOps && !!finalDataConfig,
    // C1 自感知预算:softCap 解析结果(token 维度触发;装配期一次,阈值近似够用)
    { promptSoftCap: resolvePromptSoftCap(modelCaps.contextWindow, resolvedCtxOpts.promptSoftCapTokens) },
    // model-text-i18n(D3):usageHints 教学段跟随 i18n.locale(缺省 zh 与迁移前逐字一致)
    options.i18n?.locale,
  )

  // 页面锚点(page-quote 配套):每轮 system 注入当前页 title+URL(pin 段跨压缩);node/headless 无 document 降级不注入
  const pageContextMw = caps.pageContext
    ? createPageContextMiddleware({
        getPageInfo: () =>
          typeof document !== 'undefined' && typeof location !== 'undefined'
            ? { title: document.title || '', url: location.href }
            : null,
        canReadPage: caps.domInspect === true,
      })
    : undefined

  // S2 宿主变更通知(host-integration-contract):宿主导航/换文/路由切换后调用 sdk.notifyHostChange()
  // → ① 流内:页面读类工具结果(read_page/dom_search/dom_info/get_dom/take_screenshot)替换为过期占位
  //   (epoch 水位把守时序:通知后的新读不受影响);② 提示段:一次性注入「页面已变更须重读」(resumeNotice
  //   同款:pin 段跨压缩 + afterAgent 清除 —— 状态推进在整轮结束,严守 S1 幂等契约,勿在 augmentPrompt 消费)。
  // 数据槽读结果不受影响(scope 隔离);不叠加膨胀(占位是替换,notices 去重封顶)。
  const hostChangeState = { epoch: 0, notices: [] as string[], readsInvalidated: 0 }
  let hostEpochApplied = 0
  const hostNoticeMw: Middleware = {
    name: 'hostNotice',
    // invoke 起点对齐水位:空闲期到达的通知不再做占位失效(跨 invoke 工具结果本就不随请求重发,
    // 提示段已承担「凭旧答记忆作答」的防线);流内到达的(epoch 增长)在下一轮模型调用前生效
    beforeAgent: () => { hostEpochApplied = hostChangeState.epoch },
    wrapModelCall: async (req, next) => {
      // auto-host-watch S2:agent 自己改了页面(dom_edit 落地 / dom_restore 回滚)→ 既有页面读置过期占位。
      // 与 notifyHostChange 的差异:**不注 pin 段、不 bump epoch/notices**(agent 经手的写,工具结果已带改了什么,
      // 再注「宿主页面已变更须重读」是噪声)—— 只做占位替换;失效面与 S2 同源(默认五工具 ∪ readsHostState 标记)
      if (selfPageEditPending) {
        selfPageEditPending = false
        const inv = invalidatePageReads(req.messages, 'agent 已通过 dom_edit 修改页面,此前读取为改前状态', hostReadActionNames)
        if (inv.invalidatedCount > 0) {
          for (let i = 0; i < inv.messages.length; i++) (req.messages as unknown[])[i] = inv.messages[i]
          core.agent?.debugLogs?.value?.push({
            timestamp: Date.now(), type: 'middleware',
            data: { stage: 'dom_edit_read_invalidated', count: inv.invalidatedCount },
          })
        }
      }
      if (hostChangeState.epoch > hostEpochApplied) {
        hostEpochApplied = hostChangeState.epoch
        const lastReason = hostChangeState.notices[hostChangeState.notices.length - 1] ?? ''
        // hostReadActionNames:readsHostState 标记的 action 一并失效(action-host-semantics S1-C;
        // 空集 = effectivePageReadTools 原样返回默认集,与旧行为逐字节一致)
        const inv = invalidatePageReads(req.messages, lastReason || undefined, hostReadActionNames)
        if (inv.invalidatedCount > 0) {
          // 原地拷回:req.messages 与主循环 currentMessages 同数组引用,重赋 req.messages 不回流
          for (let i = 0; i < inv.messages.length; i++) (req.messages as unknown[])[i] = inv.messages[i]
          hostChangeState.readsInvalidated += inv.invalidatedCount
          core.agent?.debugLogs?.value?.push({
            timestamp: Date.now(), type: 'middleware',
            data: { stage: 'host_read_invalidated', count: inv.invalidatedCount, epoch: hostChangeState.epoch, reason: lastReason || undefined },
          })
        }
      }
      return next(req)
    },
    // 提示段幂等渲染(只读 notices);domInspect 未开时不点名 read_page 等不存在工具(A8「勿教」纪律)
    augmentPrompt: () => (hostChangeState.notices.length
      ? ['【宿主页面已变更】',
        ...hostChangeState.notices.filter(Boolean).map((r) => `· ${r}`),
        caps.domInspect === true
          ? '此前的页面读取/截图结果已过期,回答任何关于当前页面的问题前必须重新 read_page / get_dom 读取当前页面;不要凭此前的读取结果或记忆作答。'
          : '页面内容可能已变化,断言页面前先核实当前状态;不要凭此前的印象作答。',
      ].join('\n')
      : undefined),
    // 一次性:整轮结束推进并清除(resumeNotice 同款;abort 路径 afterAgent 亦必跑,B5)
    afterAgent: () => { hostChangeState.notices.length = 0 },
  }
  // content-proposals 裁决闭环:用户 applied/discarded 后下一轮注入一次性结局段(hostNotice 同款模式 ——
  // pin 段跨压缩 + afterAgent 清除;状态推进在 resolveProposal(轮外),严守 S1 幂等契约)。
  // 中间件经 createOutcomeNoticeMiddleware 工厂收敛(content-trust-and-observability):注入+一次性
  // 消费骨架共享,renderLine/队列/事件语义留 proposalChannel 不动
  const proposalNoticeMw: Middleware | null = proposalChannel
    ? createOutcomeNoticeMiddleware({
        name: 'proposalNotice',
        header: '【内容提案裁决结果】(以此为准,不要凭提案前状态作答)',
        getNotices: () => proposalChannel.state.notices,
        clear: () => { proposalChannel.state.notices.length = 0 },
      })
    : null
  // deferredWrite 动作结局段(action-resolve-outcome):名字键/无 pending 概念(挂起态在宿主面板);
  // 与 proposalNotice 委托同一工厂(并立同构已收敛)。augmentPrompt 只读 + afterAgent 清空 = 一次性
  // (S1 幂等契约);裁决在在途轮中途到达 → 自然落下一轮,不中断在途流
  const actionNoticeMw: Middleware | null = deferredWriteActionNames.size > 0
    ? createOutcomeNoticeMiddleware({
        name: 'actionNotice',
        header: '【宿主动作裁决结果】(以此为准;这些动作的效果以本段为准,不要凭调用时的回执猜测)',
        getNotices: () => actionOutcomeChannel.notices,
        clear: () => { actionOutcomeChannel.clear() },
      })
    : null
  // A4「可操作数据」段:每轮从 liveData() 动态重算(修 setData 不同步 Bug)
  // 插中间件栈最前(usageHints 之前),保证数据段紧跟 base —— LLM 看到的 system 结构与现状等价
  // 仅 finalDataConfig 存在时装载;无 data → buildDataPrompt 返 '' → augmentPrompt 返 undefined → 跳过
  const dataHintMw: Middleware | null = finalDataConfig
    ? { name: 'dataHint', augmentPrompt: () => buildDataPrompt(liveData(), options.schemaHint) || undefined }
    : null

  // augmentSystem 钩子:集成方按运行时状态(state/data)动态注入 system prompt 段
  // 插 subagents 之后、用户 middleware 之前(遵循 verify 既定「用户自定义中间件前」约定)
  // 回调异常降级为跳过该段 + debug 日志(不崩 agent);仅 options.augmentSystem 存在时装载
  const augmentSystemMw: Middleware | null = options.augmentSystem
    ? {
        name: 'augmentSystem',
        augmentPrompt: (state) => {
          try {
            return options.augmentSystem!({ state, data: liveData() })
          } catch (e) {
            if (options.debug) console.log('[page-agent-sdk][augmentSystem] 回调抛错,降级跳过:', (e as Error).message)
            return undefined
          }
        },
      }
    : null
  // SDK 事件系统(sdk.hook 注册监听器;emit 外发事件给 options.onEvent + 各 listener,approval_request 不外发,各自 try/catch 隔离)
  const events = createSdkEvents(options.onEvent)
  const emit = events.emit

  // 注入遥测(content-trust-and-observability,默认开无开关):外部内容通道回执组装点
  // (fetch_document / RAG search·load 工具壳,经 CONTENT_TELEMETRY_MARK 标记发现)命中上报 →
  // debugLogs 留痕 + 会话计数。订阅制挂工具对象(fetch 单例多 sdk 实例共存时各自计数互不吞并);
  // 只留痕不阻断、不改回执 —— DOM 读/数据槽读不在扫描面(spec 锁边界)
  let injectionSuspicions = 0
  const onInjectionSuspicion = (tool: string, hint: InjectionHint) => {
    injectionSuspicions += 1
    core.agent?.debugLogs?.value?.push({
      timestamp: Date.now(), type: 'middleware',
      data: { stage: 'suspected_injection', tool, pattern: hint.pattern, snippet: hint.snippet },
    })
  }
  wireContentTelemetry(fetchDocTools, onInjectionSuspicion)
  // 初始声明的 rag 子 agent 工具壳接线(动态 setSubagents/addSubagent 路径在各自方法内同款接线)
  for (const s of effectiveSubagents ?? []) wireContentTelemetry(s.tools, onInjectionSuspicion)

  let skillsMw: ReturnType<typeof createSkillsMiddleware> | undefined
  // 用户在 ChatDialog 创建的 skill(独立持久化;与集成方 initialSkills 合并后给 controller,同名 userSkills 覆盖)
  let userSkills: SkillSpec[] = []
  /** SkillSpec ↔ PersistedSkill 转换:持久化时把 getContent 闭包的 content 提取为字符串;恢复时还原为 getContent */
  const toPersistedSkill = (s: SkillSpec): PersistedSkill => ({
    name: s.name,
    description: s.description,
    // 用户创建的 skill 用 getContent 存 content;doc 类 skill 由集成方代码控制,不持久化
    content: typeof s.getContent === 'function' ? (s.getContent() as string) : '',
  })
  const toSkillSpec = (p: PersistedSkill): SkillSpec => ({
    name: p.name,
    description: p.description,
    getContent: () => p.content,
  })

  // ===== Skill 独立持久化(与 storage 选项分离;默认 indexedDB,可手动指定 id 跨页复用)=====
  const skillStore: SkillStore | null =
    options.skillStorage === false ? null : createSkillStore({
      ...(typeof options.skillStorage === 'object' ? options.skillStorage : {}),
      id: options.skillStorage && typeof options.skillStorage === 'object' && options.skillStorage.id
        ? options.skillStorage.id
        : `agent::${agentId}`,
    })

  // preferences(跨会话用户偏好记忆)已随 4.1.0 移除(config-surface-pruning round2);迁移:自行存储偏好经 systemPrompt/augmentSystem 注入

  /** 合并 initialSkills + userSkills(同名 userSkills 覆盖)→ controller.set;持久化 userSkills 到 SkillStore */
  const syncUserSkills = () => {
    const ctrl = skillsMw ? skillsMw.controller : null
    if (ctrl) {
      const initial = (options.skills || []).filter((s) => !userSkills.some((u) => u.name === s.name))
      ctrl.set([...initial, ...userSkills])
    }
    core.infoTick.value++
  }
  /** 从 SkillStore 加载用户 skill 到内存 + controller(挂载时调)。
   *  就绪等待有 5s 上限(与会话存储 ready 的 race 同口径,fix-common-path-failures 3.2):skillStore.list()
   *  现在会等后端就绪;IDB open 被其他标签页锁住时不能让 initDone/mount 永挂 —— 超时跳过本次恢复并留痕。 */
  const loadUserSkillsFromStore = async () => {
    if (!skillStore) return
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const persisted = await Promise.race([
        skillStore.list(),
        new Promise<null>((r) => { timer = setTimeout(() => r(null), 5000) }),
      ])
      if (persisted === null) {
        console.warn('[page-agent-sdk][skill] 用户 skill 存储 5s 未就绪(可能被其他标签页锁住),跳过本次恢复;存储就绪后下次挂载会恢复')
        return
      }
      if (persisted.length) {
        // 合并而非整体替换(fix-common-path-failures 评审 P2-5):list() 现在等就绪,mount 尚未完成时集成方
        // 调 addSkill 加进来的 skill 已在内存里 —— 整体替换会让它本会话消失(已落盘,刷新才回来)。
        // 同名以内存为准(刚编辑过的更新),其余从持久化补进来
        const loaded = persisted.map(toSkillSpec)
        const notInMemory = loaded.filter((p) => !userSkills.some((u) => u.name === p.name))
        userSkills = [...notInMemory, ...userSkills]
        const ctrl = skillsMw ? skillsMw.controller : null
        if (ctrl) {
          const initial = (options.skills || []).filter((s) => !userSkills.some((u) => u.name === s.name))
          ctrl.set([...initial, ...userSkills])
        }
        core.infoTick.value++
      }
    } catch {
      /* skillStore 读取失败静默(降级内存,当前会话仍可用) */
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  // harden-context-resilience:summarization 提取为变量(setLlm 后 onLlmChange 经 setContextWindow 回灌新 contextWindow)
  const summarizationMw = useSummarization
    ? createSummarizationMiddleware({
        // 预设档位(默认 auto)提供合理默认 → contextOptions 细参覆盖个别字段 → 兜底;复用 buildCore 顶部 resolvedCtxOpts
        ...resolvedCtxOpts,
        llmInvoke: summaryLlmInvoke,
        // A:压缩时注入当前主数据说明(防 LLM 基于过时记忆操作;dataOps 关闭时 liveData() 返回 undefined,无影响)
        getRegisteredData: () => liveData() ? [{ description: liveData()!.description ?? '主数据对象' }] : [],
        // C:跨轮摘要时保留 describe/read 工具的 result 摘要(防字段描述被摘要掉);复用 buildCore 顶部 trimPreserveArr
        preserveLastToolResults: trimPreserveArr,
        // agentCompression:开 + summaryLlm 可用 → decide 驱动压缩(getSnapshot 从 contextInspector 取分类喂 inspect_context)
        ...(useAgentCompression ? { decideInvoke: compressDecisionInvoke, getSnapshot: () => contextInspectorMw?.getSnapshot() } : {}),
      })
    : undefined
  // F0a(struct#3 HIGH,2026-09-10 拆分前置):skillsMw 构造提升到 compose 之前 —— 修前赋值藏在 compose
  // 数组字面量的 spread 内(`...(useSkills ? [skillsMw = createSkillsMiddleware(...)] : [])`),
  // 1607/1621/1805/2405 四个读取点依赖「compose 先于读取执行」的隐含时序;F2/F3 搬移数组或拆两步时
  // 赋值时序极易踩断(评审明示「重构极易踩断」)。显式构造 + 数组只引用,时序依赖显性化。
  const skillsMwBuilt = useSkills
    ? createSkillsMiddleware([
        // domInspect 开 → 并入 DOM 检视 skill(dom_search/dom_info 按需 load_skill 注入,不占常驻 tool schema;
        // 集成方同名 skill 显式声明优先,不重复;A8:withDataOps/withVfs 按装配态门控「改数据」「vfs 外存」教学)
        ...(caps.domInspect && !(options.skills || []).some((s) => s.name === domInspectSkillName) ? [makeDomInspectSkill({ withScreenshot: !!screenshotTool, withDomEdit: caps.domEdit, withDataOps: useDataOps && !!finalDataConfig })] : []),
    // page-analysis(页面内容分析策略:问题分型/探索纪律/回答纪律;截图/编辑段随装配态)
    ...(caps.domInspect && !(options.skills || []).some((s) => s.name === pageAnalysisSkillName) ? [makePageAnalysisSkill({ withScreenshot: !!screenshotTool, withDomEdit: caps.domEdit, withVfs: useVfs })] : []),
        ...(options.skills || []),
      ], {
        // vfs 启用时注入 readVfs,让 skill 文档源(vfs://path)能读取 vfs 文件
        readVfs: useVfs ? (p: string) => vfsStore.files[p]?.content : undefined,
        // skill 附带工具注入回调:load_skill 后合并 loadedSkillTools + 标 source + rebind(skill-external-scripts §5)
        onToolsReady: (skillName, tools) => {
          for (const t of tools) {
            // 同名 skill 工具先移除旧记录(避免重复累积;dedupeTools 兜底后注册覆盖)
            const existing = loadedSkillTools.findIndex((x) => x.name === t.name)
            if (existing >= 0) loadedSkillTools.splice(existing, 1)
            loadedSkillTools.push(t)
            skillToolOwner.set(t.name, skillName)
            toolSources.set(t.name, `skill:${skillName}`)
          }
          allTools = rebuildExtraTools()
          if (core.agent) core.agent.setTools(allTools)
          core.infoTick.value++
        },
      })
    : undefined
  skillsMw = skillsMwBuilt

  // 中间件按声明式 priority 排序(替代数组字面量位置硬编码);条件构造顺序无关,末尾统一排序保证约束(declarative-middleware-ordering)
  const middlewares = composeMiddlewareStack([
    // dataHint 插最前:数据段紧跟 base(与现状等价);每轮从 liveData() 动态重算
    ...(dataHintMw ? [dataHintMw] : []),
    usageHintsMw,
    ...(pageContextMw ? [pageContextMw] : []), // 页面锚点紧随提示段(mission 前;read_page 指引随段内条件化)
    hostNoticeMw, // S2 宿主变更:pin 段(页面锚点后)+ 流内页面读失效(notifyHostChange 触发)
    ...(proposalNoticeMw ? [proposalNoticeMw] : []), // content-proposals:裁决结局一次性注入段
    ...(actionNoticeMw ? [actionNoticeMw] : []), // deferredWrite 动作裁决结局一次性注入段(action-resolve-outcome)
    // 按 capabilities 条件装载内置中间件(默认全开;verify 默认关)
    ...(useMission ? [missionMw] : []), // mission 在 todos 前(pin 段在 todos 段前;revive-mission-anchor)
    intentGuardMw, // mission 后:问句意图守卫 pin 段(逐消息定性「先答勿做」;instruction-adherence B,默认开)
    resumeNoticeMw, // 会话恢复提示:恢复非空历史后首轮注入「数据可能已变,先核实」(applySnapshot 触发,一次性)
    ...(usePlanning ? [todosMw] : []),
    ...(skillsMwBuilt ? [skillsMwBuilt] : []),
    ...(useVfs ? [createVfsMiddleware(vfsStore)] : []),
    ...(summarizationMw ? [summarizationMw] : []), // summarization:跨轮历史压缩(setLlm 后 setContextWindow 回灌新窗口)
    ...(useWorkingMemory ? [workingMemoryMw] : []), // summarization 后(augmentPrompt 段跨压缩保留;pin 最近 read/query/search 的 path/hash)
    ...(useFocus ? [focusMw] : []), // workingMemory 后:上下文聚焦(目标/视野/范围三层收敛 pin 段;同 mission 跨压缩保留)
    ...(resourcesPinMw ? [resourcesPinMw] : []), // focus 后:受保护资源清单 pin(每轮注入 ⟦frozen⟧/⟦res⟧ 占位符语义;资源清单天然跨压缩)
    ...(useMemory ? [memoryMw] : []),
    ...(permissionsMw ? [permissionsMw] : []),
    // 会话级 checkpoint:auto 模式每轮 beforeModel 首次自动存(回滚到上次正常时);顺序无关(仅 beforeAgent/beforeModel 副作用)
    ...(useCheckpoint && checkpointAuto && checkpointMgr ? [createCheckpointMiddleware(checkpointMgr)] : []),
    // 人工确认(主动侧):拦截 request_human_confirmation,发 approval_request;装在 approval 白名单之前(更外层,先收口,避免双重确认)
    ...(useHumanConfirm ? [humanConfirmMw] : []),
    // 人工确认(被动侧):白名单工具调用前确认(wrapToolCall 洋葱,此处更内层;实例同 childGuards 注入子栈,fix-authorization-surface)
    ...(approvalMw ? [approvalMw] : []),
    // baseline-guard(自冲突根因修):非 dataOps 工具改 bind(自定义工具/actions/委派落地等)→ 基线一次刷新。
    // 位置须在 subagentMw/subagentsMw 之外(数组靠前 = 洋葱外层),才能包住 spawn/use_<id> 委派调用全程
    ...(baselineGuardMw ? [baselineGuardMw] : []),
    ...(verifyMw ? [verifyMw] : []), // permissions 之后(beforeReturn 正序,verify 在用户自定义中间件前)
    ...(subagentMw ? [subagentMw] : []),
    ...(subagentsMw ? [subagentsMw] : []),
    // parallel-subagent-delegation Q3b:主 agent 写检查(委派在途组件锁前缀拒写;只装主栈,子 agent 走自己的栈)
    ...(componentWriteGuardMw ? [componentWriteGuardMw] : []),
    // subtree-summary Phase 1:read-before-write 守卫(写路径落入摘要占位子树 × 本轮无窄读 → 回灌窄读指令;
    // dataOps 开即装,非 codeAsset 门控 —— 纯 JSON 集成同样受益;dataOps controller 出占位路径集)
    ...(subtreeWriteGuardMw ? [subtreeWriteGuardMw] : []),
    // section-orchestrator 0b:欠委派 nudge(invoke 内累计写触达超阈 × 零委派 → 写结果尾附一次性 advisory;
    // dataOps + subagent 都开才装 —— 无委派能力的集成提示无意义)
    ...(dataOpsController && useSubagent
      ? [createDelegateNudgeMiddleware({ getBind: () => liveData()?.bind, getTools: () => (core.agent?.allTools ?? allTools) as unknown as Array<Record<string, unknown> & { name: string }> })]
      : []),
    ...(augmentSystemMw ? [augmentSystemMw] : []),
    ...(contextInspectorMw ? [contextInspectorMw] : []),  // context-inspector:wrapModelCall 快照实际消息构成(大小/分类/占比)
    ...(screenshotChannelMw ? [screenshotChannelMw] : []),  // page-screenshot:vision 截图合成 user 消息通道(工具结果后带图 parts)
    ...(options.middleware || []),
    // 资源预算闸(automation-layer Phase 4):wrapModelCall 每轮检查 token/time,超限 → aborted response 停止 agent + emit BUDGET_EXCEEDED
    ...(useAutomation ? [createBudgetMiddleware(usage, { tokenBudget: options.tokenBudget, timeBudgetMs: options.timeBudgetMs }, emit)] : []),
    // SDK 事件中间件(最末,最后观察):数据写后发 data_change;每轮结束发 message_update
    // 始终装载 —— 集成方可能运行时 sdk.hook() 订阅,构造时无 onEvent 也需就绪;无监听器时 emit 为 no-op,开销可忽略
    createSdkEventMiddleware(emit, messages, liveData, usage),
  ])

  const maxMemoryRounds = options.maxMemoryRounds ?? DEFAULT_MAX_MEMORY_ROUNDS

  // flow-robustness P1#3:原 P1-1 的 makeApprovalWatch(send/batch 事件级 30s 自动拒)已移除 ——
  // approval/humanConfirm 中间件本体默认 30s 无响应自动拒(无 UI 路径,装配层注入,见 buildCore),
  // 全入口(stream/send/batch)统一口径且不再双发 observable。
  /**
   * send/batch 路径的流事件观察器:observable error 等过程事件转发 emit。
   * 3.11 真 LLM 复测发现:send 路径不转发流内事件,agent stream 内的 observable error
   * (GARBLED_TOOL_CALL_EXHAUSTED / ROUND_TOKEN_BUDGET_EXCEEDED / STREAM_STALLED 等)到不了
   * options.onEvent —— headless 集成方对「任务可能未完成」完全无感知。
   */
  function makeStreamWatch(_signal?: AbortSignal): (e: import('../types').StreamEvent) => void {
    return (e) => {
      // F1(send/batch 全量事件外发):headless 用 send() 的集成方经 sdk.hook 听 tool_call/reasoning/text
      // 等过程(approval_request 仍不外发 —— 无 UI 响应方路径由中间件 30s 自动拒收口)。
      if ((e as any).type !== 'approval_request') emit(enrichToolResultEvent(e as any) as any)
    }
  }

  // session-history Phase 6:会话历史响应式状态下沉(集成方直接消费 sdk.sessions,无需手动 listSessions/refresh/hook)
  const sessionsRef: Ref<SessionMeta[]> = ref([])
  // ===== P1-11(fix-data-integrity):串行闸 + 在途流注册表建在 core 级 =====
  // shareContext 同 id 多实例共享一个 core = 共享 messages/sessionId/bind —— 屏障必须 core 级,
  // 原实例级私有闸致双实例并发 send/switchSession 写同一 messages(H11 证实);且 core.abortAllActive
  // 原由 _createChatSdk 覆盖赋值,后创建实例顶掉先创建实例的注册表(失联)。
  // 语义变化留痕:shareContext 下生命周期收口(unmount/switchSession/resetSession)中止共享 core 的全部在途流
  // (含其他实例发起的)—— 共享状态不允许孤儿流继续写(推翻 2.39.0「一个实例 unmount 不中断另一实例的生成」注释)。
  const runSerial = createSerialRunner()
  const activeControllers = new Set<AbortController>()
  /** 登记在途流:建内部 controller + 联动外部 signal;返回 controller 与注销函数 */
  function trackActive(outer?: AbortSignal): { controller: AbortController; untrack: () => void } {
    const controller = new AbortController()
    // rv-core F6:listener 具名 + untrack 时移除 —— 原 {once:true} 永不清理,长寿命外部 signal 复用时单调累积
    const relay = () => controller.abort()
    if (outer) {
      if (outer.aborted) controller.abort()
      else outer.addEventListener('abort', relay, { once: true })
    }
    activeControllers.add(controller)
    return {
      controller,
      untrack: () => {
        activeControllers.delete(controller)
        outer?.removeEventListener('abort', relay)
      },
    }
  }
  function abortAllActive(): void {
    for (const c of activeControllers) c.abort()
    activeControllers.clear()
  }

  // 待发引用(page-quote):划词捕获(UI autoQuote)/宿主 sdk.setQuote 挂起,下一条 send 消费即清;
  // UI chip(ChatInput)与宿主 API 共享同一状态,故 core 级(非 chatContext 私有,infoTick/pendingConflict 同款)
  const pendingQuote = ref<MessageQuote | null>(null)

  const core: AgentCore = {
    agentId,
    store,
    messages,
    vfsStore,
    listeners: events.listeners,
    todosMw,
    memoryMw,
    missionMw,
    workingMemoryMw,
    focusMw,
    agent: null,
    initDone: Promise.resolve(),
    sessionId: '',
    refCount: 0,
    mcpClosers: [],
    mcpServers: [],
    mcpFailed: [],
    checkpoint: checkpointMgr,
    dataOpsController,
    skillsController: skillsMw ? skillsMw.controller : null,
    infoTick,
    pendingConflict: conflictMgr.pendingConflict,
    pendingQuote,
    sessions: sessionsRef,
    refreshSessions: () => sl.refreshSessions(),
    liveData,
    usage,
    emit,
    runSerial,
    trackActive,
    abortAllActive,

    /** 卸载 skill 附带工具(setSkills 替换整个列表清全部 / invalidateSkillCache 指定 skill;skill-external-scripts §5) */
    unloadSkillTools(name?: string) {
      if (!name) {
        if (!loadedSkillTools.length) return
        for (const t of loadedSkillTools) { toolSources.delete(t.name); skillToolOwner.delete(t.name) }
        loadedSkillTools = []
      } else {
        const before = loadedSkillTools.length
        loadedSkillTools = loadedSkillTools.filter((t) => {
          if (skillToolOwner.get(t.name) === name) { toolSources.delete(t.name); skillToolOwner.delete(t.name); return false }
          return true
        })
        if (loadedSkillTools.length === before) return
      }
      allTools = rebuildExtraTools()
      if (core.agent) core.agent.setTools(allTools)
    },

    /** 持久化恢复:灌入 messages / vfs / todos / memory / userSkills(hydrate 不触发 vfs save) */
    applySnapshot(snap: SessionSnapshot): void {
      // vfs 先于 messages 恢复:image-input-vision 的轻形态重水化从 vfs 读原图,顺序反了会读空
      if (snap.vfs && vfsStore.hydrate) vfsStore.hydrate(snap.vfs)
      if (snap.messages?.length) {
        // image-input-vision:轻形态恢复 —— 从 vfs 重水化原图 dataUri(直发/重发需要;LRU 已淘汰的图保留轻形态,UI 缩略图降级 + 再发图时诚实报错)
        messages.push(...hydrateImages(snap.messages, (ref) => (ref ? core.vfsStore?.files?.[ref]?.content : undefined) || undefined))
        // 恢复提示(resume-notice):灌入非空历史 → 标记首轮注入「数据可能已变,先核实再断言已完成」。
        // 覆盖 init autoResume / session.id / switchSession 三路径(applySnapshot 是唯一灌历史入口)
        resumeNoticeMw.markResumed()
      }
      if (snap.todos?.length) todosMw.reset(snap.todos)
      // memory:options.memory 优先(非空覆盖),否则用持久化的
      if (snap.memory && !options.memory) memoryMw.reset(snap.memory)
      // automation 断点续跑:恢复 checkpoint 栈 + 累计 usage(刷新后 restoreLastCheckpoint 能用 + 预算统计连续)
      if (snap.checkpoints?.length && checkpointMgr) checkpointMgr.importStack(snap.checkpoints)
      // 恢复累计 usage(断点续跑:刷新后预算统计连续)。一次性恢复覆盖:此处把 snap.usage 整体赋到 usage;
      // 之后 sdk-events afterModel 在恢复后的 usage 上继续累加 —— 非"双写"(applySnapshot 恢复时一次性 + afterModel 每轮累加,时机不同,语义一致:恢复基线 + 后续累加)
      if (snap.usage) Object.assign(usage, snap.usage)
      // context-persist-resilience 功能A:恢复 mission/workingMemory(刷新/切会话后长任务目标 + 工作记忆不丢;reset 在 applySnapshot 前,恢复值不被清)
      if (snap.mission && useMission) missionMw.setMission(snap.mission)
      if (snap.workingMemory && useWorkingMemory) workingMemoryMw.restore(snap.workingMemory)
      // 方案确认留痕恢复(save-and-plan-gates 3c):刷新/切会话回原会话后豁免链不断
      // (内存态刷新即丢 → ApprovalBar 提示行消失 + bulk 豁免失效;随 snapshot 存取)
      if (snap.planConfirmation) sessionVars.lastPlanConfirmation = snap.planConfirmation
      // focus-auto-switch:恢复 focus(刷新/切会话后聚焦状态保留)。
      // multi-focus:归一化(优先 focuses 数组,fallback 旧 focus 单个 → [focus])+ 逐 path 校验剔除失效(schema 变化);与 sdk.setFocus 单一真相
      if (useFocus) {
        const raw = snap.focus
        const foci: Focus[] = !raw ? [] : Array.isArray(raw) ? raw : [raw]
        if (foci.length) {
          const focusSchema = liveData()?.schema
          const valid = focusSchema ? foci.filter((f) => getSchemaAtPath(focusSchema, f.path)) : []
          if (valid.length) {
            focusMw.setFocus(null) // 清默认态,逐个 addFocus 重建多焦点
            valid.forEach((f) => focusMw.addFocus(anchoredFocus(f)))
          }
          if (options.debug && valid.length < foci.length) {
            const dropped = foci.filter((f) => !valid.includes(f)).map((f) => f.path)
            console.warn('[page-agent-sdk][focus] 恢复的焦点部分 path 已失效(schema 变化/无 schema),剔除:', dropped)
          }
        }
      }
      // context-persist-resilience 功能B:加载兜底 GC —— 清历史孤儿(旧存档漏网 / 上轮 GC 漏的);新会话无孤儿则空操作
      gcVfsOrphans()
      // 注:用户创建的 skill 不再随 SessionSnapshot 持久化,由独立 SkillStore 管理(见 loadUserSkillsFromStore)
    },

    /** 添加用户创建的 skill(持久化到 SkillStore + 入 controller;同名覆盖) */
    addSkill(skill: SkillSpec): void {
      const idx = userSkills.findIndex((s) => s.name === skill.name)
      if (idx >= 0) userSkills[idx] = skill
      else userSkills.push(skill)
      syncUserSkills()
      if (skillStore) void skillStore.put(toPersistedSkill(skill))
    },
    /** 删除用户创建的 skill(仅删用户创建的;从 SkillStore 移除);返回是否删除成功 */
    removeSkill(name: string): boolean {
      const idx = userSkills.findIndex((s) => s.name === name)
      if (idx < 0) return false
      userSkills.splice(idx, 1)
      syncUserSkills()
      if (skillStore) void skillStore.remove(name)
      return true
    },
    /** 列出用户创建的 skill 名(仅用户创建的,不含集成方 initialSkills) */
    listUserSkills(): string[] {
      return userSkills.map((s) => s.name)
    },
    /** 读取用户创建的 skill 详情(SkillPanel 编辑时调) */
    getUserSkill(name: string): { name: string; description: string; content: string } | undefined {
      const s = userSkills.find((u) => u.name === name)
      if (!s) return undefined
      return {
        name: s.name,
        description: s.description,
        content: typeof s.getContent === 'function' ? (s.getContent() as string) : '',
      }
    },

    /** 一轮结束后:裁内存历史(防 OOM)+ 安排持久化(debounced)。落盘等待由 onPersist/send 显式 await flush 保证 */
    afterRound(): void {
      trimMemoryMessages()
      sl.persistRuntime()
    },

    /**
     * 等待持久化落定(宿主控制面):默认等待本地 pending+in-flight(超时 timeoutMs ?? flushTimeoutMs,不 reject;
     * 超时经 degraded/storage 事件留痕);sync:true 额外以独立有限总预算(默认 5000,不受 opTimeoutMs:0 影响)
     * 等待组合后端 mirror 队列+在飞排空(失败只留痕不 reject);无 store 快速 resolve。
     */
    async flushStorage(opts?: { sync?: boolean; timeoutMs?: number; syncTimeoutMs?: number }): Promise<void> {
      if (!store) return
      if (opts?.sync) cancelSessionStoreSyncDebounce(store)
      try { await store.flush(opts?.timeoutMs) } catch { /* flush 自身不 reject;防御 */ }
      if (opts?.sync) {
        const budget = opts.syncTimeoutMs !== undefined && Number.isFinite(opts.syncTimeoutMs) && opts.syncTimeoutMs > 0
          ? Math.min(Math.floor(opts.syncTimeoutMs), 2_147_483_647)
          : 5000
        try { await drainSessionStoreSync(store, budget) } catch { /* 同步失败只留痕不 reject */ }
      }
    },

    /** 清除代码资产复用缓存(vfs 命名空间 holder):重新生成前调,强制子 agent 重新生成而非复用未提交工作副本 */
    clearCodeReuse(): void {
      const s = vfsStore as unknown as { __pgPendingRetry?: Set<string>; __pgLastCheckout?: Map<string, string> }
      s.__pgPendingRetry?.clear()
      s.__pgLastCheckout?.clear()
    },

    async send(message: string, options?: SendOptions): Promise<string> {
      await core.initDone
      // 存活守卫(rv-core F6):runSerial 排队的 send 在等待期间双实例 unmount(release → refCount 0)后
      // 照常执行会烧 LLM + 写已释放 core;refCount≤0 直接拒(排队等待白等比烧 token 好)
      if (core.refCount <= 0) throw new Error('page-agent-sdk: agent 已释放(unmount),拒绝排队中的 send')
      // 容错:partial 调用(headless 实测 sdk.send(msg) 不传 options)→ 默认空对象,避免 options.mission 误访问 undefined
      options = options ?? {}
      // mission 显式覆盖(send({mission}) 优先于自动 capture)
      if (options?.mission && useMission) missionMw.setMission(options.mission)
      let msg = message
      // image-input-vision 三分支收口(D6 诚实语义):
      // ① 多模态主模型(vision)→ content parts 直发;② 非 vision + 配 images.describe → 集成方识图转述注入(图片不直发);
      // ③ 非 vision + 未配 describe → send 拒绝 + emit(recoverable;不静默丢图 —— 丢图后 agent 凭空回答比报错恶劣)
      const images = (options.images ?? []).filter((im) => im && (im.dataUri || im.vfsRef || im.url))
      if (images.length > MAX_IMAGES_PER_ROUND) {
        throw new Error(`[page-agent-sdk] 单轮最多 ${MAX_IMAGES_PER_ROUND} 张图片(收到 ${images.length})`)
      }
      if (images.length) {
        await imagePipeline.stowImages(images) // url 型跳过;原图入 vfs + thumb(轻形态持久化引用锚;失败留痕不阻塞)
        await imagePipeline.describeIfNeeded(images, msg)
      }
      if (images.length && !modelCaps.vision && !images.every((im) => im.description)) {
        const em = '当前主模型不支持图片输入(modelCaps.vision=false)。请换多模态模型(gpt-4o/claude/qwen-vl)或 LLMConfig 声明 vision:true;或配置 images.describe 绑定识图转述(集成方识图子 agent / 自有 vision API)'
        emit({ type: 'error', message: em, severity: 'recoverable', code: 'IMAGE_UNSUPPORTED_MODEL' } as any)
        throw new Error(`[page-agent-sdk] ${em}`)
      }
      // automation 无人值守错误恢复:致命错误(invoke 抛错)→ restore_last_checkpoint 回到本轮前 + 重试(限 maxAutoRetries 次防循环)。
      // 适合无人值守批量/长任务:单点模型/工具致命错误不永久中断,自动回退重试;确定性错误重试仍耗尽 → fatal(emit + throw)。
      // checkpoint 在 beforeModel save(时点在 push user 后)→ restore 后 messages 已含本轮 user,故用 pushed 标记避免重复 push。
      // flow-robustness P1#12:send 路径同 stream 刷新 vfs 被引用集(原只在 stream 注册 → 跨轮 LRU 淘汰被引用 large_results → vfs_read 404)
      vfsStore?.setProtectedRefs?.(extractVfsRefs(messages))
      const maxAuto = useAutomation ? (options.maxAutoRetries ?? 1) : 0
      let attempt = 0
      let pushed = false
      // P1-1(fix-hang-and-feedback):无响应方路径自动拒确认 + observable error 转发(详见 makeStreamWatch 注释)
      const streamWatch = makeStreamWatch(options.signal)
      // abort→冲突收口联动(flow-robustness P0#2):core.stream 入口有同款,send(invoke)路径原本缺失 ——
      // 乐观锁冲突 ask 挂起期间 signal abort 不解 onConflict Promise → send 永不返回(unmount/switch/reset
      // 可解但 headless 编程式 abort 无出路)。abort 即按「保留外部」收口(keep_external 不写入,与生命周期口径一致)
      if (options.signal) {
        const abortConflict = () => conflictMgr.resolve('keep_external')
        if (options.signal.aborted) abortConflict()
        else options.signal.addEventListener('abort', abortConflict, { once: true })
      }
      const sidAtSend = core.sessionId  // 孤儿收口(rv-core F5):invoke 期间 resetSession/switch 换会话的比对锚
      while (true) {
        if (!pushed) {
          // page-quote:显式 SendOptions.quote 优先且不消费待发;否则消费 pendingQuote(划词/宿主挂起的引用 chip)。
          // automation 重试不重 push(pushed 标记),quote 已随消息不丢;消费即清在此点;S4:anchor 归一后透传
          let explicitQ: MessageQuote | undefined
          if (options.quote?.text) {
            const anc = normalizeQuoteAnchor(options.quote.anchor)
            explicitQ = { text: normalizeQuoteText(options.quote.text), ...(options.quote.source ? { source: options.quote.source } : {}), ...(anc ? { anchor: anc } : {}) }
          }
          const q = explicitQ ?? pendingQuote.value ?? undefined
          messages.push({ role: 'user', content: msg, timestamp: Date.now(), ...(images.length ? { images } : {}), ...(q ? { quote: q } : {}) })
          pushed = true
          if (!explicitQ && pendingQuote.value) pendingQuote.value = null
        }
        try {
          // P1-4(fix-hang-and-feedback):signal 穿透 —— 原 invoke 不带 signal,send 完全不可中断(headless 唯一出路=刷新)
          let reply = await core.agent!.invoke(messages, options.signal, streamWatch)
          // 孤儿收口(rv-core F5):abort 落在模型调用内 → createAgent 不抛、返回 partial;resetSession 同步
          // 无闸,期间已清态/换 sessionId → 不向新会话推孤儿 assistant 也不落盘(返回 partial 给调用方,
          // 留痕丢弃原因)。refCount≤0 = 已 unmount(release),同理不写已释放 core
          if (options.signal?.aborted || core.sessionId !== sidAtSend || core.refCount <= 0) {
            core.agent?.debugLogs?.value?.push({ timestamp: Date.now(), type: 'middleware', data: { stage: 'orphan_round_dropped', fromSession: sidAtSend, aborted: !!options.signal?.aborted, sessionChanged: core.sessionId !== sidAtSend } })
            return reply
          }
          messages.push({ role: 'assistant', content: reply, timestamp: Date.now() })
          core.afterRound()
          // flow-robustness P1#11:flush 错误源分流 —— 落盘失败不是 LLM 错误,不再进上方 fatal 分支
          // (原:flush reject 被误归因 LLM fatal → AUTO_RECOVER_RETRY 回退 checkpoint 重跑整轮烧 token);
          // 留痕后放行,落盘交 debounce/pagehide 兜底
          if (store) {
            try { await store.flush() } catch (e) {
              emit({ type: 'error', message: `落盘失败(不影响本轮回复):${e instanceof Error ? e.message : String(e)}`, severity: 'observable', code: 'PERSIST_FLUSH_FAILED' } as any)
            }
          }
          return reply
        } catch (err) {
          // abort(用户经 signal 中止):不计错误,静默上抛(同 useChat「abort 不计入 error」语义)
          if (isAbort(err, options.signal)) throw err
          let ae = asAgentError(err, 'fatal')
          // model-offline-guidance:emit 携带结构化 MODEL_UNAVAILABLE 码(引导文案已由 coreModelCall 装饰进 message;此处兜底装饰经不经 coreModelCall 的错误源;severity 仍 fatal)
          if (decorateModelUnavailable(err)) ae = { ...ae, code: 'MODEL_UNAVAILABLE', message: err instanceof Error ? err.message : ae.message }
          // 仍有重试次数 + 有 checkpoint 可回退 → restore 回本轮前(含本轮 user)+ 重试,emit observable 告知
          if (attempt < maxAuto && checkpointMgr?.canRestore()) {
            attempt += 1
            checkpointMgr.restore()
            pushed = true // restore 后 messages 已含本轮 user(checkpoint 在 beforeModel save,时点在 push user 后),不重复 push
            emit({ type: 'error', message: `致命错误自动恢复(${attempt}/${maxAuto}):${ae.message},已回退 checkpoint 重试`, severity: 'observable', code: 'AUTO_RECOVER_RETRY', context: { attempt, cause: ae.code ?? ae.message.slice(0, 120) } } as any)
            continue
          }
          // 重试耗尽或未开 automation:invoke 抛错 = fatal(emit 结构化 error + 重新抛中断);asAgentError 归一化提取 severity/code/context
          emit({ type: 'error', message: ae.message, severity: ae.severity, ...(ae.code ? { code: ae.code } : {}), ...(ae.context !== undefined ? { context: ae.context } : {}) } as any)
          throw err
        }
      }
    },

    /**
     * 批处理(automation):逐任务跑 agent,每任务前自动 checkpoint(失败可 restoreLastCheckpoint 回退到任务前),
     * 任务间错误隔离(单任务失败不中断整批,记 observable error 继续下一个)。适合无人值守批量操作(批量生成/改一批页面)。
     * 不经 UI 排队(直接 invoke);返回每个任务结果(成功 reply / 失败 error)。配合 capabilities.automation + checkpoint 使用。
     */
    async batch(tasks: string[], onProgress?: (p: BatchProgress) => void, signal?: AbortSignal): Promise<BatchResult[]> {
      await core.initDone
      if (!tasks.length) return []
      if (core.refCount <= 0) throw new Error('page-agent-sdk: agent 已释放(unmount),拒绝排队中的 batch')  // rv-verify A6 同族:release 后剩余任务照跑烧 LLM
      const results: BatchResult[] = []
      const streamWatch = makeStreamWatch(signal)  // P1-1:批处理同样无 UI 响应方,确认超时自动拒;error 转发同 send
      // flow-robustness P1#12:batch 路径同 stream 刷新 vfs 被引用集(原只在 stream 注册 → 跨任务 LRU 淘汰被引用 large_results → vfs_read 404)
      vfsStore?.setProtectedRefs?.(extractVfsRefs(messages))
      // abort→冲突收口联动(flow-robustness P0#2):batch 与 send 同款(invoke 路径冲突 ask 挂起不吃 abort)
      if (signal) {
        const abortConflict = () => conflictMgr.resolve('keep_external')
        if (signal.aborted) abortConflict()
        else signal.addEventListener('abort', abortConflict, { once: true })
      }
      for (let i = 0; i < tasks.length; i++) {
        // P1-4(fix-hang-and-feedback):外部 abort → 停止剩余任务(剩余记 aborted,不静默丢)
        if (signal?.aborted) {
          for (let j = i; j < tasks.length; j++) results.push({ index: j, task: tasks[j], error: 'aborted(外部中止)', ok: false })
          break
        }
        const task = tasks[i]
        // 每任务前存 checkpoint:该任务失败时 restoreLastCheckpoint 可回退到任务前态
        if (checkpointMgr) checkpointMgr.save(`batch:${i}`)
        const beforeLen = messages.length  // 失败时 truncate 回(撤销本轮 user + invoke 期间的中间 push)
        try {
          messages.push({ role: 'user', content: task, timestamp: Date.now() })
          const reply = await core.agent!.invoke(messages, signal, streamWatch)
          messages.push({ role: 'assistant', content: reply, timestamp: Date.now() })
          core.afterRound()
          // P1#11 同 send:flush 失败不标记任务失败(LLM 已成功;落盘交兜底),留痕放行
          if (store) {
            try { await store.flush() } catch (e) {
              emit({ type: 'error', message: `落盘失败(不影响本任务结果):${e instanceof Error ? e.message : String(e)}`, severity: 'observable', code: 'PERSIST_FLUSH_FAILED' } as any)
            }
          }
          results.push({ index: i, task, reply, ok: true })
          onProgress?.({ done: i + 1, total: tasks.length, task, ok: true })
        } catch (err) {
          // 任务级错误隔离:invoke 抛错不中断整批;truncate 回本轮前(撤销 user + 中间 push,防失败 user 残留致下一任务连续 user 上下文错乱 — bug-review MED)+ 记 observable error
          if (messages.length > beforeLen) messages.splice(beforeLen)
          // abort:本任务记 aborted,剩余任务同样标记后收口(不继续跑)
          if (isAbort(err, signal)) {
            results.push({ index: i, task, error: 'aborted(外部中止)', ok: false })
            for (let j = i + 1; j < tasks.length; j++) results.push({ index: j, task: tasks[j], error: 'aborted(外部中止)', ok: false })
            break
          }
          decorateModelUnavailable(err) // model-offline-guidance:批量任务撞离线模型 → 引导随 message 进 BATCH_TASK_FAILED 结果
          const ae = asAgentError(err, 'fatal')
          emit({ type: 'error', message: `批量任务 ${i + 1}/${tasks.length} 失败:${ae.message}`, severity: 'observable', code: 'BATCH_TASK_FAILED', context: { index: i, task: task.slice(0, 100) } } as any)
          results.push({ index: i, task, error: ae.message, ok: false })
          onProgress?.({ done: i + 1, total: tasks.length, task, ok: false })
        }
      }
      return results
    },

    /** 切换会话(F2b 委托 sessionLifecycle;签名经 AgentCore 注解约束)。一次性授权/未送达的动作裁决随会话失效:切换即清空 */
    switchSession: (sessionId) => { approvalGrants.clear(); actionOutcomeChannel.clear(); injectionSuspicions = 0; return sl.switchSession(sessionId) },
    exportSession: (sessionId) => sl.exportSession(sessionId),
    importSession: (data) => sl.importSession(data),

    resetSession: () => { approvalGrants.clear(); actionOutcomeChannel.clear(); injectionSuspicions = 0; sl.resetSession() },

    stream: async (msgs, onEvent, signal) => {
      if (!core.agent) throw new Error('page-agent-sdk: agent 尚未初始化完成,请先 await mount()')
      // image-input-vision(UI 路径,send 走 invoke 不经此):带图 user 消息的收口 ——
      // stow(原图入 vfs + thumb)+ 非 vision 主模型的 describe 旁路 + 诚实闸(三分支同 sdk.send)
      const imgMsg = [...msgs].reverse().find((m) => m.role === 'user' && (m as AgentMessage).images?.length) as AgentMessage | undefined
      if (imgMsg?.images?.length) {
        await imagePipeline.stowImages(imgMsg.images)
        await imagePipeline.describeIfNeeded(imgMsg.images, imgMsg.content)
        if (!modelCaps.vision && !imgMsg.images.every((im) => im.description)) {
          const em = '当前主模型不支持图片输入(modelCaps.vision=false)。请换多模态模型(gpt-4o/claude/qwen-vl)或 LLMConfig 声明 vision:true;或配置 images.describe 绑定识图转述'
          emit({ type: 'error', message: em, severity: 'recoverable', code: 'IMAGE_UNSUPPORTED_MODEL' } as any)
          throw new Error(`[page-agent-sdk] ${em}`)
        }
      }
      // P4(harden-context-resilience):注入被引用集 → vfs LRU 淘汰时跳过被消息引用的 large_results(防 vfs_read 404)
      vfsStore?.setProtectedRefs?.(extractVfsRefs(msgs))
      // 包装:流式事件恒转发内部 UI handler + emit(外发 options.onEvent + sdk.hook listeners)。
      // 修复(P1-23):旧实现仅当传了 options.onEvent 才调 emit → 不传 onEvent 时 sdk.hook() 收不到流式事件。
      const wrappedHandler: StreamHandler = (event) => {
        onEvent?.(enrichToolResultEvent(event)); emit(enrichToolResultEvent(event) as SdkEvent)
        // 子 agent 工具进度 → bump infoTick 让 DebugDrawer「🤖 子 agent」tab 实时刷新
        // (reasoning 高频不 bump:主 UI 已实时展示思考过程,避免 DebugDrawer 高频重算)
        if (event.type === 'subagent' && (event.kind === 'tool_call' || event.kind === 'tool_result')) core.infoTick.value++
      }
      // abort 联动:用户停止生成时,自动收口挂起的乐观锁冲突(按「保留外部」处理,防工具永久挂起)
      if (signal) {
        const abortConflict = () => conflictMgr.resolve('keep_external')
        if (signal.aborted) abortConflict()
        else signal.addEventListener('abort', abortConflict, { once: true })
      }
      // P1-11:在途流登记移入 core 级注册表(此处统一;UI fetchStream = core.stream 也首次纳入,unmount/switch/reset 的 abort 可触达)
      const { controller, untrack } = trackActive(signal)
      return core.agent.stream(msgs, wrappedHandler, controller.signal).finally(untrack)
    },

    release(): void {
      core.refCount--
      if (core.refCount <= 0) {
        abortAllActive() // P1-11:dispose 前先断全部在途流(防流在途关 store/MCP 资源;原 H11「release 关资源时流在途」)
        mcpBackgroundReleased = true // MCP 后台握手若仍在途:完成后直接关连接,不回填已释放 core(mcp-e2e 真测)
        if (store) {
          vfsStore.flush?.()
          void store.flush()
          store.dispose()
        }
        if (skillStore) skillStore.dispose()
        const closers = core.mcpClosers.splice(0)
        if (closers.length) void Promise.allSettled(closers.map((c) => c()))
        sharedCores.delete(agentId)
      }
    },

    resolveConflict: conflictMgr.resolve,

    /** 运行时替换用户工具集(内置不动);立即 rebind + infoTick 刷新 */
    setTools(tools: StructuredToolInterface[]): void {
      userTools.length = 0
      tools.forEach((t) => { userTools.push(t); toolSources.set(t.name, 'user') })
      allTools = rebuildExtraTools()
      if (core.agent) core.agent.setTools(allTools)
      core.infoTick.value++
    },
    /** 运行时追加用户工具(tool-name-collision:重名按后注册覆盖先注册,跨最终工具集去重 + warn,不再静默 return) */
    addTool(tool: StructuredToolInterface): void {
      if (allTools.some((t) => t.name === tool.name)) {
        console.warn(`[page-agent-sdk] 工具 "${tool.name}" 已存在,新工具覆盖(后注册覆盖先注册)`)
      }
      // userTools 内同名先移除(避免数组脏累积);rebuildExtraTools 的 dedupeTools 保证最终唯一(且 user 覆盖 builtin/action)
      for (let i = userTools.length - 1; i >= 0; i--) if (userTools[i].name === tool.name) userTools.splice(i, 1)
      userTools.push(tool)
      toolSources.set(tool.name, 'user')
      allTools = rebuildExtraTools()
      if (core.agent) core.agent.setTools(allTools)
      core.infoTick.value++
    },
    /** 运行时移除用户工具(by name;内置不动);返回是否移除成功 */
    removeTool(name: string): boolean {
      const idx = userTools.findIndex((t) => t.name === name)
      if (idx < 0) return false
      userTools.splice(idx, 1)
      toolSources.delete(name)
      allTools = rebuildExtraTools()
      if (core.agent) core.agent.setTools(allTools)
      core.infoTick.value++
      return true
    },
    /** 运行时切换 LLM(BaseChatModel 或 LLMConfig);rebind + 重解析能力 + infoTick */
    setLlm(llmOpt: BaseChatModel | LLMConfig): void {
      let newLlm: BaseChatModel
      if (isChatModel(llmOpt)) {
        // fix-common-path-failures 1.2:实例路径同样过 Anthropic 消息整形(修前只有配置构造路径打补丁)
        newLlm = ensureAnthropicShaping(llmOpt as BaseChatModel) as BaseChatModel
      } else {
        const cfg = llmOpt as LLMConfig
        if ((cfg.provider ?? 'openai') === 'anthropic') {
          // Anthropic 动态 import 无法同步:setLlm 是同步契约(void),切 Anthropic 需传预构造的 BaseChatModel 实例
          throw new Error('[page-agent-sdk][setLlm] 切换到 Anthropic 需传 BaseChatModel 实例(动态 import 无法同步);请先 const { ChatAnthropic } = await import("@langchain/anthropic") 构造实例后传入')
        }
        newLlm = constructOpenLlmSync(cfg)
      }
      if (typeof (newLlm as any).bindTools !== 'function' && options.debug) {
        console.warn('[page-agent-sdk][setLlm] 新模型不支持 bindTools(tool calling 会失效)')
      }
      // B3(retry-visibility 边界,2026-09-09):预构造实例内层重试 >0 → warn + observable(与装配期同口径)
      flagInstanceInnerRetries(newLlm, { emit })
      currentLlm = llmOpt
      // harden-context-resilience:权威重算 modelCaps(用原 llmOpt,保留 LLMConfig.contextWindow 声明)+ 最小窗口校验 + 集中回灌
      // (setLlm 把 LLMConfig 构造成 BaseChatModel 实例后 contextWindow 声明丢失;onLlmChange 拿不到 → 在此用 llmOpt 重算)
      const llmCfg = isChatModel(llmOpt) ? undefined : (llmOpt as LLMConfig)
      modelCaps = resolveModelCaps({
        model: llmCfg?.model ?? (llmOpt as any).model ?? (llmOpt as any).modelName,
        contextWindow: options.contextWindow ?? llmCfg?.contextWindow,
        maxOutputTokens: options.maxOutputTokens ?? llmCfg?.maxOutputTokens,
        vision: llmCfg?.vision ?? (llmOpt as any).vision,
      })
      if (modelCaps.contextWindow < MIN_CONTEXT_WINDOW) {
        throw new Error(`[page-agent-sdk][setLlm] 新模型上下文窗口 ${modelCaps.contextWindow} 小于最小支持 ${MIN_CONTEXT_WINDOW}(需 ≥200K 窗口模型)`)
      }
      if (core.agent) {
        core.agent.setLlm(newLlm) // → onLlmChange(仅更新 currentLlm 实例)
        core.agent.setModelCaps?.(modelCaps) // offload 阈值跟随新窗口(修原固化)
      }
      summarizationMw?.setContextWindow?.(modelCaps.contextWindow)
      contextInspectorMw?.setContextWindow?.(modelCaps.contextWindow)
      core.infoTick.value++
      if (options.debug) console.log('[page-agent-sdk][setLlm] 重解析 modelCaps + 回灌:', modelCaps)
    },
    /** 运行时更新 memory;支持 string 与同步/异步函数(异步函数后台求值,下一轮 beforeAgent 前就绪)。同步落盘会话快照(memory-architecture-fixes D3)*/
    setMemory(source: string | (() => string | Promise<string>)): void {
      memoryMw.reset(source)
      if (typeof source === 'function') {
        // 异步函数:求值完成再落盘(resolve 失败内部降级 '',照常落盘)
        void memoryMw.refresh().then((text) => { if (useMemory) sl.persistSave({ memory: text }) })
      } else if (useMemory) {
        sl.persistSave({ memory: memoryMw.get() })
      }
      core.infoTick.value++
    },
    /** 重新求值当前 memory 函数 source(用于 RAG 文档更新后强制刷新);返回最新文本(更新后落盘快照) */
    refreshMemory(): Promise<string> {
      const p = memoryMw.refresh()
      if (useMemory) void p.then((text) => sl.persistSave({ memory: text }))
      return p
    },
    /** 运行时替换预声明子 agent 列表(重新生成委派工具 + rebind) */
    setSubagents(configs: SubagentConfig[]): void {
      if (!subagentsController) {
        if (options.debug) console.warn('[page-agent-sdk][setSubagents] 未配 subagents:[] 或 capabilities.subagent 关闭,忽略')
        return
      }
      // 注入遥测接线(同初始装配):新进 rag 工具壳接计数留痕(幂等,已接过的 no-op)
      for (const s of configs) wireContentTelemetry(s.tools, onInjectionSuspicion)
      subagentsController.set(configs)
      core.infoTick.value++
    },
    /** 运行时追加预声明子 agent */
    addSubagent(config: SubagentConfig): void {
      if (!subagentsController) {
        if (options.debug) console.warn('[page-agent-sdk][addSubagent] 未配 subagents:[] 或 capabilities.subagent 关闭,忽略')
        return
      }
      wireContentTelemetry(config.tools, onInjectionSuspicion)  // 注入遥测接线(同 setSubagents)
      subagentsController.add(config)
      core.infoTick.value++
    },
    /** 运行时移除预声明子 agent(by id) */
    removeSubagent(id: string): boolean {
      if (!subagentsController) {
        if (options.debug) console.warn('[page-agent-sdk][removeSubagent] 未配 subagents:[] 或 capabilities.subagent 关闭,忽略')
        return false
      }
      const removed = subagentsController.remove(id)
      if (removed) core.infoTick.value++
      return removed
    },
    /** 运行中子 agent 列表(观察层;空=无在跑;capabilities.subagent 关闭 → 空数组) */
    getActiveSubagents(): SubagentRunState[] {
      return subagentTracker?.getActive() ?? []
    },
    /** 子 agent 委派历史(观察层 getter;LRU≤20,最新在前;每次访问实时取最新) */
    get subagentHistory(): SubagentRunState[] {
      return subagentTracker?.getHistory() ?? []
    },

    /** 检视 agent 详情:tools/skills/data/memory/middleware/todos(inspect() 与 debug 窗口消费) */
    getInfo(): AgentInfo {
      return {
        id: agentId,
        sessionId: core.sessionId,
        model: isChatModel(currentLlm) ? ((currentLlm as any).model ?? (currentLlm as any).modelName) : (currentLlm as LLMConfig).model,
        // 代理到 createAgent 权威拼装(base + Σ augmentPrompt,含 usageHints/skills/memory/todos/subagents/augmentSystem 等全部段);agent 未构造时回退 base+data(fix-introspection-consistency)
        systemPrompt: core.agent?.getEffectiveSystemPrompt?.() ?? (baseSystemPrompt + buildDataPrompt(liveData(), options.schemaHint)),
        tools: (core.agent?.allTools ?? allTools).map((t) => ({ name: t.name, description: t.description, schema: (t as any).schema, source: toolSources.get(t.name) || 'user' })),
        skills: (skillsMw ? skillsMw.controller.get() : (options.skills ?? [])).map((s) => ({ name: s.name, description: s.description })),
        data: liveData() ? { description: liveData()!.description, schema: liveData()!.schema } : undefined,
        contextPreset: options.contextPreset ?? 'auto',
        // 压缩触发配置反射(context-economy-phase2:softCap 解析结果可见,集成方可核对提前压缩是否生效)
        compression: {
          contextWindow: modelCaps.contextWindow,
          summaryThresholdRatio: resolvedCtxOpts.summaryThresholdRatio ?? 0.5,
          promptSoftCap: resolvePromptSoftCap(modelCaps.contextWindow, resolvedCtxOpts.promptSoftCapTokens),
        },
        memory: memoryMw.get(),
        // stale-read-invalidation 会话累计(顶层字段,不寄生 inspect().context —— 那是 contextInspector 每轮覆盖快照且随其开关消失)
        staleReadsInvalidated: core.agent?.getStaleReadsInvalidated?.() ?? 0,
        // S2 宿主变更失效会话累计(notifyHostChange 触发的页面读占位替换;与 staleReadsInvalidated 分列 —— 触发源不同)
        hostReadsInvalidated: hostChangeState.readsInvalidated,
        // 注入遥测会话累计(content-trust-and-observability):外部内容通道回执组装点命中 suspected_injection 次数;switch/reset 清零
        injectionSuspicions,
        // content-proposals 反射(配置存在才出现):pending 轻投影 + 会话累计 + 最近裁决
        ...(proposalChannel ? { proposals: proposalChannel.snapshot() } : {}),
        // auto-host-watch 反射:配置存在才出现(_createChatSdk 传入 state 载体);enabled=false = 服务端/headless 特性探测全缺(合法 no-op)
        ...(hostWatchState ? { hostWatch: { ...hostWatchState } } : {}),
        // 一次性授权反射(4.26):配置存在才出现;grantedTools = 当前会话已免确认的工具名(宿主据此做撤销 UI)
        ...(options.approval ? { approvals: { remember: options.approval.remember === true, grantedTools: [...approvalGrants] } } : {}),
        llmRetries: core.agent?.getLlmRetries?.() ?? 0,
        llmCallFailures: core.agent?.getLlmCallFailures?.() ?? 0,
        // A9 观测面:收口门禁会话累计(page_assertion_gate 键存在性 = S3 domInspect 装配反射) +
        // 最近一次 system 段构成(dropped = 超预算被 drop,修前仅 console.warn 零可观察)
        gates: core.agent?.getGateStats?.(),
        systemSegments: core.agent?.getLastSystemSegments?.() ?? [],
        middleware: middlewares.map((m) => m.name),
        todos: (core.agent?.getState?.()?.todos ?? []).map((t) => ({
          id: t.id, content: t.content, status: t.status,
          ...(t.parentId !== undefined ? { parentId: t.parentId } : {}),
          ...(t.deps !== undefined ? { deps: t.deps } : {}),
          ...(t.criteria !== undefined ? { criteria: t.criteria } : {}),
          ...(t.evidence !== undefined ? { evidence: t.evidence } : {}),
        })),
        planPhase: todosMw.getPlanPhase(),
        mission: useMission ? missionMw.getMission() : undefined,
        // 方案确认留痕(save-and-plan-gates 3c):本会话最近一次 RHC 方案确认(带 options);DebugDrawer 可见
        planConfirmation: sessionVars.lastPlanConfirmation,
        workingMemory: useWorkingMemory ? workingMemoryMw.getWorkingMemory() : undefined,
        focus: useFocus ? focusMw.getFocus() : undefined,
        focuses: useFocus ? focusMw.getFocuses() : [],
        actions: actionsToInspectInfo(options.actions ?? {}),
        subagent: {
          enabled: !!subagentMw,
          maxDepth: options.subagent?.maxDepth ?? 1,
          maxParallel: options.subagent?.maxParallel ?? 4,
          // 单次委派总时长(flow-robustness P1#4:undefined → 默认 1800000(2026-08-28 抬升对齐流总时长);0 = 关;反射实际生效值)
          timeoutMs: options.subagent?.timeoutMs !== undefined ? (options.subagent.timeoutMs > 0 ? options.subagent.timeoutMs : 0) : 1_800_000,
          allowedTools: options.subagent?.allowedTools ?? [],
          // 预声明子 agent 列表(动态:反映 setSubagents/addSubagent/removeSubagent 后的最新;含 thinkingMode/thinkingApplied 反射)
          subagents: (subagentsController?.get() ?? []).map(reflectSubagentThinking),
          // 观察层:运行中(active)+ 历史(history LRU≤20)委派状态(会话级,实时反映)
          active: subagentTracker?.getActive() ?? [],
          history: subagentTracker?.getHistory() ?? [],
          // 组件锁视图(组件名 → 占用委派 taskId;parallel-subagent-delegation Q4a,无锁场景为空对象)
          lockedComponents: componentLock?.locked() ?? {},
        },
        verify: {
          enabled: !!verifyMw,
          maxAttempts: useVerify ? verifyMaxAttempts : 0,
          adversarial: useVerify && !!options.verify?.adversarial,
        },
        // 上下文构成快照(每轮 wrapModelCall 覆盖;复用 state.lastCompression 注入压缩统计,非新增写入路径)
        context: (() => {
          const snap = contextInspectorMw?.getSnapshot()
          if (snap) {
            const lc = core.agent?.getState?.()?.lastCompression
            if (lc) snap.compression = lc
          }
          return snap
        })(),
        mcp: { servers: core.mcpServers, ...(core.mcpFailed.length ? { failed: core.mcpFailed } : {}) },
        lastCompression: core.agent?.getState?.()?.lastCompression as AgentInfo['lastCompression'],
        checkpoints: checkpointMgr
          ? { enabled: true, auto: checkpointAuto, list: checkpointMgr.list() }
          : undefined,
        storage: store?.getStatus?.(),
      }
    },
    /**
     * 导出诊断报告(JSON 字符串):debugLogs/messages/inspect/usage/conflict/主数据摘要一次聚合,
     * 用户复制给维护者排查(editor_fangzhou 实测需求)。
     * 隐私/安全:不含 apiKey(inspect/debugLogs 源无凭据);zod schema 不进报告(内部结构含引用,替换为 topKeys 摘要);
     * bind 不 dump 全量(仅 description+顶层 keys+字节量级);url 凭据键打码(diagnostics.maskUrlCredentials)。
     */
    exportDiagnostics(): string {
      const info = core.getInfo()
      // zod schema 对象不可安全 JSON 化(_def 内部结构/可能的 lazy 循环)→ 替换为摘要字段
      const safeInfo: Record<string, unknown> = {
        ...info,
        tools: info.tools.map(({ schema: _schema, ...rest }) => rest),
        data: info.data ? { description: info.data.description, schemaTopKeys: getSchemaTopKeys(info.data.schema as never) ?? [] } : undefined,
      }
      const cfg = core.liveData()
      let dataSummary: DiagnosticsDataSummary | null = null
      if (cfg) {
        let approxBytes = -1
        let topKeys: string[] = []
        try {
          const s = JSON.stringify(cfg.bind)
          approxBytes = s ? s.length : 0
          if (cfg.bind && typeof cfg.bind === 'object' && !Array.isArray(cfg.bind)) topKeys = Object.keys(cfg.bind as Record<string, unknown>)
        } catch { approxBytes = -1 }
        dataSummary = { description: cfg.description, topKeys, approxBytes }
      }
      const report = buildDiagnosticsReport({
        debugLogs: core.agent?.debugLogs?.value ?? [],
        messages: core.messages as unknown as Array<Record<string, unknown>>,
        info: safeInfo as never,
        usage: { ...core.usage },
        pendingConflict: core.pendingConflict?.value ?? null,
        sessionId: core.sessionId,
        dataSummary,
      })
      return stringifyDiagnosticsReport(report)
    },
    /** 读取当前 mission(capture 或 setMission;capabilities.missionAnchor:false → undefined) */
    getMission(): Mission | undefined {
      return useMission ? missionMw.getMission() : undefined
    },
    /** 显式设置/覆盖 mission(传 {goal} 重设;传 {goal,criteria} 整体替换;传 {} 清空);capabilities 关时 warn 不抛 */
    setMission(m: Partial<Mission>): void {
      if (!useMission) {
        if (options.debug) console.warn('[page-agent-sdk][mission] capabilities.missionAnchor 关闭,setMission 忽略')
        return
      }
      missionMw.setMission(m)
      core.infoTick.value++ // 触发 DebugDrawer 刷新
    },
    /** 读取当前聚焦焦点(兼容:返回首个 focus;未聚焦 / capabilities.focus:false → undefined) */
    getFocus(): Focus | undefined {
      return useFocus ? focusMw.getFocus() : undefined
    },
    /** 读取全部聚焦焦点(multi-focus;空数组=未聚焦;capabilities.focus:false → []) */
    getFocuses(): Focus[] {
      return useFocus ? focusMw.getFocuses() : []
    },
    /** 设置聚焦焦点(替换全部;path 经 getSchemaAtPath 校验在 schema 内才可聚焦);非法/无 schema 返回 {ok:false,error};capabilities.focus:false 返回 {ok:false} 不抛 */
    setFocus(focus: Focus): { ok: boolean; error?: string } {
      const r = validateFocusInput(focus, 'setFocus', useFocus, () => liveData()?.schema, options.debug)
      if (!r.ok) return r
      focusMw.setFocus(anchoredFocus(focus))
      if (options.debug && focusMw.isInvokeActive()) console.info('[page-agent-sdk][focus] 在途流程进行中,聚焦将在下一次输入生效(当前流程不受影响)')
      core.infoTick.value++ // 触发 DebugDrawer 刷新
      return { ok: true }
    },
    /** 追加聚焦焦点(multi-focus 累积,去重 by path;校验同 setFocus);capabilities.focus:false 返回 {ok:false} */
    addFocus(focus: Focus): { ok: boolean; error?: string } {
      const r = validateFocusInput(focus, 'addFocus', useFocus, () => liveData()?.schema, options.debug)
      if (!r.ok) return r
      // 焦点数上限:augmentPrompt 为每个焦点注入子树 schema,过多撑爆 system prompt(harden-context-resilience 25% 预算会 drop)
      if (focusMw.getFocuses().length >= 8) {
        if (options.debug) console.warn('[page-agent-sdk][focus] addFocus 拒绝:焦点数已达上限 8(augmentPrompt 注入每焦点子树 schema,过多致 system prompt 超预算)')
        return { ok: false, error: '焦点数上限 8(避免 system prompt 撑爆)' }
      }
      focusMw.addFocus(anchoredFocus(focus))
      if (options.debug && focusMw.isInvokeActive()) console.info('[page-agent-sdk][focus] 在途流程进行中,聚焦将在下一次输入生效(当前流程不受影响)')
      core.infoTick.value++
      return { ok: true }
    },
    /** 移除单个聚焦焦点(by path);capabilities.focus:false → no-op */
    removeFocus(path: string): void {
      if (!useFocus) return
      focusMw.removeFocus(path)
      core.infoTick.value++
    },
    /** 清除全部聚焦焦点(退出精修模式,恢复全量可操作范围) */
    clearFocus(): void {
      if (!useFocus) return
      focusMw.clearFocus()
      core.infoTick.value++
    },
    /** 挂「待发引用」(page-quote):下一条 send 附带并消费;空文本 = 清除;文本归一 + 截 2000;S4 第三参 DOM 锚点(归一后随引用注入元信息行) */
    setQuote(text: string, source?: string, anchor?: MessageQuote['anchor']): void {
      const norm = normalizeQuoteText(text ?? '')
      const anc = normalizeQuoteAnchor(anchor)
      pendingQuote.value = norm ? { text: norm, ...(source ? { source } : {}), ...(anc ? { anchor: anc } : {}) } : null
    },
    /** S2 宿主变更通知(host-integration-contract):幂等可重复调 —— 流内触发页面读占位失效,跨轮注入一次性重读提示段 */
    notifyHostChange(opts?: { reason?: string }): void {
      const reason = typeof opts?.reason === 'string' ? opts.reason.trim().slice(0, 200) : ''
      hostChangeState.epoch += 1
      // notices 去重封顶(≤5,防滥用刷屏;占位本身是替换不涨 token)
      if (reason && !hostChangeState.notices.includes(reason)) hostChangeState.notices.push(reason)
      else if (!reason) hostChangeState.notices.push('')
      if (hostChangeState.notices.length > 5) hostChangeState.notices.splice(0, hostChangeState.notices.length - 5)
      core.agent?.debugLogs?.value?.push({
        timestamp: Date.now(), type: 'middleware',
        data: { stage: 'host_change_notified', epoch: hostChangeState.epoch, reason: reason || undefined },
      })
      core.infoTick.value++
    },
    /** 清除待发引用 */
    clearQuote(): void {
      pendingQuote.value = null
    },
    /** 撤销全部一次性授权(4.26):清空会话级授权集,后续调用恢复逐次确认;幂等,空集调用无害 */
    revokeApprovalGrants(): void {
      const had = approvalGrants.size > 0
      approvalGrants.clear()
      if (had) {
        core.agent?.debugLogs?.value?.push({ timestamp: Date.now(), type: 'middleware', data: { stage: 'approval_grants_revoked' } })
        core.infoTick.value++
      }
    },
    /** content-proposals:宿主裁决回传(applied/discarded)→ 提案出队 + 事件 + 下轮一次性结局注入段。
     *  返回 false = id 未知或已裁决(幂等);detail 如写回失败的说明会进结局段 */
    resolveProposal(id: string, outcome: 'applied' | 'discarded', detail?: string): boolean {
      const ok = proposalChannel ? proposalChannel.resolve(id, outcome, detail) : false
      if (ok) core.infoTick.value++
      return ok
    },
    /** deferredWrite 动作裁决回传(action-resolve-outcome):结局(applied/discarded + detail 自由文本)
     *  → 下一轮一次性系统段 + action_resolved 事件 + debugLogs 留痕。名字键:同名字不同结局 = 新裁决
     *  覆盖旧笔;相同结局重报/未标记 deferredWrite/未知名 → false(幂等)。裁决到达不打断在途轮 */
    resolveAction(name: string, outcome: 'applied' | 'discarded', detail?: string): boolean {
      const ok = actionOutcomeChannel.resolve(name, outcome, detail)
      if (ok) core.infoTick.value++
      return ok
    },
    /** content-proposals:只读投射(pending 轻投影/累计/最近裁决;渲染与对账用) */
    getProposals() {
      return proposalChannel ? proposalChannel.snapshot() : null
    },
  }

  /** 解析会话 id + 载入快照(仅 store 非 null 时) */
  async function resolveAndLoad(): Promise<void> {
    if (!store) return
    // team-audit P1#4:恢复读路径吞错降级 —— load/listSessions 失败不再上抛(原裸 await → initDone reject →
    // core.agent 永不构造 → mount/send 全 reject,SDK 整体不可用;REST 瞬时 500/内置 IDB QuotaExceeded 同炸,
    // doc/usage-guide「后端抛错不炸 SDK」承诺原只覆盖写路径)。降级空会话 + SESSION_RESTORE_FAILED observable
    // (与 switchSession 的 SESSION_SNAPSHOT_LOAD_FAILED 同口径);createSession 自身已吞 backend.set 错(降级语义)。
    // 恢复读失败与「正常无快照」分流(fix-silent-data-loss ③,#35):失败时调用方换新会话 id 建降级会话,
    // 绝不沿用请求的 id 落盘 —— 修前同 id 重建空会话,用户再发一条消息就把原会话历史整体覆盖。
    // 「读失败」含三种:load 抛错、存储就绪状态未落定(storage 层明确拒绝)、已存记录损坏(followups D6)。
    const safeLoad = async (sid: string): Promise<{ snap?: SessionSnapshot; failed?: string }> => {
      try {
        return { snap: await store.load(agentId, sid) }
      } catch (e) {
        return { failed: e instanceof Error ? e.message : String(e) }
      }
    }
    /** 降级会话:换新随机 id(原 id 数据不动)+ 发 SESSION_RESTORE_FAILED(context = 请求 id(可得时)+ 实际 id)+ debugLogs 留痕 */
    const startDegradedSession = async (requestedId: string | undefined, message: string, title?: string): Promise<void> => {
      core.sessionId = await store.createSession(agentId, title)
      emit({
        type: 'error',
        message: `会话快照读取失败,已降级空会话:${message}。原会话(${requestedId ?? '?'})数据未动,存储恢复后可 switchSession 切回。`,
        severity: 'observable',
        code: 'SESSION_RESTORE_FAILED',
        context: { ...(requestedId !== undefined ? { requestedSessionId: requestedId } : {}), sessionId: core.sessionId },
      } as any)
      const entry = { timestamp: Date.now(), type: 'middleware' as const, data: { stage: 'session_restore_failed', code: 'SESSION_RESTORE_FAILED', message, ...(requestedId !== undefined ? { requestedSessionId: requestedId } : {}), sessionId: core.sessionId } }
      if (core.agent?.debugLogs) core.agent.debugLogs.value.push(entry)
      else initLogs.push(entry)
    }
    /** 会话列表读取:失败不抛,由调用方在拿到新 id 后经 startDegradedSession 留痕(带实际 id) */
    const safeList = async (): Promise<{ sessions: { sessionId: string }[]; failed?: string }> => {
      try {
        return { sessions: await store.listSessions(agentId) }
      } catch (e) {
        return { sessions: [], failed: e instanceof Error ? e.message : String(e) }
      }
    }
    // flow-robustness P1#5:ready 包 race 5s —— IDB open 卡 blocked(跨 tab 版本锁)时原实现拖死
    // initDone → mount 永不 resolve;超时放行(backend 预置内存,窗口内读写降级不炸),留痕可见。
    // 注意 ready(false)(后端不可用降级内存)是合法快速落定,自带 degraded 事件,不算超时不重复留痕
    const READY_TIMEOUT = Symbol('storage-ready-timeout')
    const readyResult = await Promise.race([
      store.ready.then(() => 'ready' as const),
      new Promise<typeof READY_TIMEOUT>((r) => setTimeout(() => r(READY_TIMEOUT), 5000)),
    ])
    if (readyResult === READY_TIMEOUT) {
      console.warn('[page-agent-sdk][persist] 存储初始化 5s 未就绪(可能被其他标签页锁住),已放行;持久化暂降级内存,就绪后自动恢复')
      emit({ type: 'error', message: '存储初始化 5s 未就绪(IDB blocked?),已放行降级运行', severity: 'observable', code: 'STORAGE_READY_TIMEOUT' } as any)
    }
    const sessOpts = options.session || {}
    if (sessOpts.id) {
      core.sessionId = sessOpts.id
      const { snap, failed } = await safeLoad(core.sessionId)
      if (snap) {
        core.applySnapshot(snap)
        emit({ type: 'session_restored', sessionId: core.sessionId, rounds: snap.messages?.length ?? 0 })
      } else if (failed) await startDegradedSession(sessOpts.id, failed, sessOpts.title)
      else await store.createSession(agentId, sessOpts.title, core.sessionId)  // 读正常但无快照(meta 空会话):沿用显式 id(现状)
    } else if (sessOpts.autoResume !== false) {
      const { sessions, failed: listFailed } = await safeList()
      if (listFailed) {
        await startDegradedSession(undefined, `会话列表读取失败(${listFailed})`, sessOpts.title)  // 列表都读不到:新建会话并留痕(带实际 id),不猜哪条是最近会话
      } else {
        if (options.debug) console.log('[page-agent-sdk][restore] listSessions', agentId, sessions.length, sessions.map((s) => s.sessionId))
        if (sessions.length) {
          const firstId = sessions[0].sessionId
          core.sessionId = firstId
          const { snap, failed } = await safeLoad(core.sessionId)
          if (snap) {
            core.applySnapshot(snap)
            emit({ type: 'session_restored', sessionId: core.sessionId, rounds: snap.messages?.length ?? 0 })
            if (options.debug) console.log('[page-agent-sdk][restore] 恢复会话', core.sessionId, `${snap.messages?.length ?? 0} msgs`)
          } else if (failed) {
            await startDegradedSession(firstId, failed, sessOpts.title)  // 降级到新会话,不采纳首条 id(防覆盖原历史)
          } else if (options.debug) {
            console.log('[page-agent-sdk][restore] 会话 meta 存在但快照为空', core.sessionId)
          }
        } else {
          core.sessionId = await store.createSession(agentId, sessOpts.title)
          if (options.debug) console.log('[page-agent-sdk][restore] 新建会话(无历史)', core.sessionId)
        }
      }
    } else {
      core.sessionId = await store.createSession(agentId, sessOpts.title)
    }
    // memory 落盘(memory-architecture-fixes D3):每次启动确保持久化(options.memory 或 applySnapshot 恢复的值/预挂载 setMemory 的值;
    // 空则跳过省一次写)。加载时 options.memory 优先已在 applySnapshot 处理;函数 source 落盘已解析文本
    if (useMemory && (options.memory || memoryMw.get())) sl.persistSave({ memory: memoryMw.get() || (typeof options.memory === 'string' ? options.memory : '') })
    void sl.refreshSessions()  // session-history Phase 6:init 载入会话后刷新历史列表(内部已吞错)
  }

  /** Skill 独立加载:从 SkillStore 恢复用户创建的 skill(与 storage 选项分离,即使 storage:false 也持久化) */
  async function loadUserSkills(): Promise<void> {
    await loadUserSkillsFromStore()
  }

  /**
   * 内存对话轮数上限:超限把最旧轮次压缩为一条摘要 system 消息(原地 splice,保持共享响应式引用)。
   * storage:false 也生效 —— 纯内存历史累积的 OOM 兜底。
   * 核心逻辑经纯函数 trimMemoryMessagesImpl(可单测):头部旧摘要并入新摘要,防更早摘要逐级丢失。
   */
  /** context-persist-resilience 功能B:快照指定 messages 引用的 vfs 大结果原文(归档用,读 vfsStore.files) */
  function snapshotVfsResults(msgs: AgentMessage[]): Record<string, string> {
    const out: Record<string, string> = {}
    for (const p of extractVfsRefs(msgs)) {
      const f = vfsStore.files[p]
      if (f) out[p] = f.content
    }
    return out
  }
  /** context-persist-resilience 功能B:可达性 GC —— 扫当前 messages 引用,删 vfs 不可达的 large_results(trim 后 / 加载兜底触发;delete 经 Proxy 落盘) */
  function gcVfsOrphans(): void {
    const toRemove = gcVfsLargeResults(vfsStore.files, extractVfsRefs(messages))
    for (const k of toRemove) delete vfsStore.files[k]
  }

  function trimMemoryMessages(): void {
    const r = trimMemoryMessagesImpl(messages, maxMemoryRounds)
    if (!r.trimmed) return
    const { older, summary } = r
    // context-persist-resilience 功能B:trim 收口 —— 快照 older vfs → 归档通知(带 vfs 大结果)→ 删 → GC
    // 删之前发通知,保证 dropped/vfsResults 是完整原文(还没被删);vfsResults 让集成方归档完整(对话 + 大结果)
    emit({
      type: 'context_trimmed',
      dropped: older.map((o) => ({
        round: o.round,
        user: o.userMsg.content,
        assistant: o.assistantMsgs.map((m) => m.content),
        steps: o.assistantMsgs.flatMap((m) => m.steps ?? []),
      })),
      vfsResults: snapshotVfsResults(older.flatMap((o) => [o.userMsg, ...o.assistantMsgs])),
      summary: summary.content as string,
      reason: 'max_memory_rounds',
    })
    messages.splice(r.deleteFrom, r.deleteCount, summary)
    // fix-common-path-failures 2.2:头部裁掉 older 轮后摘要缓存覆盖计数同步下调(否则 trim 后轮数重排,
    // 旧 LLM 摘要被当成仍全覆盖 → 新滚入 older 的轮次既不在摘要里也不在近窗里)
    summarizationMw?.notifyHistoryTrimmed(r.older.length)
    gcVfsOrphans() // 删 older 后扫剩余引用,回收不可达的 large_results(被剩余轮引用的留)
    // recall-and-trim-llm 方向2:trim 异步 LLM 增强 —— 同步模板占位已 splice+落盘,异步用 LLM 重摘要 older 替换(照 titleLlmInvoke fire-and-forget 模式)。
    // 配置门:enableLLMSummary 默认 true(conservative 显式 false 不触发);优雅降级(LLM 失败/无 invoke 保留模板);竞态守卫(summaryMsg 未被新一轮 trim/clearSession 移除才替换)
    if (enableTrimLlm && summaryLlmInvoke) {
      const summaryMsg = r.summary // 引用(splice 进 messages 的同一条,用于竞态守卫 indexOf)
      const { prevSeg } = r
      void (async () => {
        try {
          const llmDigest = await summaryLlmInvoke(indexSummarize(older, trimPreserveSet))
          // 竞态守卫:summaryMsg 仍在 messages(未被新一轮 trim 覆盖 / clearSession 移除)才替换;indexOf<0 放弃保留当前态
          const idx = messages.indexOf(summaryMsg)
          if (idx < 0) return
          messages[idx].content = composeTrimSummary(older, prevSeg, llmDigest)
          sl.persistRuntime() // 落盘 LLM 增强版(异步,不阻塞主循环)
        } catch {
          /* LLM 摘要失败:保留模板占位,优雅降级(模板已 splice+落盘,无需额外处理) */
        }
      })()
    }
  }

  // 会话标题自动生成:首条 user 截取(deriveTitle 纯函数,从 llmResolver 导入);变化才 updateTitle,避免每轮重复写


  /**
   * fire-and-forget 落盘统一出口:吞错 + debugLogs 留痕(deferred RE 组修复;rv-recent F2 补留痕)。
   * 原 `void store.save(...)` 无 .catch —— release 后迟到写(store.dispose 已关 IDB 连接)/配额满等
   * 拒绝无人接 → unhandledRejection(browser e2e 实测:InvalidStateError: The database connection is closing)。
   * 留痕进 debugLogs(observable,DebugDrawer/集成方可见),非 debug console 噪声。
   */
  /**
   * 图片原图收口(image-input-vision,send/stream 前调;send 与 core.stream 双路径共用):
   * - 配 images.upload(集成方 OSS):缩略图 → 上传换 url → 释放 dataUri(url 即持久引用,不入 vfs;content parts 用 URL 形态)。
   *   上传失败回退 dataURI 内联(留痕不阻塞)。
   * - 未配 upload:原图入 vfs `userImages/<id>`(userFiles 池,2MB LRU;轻形态持久化引用锚)。
   * 就地补挂 im.url / im.vfsRef / im.thumb。失败留痕不阻塞 —— 会话内直发不受影响,仅丢跨刷新恢复。
   */
  // F3:图片发送管线委托 tools/imageInput(stow 原图收口 + describe 旁路;modelCaps 为 let → getter 传活值)
  const imagePipeline = createImagePipeline({
    getConfig: () => options.images,
    getVision: () => modelCaps.vision === true,
    emit,
    getVfsStore: () => core.vfsStore,
    noteFailure: (stage, e) => sl.notePersistFailure(stage, e),
  })

  // F2b:会话持久化 + 生命周期族委托 sdk/sessionLifecycle(依赖显式传;修前闭包隐式捕获 20+ 绑定,P0-4 温床)
  const sl = createSessionLifecycle({
    agentId,
    options,
    emit,
    getStore: () => store,
    core,
    sessionsRef,
    sessionVars,
    messages,
    getUsage: () => usage,
    mw: { todosMw, memoryMw, missionMw, workingMemoryMw, focusMw, summarizationMw, resumeNoticeMw, useMemory, useMission, useWorkingMemory, useFocus, useAutomation },
    vfsStore,
    checkpointMgr,
    conflictResolve: (a) => conflictMgr.resolve(a),
    abortAllActive,
    titleLlmInvoke,
  })

  // 初始化:解析会话 + 恢复 + 构造 agent(异步,不阻塞 buildCore 返回)
  core.initDone = (async (): Promise<void> => {
    await resolveAndLoad()
    // Skill 独立加载(与 storage 选项分离;即使 storage:false 也从 SkillStore 恢复)
    await loadUserSkills()
    // MCP:连所有 server(故障隔离),工具注入 allTools。
    // mcp-e2e 真测优化:握手(默认 15s 超时)曾 await 在 initDone → mount 被阻塞,server 不可达时
    // 对话框 15s 不渲染(切模式白屏感)。改为后台连接:agent 先建/对话框先渲染,握手完成后 push 工具 +
    // setTools rebind 迟到注入(下一轮 LLM 即可用;就绪前对话正常,只是暂无 MCP 工具)。
    // 竞态安全:若握手在下方 createAgent 前完成(constructLlmFromConfig 的 await 间隙),allTools 重建后
    // 直接随 tools: allTools 进 agent;若在之后走 setTools 注入 —— 两路幂等不重复。
    if (options.mcp?.length) {
      void connectAllMcpServers({
        servers: options.mcp!,
        emit,
        isReleased: () => mcpBackgroundReleased,
        core: { mcpClosers: core.mcpClosers, mcpServers: core.mcpServers, mcpFailed: core.mcpFailed, infoTick: core.infoTick },
        reservedNames: () => {
          // C1(MCP 保留字保护):开局快照非 mcp 来源工具名,冲突 → skip + warn
          const reservedNames = new Set<string>()
          for (const t of allTools) {
            const source = toolSources.get(t.name)
            if (source && !source.startsWith('mcp:')) reservedNames.add(t.name)
          }
          return reservedNames
        },
        pushTool: (t, label) => {
          toolSources.set(t.name, `mcp:${label}`)
          mcpTools.push(t as StructuredToolInterface)
          return true
        },
        rebind: () => {
          allTools = rebuildExtraTools()
          if (core.agent) core.agent.setTools(allTools)
          core.infoTick.value++
        },
        debug: options.debug,
      })
    }
    // 主 LLM:实例直传;LLMConfig 经 constructLlmFromConfig(provider 分支,Anthropic 动态 import)构造实例注入
    // 实例路径过 ensureAnthropicShaping(fix-common-path-failures 1.2;配置路径已在 constructLlmFromConfig 内打)
    const mainLlm = isChatModel(options.llm) ? (ensureAnthropicShaping(options.llm) as BaseChatModel) : await constructLlmFromConfig(options.llm as LLMConfig)
    // B3(retry-visibility 边界,2026-09-09):预构造实例内层重试 >0 → warn + observable(SDK 构造路径内层恒 0 不触发)
    flagInstanceInnerRetries(mainLlm, { emit })
    core.agent = createAgent({
      llm: mainLlm,
      // model-text-i18n(D3):i18n.locale 驱动模型可见文本(工具描述/usageHints/门禁);经内部扩展字段传给 createAgent
      ...(options.i18n?.locale === 'en-US' ? { locale: 'en-US' } : {}),
      systemPrompt: baseSystemPrompt,
      tools: allTools,
      middleware: middlewares,
      maxToolRounds: options.maxToolRounds,
      // section-orchestrator 0a:轮次预算提醒的委派教学按能力感知(subagent:false 集成不点名不存在的工具;
      // 默认只读 spawn_agent 也算委派能力 —— subagents 未声明时 subagentsForAssemble 为 undefined 但工具在场)
      hasSubagent: useSubagent,
      // S3 页面断言门禁装配范围(17b 用户拍板):仅 domInspect 开启装配 —— 页面问答形态专属,
      // 数据槽场景「页面上已改成…」的误伤路径从结构上切断(不新增配置项)
      pageAssertionGate: caps.domInspect === true,
      // action 语义标记(action-host-semantics):页面依据/事实清单口径扩展(空集 = 零行为差)
      pageReadTools: hostReadActionNames.size ? hostReadActionNames : undefined,
      deferredWriteTools: deferredWriteActionNames.size ? deferredWriteActionNames : undefined,
      maxRetries: options.maxRetries,
      // P1-7(fix-hang-and-feedback):流停滞看门狗(默认 90s;0 关;chunk 间隔超时中断防 loading 永转)
      stallMs: options.streamStallMs ?? DEFAULT_STREAM_STALL_MS,
      // 流总时长上限(默认 1800s;0 关;启动阶段同样受限,见 createAgent 启动闸):间隔看门狗盲区兜底 —— 空转帧黑洞 chunk 不断但无实质内容
      streamMaxMs: options.streamMaxDurationMs ?? DEFAULT_STREAM_MAX_DURATION_MS,
      // per-tool 看门狗(flow-robustness P0#1,默认 120s / 0 关):只对集成方注入工具生效(toolWatchdog 打标)
      toolTimeoutMs: options.toolTimeoutMs,
      maxParallelTools: options.maxParallelTools,
      // 模型能力透传(已在 buildCore 解析,声明优先 > 表 > 缺省):驱动 maxTokens 缺省与 offload 阈值
      contextWindow: modelCaps.contextWindow,
      maxOutputTokens: modelCaps.maxOutputTokens,
      // image-input-vision:多模态主模型 user 消息图片直发;anthropic provider 用原生 image block 格式
      vision: modelCaps.vision,
      imageContentFormat,
      // verify 自纠上限:装载 verify 时用 verify.maxAttempts(默认 2),否则 0(关闭自纠 = 现状)
      maxVerifyAttempts: useVerify ? verifyMaxAttempts : 0,
      // C4 单 invoke token 预算(opt-in,默认关):超限友好收口;与 automation 全局 tokenBudget 正交
      roundTokenBudget: options.roundTokenBudget ?? 0,
      // stale-read-invalidation(默认 true):窗口内写后旧读占位;false 主/子一致关闭零变化
      staleReadInvalidation: options.staleReadInvalidation,
      // setLlm 后回调:重解析模型能力(contextWindow/maxOutputTokens 影响 offload 阈值/压缩)
      onLlmChange: (newLlm: BaseChatModel) => {
        // 仅更新实例引用;modelCaps 重算 + 最小窗口校验 + 集中回灌由 createChatSdk.setLlm 权威处理
        // (createChatSdk.setLlm 把 LLMConfig 构造成 BaseChatModel 实例后 contextWindow 声明丢失,
        //  onLlmChange 拿不到原 cfg.contextWindow → 在 setLlm 用原 llmOpt 重算更准)
        currentLlm = newLlm
      },
      debug: options.debug,
    })
    // server-sync 内部 debug 留痕(如 storage_sync_conflict)接入 debugLogs;早期缓冲通过 subscribe 一次冲刷
    if (store) {
      subscribeSessionStoreDebug(store, (entry) => {
        const log = { timestamp: Date.now(), type: 'middleware' as const, data: entry as Record<string, unknown> }
        if (core.agent?.debugLogs) core.agent.debugLogs.value.push(log)
        else initLogs.push(log)
      })
    }
    // 初始化期缓冲的 debugLogs 留痕补写(SESSION_RESTORE_FAILED 发出时 agent 还没构造,见 resolveAndLoad)
    for (const entry of initLogs.splice(0)) core.agent.debugLogs.value.push(entry)
    agentRef.current = core.agent
    // 注入 subagents 动态重配置钩子:controller.set/add/remove 后触发 createAgent rebind(重新 bindTools)
    if (subagentsMw) {
      subagentsMw.setReconfigureHook(() => {
        if (core.agent) core.agent.setTools(rebuildExtraTools())
      })
    }
  })()

  return core
}

export function _createChatSdk(options: ChatSdkOptions, mounter?: DialogMounter): ChatSdk {
  // ===== agent 实例 id(多共存隔离)=====
  const agentId: string = options.id ?? makeId()
  if (!options.id) {
    console.warn(
      `[page-agent-sdk] 未传 options.id,已生成随机 id "${agentId}"。刷新后持久化数据无法恢复,请传稳定 id。`,
    )
  }
  // 流式输出(默认 true 逐字);false 时 ChatDialog 走非流式 fetchResponse(等整段)
  const streaming = options.streaming ?? true
  const ui = options.ui ?? 'default'

  // ===== auto-host-watch S1:hostWatch 声明式自动报案(配置即开关;mount 装配 / unmount dispose)=====
  // state 载体穿透进 buildCore 供 inspect() 反射;同构配置在服务端(headless/无 window)合法 no-op(enabled=false)
  const hostWatchCfg = options.hostWatch === true
    ? { url: true }
    : options.hostWatch && typeof options.hostWatch === 'object' ? options.hostWatch : null
  const hostWatchState = { enabled: false, url: false, pushState: false, title: false, autoNotified: 0 }
  let hostWatcherHandle: HostWatcherHandle | null = null

  // ===== 获取或创建 core(shareContext 时同 id 复用)=====
  let core: AgentCore
  const existing = options.shareContext ? sharedCores.get(agentId) : undefined
  if (existing) {
    core = existing
  } else {
    core = buildCore(options, agentId, hostWatchCfg ? hostWatchState : undefined)
    if (options.shareContext) sharedCores.set(agentId, core)
  }
  core.refCount++ // 本实例持有一引用

  // ===== 每实例:渲染 + 事件监听(不共享)=====
  // UI 模式:mounter 返回的 controller(持有 vueApp/mountEl,封装退出动画/show/hide);headless 模式恒 null
  let dialogController: DialogController | null = null

  // 对话框 UI 配置(归组写法;mount 渲染 ChatDialog 时读取)
  const dialogCfg = resolveDialogConfig(options)
  let flushHandler: (() => void) | null = null
  let visHandler: (() => void) | null = null

  async function mount(overrideContainer?: HTMLElement | string): Promise<void> {
    await core.initDone
    // 已挂载且隐藏中(抽屉模式 hide 后再 mount):直接 show,不重建,保留 agent/历史/生成进程
    if (dialogController) {
      dialogController.show()
      return
    }
    // mount 时传 container 覆盖 options.container(异步绑定:创建时可不传,mount 时才指定)
    // E6:局部变量覆盖,不回写 options(保持用户传入对象不变)
    const container = overrideContainer !== undefined ? overrideContainer : options.container

    // 装 flush/visibility 兜底 handler(headless 与 UI 两模式共用;防丢 debounce 内的待写)
    const installFlush = () => {
      if (!core.store) return
      flushHandler = () => {
        core.vfsStore.flush?.()
        void core.store!.flush()
      }
      visHandler = () => {
        if (document.visibilityState === 'hidden') void core.store!.flush()
      }
      if (typeof window !== 'undefined') window.addEventListener('pagehide', flushHandler)
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visHandler)
    }

    // auto-host-watch S1:hostWatch 自动报案装配(mount 起、unmount 止;重 mount 先 dispose 再装)。
    // 逐 API 特性探测在工厂内做(deps 传入全局引用,缺失项静默降级);服务端/headless 全缺 → handle=null = no-op
    const installHostWatcher = () => {
      if (!hostWatchCfg) return
      hostWatcherHandle?.dispose()
      hostWatcherHandle = null
      const gWindow = typeof window !== 'undefined' ? (window as unknown as HostWatcherTarget & { history?: HostWatchHistory }) : undefined
      const gHistory = typeof history !== 'undefined'
        ? (history as unknown as HostWatchHistory)
        : (gWindow as { history?: HostWatchHistory } | undefined)?.history
      const gDoc = typeof document !== 'undefined' ? (document as unknown as HostWatchDocument) : undefined
      const gMO = typeof MutationObserver !== 'undefined' ? MutationObserver : undefined
      hostWatcherHandle = createHostWatcher({
        target: gWindow,
        history: gHistory,
        document: gDoc,
        MutationObserver: gMO as never,
        options: hostWatchCfg,
        onReport: (e: HostWatchEvent) => {
          hostWatchState.autoNotified += 1
          core.agent?.debugLogs?.value?.push({
            timestamp: Date.now(), type: 'middleware',
            data: { stage: 'host_watch', kind: e.kind, from: e.from.slice(0, 120), to: e.to.slice(0, 120) },
          })
          core.notifyHostChange({ reason: buildHostWatchReason(e) })
        },
      })
      if (hostWatcherHandle) {
        hostWatchState.enabled = true
        hostWatchState.url = hostWatcherHandle.info.url
        hostWatchState.pushState = hostWatcherHandle.info.pushState
        hostWatchState.title = hostWatcherHandle.info.title
      }
    }
    installHostWatcher()

    // headless:不渲染 UI(ui 显式 false,或 headless 入口未注入 mounter —— 后者无 mounter 但 ui 非 false → warn 降级提示)
    if (ui === false || !mounter) {
      if (ui !== false) {
        console.warn('[page-agent-sdk/headless] 未含 UI 组件,ui 渲染降级 headless;如需 UI 请 import page-agent-sdk 主包')
      }
      installFlush()
      return
    }

    const el =
      typeof container === 'string' ? document.querySelector(container) : container
    if (!el) throw new Error(`createChatSdk: 挂载点未找到(${container})`)

    // 委托 mounter 渲染 ChatDialog(主入口注入 mountChatDialog;props 透传 + 退出动画 + show/hide 均封装于 controller)
    dialogController = mounter({
      el: el as HTMLElement,
      core,
      dialogCfg,
      i18n: options.i18n,
      debug: options.debug === true,
      streaming,
      runSerial: core.runSerial,  // P1-11:core 级串行闸(UI 会话按钮与 API 层同链)
      hide,
      unmount,
      onDialogUnmounted: () => {
        dialogController = null
        core.release() // 引用计数--;shareContext 归零才真销毁(动画结束后才 release,保留期间 mount() 走 show() 分支)
      },
    })

    // 抽屉模式默认隐藏:mount 后不显示,需 sdk.show() 才出现(「点击按钮才出现聊天框」场景)
    if (dialogCfg.drawer === true && dialogCfg.drawerHidden === true) {
      dialogController.hide()
    }

    // 刷新/切页兜底 flush(防丢 debounce 内的待写;UI 模式与 headless 共用 installFlush)
    installFlush()
  }

  function unmount(): void {
    // 契约 C(fix-hang-and-feedback P1-3):先中止全部在途流 —— 幽灵流停烧 token/停写 bind;
    // 挂起的 approval/humanConfirm 随 signal 自动拒收口(原:永挂,shareContext 复用污染下次 mount)
    // P1-11:注册表为 core 级 —— shareContext 时中止共享 core 的全部在途流(含其他实例发起的;共享状态不允许孤儿流继续写)
    core.abortAllActive()
    // 收口挂起的冲突(按「保留外部」),防 unmount 后旧 conflict Promise 永久挂起泄漏
    core.resolveConflict('keep_external')
    if (flushHandler && typeof window !== 'undefined') window.removeEventListener('pagehide', flushHandler)
    if (visHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visHandler)
    flushHandler = null
    visHandler = null
    // auto-host-watch:摘监听/还原 history patch/断 observer/取消在途去抖(handle 内全量卫生)
    hostWatcherHandle?.dispose()
    hostWatcherHandle = null
    if (dialogController) {
      // UI 模式:委托 controller 跑退出动画 → transitionend/320ms 后 vueApp.unmount + onDialogUnmounted(回调内 null controller + core.release)
      // 不在此 null dialogController —— 由 onDialogUnmounted 回调 null(保留动画期间 mount() 走 show() 的现状)
      dialogController.unmount()
    } else {
      // headless 路径:无动画直接 release
      core.release() // 引用计数--;shareContext 归零才真销毁
    }
  }

  /** 抽屉模式隐藏:加 cs-hidden class(opacity:0 + visibility:hidden),不卸载 controller/不 release agent —— 保留聊天历史与正在进行的生成进程;再 mount() 直接 show 恢复 */
  function hide(): void {
    dialogController?.hide()
  }
  /** 抽屉模式显示:移除 cs-hidden class,恢复可见(配合 hide 使用;首次挂载用 mount) */
  function show(): void {
    dialogController?.show()
  }

  // P1-11(fix-data-integrity):串行闸 + 在途流注册表上移 core 级(buildCore 内)—— shareContext 多实例共享同一闸/注册表,
  // 双实例并发 send/switchSession 写同一 messages 的裸奔修复(H11);本层包装只做委托,不再持实例级私有闸。

  return {
    mount,
    unmount,
    hide,
    show,
    // P1-4(fix-hang-and-feedback):send/batch 接外部 signal(可中断);内部 controller 登记进注册表供 unmount/switchSession 收口
    send: (msg, opts) => core.runSerial(async () => {
      const { controller, untrack } = core.trackActive(opts?.signal)
      try { return await core.send(msg, { ...opts, signal: controller.signal }) } finally { untrack() }
    }),
    /** 批处理(automation):逐任务跑 agent,每任务前 checkpoint,任务间错误隔离(单任务失败不中断整批);详见 ChatSdk.batch */
    batch: (tasks, onProgress, signal) => core.runSerial(async () => {
      const { controller, untrack } = core.trackActive(signal)
      try { return await core.batch(tasks, onProgress, controller.signal) } finally { untrack() }
    }),
    switchSession: (...args: Parameters<typeof core.switchSession>) => core.runSerial(async () => {
      core.abortAllActive() // P1-10 同根:切会话先中止在途流(防旧流写进新会话);approval/conflict 随 signal/既有逻辑收口
      return core.switchSession(...args)
    }),
    /** 导出会话快照(ui-quick-wins Q2):{ formatVersion, exportedAt, sessionId, snapshot } 可复全 JSON;跨会话导出传 sessionId;storage 未开启抛错 */
    async exportSession(sessionId?: string): Promise<Record<string, unknown>> {
      return core.runSerial(() => core.exportSession(sessionId))
    },
    /** 导入会话快照副本(ui-quick-wins Q2):总是新 sessionId 不覆盖既有,不自动切换;坏 JSON/未知版本/缺 messages/超 6MB 抛错 */
    async importSession(data: unknown): Promise<{ sessionId: string }> {
      return core.runSerial(() => core.importSession(data))
    },
    /** 新建/清空会话(P1-8/9 修复:storage 关也完整重置内存态 + 收口冲突);同步,委托 core.resetSession */
    resetSession: () => core.resetSession(),
    /** 历史会话列表(响应式;switchSession/deleteSession/onClear/init 后自动 refresh;直接消费无需手动 listSessions/refresh/hook) */
    sessions: core.sessions,
    /** 列出当前 agent 的所有历史会话(主动查;一般用响应式 sessions 替代;storage 未开启 → []) */
    async listSessions(): Promise<import('../backends/storage').SessionMeta[]> {
      if (!core.store) return []
      return core.store.listSessions(agentId)
    },
    /** 删除指定历史会话;不可删除当前会话(删当前请先 switchSession 切走);storage 未开启 → no-op + warn */
    async deleteSession(sessionId: string): Promise<void> {
      if (!core.store) return
      if (sessionId === core.sessionId) { console.warn('[page-agent-sdk] deleteSession 忽略:不能删除当前会话,请先 switchSession 切到其他会话'); return }
      await core.store.deleteSession(agentId, sessionId)
      await core.refreshSessions()  // session-history Phase 6:删除后刷新历史列表(响应式 sessions 自动更新)
    },
    /** 当前会话 id(switchSession/onClear 后实时反映;供历史列表高亮当前项) */
    get sessionId(): string { return core.sessionId },
    // 契约 C + P1-11:在途流登记在 core.stream 内统一做(core 级注册表;UI fetchStream 同路径纳入),此处直接委托
    stream: (msgs, onEvent, signal) => core.stream(msgs, onEvent, signal),
    /** 显式持久化当前轮(headless sdk.stream 不自动落盘,需手动调;storage 未开启 → no-op) */
    afterRound: core.afterRound,
    /** 等待持久化落定(默认本地 pending+in-flight;sync:true 有界等待远端 mirror 队列;不 reject) */
    flushStorage: (opts) => core.flushStorage(opts),
    /** 清除代码资产复用缓存(用户「重新生成」前调):清 vfs 未提交重试集合 + checkout hash,强制子 agent 重新生成而非复用工作副本 */
    clearCodeReuse: () => core.clearCodeReuse(),
    /** 调试日志(供 DebugDrawer 等;switchSession/onClear 清空) */
    get debugLogs() { return core.agent!.debugLogs },
    /** Agent 信息刷新 tick(传 DebugDrawer 实时重拉 inspect) */
    infoTick: core.infoTick,
    inspect: core.getInfo,
    /** 导出诊断报告 JSON 字符串(完整日志文件:debugLogs/messages/inspect/usage/conflict/数据摘要;一键复制交排查) */
    exportDiagnostics: () => core.exportDiagnostics(),
    /** 读取最近一次上下文构成快照(每轮 wrapModelCall 覆盖;capabilities.contextInspector:false → undefined) */
    inspectContext: () => core.getInfo().context,
    getMission: core.getMission,
    /** 显式设置/覆盖 mission(传 {goal} 重设;传 {goal,criteria} 整体替换;传 {} 清空);capabilities 关时 warn 不抛 */
    setMission: core.setMission,
    /** 读取当前聚焦焦点(未聚焦 / capabilities.focus:false → undefined) */
    getFocus: core.getFocus,
    getFocuses: core.getFocuses,
    /** 设置聚焦焦点(替换全部;path 经 getSchemaAtPath 校验);非法返回 {ok:false,error} */
    setFocus: core.setFocus,
    /** 追加聚焦焦点(multi-focus 累积,去重 by path;校验同 setFocus) */
    addFocus: core.addFocus,
    /** 移除单个聚焦焦点(by path) */
    removeFocus: core.removeFocus,
    /** 清除全部聚焦焦点(退出精修模式,恢复全量可操作范围) */
    clearFocus: core.clearFocus,
    /** 挂「待发引用」(page-quote):下一条 send 附带并消费(空文本=清除;内置 UI autoQuote 划词捕获与宿主 API 共用) */
    setQuote: core.setQuote,
    /** 清除待发引用 */
    clearQuote: core.clearQuote,
    /** S2 宿主变更通知:SPA 换文/路由切换后调用 —— 流内页面读结果置过期占位,跨轮注入一次性「重读当前页面」提示段 */
    notifyHostChange: core.notifyHostChange,
    /** 撤销全部一次性授权(4.26):后续调用恢复逐次确认;授权随 switchSession/resetSession 自动失效 */
    revokeApprovalGrants: core.revokeApprovalGrants,
    resolveProposal: core.resolveProposal,
    resolveAction: core.resolveAction,
    get proposals() { return core.getProposals() },
    messages: core.messages,
    /** 回退到最近一次正常 checkpoint(整体还原对话历史 + 主数据 + vfs + todos);无可用 checkpoint 返回 false */
    restoreLastCheckpoint: () => core.checkpoint?.restore() ?? false,
    /** 列出可用 checkpoint(回退点) */
    listCheckpoints: () => core.checkpoint?.list() ?? [],
    /** 运行时订阅 SDK 事件(可多个监听器,返回取消函数);与构造时 onEvent 互补 */
    hook: (handler: SdkEventHandler) => {
      core.listeners.add(handler)
      return () => core.listeners.delete(handler)
    },
    /** 运行时替换主数据配置(如页面切换、schema 变更);立即生效,清空快照栈。发 data_change(operation:'set',与 importData 口径对齐) */
    setData: (config: DataConfig) => {
      if (!core.dataOpsController) {
        console.warn('[page-agent-sdk] setData 忽略:dataOps 已关闭(capabilities.dataOps:false)')
        return
      }
      core.dataOpsController.set(config)
      core.workingMemoryMw.reset()  // 主数据整体替换:旧定位路径/hash 已失效,清工作记忆(memory-architecture-fixes D2)
      core.infoTick.value++  // 触发 DebugDrawer 的 Agent 信息重新拉取(实时反映 data 变更)
      // 整体替换 bind 的对外通知(非 reactive bind 宿主靠 data_change 驱动重渲染;与 importData/整体 set 同口径,
      // 修前两 API 不一致 —— team-audit P2「setData 不发 data_change 而 importData 发」)
      core.emit({ type: 'data_change', operation: 'set', value: config.bind })
    },
    /** 读取当前主数据配置;dataOps 关闭时返回 undefined */
    getData: () => core.liveData(),
    /** 运行时替换整个 skill 列表(同名覆盖);清缓存,下轮 system prompt 索引反映新 skill,下次 load_skill 取最新全文 */
    setSkills: (skills: SkillSpec[]) => {
      const ctrl = core.skillsController
      if (!ctrl) {
        console.warn('[page-agent-sdk] setSkills 忽略:skills 已关闭(capabilities.skills:false)')
        return
      }
      ctrl.set(skills)
      core.unloadSkillTools?.()  // 整个 skill 列表替换 → 旧 skill 附带工具卸载 + rebind(§5)
      core.infoTick.value++  // 触发 DebugDrawer 的 Agent 信息重新拉取(实时反映 skills 变更)
    },
    /** 添加用户创建的 skill(持久化,跨刷新恢复;同名覆盖);触发 controller 合并 + infoTick 刷新 */
    addSkill: (skill: SkillSpec) => {
      if (!core.skillsController) {
        console.warn('[page-agent-sdk] addSkill 忽略:skills 已关闭(capabilities.skills:false)')
        return
      }
      core.addSkill(skill)
      core.unloadSkillTools?.(skill.name)  // 同名覆盖时清旧工具,下次 load 注入新(§5)
    },
    /** 删除用户创建的 skill(仅删用户创建的,不删集成方 initialSkills);返回是否删除成功 */
    removeSkill: (name: string): boolean => {
      if (!core.skillsController) {
        console.warn('[page-agent-sdk] removeSkill 忽略:skills 已关闭(capabilities.skills:false)')
        return false
      }
      const ok = core.removeSkill(name)
      if (ok) core.unloadSkillTools?.(name)  // 卸载该 skill 附带工具(防泄漏;§5)
      return ok
    },
    /** 列出用户创建的 skill 名(仅用户创建的,不含集成方 initialSkills) */
    listUserSkills: (): string[] => core.listUserSkills(),
    /** 读取用户创建的 skill 详情(SkillPanel 编辑时调) */
    getUserSkill: (name: string) => core.getUserSkill(name),
    /** 清 skill 全文缓存(动态 skill 内容变化时主动失效);不传清全部,传 name 清指定 */
    invalidateSkillCache: (name?: string) => {
      const ctrl = core.skillsController
      if (!ctrl) {
        console.warn('[page-agent-sdk] invalidateSkillCache 忽略:skills 已关闭(capabilities.skills:false)')
        return
      }
      ctrl.invalidateCache(name)
      core.unloadSkillTools?.(name)  // 同步卸载该 skill 的附带工具(下次 load_skill 重新注入;§5)
    },
    /** 导出主数据 bind 的深拷贝(备份/迁移用);dataOps 关闭或无 data 返回 null */
    exportData: () => {
      const bind = core.liveData()?.bind
      return bind == null ? null : JSON.parse(JSON.stringify(bind))
    },
    /**
     * 导入数据整体替换主数据 bind(就地还原,保留 reactive 引用)。
     * 默认经 schema 校验,不合法返回 {ok:false,error};校验通过写入并发 data_change 事件,返回 {ok:true}。
     * opts.validate:false 跳过校验(集成方自行保证数据合法);opts.emit:false 不发 data_change 事件。
     */
    importData: (json, opts) => {
      const cfg = core.liveData()
      if (!cfg || !core.dataOpsController) return { ok: false, error: 'dataOps 未开启或无主数据' }
      const bind = cfg.bind
      if (bind == null || typeof bind !== 'object') return { ok: false, error: '主数据 bind 非对象,无法就地还原(集成方应用对象包裹)' }
      if (opts?.validate !== false) {
        const r = (cfg.schema as any).safeParse(json)
        if (!r.success) return { ok: false, error: 'schema 校验失败:' + (r.error?.message ?? '未知错误') }
      }
      restoreInPlace(bind as Record<string, unknown> | unknown[], json)
      core.dataOpsController?.markDataDirty?.()  // 整体替换 bind → 标脏(下次 checkpoint save 必 clone 新基线,防复用旧 bind clone)
      core.workingMemoryMw.reset()  // 整体替换主数据:旧定位路径/hash 已失效(memory-architecture-fixes D2)
      if (opts?.emit !== false) core.emit({ type: 'data_change', operation: 'set', value: bind })
      return { ok: true }
    },
    /** 往 vfs 异步注入/更新文件(集成方侧命令式入口;与 vfs_write 工具一致语义) */
    vfsWrite: (path, content) => {
      const text = typeof content === 'string' ? content : JSON.stringify(content)
      core.vfsStore.files[normalizeVfsPath(path)] = { content: text, updatedAt: Date.now() }
    },
    /** 只读读取 vfs 文件内容(不存在返 undefined)。与 vfs_read 工具一致语义,命令式入口(不经工具调用/无工具开销) */
    vfsRead: (path) => core.vfsStore.files[normalizeVfsPath(path)]?.content,
    createResource: (path: string, value?: unknown) => {
      const c = core.dataOpsController
      if (!c?.createResource) throw new Error('[page-agent-sdk] createResource 不可用:需配 data.resources + vfsStore(capabilities.vfs 默认开)')
      return c.createResource(path, value)
    },
    getResource: (pathOrHandle: string) => core.dataOpsController?.getResource?.(pathOrHandle),
    updateResource: (path: string, value: unknown) => {
      const c = core.dataOpsController
      if (!c?.updateResource) throw new Error('[page-agent-sdk] updateResource 不可用:需配 data.resources + vfsStore')
      c.updateResource(path, value)
    },
    deleteResource: (pathOrHandle: string) => core.dataOpsController?.deleteResource?.(pathOrHandle) ?? false,
    listResources: () => core.dataOpsController?.listResources?.() ?? [],
    releaseResources: (paths?: string[]) => {
      const c = core.dataOpsController
      if (!c?.listResources || !c.deleteResource) return
      if (paths && paths.length) for (const p of paths) c.deleteResource(p)
      else for (const r of c.listResources()) c.deleteResource(r.path)
    },
    /** 累计 token 用量(每轮 LLM 调用累加;prompt/completion/total_tokens)。无调用时为 0 */
    usage: core.usage,
    /** 乐观锁冲突挂起状态(响应式 ref;无冲突为 null,有冲突时 UI 据此渲染冲突对话框)。headless 集成方可 watch 此 ref 自建 UI */
    pendingConflict: core.pendingConflict,
    /** 冲突解决:用户点「保留外部」(keep_external)/「强制覆盖」(overwrite)/「回退」(restore) → 收口挂起的 conflict,被挂起的工具调用继续 */
    resolveConflict: (action: ConflictResolution['action']) => core.resolveConflict(action),
    setTools: (tools: StructuredToolInterface[]) => core.setTools(tools),
    addTool: (t: StructuredToolInterface) => core.addTool(t),
    removeTool: (name: string) => core.removeTool(name),
    setLlm: (llm: BaseChatModel | LLMConfig) => core.setLlm(llm),
    setMemory: (source: string | (() => string | Promise<string>)) => core.setMemory(source),
    refreshMemory: () => core.refreshMemory(),
    setSubagents: (configs: SubagentConfig[]) => core.setSubagents(configs),
    addSubagent: (config: SubagentConfig) => core.addSubagent(config),
    removeSubagent: (id: string) => core.removeSubagent(id),
    /** 运行中子 agent 列表(观察层;空=无在跑;capabilities.subagent 关闭 → 空数组) */
    getActiveSubagents: () => core.getActiveSubagents(),
    /** 子 agent 委派历史(观察层 getter;LRU≤20,最新在前;每次访问实时取最新) */
    get subagentHistory(): SubagentRunState[] { return core.subagentHistory },
  }
}
