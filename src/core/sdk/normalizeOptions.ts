/**
 * 配置归一化(v5-api-config-redesign 任务 1.0「归一化先行」)—— 内部纯函数,不进根导出。
 *
 * 读 4.x 的 ChatSdkOptions(本阶段类型一个字不改),产出一份 NormalizedOptions:填默认、解析能力与装配开关,
 * 把散在各下游的「读配置 + 判一判」收拢到一处。下游六片(createChatSdk/buildCore、llmResolver、
 * sessionLifecycle、optionsResolver/contextPreset、toolsets/usageHints、promptBuilder)只读归一结果;
 * 下一阶段切 v5 配置形状时只改本函数内部,下游不再动。
 *
 * 铁律(本阶段):零行为变化 —— 解析规则全部照 4.x 现状搬运(注释逐条标出处);有副作用的步骤
 * (创建 SessionStore、生成随机 id 并警告、构造模型实例、Anthropic 实例整形)留在原位置执行,
 * 这里只决定「读哪个值」。不碰 DOM / 网络 / 定时器 / 存储,不打印日志(装配期 warn 留在调用点,
 * 由归一结果里的布尔驱动)。
 *
 * 依赖方向:本模块只 import 无状态的纯函数模块(capabilities / contextPreset / utils);llmResolver、
 * optionsResolver 等下游 import 本模块,本模块绝不反向 import 它们(无循环)。
 */
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { StructuredToolInterface } from '@langchain/core/tools'
import { resolveCapabilities, type ResolvedCapabilities } from '../capabilities'
import { resolveContextOptions, PRESET_PRESERVE, type ContextPreset } from './contextPreset'
import { resolveModelCaps, tableMaxOutputTokens, lowCapsHint, type ModelCaps } from '../utils/modelCaps'
import { DEFAULT_STREAM_STALL_MS, DEFAULT_STREAM_MAX_DURATION_MS } from '../utils/stallTimeout'
import type { ChatSdkOptions, LLMConfig, DialogConfig, I18nOptions, ProposalsConfig, HostWatchConfig, SystemAugmentContext } from './options'
import type { StorageConfig, StorageBackendType } from '../backends/storage'
import type { SkillStoreConfig } from '../backends/skillStore'
import type { DataConfig } from '../tools/dataOps'
import type { Middleware } from '../harness/middleware'
import type { PermissionRule } from '../harness/permissions'
import type { SkillSpec } from '../harness/skills'
import type { SubagentConfig } from '../harness/subagent'
import type { VerifyCheck } from '../harness/verify'
import type { McpServerConfig } from '../mcp/client'
import type { ActionMap } from './actions'
import type { ConflictPolicy } from './conflictManager'
import type { ImagesConfig, SdkEventHandler } from '../types'
import type { ScreenshotRenderer } from '../tools/screenshot'
import type { DialogLocale } from '../components/messages'
import type { ContextManagerOptions } from '../composables/useContextManager'
import type { ApprovalWritePreview } from '../harness/approval'

// ===== 判定 / 决策纯函数(下游与公共导出复用,单一规则) =====

/** 判定 llm 选项是模型实例(BaseChatModel)还是配置对象(LLMConfig);llmResolver 再导出保公共面 */
export function isChatModel(v: unknown): v is BaseChatModel {
  return !!v && typeof v === 'object' && typeof (v as any).invoke === 'function' && typeof (v as any).stream === 'function'
}

/** 内存中保留的对话轮数上限(原 createChatSdk.ts 模块常量;0 关闭) */
export const DEFAULT_MAX_MEMORY_ROUNDS = 30

/**
 * 模型能力解析(声明优先 > 实例自有属性 > 查表 > 缺省),两条入口共用:
 * - 装配期(resolveLlm):实例路径也读 .contextWindow/.maxOutputTokens(stubModel 挂 contextWindow 过校验)
 * - setLlm 运行时切换:LLMConfig 已构造成实例,声明丢失,只按原 llmOpt 重算且**不读实例自有窗口**
 *   (4.x 两处表达式本就不同,原样保留;instanceCaps 区分)
 */
export function resolveModelCapsFor(
  input: unknown,
  decl: { contextWindow?: number; maxOutputTokens?: number },
  opts: { instanceCaps: boolean },
): ModelCaps {
  const inst = isChatModel(input) ? (input as BaseChatModel & { contextWindow?: number; maxOutputTokens?: number; vision?: boolean; model?: string; modelName?: string }) : undefined
  const cfg = inst ? undefined : (input as LLMConfig | undefined)
  const a = input as any
  return resolveModelCaps({
    model: cfg?.model ?? a?.model ?? a?.modelName,
    contextWindow: decl.contextWindow ?? cfg?.contextWindow ?? (opts.instanceCaps ? a?.contextWindow : undefined),
    maxOutputTokens: decl.maxOutputTokens ?? cfg?.maxOutputTokens ?? (opts.instanceCaps ? a?.maxOutputTokens : undefined),
    vision: cfg?.vision ?? a?.vision,
  })
}

/** 存储决策(resolveStorage 的纯判定半段;执行半段「创建 SessionStore」留在 optionsResolver) */
export type StorageDecision =
  | { kind: 'memory' }                               // storage 未传:缺省内存会话(多会话切换,零落盘)
  | { kind: 'off' }                                  // false / { enabled:false }:连内存会话也关
  | { kind: 'backend'; backend: StorageBackendType } // 字符串后端
  | { kind: 'config'; config: StorageConfig }        // 配置对象

/** storage 选项 → 决策(4.x resolveStorage 的分支原样:undefined→memory / false→off / string→backend / enabled:false→off / 其余→config) */
export function decideStorage(storage: StorageBackendType | StorageConfig | false | undefined): StorageDecision {
  if (storage === undefined) return { kind: 'memory' }
  if (storage === false) return { kind: 'off' }
  if (typeof storage === 'string') return { kind: 'backend', backend: storage }
  if (storage.enabled === false) return { kind: 'off' }
  return { kind: 'config', config: storage }
}

// ===== 归一结果类型 =====

/** 模型槽位(5.0 词汇;实例/配置的构造留在原位,这里只解析能力与派生值) */
export interface NormalizedModel {
  /** 原始输入(LLMConfig 或 BaseChatModel;公共类型里 llm 是必填键);实例化由 createAgent / setLlm / llmResolver 在原位做 */
  input: LLMConfig | BaseChatModel
  isInstance: boolean
  /** 非实例时的配置对象 */
  config: LLMConfig | undefined
  /** 实例时的实例引用(未整形;ensureAnthropicShaping 在原位做) */
  instance: BaseChatModel | undefined
  /** 模型名(配置 .model / 实例 .model ?? .modelName;查表与提示用,可能 undefined) */
  name: string | undefined
  /** 顶层声明覆盖(4.x 顶层 contextWindow / maxOutputTokens;setLlm 重算沿用) */
  decl: { contextWindow?: number; maxOutputTokens?: number }
  /** 初始能力(resolveModelCaps:声明 > 实例自有属性 > 查表 > 缺省) */
  caps: ModelCaps
  /** 图片 content parts 格式:配置形态 provider:'anthropic' → 'anthropic',其余 'openai'(含实例路径) */
  imageContentFormat: 'openai' | 'anthropic'
  /** 请求输出上限(LLMConfig.maxTokens / 表命中模型上限 / caps.maxOutputTokens;低能力提示用) */
  requestMaxTokens: number
  /** 低能力提示(low-caps-hint):装配期 warn 一次;null = 不提示 */
  lowCapsHint: string | null
}

/** 子 agent 缺省(5.0 advanced.subagent;4.x 顶层 subagent) */
export interface NormalizedSubagent {
  /** 自由 spawn 开关:subagent.enabled !== false(与 capabilities.subagent 是两个开关) */
  spawn: boolean
  allowedTools: string[]
  systemPrompt: string | undefined
  temperature: number | undefined
  maxTokens: number | undefined
  skills: SkillSpec[] | undefined
  /** 子 agent 独立模型(4.x subagent.llm) */
  model: LLMConfig | BaseChatModel | undefined
  maxDepth: number | undefined
  maxParallel: number | undefined
  timeoutMs: number | undefined
  thinkingMode: 'simple' | 'deep' | undefined
}

export interface NormalizedOptions {
  // —— 身份与挂载 ——
  /** raw.id(未传保持 undefined:随机生成 + 告警是有副作用的步骤,留在 _createChatSdk) */
  id: string | undefined
  container: string | HTMLElement | undefined
  // —— 模型 ——
  model: NormalizedModel
  // —— 提示(5.0 prompt) ——
  prompt: {
    system: string | undefined
    /** appendReliableWriteRules 解析(!== false,默认 true) */
    appendWriteRules: boolean
    augment: ((ctx: SystemAugmentContext) => string | undefined) | undefined
  }
  // —— 数据槽(5.0 data:DataConfig 四键 + 策略键) ——
  data: {
    /** data 声明存在时展开并补 description 缺省「主数据对象」;无 data → undefined */
    config: DataConfig | undefined
    schemaHint: { maxKeys?: number; maxChars?: number } | undefined
    maxSnapshots: number | undefined
    conflict: { policy: ConflictPolicy; watchFields: string[] }
    /** onAudit 未传且 debug → console.log 审计包装;否则原样 / undefined */
    onAudit: ((entry: { op: string; value?: unknown; detail?: string; timestamp: number }) => void) | undefined
  }
  // —— 会话(5.0 session) ——
  session: {
    id: string | undefined
    /** raw.session?.autoResume !== false(默认 true) */
    autoResume: boolean
    title: string | undefined
    /** 同 id 复用 AgentCore(truthy) */
    shareContext: boolean
    /** raw.autoTitle !== false(默认 true) */
    autoTitle: boolean
    /** 标题模型解析链:titleLlm → summaryLlm → llm */
    titleModel: LLMConfig | BaseChatModel | undefined
  }
  // —— 存储 ——
  storage: StorageDecision
  /** skillStorage:false 关;对象透传;id 缺省 `agent::<agentId>`(agentId 由调用方经 ctx 传入,未传则 undefined) */
  skillStorage: { enabled: boolean; config: SkillStoreConfig | undefined; id: string | undefined }
  // —— 能力注册表(resolveCapabilities 原样;requires 未满足即强制关) ——
  capabilities: ResolvedCapabilities
  // —— 功能开关(5.0 features 词汇;值按 4.x 规则) ——
  features: {
    /** 透传(undefined → harness 默认 true;false 主/子一致关闭) */
    staleReadInvalidation: boolean | undefined
    vfs: { enabled: boolean; initialFiles?: Record<string, string>; maxBytes?: number; poolBytes?: { largeResults?: number; drafts?: number; userFiles?: number; resources?: number } }
    dom: { inspect: boolean; edit: boolean; screenshot: { renderer?: ScreenshotRenderer; focusSelector?: (focusPath: string) => string | undefined } | undefined }
    /** verify 意图推断:caps.verify 或传了 check/maxAttempts/adversarial 且未显式关;enabled 优先级最高 */
    verify: { enabled: boolean; maxAttempts: number; check: VerifyCheck | undefined; adversarial: boolean; intent: boolean; capExplicitOff: boolean; explicitlyDisabled: boolean }
    checkpoint: { enabled: boolean; auto: boolean; maxCheckpoints: number | undefined }
    /** 宿主导航自动报案:true → { url:true } / 对象透传 / 其余 null(不装) */
    hostWatch: HostWatchConfig | null
    /** automation 开关 + 三预算键(4.x 需 capabilities.automation:true 才生效) */
    automation: { enabled: boolean; tokenBudget: number | undefined; timeBudgetMs: number | undefined; /** 4.x 顶层键是死键(send 参数遮蔽),本阶段只登记不消费 */ maxAutoRetries: number | undefined }
    /** 主动征询(humanConfirm !== false 且 approval.humanConfirmTool !== false) */
    humanConfirmation: boolean
  }
  // —— 上下文(5.0 context) ——
  context: {
    preset: ContextPreset
    /** contextOptions(false → {};细参覆盖预设) */
    tuning: Partial<ContextManagerOptions>
    /** resolveContextOptions(预设 ⊕ tuning,caps.contextWindow):装配直接用 */
    resolved: Partial<ContextManagerOptions>
    /** trim 异步 LLM 增强门:resolved.enableLLMSummary !== false */
    enableTrimLlm: boolean
    /** 跨轮保留的工具结果:contextOptions.preserveLastToolResults ?? 预设表;contextOptions:false 时回落预设(4.36.0 前此处取到 false,是构造期崩溃的根因) */
    trimPreserve: string[]
    /** raw.maxMemoryRounds ?? 30 */
    maxMemoryRounds: number
    summary: {
      /** 解析链 summaryLlm → llm */
      model: LLMConfig | BaseChatModel | undefined
      /** summaryLlm 显式配置(缺 apiKey 时的 warn 条件) */
      modelExplicit: boolean
      temperature: number
      maxTokens: number
      timeoutMs: number
    }
    decision: { timeoutMs: number; maxTokens: number }
  }
  // —— 限额(5.0 advanced.limits;harness 侧缺省的键保持 undefined 透传) ——
  limits: {
    maxToolRounds: number | undefined
    maxPlanRevisions: number | undefined
    maxRetries: number | undefined
    maxParallelTools: number | undefined
    toolTimeoutMs: number | undefined
    /** raw.roundTokenBudget ?? 0(4.x 在 SDK 层兜 0) */
    roundTokenBudget: number
    stream: { stallMs: number; maxDurationMs: number }
  }
  // —— 审批(5.0 features.approval + 中间件参数) ——
  approval: {
    present: boolean
    /** 安装条件矩阵:tools !== undefined || !!confirm || remember === true */
    install: boolean
    tools: string[] | undefined
    confirm: ((name: string, args: any) => boolean) | undefined
    /** remember === true */
    remember: boolean
    timeoutMs: number | undefined
    /** 无响应自动拒时长:显式正有限值 → 原值;显式 Infinity / 负 → 0(关);未传 / 0 → 30000 */
    noRespMs: number
    preview: boolean
    previewWrite: ((name: string, args: any) => ApprovalWritePreview | null) | undefined
    humanConfirmTool: boolean | undefined
  }
  // —— 子 agent ——
  subagent: NormalizedSubagent
  /** 预声明子 agent 列表;**未传保持 undefined**(装配语义:不建预声明中间件 / controller;空数组才建) */
  subagents: SubagentConfig[] | undefined
  // —— UI(5.0 ui:false | DialogConfig + streaming) ——
  ui: { enabled: boolean; streaming: boolean; dialog: DialogConfig }
  i18n: I18nOptions | undefined
  locale: DialogLocale | undefined
  /** locale === 'en-US'(模型可见文本 / 默认身份 / 标题语言) */
  en: boolean
  // —— 直通面(只填缺省,不改内容) ——
  /** 原样(undefined = 关);装配层按 truthy 判 */
  debug: boolean | undefined
  onEvent: SdkEventHandler | undefined
  tools: StructuredToolInterface[]
  skills: SkillSpec[]
  memory: { enabled: boolean; source: string | (() => string | Promise<string>) | undefined }
  permissions: PermissionRule[]
  middleware: Middleware[]
  actions: ActionMap
  proposals: ProposalsConfig | undefined
  mcp: McpServerConfig[] | undefined
  images: ImagesConfig | undefined
  // —— 装配开关(跨模块共用的派生布尔 / 参数;全部可由 raw 推出,不含运行时对象) ——
  assembly: {
    useDataOps: boolean
    useDraft: boolean
    useAutomation: boolean
    usePlanning: boolean
    useMission: boolean
    useWorkingMemory: boolean
    useSkills: boolean
    useMemory: boolean
    useSubagent: boolean
    useContextInspector: boolean
    /** caps.focus && caps.dataOps(focus 工具装配门:无数据槽时 set_focus 是 jsonPath 幻影) */
    useFocus: boolean
    /** dataOps 开且有 data 声明(数据工具真实装配;usageHints hasDataOps / 默认身份 dataOps 位) */
    dataOpsActive: boolean
    useCheckpoint: boolean
    checkpointAuto: boolean
    useVerify: boolean
    verifyMaxAttempts: number
    /** 主模型 vision || images.describe 已配 */
    visualCapable: boolean
    /** domInspect 开 && visualCapable(take_screenshot 装配条件) */
    screenshotCapable: boolean
    imageContentFormat: 'openai' | 'anthropic'
    hasActions: boolean
    hasProposals: boolean
    proposalReadName: string | null
    proposalWriteName: string | null
    /** readsHostState 动作 + read_content(S2 宿主变更失效面 / 页面断言门禁依据) */
    hostReadActionNames: Set<string>
    /** deferredWrite 动作 + propose_content(零工具门禁「待确认」口径) */
    deferredWriteActionNames: Set<string>
  }
}

// ===== 归一函数 =====

/**
 * 把 4.x ChatSdkOptions 归一为 NormalizedOptions。纯函数、幂等、对残缺输入容错(只读字段 + 填缺省,不校验不抛)。
 * @param raw    4.x 原始配置
 * @param ctx    可选调用上下文:agentId 用于 skillStorage 缺省 id(随机 id 的生成留在调用方)
 */
export function normalizeOptions(raw: ChatSdkOptions, ctx?: { agentId?: string }): NormalizedOptions {
  const r = (raw ?? {}) as ChatSdkOptions

  // —— 模型槽位 ——
  const llmInput = r.llm as unknown as LLMConfig | BaseChatModel | undefined
  const inst = isChatModel(llmInput) ? (llmInput as BaseChatModel) : undefined
  const cfg = inst ? undefined : (llmInput as LLMConfig | undefined)
  const decl = { contextWindow: r.contextWindow, maxOutputTokens: r.maxOutputTokens }
  const caps = resolveModelCapsFor(llmInput, decl, { instanceCaps: true })
  const lowHint = (() => {
    // low-caps-hint(4.x buildCore 装配期块原样):模型名 / 请求输出上限按实例或配置形态取
    const modelName = inst ? ((inst as any).model ?? (inst as any).modelName ?? '') : ((cfg as LLMConfig | undefined)?.model ?? '')
    const reqMax = inst
      ? ((inst as any).maxTokens ?? caps.maxOutputTokens)
      : ((cfg as LLMConfig | undefined)?.maxTokens ?? tableMaxOutputTokens((cfg as LLMConfig | undefined)?.model) ?? caps.maxOutputTokens)
    return { reqMax, hint: lowCapsHint(modelName || undefined, caps, reqMax) }
  })()
  const imageContentFormat: 'openai' | 'anthropic' = (!inst && ((cfg as LLMConfig | undefined)?.provider ?? 'openai') === 'anthropic') ? 'anthropic' : 'openai'
  const model: NormalizedModel = {
    input: llmInput as LLMConfig | BaseChatModel,  // 运行时容错(残缺输入为 undefined),按公共契约声明为必填
    isInstance: !!inst,
    config: cfg,
    instance: inst,
    name: cfg?.model ?? (inst as any)?.model ?? (inst as any)?.modelName,
    decl,
    caps,
    imageContentFormat,
    requestMaxTokens: lowHint.reqMax,
    lowCapsHint: lowHint.hint,
  }

  // —— 能力注册表(单一解析;原 buildCore 两处 resolveCapabilities 合并为一次) ——
  // contextOptions:false = 文档承诺的「关闭 summarization 中间件」(doc/context-management.md、集成 skill 选项表)。
  // 4.36.0 缺陷修复:修前这个取值不影响能力位,而 trimPreserve 取到 false,buildCore 的 new Set(false) 在构造期抛 TypeError ——
  // 该取值从未真正可用。现在归一到能力注册表上(与 capabilities.summarization:false 同义),所有读点一致;显式写 summarization:true 也压不过它。
  const capabilities = resolveCapabilities(r.contextOptions === false ? { ...(r.capabilities ?? {}), summarization: false } : r.capabilities)

  // —— 数据槽 ——
  const dataConfig: DataConfig | undefined = r.data
    ? { ...r.data, description: r.data.description ?? '主数据对象' }
    : undefined
  const dataOpsActive = capabilities.dataOps && !!dataConfig

  // —— verify 意图推断(4.x 原样:caps.verify 或传了 check/maxAttempts/adversarial;显式 false / enabled:false / maxAttempts<=0 关) ——
  const verifyMaxAttempts = r.verify?.maxAttempts ?? 2
  const verifyIntent = !!(r.verify?.check || r.verify?.maxAttempts || r.verify?.adversarial)
  const verifyCapExplicitOff = r.capabilities?.verify === false
  const verifyExplicitlyDisabled = r.verify?.enabled === false
  const useVerify = (capabilities.verify || (verifyIntent && !verifyCapExplicitOff)) && !verifyExplicitlyDisabled && verifyMaxAttempts > 0

  // —— 审批:无响应自动拒时长归一(4.x 原样) ——
  const rawApprovalMs = r.approval?.timeoutMs
  const approvalNoRespMs =
    rawApprovalMs !== undefined && Number.isFinite(rawApprovalMs) && rawApprovalMs > 0 ? rawApprovalMs
    : rawApprovalMs !== undefined && (!Number.isFinite(rawApprovalMs) || rawApprovalMs < 0) ? 0
    : 30_000
  const approvalPresent = !!r.approval
  const humanConfirmation = r.humanConfirm !== false && (r.approval ? r.approval.humanConfirmTool !== false : true)

  // —— 上下文:预设 ⊕ 细参(resolveContextOptions 原样) ——
  const contextPreset: ContextPreset = r.contextPreset ?? 'auto'
  const contextTuning: Partial<ContextManagerOptions> = r.contextOptions === false ? {} : (r.contextOptions ?? {})
  const resolvedCtx = resolveContextOptions({ contextPreset: r.contextPreset, contextOptions: r.contextOptions }, caps.contextWindow)
  // contextTuning 在 false 时已是 {}:false 不再漏到这里(4.36.0 前 `(false && …) ?? 预设` 取到 false,是构造期崩溃的根因)
  const trimPreserve = ((contextTuning as any).preserveLastToolResults ?? PRESET_PRESERVE[contextPreset]) as string[]

  // —— 子 agent:两个开关(capabilities.subagent 全关 / subagent.enabled:false 只关自由 spawn) ——
  const sub = r.subagent
  const subagent: NormalizedSubagent = {
    spawn: sub?.enabled !== false,
    allowedTools: sub?.allowedTools ?? [],
    systemPrompt: sub?.systemPrompt,
    temperature: sub?.temperature,
    maxTokens: sub?.maxTokens,
    skills: sub?.skills,
    model: sub?.llm,
    maxDepth: sub?.maxDepth,
    maxParallel: sub?.maxParallel,
    timeoutMs: sub?.timeoutMs,
    thinkingMode: sub?.thinkingMode,
  }

  // —— 提案通道工具名(4.x 原样:`||` 缺省;只在配置了 proposals 时存在) ——
  const proposalReadName = r.proposals ? (r.proposals.readToolName || 'read_content') : null
  const proposalWriteName = r.proposals ? (r.proposals.toolName || 'propose_content') : null

  // —— 动作语义标记(action-host-semantics):静态装配期收集,未标记 = 两集为空 ——
  const actions: ActionMap = r.actions ?? {}
  const hostReadActionNames = new Set<string>([
    ...Object.entries(actions).filter(([, def]) => def?.readsHostState === true).map(([name]) => name),
    ...(proposalReadName ? [proposalReadName] : []),
  ])
  const deferredWriteActionNames = new Set<string>([
    ...Object.entries(actions).filter(([, def]) => def?.deferredWrite === true).map(([name]) => name),
    ...(proposalWriteName ? [proposalWriteName] : []),
  ])

  // —— 视觉:截图 / 看图装配条件 ——
  const visualCapable = caps.vision === true || typeof r.images?.describe === 'function'

  // —— checkpoint:传 true 用默认;或 { maxCheckpoints?, auto? };auto 默认 true ——
  const cp = r.checkpoint
  const useCheckpoint = cp !== undefined && cp !== false
  const checkpointAuto = !cp || typeof cp !== 'object' || cp.auto !== false

  // —— skillStorage:false 关;对象透传;id 缺省 `agent::<agentId>` ——
  const skillStorageObj = r.skillStorage && typeof r.skillStorage === 'object' ? r.skillStorage : undefined
  const skillStorage = {
    enabled: r.skillStorage !== false,
    config: skillStorageObj,
    // agentId 只判 undefined、不判真值:4.x 是 `options.id ?? makeId()`,空串 id 照样当 agentId 用并拼进模板串(`agent::`);
    // 用真值判断会让 id:'' 的 skillStorage 命名空间变成空串(旧 skill 读不到),与 store.createSession(agentId…) 口径不一致
    id: (skillStorageObj && skillStorageObj.id) || (ctx?.agentId !== undefined ? `agent::${ctx.agentId}` : undefined),
  }

  const memorySource = r.memory

  return {
    id: r.id,
    container: r.container,

    model,

    prompt: {
      system: r.systemPrompt,
      appendWriteRules: r.appendReliableWriteRules !== false,
      augment: r.augmentSystem,
    },

    data: {
      config: dataConfig,
      schemaHint: r.schemaHint,
      maxSnapshots: r.maxSnapshots,
      conflict: { policy: r.conflictPolicy ?? 'ask', watchFields: r.conflictWatchFields ?? [] },
      onAudit: r.onAudit ?? (r.debug ? (e) => console.log('[page-agent-sdk][data audit]', e) : undefined),
    },

    session: {
      id: r.session?.id,
      autoResume: r.session?.autoResume !== false,
      title: r.session?.title,
      shareContext: !!r.shareContext,
      autoTitle: r.autoTitle !== false,
      titleModel: r.titleLlm ?? r.summaryLlm ?? llmInput,
    },

    storage: decideStorage(r.storage),
    skillStorage,

    capabilities,

    features: {
      staleReadInvalidation: r.staleReadInvalidation,
      vfs: {
        enabled: capabilities.vfs,
        initialFiles: r.vfs?.initialFiles,
        maxBytes: r.vfs?.maxBytes,
        poolBytes: r.vfs?.poolBytes,
      },
      dom: { inspect: capabilities.domInspect, edit: capabilities.domEdit, screenshot: r.screenshot },
      verify: {
        enabled: useVerify,
        maxAttempts: verifyMaxAttempts,
        check: r.verify?.check,
        adversarial: !!r.verify?.adversarial,
        intent: verifyIntent,
        capExplicitOff: verifyCapExplicitOff,
        explicitlyDisabled: verifyExplicitlyDisabled,
      },
      checkpoint: {
        enabled: useCheckpoint,
        auto: checkpointAuto,
        maxCheckpoints: cp && typeof cp === 'object' ? cp.maxCheckpoints : undefined,
      },
      hostWatch: r.hostWatch === true ? { url: true } : (r.hostWatch && typeof r.hostWatch === 'object' ? r.hostWatch : null),
      automation: {
        enabled: capabilities.automation,
        tokenBudget: r.tokenBudget,
        timeBudgetMs: r.timeBudgetMs,
        maxAutoRetries: r.maxAutoRetries,
      },
      humanConfirmation,
    },

    context: {
      preset: contextPreset,
      tuning: contextTuning,
      resolved: resolvedCtx,
      enableTrimLlm: resolvedCtx.enableLLMSummary !== false,
      trimPreserve,
      maxMemoryRounds: r.maxMemoryRounds ?? DEFAULT_MAX_MEMORY_ROUNDS,
      summary: {
        model: r.summaryLlm ?? llmInput,
        modelExplicit: !!r.summaryLlm,
        temperature: r.summaryTemperature ?? 0.3,
        maxTokens: r.summaryMaxTokens ?? 2048,
        timeoutMs: r.summaryTimeoutMs ?? 15000,
      },
      decision: { timeoutMs: r.decisionTimeoutMs ?? 6000, maxTokens: r.decisionMaxTokens ?? 2048 },
    },

    limits: {
      maxToolRounds: r.maxToolRounds,
      maxPlanRevisions: r.maxPlanRevisions,
      maxRetries: r.maxRetries,
      maxParallelTools: r.maxParallelTools,
      toolTimeoutMs: r.toolTimeoutMs,
      roundTokenBudget: r.roundTokenBudget ?? 0,
      stream: {
        stallMs: r.streamStallMs ?? DEFAULT_STREAM_STALL_MS,
        maxDurationMs: r.streamMaxDurationMs ?? DEFAULT_STREAM_MAX_DURATION_MS,
      },
    },

    approval: {
      present: approvalPresent,
      install: approvalPresent && (r.approval!.tools !== undefined || !!r.approval!.confirm || r.approval!.remember === true),
      tools: r.approval?.tools,
      confirm: r.approval?.confirm,
      remember: r.approval?.remember === true,
      timeoutMs: r.approval?.timeoutMs,
      noRespMs: approvalNoRespMs,
      preview: r.approval?.preview === true,
      humanConfirmTool: r.approval?.humanConfirmTool,
      previewWrite: r.approval?.previewWrite,
    },

    subagent,
    subagents: r.subagents,

    ui: { enabled: r.ui !== false, streaming: r.streaming ?? true, dialog: r.dialog ?? {} },
    i18n: r.i18n,
    locale: r.i18n?.locale,
    en: r.i18n?.locale === 'en-US',

    debug: r.debug,
    onEvent: r.onEvent,
    tools: r.tools ?? [],
    skills: r.skills ?? [],
    memory: { enabled: capabilities.memory, source: memorySource },
    permissions: r.permissions ?? [],
    middleware: r.middleware ?? [],
    actions,
    proposals: r.proposals,
    mcp: r.mcp,
    images: r.images,

    assembly: {
      useDataOps: capabilities.dataOps,
      useDraft: capabilities.draftWrite,
      useAutomation: capabilities.automation,
      usePlanning: capabilities.planning,
      useMission: capabilities.missionAnchor,
      useWorkingMemory: capabilities.workingMemory,
      useSkills: capabilities.skills,
      useMemory: capabilities.memory,
      useSubagent: capabilities.subagent,
      useContextInspector: capabilities.contextInspector,
      useFocus: capabilities.focus && capabilities.dataOps,
      dataOpsActive,
      useCheckpoint,
      checkpointAuto,
      useVerify,
      verifyMaxAttempts,
      visualCapable,
      screenshotCapable: capabilities.domInspect && visualCapable,
      imageContentFormat,
      hasActions: Object.keys(actions).length > 0,
      hasProposals: !!r.proposals,
      proposalReadName,
      proposalWriteName,
      hostReadActionNames,
      deferredWriteActionNames,
    },
  }
}
