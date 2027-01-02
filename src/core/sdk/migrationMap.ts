/**
 * v4 → v5 配置迁移映射(单一来源)—— 5.0.0(v5-api-config-redesign,任务 0.1)
 *
 * 一份纯数据,四处消费:
 *  - `SdkConfigError` 的旧键提示表(阶段 2)
 *  - codemod `scripts/migrate-v5.mjs` 的规则来源(任务 0.4)
 *  - `doc/migration-v5.md` 的完整映射表(由 `scripts/gen-migration-doc.mjs` 生成,勿手改)
 *  - 覆盖测试 `src/core/__tests__/modules/sec-154.ts`(66 个旧顶层键一行不缺)
 *
 * 约束:纯数据与小工具函数,**零运行时依赖**(类型也不 import),这样 Node 侧脚本经 tsx 直接加载本模块时
 * 不会拖进 SDK 的其他代码。顶层 66 个旧键以 `ChatSdkOptions`(4.x)为准,逐键对照见 design D1。
 * `breaking` 是 design D9「修正性 breaking 清单」的编号:凡 4.x 合法写法在 5.0 行为变了的条目都要挂编号。
 */

/** 条目类型:决定迁移文档怎么写、codemod 怎么处理 */
export type MigrationKind =
  /** 键名与位置都不变 */
  | 'keep'
  /** 同层改名,值原样 */
  | 'rename'
  /** 搬到新路径,值原样 */
  | 'move'
  /** 多个旧键并成一个新对象 */
  | 'merge'
  /** 搬家且值或子键需要改写 */
  | 'rewrite'
  /** 一个旧键拆到多个目标 */
  | 'split'
  /** 5.0 删除 */
  | 'remove'

/** codemod 可处理程度:auto = 值是任何表达式都能原样搬;literal = 只在值是字面量时自动处理;manual = 一律进人工清单 */
export type CodemodMode = 'auto' | 'literal' | 'manual'

export interface MigrationEntry {
  /** 4.x 完整路径:顶层键,或「父.子」 */
  v4: string
  /** 5.0 目标路径;多个表示拆分;空数组表示删除 */
  v5: string[]
  kind: MigrationKind
  codemod: CodemodMode
  /** design D9 修正性 breaking 清单的编号(1–20) */
  breaking?: number
  note?: string
}

export const MIGRATION_MAP: readonly MigrationEntry[] = [
  // ===== 顶层 66 键(顺序同 4.x ChatSdkOptions)=====
  { v4: 'container', v5: ['container'], kind: 'keep', codemod: 'auto' },
  { v4: 'ui', v5: ['ui'], kind: 'rewrite', codemod: 'literal', breaking: 20, note: 'true 与 "default" 两个取值不再存在,改用 {} 或省略;false 仍表示 headless' },
  { v4: 'llm', v5: ['model'], kind: 'rename', codemod: 'auto', breaking: 10, note: '配置对象 14 个字段不变(LLMConfig 改名 ModelConfig);主模型配置对象缺 apiKey 时构造期报错,4.x 是首请求才报错' },
  { v4: 'id', v5: ['id'], kind: 'keep', codemod: 'auto' },
  { v4: 'storage', v5: ['storage'], kind: 'rewrite', codemod: 'literal', note: '删除 enabled:false;4.x 其余 8 个字段全部保留' },
  { v4: 'session', v5: ['session'], kind: 'keep', codemod: 'auto', note: '原三个字段不变;另并入 shareContext / autoTitle / titleLlm' },
  { v4: 'shareContext', v5: ['session.shareContext'], kind: 'move', codemod: 'auto', note: '没有稳定 id 时构造期警告(4.x 同样匹配不上,只是没有针对性提示)' },
  { v4: 'systemPrompt', v5: ['prompt.system'], kind: 'move', codemod: 'auto' },
  { v4: 'appendReliableWriteRules', v5: ['prompt.appendWriteRules'], kind: 'move', codemod: 'auto' },
  { v4: 'augmentSystem', v5: ['prompt.augment'], kind: 'move', codemod: 'auto' },
  { v4: 'tools', v5: ['tools'], kind: 'keep', codemod: 'auto' },
  { v4: 'actions', v5: ['features.actions'], kind: 'move', codemod: 'auto' },
  { v4: 'skills', v5: ['skills'], kind: 'keep', codemod: 'auto', breaking: 13, note: '声明即开启;4.x「声明了 skills 但用 capabilities.skills:false 关掉」的形态不再保留' },
  { v4: 'skillStorage', v5: ['advanced.skillStorage'], kind: 'move', codemod: 'auto' },
  { v4: 'memory', v5: ['memory'], kind: 'keep', codemod: 'auto', breaking: 13, note: '声明即开启;原 capabilities.memory:false 改写 memory:false' },
  { v4: 'data', v5: ['data'], kind: 'keep', codemod: 'auto', breaking: 17, note: '策略键(schemaHint / maxSnapshots / conflict / onAudit)并入;getData() 统一返回四键,4.x 的形状随 dataOps 开关变化' },
  { v4: 'schemaHint', v5: ['data.schemaHint'], kind: 'move', codemod: 'auto' },
  { v4: 'permissions', v5: ['advanced.permissions'], kind: 'move', codemod: 'auto' },
  { v4: 'middleware', v5: ['advanced.middleware'], kind: 'move', codemod: 'auto' },
  { v4: 'vfs', v5: ['features.vfs'], kind: 'move', codemod: 'auto', note: '与 capabilities.vfs 合并成一个键;poolBytes 类型补上内部早已支持的第四池 resources' },
  { v4: 'maxSnapshots', v5: ['data.maxSnapshots'], kind: 'move', codemod: 'auto' },
  { v4: 'conflictPolicy', v5: ['data.conflict.policy'], kind: 'move', codemod: 'auto', note: '没有声明 watchFields 时构造期警告(4.x 同样是空操作,只是没有提示)' },
  { v4: 'conflictWatchFields', v5: ['data.conflict.watchFields'], kind: 'move', codemod: 'auto' },
  { v4: 'onAudit', v5: ['data.onAudit'], kind: 'move', codemod: 'auto' },
  { v4: 'maxMemoryRounds', v5: ['context.tuning.maxMemoryRounds'], kind: 'move', codemod: 'auto' },
  { v4: 'debug', v5: ['debug'], kind: 'keep', codemod: 'auto' },
  { v4: 'onEvent', v5: ['onEvent'], kind: 'keep', codemod: 'auto' },
  { v4: 'maxToolRounds', v5: ['advanced.limits.maxToolRounds'], kind: 'move', codemod: 'auto' },
  { v4: 'maxPlanRevisions', v5: ['advanced.limits.maxPlanRevisions'], kind: 'move', codemod: 'auto' },
  { v4: 'maxRetries', v5: ['advanced.limits.maxRetries'], kind: 'move', codemod: 'auto' },
  { v4: 'streamStallMs', v5: ['advanced.limits.stream.stallMs'], kind: 'move', codemod: 'auto' },
  { v4: 'streamMaxDurationMs', v5: ['advanced.limits.stream.maxDurationMs'], kind: 'move', codemod: 'auto' },
  { v4: 'toolTimeoutMs', v5: ['advanced.limits.toolTimeoutMs'], kind: 'move', codemod: 'auto' },
  { v4: 'tokenBudget', v5: ['features.automation.tokenBudget'], kind: 'rewrite', codemod: 'literal', breaking: 19, note: '仅当同批 capabilities.automation 为字面量 true 时才迁入;否则 4.x 本就无效,进人工清单' },
  { v4: 'roundTokenBudget', v5: ['advanced.limits.roundTokenBudget'], kind: 'move', codemod: 'auto' },
  { v4: 'timeBudgetMs', v5: ['features.automation.timeBudgetMs'], kind: 'rewrite', codemod: 'literal', breaking: 19, note: '同 tokenBudget' },
  { v4: 'staleReadInvalidation', v5: ['features.staleReadInvalidation'], kind: 'move', codemod: 'auto' },
  { v4: 'maxAutoRetries', v5: ['features.automation.maxAutoRetries'], kind: 'rewrite', codemod: 'literal', breaking: 11, note: '4.x 顶层键是死键(被 send 的参数名遮蔽),5.0 起作为 send / batch 的缺省重试次数生效;仅当 capabilities.automation 为字面量 true 时才迁入(同 tokenBudget)' },
  { v4: 'maxParallelTools', v5: ['advanced.limits.maxParallelTools'], kind: 'move', codemod: 'auto' },
  { v4: 'contextWindow', v5: ['model.contextWindow'], kind: 'rewrite', codemod: 'literal', note: '顶层声明并入模型配置对象;llm 是实例时改用 defineModel(instance, { contextWindow }),进人工清单' },
  { v4: 'maxOutputTokens', v5: ['model.maxOutputTokens'], kind: 'rewrite', codemod: 'literal', note: '同 contextWindow' },
  { v4: 'images', v5: ['features.images'], kind: 'move', codemod: 'auto' },
  { v4: 'screenshot', v5: ['features.dom.screenshot'], kind: 'move', codemod: 'auto', breaking: 9, note: '自动带 dom.inspect;4.x 只配 screenshot 而没开 domInspect 时静默不装' },
  { v4: 'capabilities', v5: ['features', 'skills', 'memory', 'subagents'], kind: 'split', codemod: 'manual', note: '20 个子键逐个拆分,见下方 capabilities.* 条目' },
  { v4: 'subagent', v5: ['advanced.subagent'], kind: 'rewrite', codemod: 'literal', note: '对象字面量可自动迁;enabled 改名 spawn,llm 改名 model' },
  { v4: 'subagents', v5: ['subagents'], kind: 'keep', codemod: 'auto' },
  { v4: 'verify', v5: ['features.verify'], kind: 'rewrite', codemod: 'literal', breaking: 2, note: '删除 enabled;空对象 {} 在 4.x 是关闭、5.0 是开启' },
  { v4: 'humanConfirm', v5: ['features.humanConfirmation'], kind: 'rewrite', codemod: 'literal', note: '与 approval.humanConfirmTool 取 AND 合成一个布尔' },
  { v4: 'approval', v5: ['features.approval'], kind: 'rewrite', codemod: 'literal', breaking: 4, note: 'tools 改 rules(每个工具名对应 ask);空对象与只有 timeoutMs / preview 的配置在 4.x 不装中间件、5.0 装但全放行并警告' },
  { v4: 'checkpoint', v5: ['features.checkpoint'], kind: 'move', codemod: 'auto' },
  { v4: 'mcp', v5: ['features.mcp'], kind: 'move', codemod: 'auto' },
  { v4: 'contextOptions', v5: ['context.tuning'], kind: 'rewrite', codemod: 'literal', breaking: 1, note: 'false 的文档语义是「关闭 summarization 中间件」:4.36.0 之前构造期抛错(从未真正可用),4.36.0 起生效;5.0 删除该取值,改写 features.summarization:false(语义相同);只保留经 SDK 真正生效的 11 个键' },
  { v4: 'contextPreset', v5: ['context.preset'], kind: 'move', codemod: 'auto' },
  { v4: 'summaryLlm', v5: ['context.summary.model'], kind: 'move', codemod: 'auto', breaking: 14, note: '配置对象里的 temperature / maxTokens 在 4.x 被顶层键覆盖、5.0 起生效' },
  { v4: 'titleLlm', v5: ['session.titleModel'], kind: 'move', codemod: 'auto' },
  { v4: 'autoTitle', v5: ['session.autoTitle'], kind: 'move', codemod: 'auto' },
  { v4: 'summaryTemperature', v5: [], kind: 'remove', codemod: 'manual', breaking: 14, note: '改用 context.summary.model 的 temperature;缺省 0.3 为内部常量' },
  { v4: 'summaryMaxTokens', v5: [], kind: 'remove', codemod: 'manual', breaking: 14, note: '改用 context.summary.model 的 maxTokens;缺省 2048 为内部常量' },
  { v4: 'summaryTimeoutMs', v5: ['context.summary.timeoutMs'], kind: 'move', codemod: 'auto' },
  { v4: 'decisionTimeoutMs', v5: ['features.agentCompression.timeoutMs'], kind: 'rewrite', codemod: 'literal', note: '仅在 agentCompression 开启时才有意义;对象形态由 codemod 合并' },
  { v4: 'decisionMaxTokens', v5: [], kind: 'remove', codemod: 'manual', breaking: 14, note: '内部常量 2048' },
  { v4: 'streaming', v5: ['ui.streaming'], kind: 'move', codemod: 'auto' },
  { v4: 'dialog', v5: ['ui'], kind: 'merge', codemod: 'literal', note: '18 个字段原样并入 ui' },
  { v4: 'i18n', v5: ['i18n'], kind: 'keep', codemod: 'auto' },
  { v4: 'hostWatch', v5: ['features.hostWatch'], kind: 'move', codemod: 'auto' },
  { v4: 'proposals', v5: ['features.proposals'], kind: 'move', codemod: 'auto' },

  // ===== 嵌套键 =====
  // subagent(11 字段)→ advanced.subagent
  { v4: 'subagent.enabled', v5: ['advanced.subagent.spawn'], kind: 'rewrite', codemod: 'auto', note: '只关自由 spawn;全部关闭写 subagents:false(等价原 capabilities.subagent:false)' },
  { v4: 'subagent.allowedTools', v5: ['advanced.subagent.allowedTools'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.systemPrompt', v5: ['advanced.subagent.systemPrompt'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.temperature', v5: ['advanced.subagent.temperature'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.maxTokens', v5: ['advanced.subagent.maxTokens'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.skills', v5: ['advanced.subagent.skills'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.llm', v5: ['advanced.subagent.model'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.maxDepth', v5: ['advanced.subagent.maxDepth'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.maxParallel', v5: ['advanced.subagent.maxParallel'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.timeoutMs', v5: ['advanced.subagent.timeoutMs'], kind: 'move', codemod: 'auto' },
  { v4: 'subagent.thinkingMode', v5: ['advanced.subagent.thinkingMode'], kind: 'move', codemod: 'auto' },
  // verify(4 字段)→ features.verify
  { v4: 'verify.enabled', v5: [], kind: 'remove', codemod: 'literal', breaking: 18, note: 'false 迁为 features.verify:false 并丢弃同对象的其余键' },
  { v4: 'verify.check', v5: ['features.verify.check'], kind: 'move', codemod: 'auto' },
  { v4: 'verify.maxAttempts', v5: ['features.verify.maxAttempts'], kind: 'move', codemod: 'auto', breaking: 3, note: '0 在 4.x 是静默关闭自检、5.0 构造期报错' },
  { v4: 'verify.adversarial', v5: ['features.verify.adversarial'], kind: 'move', codemod: 'auto' },
  // approval(7 字段)→ features.approval
  { v4: 'approval.tools', v5: ['features.approval.rules'], kind: 'rewrite', codemod: 'literal', breaking: 6, note: '每个工具名对应 ask;与 confirm 并存时只保留 confirm(4.x 里 confirm 完全覆盖 tools)' },
  { v4: 'approval.confirm', v5: ['features.approval.confirm'], kind: 'move', codemod: 'auto' },
  { v4: 'approval.remember', v5: ['features.approval.remember'], kind: 'move', codemod: 'auto', breaking: 5, note: '只写 remember:true 而没有 tools / confirm 时,4.x 全部工具确认、5.0 全放行;迁移时补 rules: { "*": "ask" }' },
  { v4: 'approval.timeoutMs', v5: ['features.approval.timeoutMs'], kind: 'move', codemod: 'auto', breaking: 7, note: '0 在 4.x 的 SDK 层落 30 秒、中间件层表示不超时,5.0 统一为不超时' },
  { v4: 'approval.humanConfirmTool', v5: ['features.humanConfirmation'], kind: 'rewrite', codemod: 'literal', note: '与顶层 humanConfirm 取 AND 合成一个布尔' },
  { v4: 'approval.preview', v5: ['features.approval.preview'], kind: 'move', codemod: 'auto' },
  { v4: 'approval.previewWrite', v5: ['features.approval.previewWrite'], kind: 'move', codemod: 'auto' },
  // capabilities(20 子键)拆分
  { v4: 'capabilities.dataOps', v5: ['features.dataOps'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.fetch', v5: ['features.fetch'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.planning', v5: ['features.planning'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.missionAnchor', v5: ['features.missionAnchor'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.workingMemory', v5: ['features.workingMemory'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.focus', v5: ['features.focus'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.inspectEnv', v5: ['features.inspectEnv'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.vfs', v5: ['features.vfs'], kind: 'merge', codemod: 'literal', note: 'false 迁为 features.vfs:false;true 与顶层 vfs 对象合并成一个键' },
  { v4: 'capabilities.skills', v5: ['skills'], kind: 'merge', codemod: 'literal', breaking: 13, note: 'false 迁为 skills:false' },
  { v4: 'capabilities.summarization', v5: ['features.summarization'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.memory', v5: ['memory'], kind: 'merge', codemod: 'literal', breaking: 13, note: 'false 迁为 memory:false' },
  { v4: 'capabilities.subagent', v5: ['subagents'], kind: 'merge', codemod: 'literal', note: 'false 迁为 subagents:false;只关自由 spawn 用 advanced.subagent.spawn:false' },
  { v4: 'capabilities.verify', v5: ['features.verify'], kind: 'merge', codemod: 'literal', breaking: 18, note: 'false 恒赢:迁为 features.verify:false 并丢弃 verify 对象' },
  { v4: 'capabilities.domInspect', v5: ['features.dom.inspect'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.pageContext', v5: ['features.pageContext'], kind: 'move', codemod: 'literal' },
  { v4: 'capabilities.domEdit', v5: ['features.dom.edit'], kind: 'move', codemod: 'literal', breaking: 8, note: '依赖未传时自动补齐 dom.inspect;依赖显式关闭时保持关闭并警告' },
  { v4: 'capabilities.draftWrite', v5: ['features.draftWrite'], kind: 'move', codemod: 'literal', breaking: 8, note: '依赖未传时自动补齐 dataOps 与 vfs;依赖显式关闭时保持关闭并警告' },
  { v4: 'capabilities.automation', v5: ['features.automation'], kind: 'move', codemod: 'literal', breaking: 12, note: '未配 checkpoint 时自动重试从「不触发」变为「可触发」' },
  { v4: 'capabilities.contextInspector', v5: [], kind: 'remove', codemod: 'manual', breaking: 16, note: '开关删除,中间件恒装;false 的写法需人工删除' },
  { v4: 'capabilities.agentCompression', v5: ['features.agentCompression'], kind: 'move', codemod: 'literal' },
  // vfs → features.vfs
  { v4: 'vfs.initialFiles', v5: ['features.vfs.initialFiles'], kind: 'move', codemod: 'auto' },
  { v4: 'vfs.maxBytes', v5: ['features.vfs.maxBytes'], kind: 'move', codemod: 'auto' },
  { v4: 'vfs.poolBytes', v5: ['features.vfs.poolBytes'], kind: 'move', codemod: 'auto' },
  { v4: 'vfs.poolBytes.largeResults', v5: ['features.vfs.poolBytes.largeResults'], kind: 'move', codemod: 'auto' },
  { v4: 'vfs.poolBytes.drafts', v5: ['features.vfs.poolBytes.drafts'], kind: 'move', codemod: 'auto' },
  { v4: 'vfs.poolBytes.userFiles', v5: ['features.vfs.poolBytes.userFiles'], kind: 'move', codemod: 'auto' },
  { v4: 'vfs.poolBytes.resources', v5: ['features.vfs.poolBytes.resources'], kind: 'move', codemod: 'auto', note: '4.x 公开类型漏了这一池(运行时早已支持),5.0 补进类型' },
  // screenshot → features.dom.screenshot
  { v4: 'screenshot.renderer', v5: ['features.dom.screenshot.renderer'], kind: 'move', codemod: 'auto' },
  { v4: 'screenshot.focusSelector', v5: ['features.dom.screenshot.focusSelector'], kind: 'move', codemod: 'auto' },
  // session 三字段不变
  { v4: 'session.id', v5: ['session.id'], kind: 'keep', codemod: 'auto' },
  { v4: 'session.autoResume', v5: ['session.autoResume'], kind: 'keep', codemod: 'auto' },
  { v4: 'session.title', v5: ['session.title'], kind: 'keep', codemod: 'auto' },
  // contextOptions(15 字段)→ context.tuning:11 个活键保留,4 个删除
  { v4: 'contextOptions.enableRecall', v5: ['context.tuning.enableRecall'], kind: 'move', codemod: 'auto' },
  { v4: 'contextOptions.recallTopK', v5: ['context.tuning.recallTopK'], kind: 'move', codemod: 'auto' },
  { v4: 'contextOptions.enableLLMSummary', v5: ['context.tuning.enableLLMSummary'], kind: 'move', codemod: 'auto' },
  { v4: 'contextOptions.summaryThresholdRatio', v5: ['context.tuning.summaryThresholdRatio'], kind: 'move', codemod: 'auto' },
  { v4: 'contextOptions.windowRatio', v5: ['context.tuning.windowRatio'], kind: 'move', codemod: 'auto' },
  { v4: 'contextOptions.promptSoftCapTokens', v5: ['context.tuning.promptSoftCapTokens'], kind: 'move', codemod: 'auto' },
  { v4: 'contextOptions.preserveLastToolResults', v5: ['context.tuning.preserveLastToolResults'], kind: 'move', codemod: 'auto' },
  { v4: 'contextOptions.contextWindow', v5: ['context.tuning.contextWindow'], kind: 'move', codemod: 'auto', note: '只有 0 有独立含义(切到按轮数压缩);非零请用模型配置的 contextWindow' },
  { v4: 'contextOptions.windowRounds', v5: ['context.tuning.windowRounds'], kind: 'move', codemod: 'auto', note: '与 contextWindow:0 配合生效' },
  { v4: 'contextOptions.summaryThresholdRounds', v5: ['context.tuning.summaryThresholdRounds'], kind: 'move', codemod: 'auto', note: '与 contextWindow:0 配合生效' },
  { v4: 'contextOptions.toolResultMaxChars', v5: [], kind: 'remove', codemod: 'literal', breaking: 15, note: '4.x 就没有任何读取点' },
  { v4: 'contextOptions.llmInvoke', v5: [], kind: 'remove', codemod: 'literal', breaking: 15, note: '4.x 经 SDK 配置会被装配层覆盖,不生效' },
  { v4: 'contextOptions.getRegisteredData', v5: [], kind: 'remove', codemod: 'literal', breaking: 15, note: '同上' },
  { v4: 'contextOptions.getRegisteredSlots', v5: [], kind: 'remove', codemod: 'literal', breaking: 15, note: '同上;装配层早已不读' },
  // storage
  { v4: 'storage.enabled', v5: [], kind: 'remove', codemod: 'literal', note: 'false 迁为 storage:false;true 直接去掉这个键' },
]

/** 公共接口与类型的改名 / 删除(迁移文档与旧名残留扫描用;不在配置键提示表里) */
export interface ApiMigration {
  v4: string
  /** 5.0 的替代写法;删除且无替代时写说明 */
  v5: string
  kind: 'rename' | 'remove' | 'change' | 'add'
  breaking?: number
  note?: string
}

export const MIGRATION_API: readonly ApiMigration[] = [
  { v4: 'afterRound() + flushStorage()', v5: 'flush(opts?): Promise<FlushResult>', kind: 'rename', breaking: 22, note: 'flush 不 reject;不需要等落盘时写 void sdk.flush()' },
  { v4: 'hook(handler)', v5: 'on(handler) / on(type, handler)', kind: 'rename', breaking: 22 },
  { v4: 'listSessions()', v5: 'refreshSessions() + sessions', kind: 'rename', breaking: 22 },
  { v4: 'inspectContext()', v5: 'inspect().context', kind: 'rename', breaking: 22 },
  { v4: 'getFocus()', v5: 'getFocuses()', kind: 'rename', breaking: 22 },
  { v4: 'setLlm(input)', v5: 'setModel(input)', kind: 'rename', breaking: 22 },
  { v4: 'AgentInfo.focus', v5: 'AgentInfo.focuses', kind: 'rename', breaking: 22 },
  { v4: 'inspect().model(string)', v5: 'inspect().model: ModelInfo', kind: 'change', breaking: 21 },
  { v4: 'LLMConfig / SubagentLlmConfig', v5: 'ModelConfig', kind: 'rename', breaking: 22 },
  { v4: 'ApprovalOptions', v5: 'ApprovalConfig(配置)/ ApprovalMiddlewareOptions(中间件)', kind: 'rename', breaking: 22 },
  { v4: 'DataConfig(含策略键的 4.x 形状)', v5: 'DataOptions(配置入参)/ DataConfig(四键读视图)', kind: 'change', breaking: 17 },
  { v4: 'presets.X(对象,浅展开)', v5: 'presets.X(overrides)(函数,分组对象深合并)', kind: 'change', breaking: 22, note: '浅展开会让用户的 features 整块替换预设的 features' },
  { v4: '根导出全集', v5: '按 exports-disposition.md 收缩', kind: 'change', breaking: 22 },
  { v4: 'deriveCapabilities / DerivedCapabilities', v5: '(不新增)', kind: 'add', note: '旧方案里的名字,4.x 从未存在;5.0 也不导出' },
  { v4: 'defineModel / SdkConfigError', v5: '(新增导出)', kind: 'add' },
]

/** 修正性 breaking 清单的一条:4.x 的合法写法在 5.0 行为变了 */
export interface BreakingItem {
  id: number
  title: string
  /** 4.x 的行为 */
  before: string
  /** 5.0 的行为与迁移做法 */
  after: string
}

/** 修正性 breaking 清单(共 22 条;配置类 1–20,接口类 21–22)—— 迁移文档由它生成 */
export const BREAKING_LIST: readonly BreakingItem[] = [
  { id: 1, title: 'contextOptions:false', before: '关闭 summarization 中间件(4.36.0 起;此前构造期抛错)', after: '该取值删除;改写 features.summarization:false,语义不变' },
  { id: 2, title: 'verify:{}', before: '关闭自检', after: '开启(默认 createWriteBackCheck,maxAttempts:2)' },
  { id: 3, title: 'verify.maxAttempts:0', before: '静默关闭自检', after: '构造期报错' },
  { id: 4, title: 'approval:{} 或只有 timeoutMs / preview', before: '不安装审批中间件', after: '安装但全放行,并在构造期警告' },
  { id: 5, title: 'approval:{ remember: true }(没有 tools / confirm)', before: '全部工具都要确认', after: '全放行;迁移时补 rules: { "*": "ask" }' },
  { id: 6, title: 'approval 同时有 tools 与 confirm', before: 'confirm 完全覆盖 tools', after: '迁移时只保留 confirm;写成 rules 加 confirm 时,未命中规则的工具不再走 confirm' },
  { id: 7, title: 'approval.timeoutMs:0', before: 'SDK 层按 30 秒,中间件层表示不超时', after: '统一为不超时' },
  { id: 8, title: '依赖没有传', before: '能力被静默关掉(例如开了 domEdit 没开 domInspect,结果两个都没开)', after: '依赖自动补齐并留痕;依赖被显式关闭时能力保持关闭并警告' },
  { id: 9, title: '只配 screenshot、没开 domInspect', before: '静默不装截图工具', after: '自动带 dom.inspect' },
  { id: 10, title: '主模型缺 apiKey', before: '构造成功,首次请求才报错', after: '构造期报错(无 key 的网关传任意占位符);摘要、标题等辅助模型缺 key 保持警告与降级' },
  { id: 11, title: '顶层 maxAutoRetries', before: '是死键(被 send 的参数名遮蔽,从未被读取)', after: '生效,作为 send / batch 的缺省重试次数' },
  { id: 12, title: 'automation 开了但没配 checkpoint', before: '自动重试永不触发', after: '可触发(内部懒建一个只供重试的存档)' },
  { id: 13, title: '{ ...presets.minimal, skills: [x] }', before: '保持关闭(预设里的 capabilities.skills:false 仍在)', after: '声明即开启;预设改为函数,并对分组对象深合并' },
  { id: 14, title: 'summaryLlm 配置里的 temperature / maxTokens', before: '被顶层键覆盖,不生效', after: '生效;顶层 summaryTemperature / summaryMaxTokens / decisionMaxTokens 删除,缺省值不变(0.3 / 2048 / 2048)' },
  { id: 15, title: 'contextOptions 的 toolResultMaxChars / llmInvoke / getRegisteredData / getRegisteredSlots', before: '经 SDK 配置本就无效', after: '删除' },
  { id: 16, title: 'capabilities.contextInspector:false', before: '可以关闭', after: '开关删除、中间件恒装;inspect().context 恒可用' },
  { id: 17, title: 'getData() 的形状', before: '随 dataOps 开关变化(开:三键;关:含 resources 与透传键)', after: '统一为 schema / bind / description / resources 四键' },
  { id: 18, title: 'capabilities.X:false 与 X 的配置对象同传', before: 'X 的显式 false 生效', after: '结果相同;对象键丢弃并进人工复核清单' },
  { id: 19, title: '预算三键开了却没开 automation', before: '无效', after: 'codemod 不自动迁入 features.automation(否则会把 automation 打开),进人工复核清单' },
  { id: 20, title: 'ui:true 与 ui:"default"', before: '合法', after: '改用 {} 或省略' },
  { id: 21, title: 'inspect().model', before: '字符串', after: 'ModelInfo 对象' },
  { id: 22, title: '接口改名与删除、导出收缩', before: 'afterRound / flushStorage、hook、listSessions、inspectContext、getFocus、AgentInfo.focus、setLlm', after: 'flush、on、refreshSessions、inspect().context、getFocuses、AgentInfo.focuses、setModel;类型改名见接口表;根导出按逐名处置表收缩' },
]

/** 修正性 breaking 清单的编号上限(design D9 共 22 条;21、22 是接口级,挂在 MIGRATION_API 上) */
export const BREAKING_MAX = 22

/** 全部顶层旧键(顺序同 4.x 类型,共 66 个) */
export const V4_TOP_LEVEL_KEYS: readonly string[] = MIGRATION_MAP.filter((e) => !e.v4.includes('.')).map((e) => e.v4)

/** 按旧路径查条目 */
export function findMigration(v4Path: string): MigrationEntry | undefined {
  return MIGRATION_MAP.find((e) => e.v4 === v4Path)
}

/** 把点分路径拆成段 */
export function splitPath(p: string): string[] {
  return p.split('.')
}
