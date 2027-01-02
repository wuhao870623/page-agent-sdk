# Design

## Context

4.x 实测:`ChatSdkOptions` 66 个顶层键、去重后约 192 个配置点、`ChatSdk` 74 个成员、根导出 416 个符号;`createChatSdk.ts` 约 178 处 `options.*` 直读(55 个键),下游 `llmResolver.ts` / `sessionLifecycle.ts` / `optionsResolver.ts` 另有约 28 处。约一半配置点(93 个)在示例与文档代码里从未出现。

2026-12-29 三次三路只读评审后,方案已从「35 顶层键 + 12 capabilities」缩减。2026-12-31 再做两轮团队评审(11 名评审与核实员,109 条发现;59 条高/中优先级全部经对抗核实,0 条被推翻),结论是方向成立但不能开工。本设计按评审结论再次修订:

- **阶段化**:新增「归一化先行、旧键暂存」阶段,消除从切类型到迁完测试之间的不可构建窗口。
- **统一依赖规则**:依赖未传时自动补齐并留痕;依赖被显式关闭时能力保持关闭并警告(原方案一律自动打开,会推翻用户写下的 false)。
- **配置面按用法频率调整**:`context` 合并为单组,`debug` / `onEvent` / `subagents` 回顶层(18 顶层键);能力开关不再散落;`contextInspector` 内化。
- **模型 caps 链写全**:`defineModel` 改用跨构建产物可见的存储,继续读实例自有属性,子 agent 的 caps 来源明确。
- **审批**:唯一判定序列、`deny` 的结果、`timeoutMs: 0` 的语义、迁移规则全部钉死;独立中间件的缺省行为不再反转。
- **导出**:逐名处置表(见 `exports-disposition.md`)+ 保留规则;既有三个子路径保留。
- **死键与「配置了不生效」**:顶层 `maxAutoRetries` 等接上线或删除;缺前置条件的键在构造期警告。
- **验证策略**:对拍基线 + 模块级下限,替代只数断言总数。

基线(4.35.0 发布态):**selftest 4883 / 148 模块、e2e 1557 / 47 模块、browser 208 passed + 1 skipped / 29 spec**。实测迁移面:e2e 47 模块 463 处 `createChatSdk(`(其中 `capabilities: <常量>` 227 处、包装函数 21 处);examples 26 个文件(23 个 `.vue`);tests/runtime 3 文件;browser 10 个 spec 用 `__sdk`(55 处);文档 19 个文件含 `createChatSdk(`(不含 `doc/archive`)。

## Goals / Non-Goals

**Goals:**
- 配置顶层 66 → 18(16 核心 + `features` + `advanced`),高频键保持浅层。
- 能力开关只来自 `features`,以及「声明即开」的 `skills` / `memory` / `subagents`;依赖规则统一。
- 裁剪:死键、被覆盖键、零使用的摘要调参不带入 5.0;`contextOptions` 只留活键。
- `model` 两形态 + `defineModel`,caps 来源链写全。
- `normalizeOptions` 单一归一产物(先读 4.x 键落地,再切 v5)。
- 审批简化,判定序列唯一。
- `ChatSdk` 仅做最小接口调整。
- 导出按逐名处置表收缩;`/query`、`/llm`、`/storage` 保留。
- 功能不减:对拍基线 + 模块级下限 + 功能矩阵。
- 4.35 storage / server-sync 语义完整保留(入口改名 `flush`)。

**Non-Goals:**
- `ChatSdk` 16 命名空间重排、optional 控制器、只读成员合并(登记 `deferred.md`,后续 major)。
- 26 组深度封闭校验、开放容器白名单、任意层 `_` 前缀豁免。
- 5.1:`HarnessProfile`、`PermissionRule.mode:'ask'`、子 agent v2。
- harness 原始 API `createAgent` 的 `CreateAgentOptions`(`llm` + 平铺键)不改名:其 `model?: string` 已表示模型名,改名会撞名;`createProxyLlm` 与 `/llm` 子路径名也不改。
- 不做能力档位、不做审批风险分级、不做运行时自动挂载 `draftWrite`、不改任何未登记的默认行为(依据见 `deferred.md` 2026-12-31 段)。

## Decisions

### D1 · 配置 v5:18 顶层键

```ts
interface ChatSdkOptions {
  container?: string | HTMLElement
  ui?: false | DialogConfig            // DialogConfig 增加 streaming?;原 true / 'default' 用 {} 或省略
  id?: string
  model: ModelInput                    // ModelConfig | BaseChatModel
  storage?: false | StorageBackendType | StorageConfig
  session?: { id?: string; autoResume?: boolean; title?: string; autoTitle?: boolean; titleModel?: ModelInput; shareContext?: boolean }
  prompt?: { system?: string; appendWriteRules?: boolean; augment?: (ctx: SystemAugmentContext) => string | undefined }
  data?: DataOptions                   // DataConfig & { schemaHint?; maxSnapshots?; conflict?: { policy?; watchFields? }; onAudit? }
  tools?: StructuredToolInterface[]
  skills?: false | SkillSpec[]
  subagents?: false | SubagentConfig[] // 声明即开;false 全关
  memory?: false | MemorySource
  debug?: boolean
  onEvent?: SdkEventHandler
  i18n?: I18nOptions
  context?: ContextOptions
  features?: FeaturesConfig
  advanced?: AdvancedOptions
}

interface FeaturesConfig {
  // 默认开,传 false 关闭
  dataOps?: boolean; fetch?: boolean; planning?: boolean; missionAnchor?: boolean
  workingMemory?: boolean; focus?: boolean; inspectEnv?: boolean
  vfs?: false | VfsOptions
  summarization?: boolean; staleReadInvalidation?: boolean
  // opt-in(默认关)
  dom?: boolean | { inspect?: boolean; edit?: boolean; screenshot?: ScreenshotOptions }
  pageContext?: boolean; draftWrite?: boolean
  agentCompression?: boolean | { timeoutMs?: number }
  humanConfirmation?: boolean          // 默认 true
  // 功能对象(存在即启用)
  approval?: ApprovalConfig
  verify?: boolean | { check?: VerifyCheck; maxAttempts?: number; adversarial?: boolean }
  automation?: boolean | { tokenBudget?: number; timeBudgetMs?: number; maxAutoRetries?: number }
  checkpoint?: boolean | { maxCheckpoints?: number; auto?: boolean }
  proposals?: ProposalsConfig; actions?: ActionMap; mcp?: McpServerConfig[]; images?: ImagesConfig
  hostWatch?: boolean | HostWatchConfig
}

interface ContextOptions {             // 只有调参,没有能力开关
  preset?: ContextPreset
  summary?: { model?: ModelInput; timeoutMs?: number }
  tuning?: ContextTuningOptions
}

interface ContextTuningOptions {       // ContextManagerOptions 里经 SDK 真正生效的键
  enableRecall?: boolean; recallTopK?: number; enableLLMSummary?: boolean
  summaryThresholdRatio?: number; windowRatio?: number
  promptSoftCapTokens?: number; preserveLastToolResults?: string[]
  contextWindow?: number               // 仅 0 有独立含义:切到按轮数压缩
  windowRounds?: number; summaryThresholdRounds?: number
  maxMemoryRounds?: number
}

interface AdvancedOptions {
  permissions?: PermissionRule[]
  middleware?: Middleware[]
  skillStorage?: SkillStoreConfig | false
  limits?: {
    maxToolRounds?: number; maxPlanRevisions?: number; maxParallelTools?: number; maxRetries?: number
    stream?: { stallMs?: number; maxDurationMs?: number }
    toolTimeoutMs?: number; roundTokenBudget?: number
  }
  subagent?: {                         // 自由 spawn 的调参
    spawn?: boolean                    // false = 只关自由 spawn,预声明子 agent 与自动 HTML 子 agent 照常
    systemPrompt?: string; skills?: SkillSpec[]; model?: ModelInput
    temperature?: number; maxTokens?: number; maxDepth?: number; maxParallel?: number
    timeoutMs?: number; thinkingMode?: 'simple' | 'deep'; allowedTools?: string[]
  }
}
```

**归一真值表:**

| 输入 | 归一后语义 |
|---|---|
| `features` 缺省 | 默认开:`dataOps/fetch/planning/missionAnchor/workingMemory/focus/inspectEnv`、`vfs`、`summarization`、`staleReadInvalidation`、`humanConfirmation`;opt-in 默认关:`dom/pageContext/draftWrite/agentCompression`;功能对象不装。与 4.x 默认集合逐项一致 |
| 默认开能力 `features.X:false` | 关闭对应能力 |
| `features.vfs` | `false` 关 / 对象开并配置 / 缺省默认开 |
| `features.dom` | `true` 等同 `{inspect:true}`;`false` 与 `{}` 等同未传;`inspect` 开启 DOM 读工具 |
| `skills` / `memory` / `subagents` | `false` 关;数组 / 字符串 / 函数 = 开并声明(4.x「声明但用 capabilities 关」的形态不再保留,见 D9 第 13 条) |
| `advanced.subagent.spawn:false` | 只关 `spawn_agent` / `spawn_agents`;`use_<id>`、自动 HTML 子 agent、组件锁、委派提示照常(等价 4.x `subagent:{enabled:false}`) |
| `features.approval` | 存在即安装(见 D4) |
| `features.verify` | 未传 / `false` 关;`true` 或对象(含 `{}`)开,默认 `createWriteBackCheck`、`maxAttempts:2`;`maxAttempts<=0` 抛 `SdkConfigError` |
| `features.automation` | 未传 / `false` 关;`true` 或对象开;`tokenBudget/timeBudgetMs/maxAutoRetries` 在对象内,存在即生效(4.x 须另开 `capabilities.automation`) |
| `advanced.limits.roundTokenBudget` | 单次 invoke 预算,无条件生效,与 `features.automation` 正交(4.x 同) |
| `context.preset` | 默认 `auto`;`context.tuning` 在预设之上覆盖个别字段 |
| 摘要与决策模型调参 | temperature / maxTokens 用模型自己的 `ModelConfig` 字段;缺省为内部常量(0.3 / 2048 / 2048) |
| `advanced.limits.*`、`context.tuning.*` 默认值 | 以代码为准、逐项不变(`maxRetries 2`、`maxParallelTools 1`、`maxToolRounds 30`、`maxPlanRevisions 5`、`roundTokenBudget 0`、`maxMemoryRounds 30`) |
| `ui` | `false` = headless;对象 = 内置 UI + `DialogConfig` |
| `storage` | 保留 4.34 / 4.35 全部字段,删除 `enabled` |
| `data` | 策略字段只在构造期生效;`getData()` 等读视图只返回 `DataConfig` 四键(见 D7) |
| `undefined` 任意字段 | 视为未传 |

**统一依赖规则**(适用全部能力间依赖,取代表里逐对特判):

设能力 B 依赖 A。
1. A **未显式配置**(走默认)而默认是关:开启 B 时自动开启 A,并 `console.warn` + debugLogs(`stage:'capability_dependency'`)留痕。
2. A **显式 `false`**:B 保持关闭并警告「B 需要 A,已显式关闭,故不装」。结果与 4.x 一致,只是不再静默。
3. 能力之间的装配门(不是开关依赖)沿用 4.x 降级,不自动补齐:`focus` 遇 `dataOps:false` 时中间件保留、焦点工具不装;截图工具仍需主模型支持视觉或配置了 `images.describe`;代码子 agent 场景下 `vfs` 维持 4.x 的强制开启;`agentCompression` 仍需摘要模型可用。

登记的依赖对:`dom.edit → dom.inspect`、`dom.screenshot → dom.inspect`、`draftWrite → dataOps + vfs`、`agentCompression → summarization`。`automation` 对存档的依赖见 D8。

**嵌套类型对照:**

| 4.x | v5 | 变化 |
|---|---|---|
| `LLMConfig`(14 字段)+ `SubagentLlmConfig` | `ModelConfig` | 字段不增不减;`SubagentLlmConfig` 并入 |
| `DataConfig`(schema / bind / description / resources) | `DataConfig` 不变,新增 `DataOptions = DataConfig & 策略键` | 见 D7 |
| `DialogConfig`(18 字段) | `DialogConfig` + `streaming?` | 整体并入 `ui` |
| `SessionOptions` | `session` | 增 `autoTitle / titleModel / shareContext` |
| `ContextManagerOptions`(14 字段) | `ContextTuningOptions`(11 键) | 删 `toolResultMaxChars`(零读取点)、`llmInvoke` / `getRegisteredData`(被 SDK 覆盖)、`getRegisteredSlots`;增 `maxMemoryRounds`;原类型降为内部类型供 composable 直用 |
| `subagent`(11 字段) | `advanced.subagent` | `enabled → spawn`,`llm → model` |
| `vfs`(含 `poolBytes` 三键) | `VfsOptions` | `poolBytes` 补第四池 `resources`(内部本有,公开类型漏了) |
| `screenshot` | `ScreenshotOptions` | 位置变,字段不变 |
| `memory` 三形态 | `MemorySource` | 不变 |
| `ApprovalOptions` | `ApprovalConfig`(配置)+ `ApprovalMiddlewareOptions`(中间件) | 见 D4 |
| `DialogLocale`(`'zh-CN' \| 'en-US'`) | `string` | 只放开类型:运行时早已按「包值缺省」回退;更多语言的文案注册入口归 5.1 |

**完整旧键映射**(单一来源:实施时落为代码常量 `MIGRATION_MAP`,hint 表、codemod、迁移文档、覆盖测试共用;66 个旧顶层键逐个有归宿):

| 4.x | v5 | 备注 |
|---|---|---|
| `container` | `container` | 不变 |
| `ui` | `ui` | `true` / `'default'` 改用 `{}` 或省略 |
| `llm` | `model` | `LLMConfig → ModelConfig` |
| `id` | `id` | 不变 |
| `storage` | `storage` | 删 `enabled` |
| `session` | `session` | 并入 `shareContext / autoTitle / titleLlm` |
| `shareContext` | `session.shareContext` | 无稳定 `id` 时构造期警告 |
| `systemPrompt` | `prompt.system` | |
| `appendReliableWriteRules` | `prompt.appendWriteRules` | |
| `augmentSystem` | `prompt.augment` | |
| `tools` | `tools` | 不变 |
| `actions` | `features.actions` | |
| `skills` | `skills` | `false` 关 |
| `skillStorage` | `advanced.skillStorage` | |
| `memory` | `memory` | `false` 关 |
| `data` | `data` | 策略键并入 |
| `schemaHint` | `data.schemaHint` | |
| `permissions` | `advanced.permissions` | |
| `middleware` | `advanced.middleware` | |
| `vfs` | `features.vfs` | 与 `capabilities.vfs` 合并 |
| `maxSnapshots` | `data.maxSnapshots` | |
| `conflictPolicy` | `data.conflict.policy` | 无 `watchFields` 时构造期警告 |
| `conflictWatchFields` | `data.conflict.watchFields` | |
| `onAudit` | `data.onAudit` | |
| `maxMemoryRounds` | `context.tuning.maxMemoryRounds` | |
| `debug` | `debug` | 不变 |
| `onEvent` | `onEvent` | 不变 |
| `maxToolRounds` | `advanced.limits.maxToolRounds` | |
| `maxPlanRevisions` | `advanced.limits.maxPlanRevisions` | |
| `maxRetries` | `advanced.limits.maxRetries` | |
| `streamStallMs` | `advanced.limits.stream.stallMs` | |
| `streamMaxDurationMs` | `advanced.limits.stream.maxDurationMs` | |
| `toolTimeoutMs` | `advanced.limits.toolTimeoutMs` | |
| `tokenBudget` | `features.automation.tokenBudget` | 仅当 `capabilities.automation:true` 时迁移,否则进人工清单 |
| `roundTokenBudget` | `advanced.limits.roundTokenBudget` | |
| `timeBudgetMs` | `features.automation.timeBudgetMs` | 同 `tokenBudget` |
| `maxAutoRetries` | `features.automation.maxAutoRetries` | 4.x 顶层键是死键,见 D8 |
| `maxParallelTools` | `advanced.limits.maxParallelTools` | |
| `staleReadInvalidation` | `features.staleReadInvalidation` | |
| `contextWindow`(顶层) | `ModelConfig.contextWindow` 或 `defineModel(instance, caps)` | |
| `maxOutputTokens`(顶层) | `ModelConfig.maxOutputTokens` 或 `defineModel(instance, caps)` | |
| `images` | `features.images` | |
| `screenshot` | `features.dom.screenshot` | 自动带 `dom.inspect` |
| `capabilities` | 拆分见下 | |
| `subagent` | `advanced.subagent` | `enabled:false → spawn:false` |
| `subagents` | `subagents` | 不变 |
| `verify` | `features.verify` | 删 `enabled` |
| `humanConfirm` | `features.humanConfirmation` | 与 `approval.humanConfirmTool` 取 AND |
| `approval` | `features.approval` | `tools → rules`,见 D4 |
| `checkpoint` | `features.checkpoint` | |
| `mcp` | `features.mcp` | |
| `contextOptions` | `context.tuning` | 只留活键;`false` 改用 `features.summarization:false` |
| `contextPreset` | `context.preset` | |
| `summaryLlm` | `context.summary.model` | |
| `summaryTimeoutMs` | `context.summary.timeoutMs` | |
| `titleLlm` | `session.titleModel` | |
| `autoTitle` | `session.autoTitle` | |
| `summaryTemperature` | 删除 | 用 `context.summary.model` 的 `temperature`;缺省 0.3 为内部常量 |
| `summaryMaxTokens` | 删除 | 用 `context.summary.model` 的 `maxTokens`;缺省 2048 为内部常量 |
| `decisionTimeoutMs` | `features.agentCompression.timeoutMs` | |
| `decisionMaxTokens` | 删除 | 内部常量 |
| `streaming` | `ui.streaming` | |
| `dialog` | `ui` | 整体并入 |
| `i18n` | `i18n` | 不变 |
| `hostWatch` | `features.hostWatch` | |
| `proposals` | `features.proposals` | |

`capabilities` 的 20 个子键:`dataOps / fetch / planning / missionAnchor / workingMemory / focus / inspectEnv / domInspect / pageContext / domEdit / draftWrite / verify / automation / agentCompression` 进 `features` 同名或对应位置(`domInspect → dom.inspect`、`domEdit → dom.edit`);`vfs` 并入 `features.vfs`;`summarization → features.summarization`;`subagent` 并入 `subagents`(`capabilities.subagent:false → subagents:false`);`skills / memory` 由顶层 `skills:false / memory:false` 表达;`contextInspector` 删除开关(中间件恒装)。

**组合优先级**(映射表只给单键规则,这里定组合):
- `capabilities.X:false` 与 X 的配置对象同传:X 的显式 false 恒赢。迁为 `features.X:false` 或 `skills:false` 等,对象键丢弃并进人工复核清单。
- `verify.enabled:false` 同上。
- `approval` 同时有 `tools` 与 `confirm`:只保留 `confirm`。

**预设**:`presets.X` 改为函数 `presets.X(overrides)`,对分组对象(`features / advanced / context / session / data / ui`)按叶子键深合并,数组与函数整体替换。原因:配置归组后,`{...presets.minimal, features:{...}}` 这种浅展开会让用户的 `features` 整块替换预设的 `features`,精简档被静默丢掉。

### D2 · 模型输入与 `defineModel`

```ts
type ModelInput = ModelConfig | BaseChatModel
export function defineModel(instance: BaseChatModel, caps?: { contextWindow?: number; maxOutputTokens?: number; vision?: boolean }): BaseChatModel
```

- `defineModel` 把 caps 记在实例的全局 Symbol 属性上(`Symbol.for`,不可枚举),原样返回实例。不用模块级 WeakMap:主包、headless、iife、legacy 是四次独立构建,跨入口组合时 WeakMap 读不到。
- caps 来源链(实例形态):`defineModel` 声明 > 实例自有的 `.contextWindow / .maxOutputTokens / .vision` 属性(4.x 既有行为,保留)> 模型名查表 > 默认值。配置形态:`ModelConfig` 字段 > 查表 > 默认值。
- 归一化与 `setModel` 入口各解析一次 `NormalizedModel { instance, config, caps }`;下游只消费归一结果。
- 子 agent 的 caps:继承主模型时随主模型的 `NormalizedModel`;自带 `model` 时按自己的来源链解析(4.x 顶层 `contextWindow` 不穿透到子 agent,5.0 起一致)。
- 只有主模型需要 caps;摘要 / 标题 / 决策模型不需要。
- ChatSdk 层全部 `llm` 入口改 `model`:`ChatSdkOptions`、`setModel`、`advanced.subagent.model`、`SubagentConfig` / `SubagentOptions` / `CreateHtmlSubagentOptions` / `VerifyMiddlewareOptions.adversarial` 的 `model`、`context.summary.model`、`session.titleModel`;`constructLlmFromConfig / constructOpenLlmSync` 入参 `ModelConfig`。harness 原始 API `CreateAgentOptions` 不在此次范围(见 Non-Goals);`createProxyLlm(...)` 返回实例,需要 caps 时写 `defineModel(createProxyLlm(...), { contextWindow })`。
- `inspect().model` 改为 `ModelInfo { name, provider, contextWindow, maxOutputTokens, vision, thinkingMode, thinkingApplied }`;内置 DebugDrawer 与诊断报告同步改读。
- 可选的内部收敛:主模型、摘要、标题、决策、子 agent、`setModel` 六处各有一份「实例判定 + 懒构造」。阶段 1 归一化时可以收成一个内部函数;六处有差异(超时、思考降级、温度、输出上限),做的话对拍基线必须覆盖,来不及就留给后续版本。

### D3 · `normalizeOptions` 单一归一产物与能力推导

- 新增内部纯函数 `normalizeOptions(raw): NormalizedOptions`,模块内导出供测试使用,不进根导出。
- 分两步落地:先让 `normalizeOptions` 读 **4.x 键**、产 v5 词汇的归一结果,下游全部改读归一结果(零行为变化,可单独合入);再切到 v5 配置形状。
- 下游 `createChatSdk / buildCore / llmResolver / sessionLifecycle / optionsResolver / toolsets / usageHints / promptBuilder` 只读 `normalized.*`;静态 grep 门禁禁止旧的 `options.*` 直读(归一函数与保留透传处白名单)。
- 依赖补齐在 `normalizeOptions` 里完成,然后调用 `resolveCapabilities`。
- 公共函数签名:`resolveCapabilities(caps?: Record<string, unknown>)` **保持 4.x 签名与语义**(纯注册表函数,`requires` 未满足即强制关),`CAPABILITIES / Capability / CapabilityFlags / ResolvedCapabilities` 继续导出。
- `selectBuiltinTools(caps?: Partial<ResolvedCapabilities>)` 保持「缺省 = 默认全装、部分按名取缺省」;`createUsageHintsMiddleware(caps, assemblyFlags, ...)` 把能力开关与装配态标志(预声明子 agent 列表、`humanConfirm`、`screenshot`、`hasActions`、`hasProposals`、`viewImage`)分成两个参数。两者写进迁移文档的公共面变更清单。

### D4 · `approval` 简化

```ts
export interface ApprovalConfig {
  rules?: Record<string, 'ask' | 'allow' | 'deny'>
  confirm?: (toolName: string, args: unknown) => boolean
  remember?: boolean
  timeoutMs?: number        // <= 0 或 Infinity 表示不超时
  preview?: boolean
  previewWrite?: (toolName: string, args: unknown) => ApprovalWritePreview | null
}
export interface ApprovalMiddlewareOptions extends ApprovalConfig {
  grants?: Set<string>
  onAutoReject?: (info: { toolName: string; waitedMs: number }) => void
}
```

- `features.approval` 存在即安装;`{}` 或只有 `timeoutMs / preview / previewWrite` 时全放行(中间件可见)。SDK 归一化对这种「不会拦任何工具」的配置 `console.warn` + debugLogs 留痕,提示可能漏了 `rules` 或 `confirm`。
- `rules` 精确名 > `'*'` > 默认 `allow`;`rules` 为 `undefined` 或 `{}` 视同没有 `rules`。
- **唯一判定序列**(每次工具调用):
  1. 命中 `deny`:不挂起、不发 `approval_request`,返回结构化拒绝结果,文案点明「被审批策略拒绝」而非用户拒绝(MODEL_TEXT zh/en),debugLogs `approval_denied`。
  2. 命中 `allow`:放行。
  3. 其余情况视为 `ask`(没有 `rules` 且有 `confirm` 时,所有工具都视为 `ask`):
     - `remember` 且授权集里有该工具:直接放行并留痕,**不调用 `confirm`**;
     - 否则若有 `confirm` 且返回 `false`:放行;
     - 否则计算预览并发 `approval_request`。
  没有 `rules` 也没有 `confirm`:全放行。
- `remember` 只对走到 `ask` 的调用生效;拒绝 / 超时 / abort 永不授权。
- `timeoutMs` 同时作用于主动征询工具;未配置 `approval` 时主动征询用 30 秒缺省。
- `rules` 不作用于 `request_human_confirmation`。
- 主审批中间件实例(含授权集)注入子 agent 栈;主动征询的方案点选留痕随会话快照持久化。两条写进规格。
- `createApprovalMiddleware` 被直接调用时缺省行为**不变**:没有 `rules` 也没有 `confirm` 等于全部确认。SDK 层全放行靠归一化显式传入规则来实现。
- `humanConfirmation` 独立为 `features.humanConfirmation?: boolean`(默认 true),由 4.x `humanConfirm` 与 `approval.humanConfirmTool` 取 AND 合成。

### D5 · 轻量校验 `SdkConfigError`

```ts
export class SdkConfigError extends Error { readonly path: string; readonly hint?: string; readonly cause?: unknown }
```

- 在 `_createChatSdk` 最前调用,纯同步,不触 DOM / MCP / 网络。
- **顶层键封闭**:未知顶层键抛错;66 个旧顶层键按映射表给 `path` 与 `hint`。
- **配置组第一层封闭**:`ChatSdkOptions` 下每个配置组对象的直接子键都是 SDK 自有枚举,未知子键抛错并提示(旧名落在新命名空间下的,按映射表给 `hint`,例如 `features.subagent` 提示 `subagents` / `advanced.subagent`)。键集合由类型测试守护(与类型的 `keyof` 对齐)。
- **开放的部分**:数组项内部(`tools / skills / subagents / mcp` 的元素)与显式透传字段(`model.extraBody / extraConfig`、`data.schema / bind / resources`、`vfs.initialFiles`)不校验。
- **语义规则**:`model` 缺失;主模型为 `ModelConfig` 时缺 `apiKey`(辅助模型缺 key 保持 4.x 的警告与降级);`subagents` 重复 id;`features.approval.rules` 非对象、值不在三种之内、键为空串;`verify.maxAttempts<=0`;`storage` 形状,以及所选后端在当前环境不可用(例如没有 IndexedDB 时选了 `indexed`:提示显式 `storage:false` 或 `memory`,不静默回退);`container` 类型(SSR 安全);`resolveStorage` 的 `TypeError` 包装为 `SdkConfigError`。
- **构造期警告**(不抛):`data.conflict.policy` 有值但没有 `watchFields`;`session.shareContext:true` 而没有稳定 `id`;`features.automation` 开而没有 `checkpoint`;审批配置不会拦任何工具(见 D4)。
- 内部私有字段 `SubagentConfig._codeAsset` 改为 Symbol 键:它现在被装配层特判(约 15 处),第三方做不出同类的内置能力包。5.0 只改键,能力包的注册化留给后续版本。
- 不做 26 组深度封闭表、开放容器白名单、任意层 `_` 前缀豁免。嵌套更深的未知键忽略。
- 运行时 setter 只在关键处复用:`setModel` 先校验后提交;`setSubagents / addSubagent` 查重复 id。

### D6 · `ChatSdk` 最小接口调整与导出处置

**ChatSdk 5.0 改动(仅此,其余根方法保留原位与并发 / 副作用护栏):**

1. `flush(opts?: { sync?: boolean; timeoutMs?: number; syncTimeoutMs?: number; trim?: boolean }): Promise<FlushResult>` 取代 `afterRound` 与 `flushStorage`:
   ```ts
   interface FlushResult {
     ok: boolean                        // local 为 ok,且未请求 sync 或 sync 为 ok
     local: 'ok' | 'timeout' | 'skipped' // skipped:storage 为 false(仍执行 trim)
     sync?: 'ok' | 'timeout' | 'skipped' // 仅 sync:true 时出现;skipped:请求了 sync 但后端没有可等的远端
     status?: StorageStatus              // flush 之后的 inspect().storage 快照;无 store 时省略
   }
   ```
   - 不 reject。`trim` 默认 true(先裁剪并落盘;`storage:false` 也裁剪),等价 4.x `afterRound()` 加 `flushStorage()`;不需要等落盘的场合写 `void sdk.flush()`。
   - 信号来源:内部 `SessionStore.flush` 改为返回 `{ timedOut }`,同步排空器返回 `{ timedOut, skipped }`(放宽,不破坏调用方)。
   - `sync:true` 保持 4.35 语义与预算。
   - 内部保留一个不对外的方法供 UI / send / batch 路径使用。
2. `hook` 改 `on`:`on(handler)` 全量;`on(type, handler)` 按 `SdkEvent['type']` 过滤(处理器入参按类型收窄),`'*'` 等同不传;未知类型在注册时抛 `TypeError`。返回取消函数,沿用 shareContext 的监听共享与 `onEvent` 构造回调。
3. 删除 `listSessions()`,保留 `sessions: Ref<SessionMeta[]>`,新增 `refreshSessions(): Promise<void>`:直查存储并更新 Ref;读取失败时 reject(内部自动刷新仍吞错)。Ref 内容按 `lastAccessed` 降序,文档注明需要副本时写 `[...sdk.sessions.value]`。
4. 删除 `inspectContext()`(用 `inspect().context`)、`getFocus()`(用 `getFocuses()`)、`AgentInfo.focus` 兼容字段(用 `focuses`)。
5. `inspect().model` 改为 `ModelInfo`。
6. `setLlm` 改 `setModel(input: ModelInput)`,先校验后提交;校验失败抛 `SdkConfigError` 并带提示(Anthropic 配置形态需要先构造实例,或用 `defineModel`)。

**导出处置**:规则与逐名清单见 `exports-disposition.md`。要点:被 doc / README / skills / examples 引用的导出一律保留;零引用的内部件移出根出口(例外清单在附件);`/query`、`/llm`、`/storage` 是根入口的别名,保留,不新建独立 entry;配置类型主包与 headless 两侧同加。`exports-consistency` 与 e2e `exports.mjs` 改为三条断言:根白名单存在、内部件不在根、三个子路径可用。

### D7 · 数据与上下文

- `DataConfig` 保持 4.x 的四键(`schema / bind / description? / resources?`),仍是 `setData()`、`createDataOps`、`buildDataPrompt`、`defineDataToolset` 的入参类型。`ChatSdkOptions.data` 的类型是 `DataOptions = DataConfig & { schemaHint?; maxSnapshots?; conflict?; onAudit? }`。
- 归一化把两者分开:`normalized.dataConfig` 四键喂给数据工具,`normalized.dataPolicy` 只在构造期用。`getData()` / `liveData()` / `inspect().data` 统一返回四键(4.x 的形状随 `dataOps` 开关而不同)。
- `context.tuning` 只保留经 SDK 真正生效的键。`windowRounds / summaryThresholdRounds` 在 `contextWindow: 0` 时生效(e2e 的轮数模式用例依赖),保留。
- 摘要温度 / 输出上限 / 决策输出上限改为内部常量;`context.summary.model` 的 `ModelConfig` 字段开始生效(4.x 被顶层键覆盖)。

### D8 · `automation` 与存档接线

- 顶层 `maxAutoRetries` 在 4.x 是死键:`send(message, options?: SendOptions)` 的参数名遮蔽了外层配置,顶层值从未被读取。5.0 的 `features.automation.maxAutoRetries` 作为 `send()` 与 `batch()` 的缺省重试次数,测试须断言实际重试次数,而不只是挂载成功。
- 自动重试需要存档。4.x 未配 `checkpoint` 时重试永不触发(使用指南 §11 的示例恰是这种写法)。5.0 在需要重试或批量任务存档而 `features.checkpoint` 未开时,内部懒建一个仅内存的存档管理器:不装自动存档中间件、不暴露回滚工具、不影响 `listCheckpoints()` 的既有约定。
- 不自动开启 `features.checkpoint`(那会多出两个工具和每轮存档)。

### D9 · 迁移、验证与发布

**阶段划分**(每阶段出口全量门禁绿):

| 阶段 | 内容 | 出口 |
|---|---|---|
| 0 准备 | 映射常量、对拍基线、功能矩阵、codemod 选型与夹具、模块级基线、分支方案 | 产物齐备,不改行为 |
| 1 归一化先行 | `normalizeOptions` 读 4.x 键,下游全改读归一结果,旧键照常接受 | 门禁全绿且对拍与基线一致;可合入 develop |
| 2 切 v5 配置 | 类型、校验、依赖规则、模型、审批、数据上下文、automation、导出、预设 | 每个任务与测试同 commit |
| 3 ChatSdk 接口 | `flush / on / refreshSessions / setModel / ModelInfo` 与删除项 | 同上 |
| 4 全量迁移与文档 | codemod + 人工清单、测试迁移、文档 | 对拍一致、模块级下限达标 |
| 5 门禁与发布 | 旧键覆盖矩阵、主 spec 同步、5.1 文档同步、发布方案 | 见 tasks 第 5 组 |

- **codemod**(`scripts/migrate-v5.mjs`):默认 dry-run 输出逐条差异与未识别清单,`--write` 才落盘。解析器显式声明为开发依赖,先解包 `.vue` 的 script 块。必然进人工清单的形态:e2e 里 `capabilities: MIN_CAPS` 这类常量取值(227 处)、包装函数(21 处)、`as any` 接收者、spread 预设;另有 41 个字面量要把多个旧键并进同一个新对象。出口判据:仓内零未识别、二次运行零变更。
- **功能不减的证明**:① 对拍基线(阶段 0 在 4.35 上采集代表性配置的工具集、中间件顺序、system prompt 字节、归一结果),迁移后逐项相等;② 模块级通过数下限(runner 输出每模块通过数存基线,`check-test-counts` 增加下限比较);③ 旧键覆盖矩阵 66 / 66;④ 断言总数不低于基线。只数断言总数证明不了功能不减。
- **修正性 breaking 清单**(迁移文档逐条列出):

| # | 变化 | 4.x | 5.0 |
|---|---|---|---|
| 1 | `contextOptions:false` | 关闭 summarization 中间件(4.36.0 起;此前构造期抛错,2027-01-02 修复) | 取值删除,改写 `features.summarization:false`(语义不变) |
| 2 | `verify:{}` | 关闭自检 | 开启 |
| 3 | `verify.maxAttempts:0` | 静默关闭 | 构造期报错 |
| 4 | `approval:{}` / 只有 `timeoutMs` 等 | 不装中间件 | 装中间件,全放行,并警告 |
| 5 | `approval:{remember:true}` | 全部工具确认 | 全放行;迁移时补 `rules:{'*':'ask'}` |
| 6 | `approval` 同时有 `tools` 与 `confirm` | `confirm` 覆盖 `tools` | 迁移时只留 `confirm` |
| 7 | `approval.timeoutMs:0` | SDK 层 30 秒,中间件层不超时 | 统一为不超时 |
| 8 | 依赖未传 | 能力被静默关掉 | 依赖自动补齐并留痕 |
| 9 | 只配 `screenshot` 没开 `domInspect` | 静默不装 | 自动带 `dom.inspect` |
| 10 | 主模型缺 `apiKey` | 首请求才报错 | 构造期报错 |
| 11 | 顶层 `maxAutoRetries` | 无效 | 生效 |
| 12 | automation 未配 checkpoint | 自动重试不触发 | 可触发(见 D8) |
| 13 | `{...presets.minimal, skills:[x]}` | 保持关闭 | 声明即开 |
| 14 | `summaryLlm` 配置里的温度 / 上限 | 被顶层键覆盖 | 生效;顶层三个调参键删除 |
| 15 | `contextOptions.toolResultMaxChars` 等 | 经 SDK 配置无效 | 删除 |
| 16 | `capabilities.contextInspector:false` | 可关 | 开关删除,恒装 |
| 17 | `getData()` 形状 | 随 `dataOps` 开关变化 | 统一四键 |
| 18 | `capabilities.X:false` 与 X 对象同传 | X 关 | 同左,对象键丢弃 |
| 19 | 预算三键未开 automation | 无效 | 进人工清单,不自动迁 |
| 20 | `ui:true` / `'default'` | 合法 | 改用 `{}` 或省略 |
| 21 | `inspect().model` | 字符串 | `ModelInfo` 对象 |
| 22 | 接口改名与删除、导出收缩 | — | 见 D6 与附件 |

- **发布与回滚**:5.0 在长生命周期分支推进,develop 始终可发 4.35.x 修复;发布前 `npm dist-tag add page-agent-sdk@4.35.0 v4`;回滚是把 `latest` 指回 4.35.0。
- **文档**:`doc/migration-v5.md`(高频项置顶 + 完整映射 + 上表全部条目)、README 中英、usage-guide 中英、architecture、system-prompt、context-management、persistence-schema、CLAUDE.md、CHANGELOG `[5.0.0]`、skills references、examples/README、`demo/plain.html`。顺带:补 9 个没有用户文档的活键(`subagent` 的 `systemPrompt / maxTokens / skills / model`、`llm.cacheControl`、`screenshot.focusSelector`、`dialog.drawerResizable / inputRows`、`hostWatch.pushState / title`、`proposals.readToolName`);给一张超时总表;修正 3 处与代码不符的默认值注释(`maxMemoryRounds` 30、`vfs.maxBytes` 以代码常量为准、`summaryMaxTokens` 2048)。另把两条零代码的契约写进集成 skill 与 architecture(来自 2026-12-31 可拓展性评估):①中间件与宿主同权,只装可信来源;能力包就是「返回部分配置的函数」,经 `advanced.middleware` / `tools` / `subagents` / `skills` 进入,不另造插件注册函数;②数据槽单 bind 的三条不变量(hash 恒实时全量计算、整 bind 快照、路径语义)与「宿主镜像 bind + `setData` / `data_change`」的集成模式(architecture §⑭)。
- 兼容纪律例外:不单独发 4.36 deprecation minor,由迁移文档 + codemod + 类型错误 + 对拍基线兜底;在 CHANGELOG 与迁移文档显式记录。

### D10 · 主 spec 与 5.1 同步

- 4 份主 spec 仍规定着被改名的入口,本 change 带增量:storage-backend-reliability(`flushStorage` → `flush`)、server-backup-sync、storage-local-first-sync、model-text-locale(`setLlm` → `setModel`)。归档时同步;其余 scenario 里的字样机械替换后人工复核。
- `v51-harness-extensions` 的残留同步:`capabilities`(8 处)改为 `features` 对应项、`subagent:false` 改 `subagents:false`、顶层 `middleware` 改 `advanced.middleware`、`ApprovalRule.action` 改 `features.approval.rules` 的 `'ask'`、`ApprovalOptions` 改 `ApprovalConfig`。验收口径改为对这些旧名零命中。

## Risks / Trade-offs

- 迁移面大(e2e 463 处、26 个示例文件、19 个文档文件)→ 阶段化 + codemod + 人工清单量化 + 对拍基线。
- 无 deprecation 窗口 → 显式例外 + hint 表(发布后用 4.x 配置实际构造验证)+ 三个子路径保留。
- 默认行为变化 12 条 → 清单置顶 + `console.warn` 留痕。
- 第一层封闭需要维护键集合 → 类型测试守护;开放数组项与透传字段。
- 顶层键从 15 调到 18 → 换取高频键不再埋到第 3 层。

## 附:落笔时做的取舍(2026-12-31 用户确认:按提议执行)

1. 顶层键定为 18 而不是原定的 15:`debug`、`onEvent`、`subagents` 按用法频率提到顶层。
2. `missionAnchor` / `workingMemory` 留在 `features`,没有迁到 `advanced`:让能力开关只在一个面板里。
3. `createApprovalMiddleware` 被直接调用时缺省不变(全部确认),原方案是反转为全放行。
4. automation 未配 checkpoint 时自动重试变为可触发(默认行为变化);保守做法是保持 4.x 不触发、只补文档与警告。
5. `summaryTemperature` / `summaryMaxTokens` / `decisionMaxTokens` 删除(零使用)。
6. harness 原始 API `createAgent` 的 `llm` 与平铺键不改名。
