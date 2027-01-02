# Proposal

## Why

4.x 的 `ChatSdkOptions` 实测 66 个顶层键、去重后约 192 个配置点、`ChatSdk` 约 74 个成员、`src/core/index.ts` 416 个导出符号;重复开关、平铺键、两套能力表示、旧别名已影响使用与维护。目标 **5.0.0** 大版本:功能不减前提下简化配置与公共面、清理遗留符号,无运行时兼容别名(迁移文档 + codemod)。

2026-12-28 二次三路评审后用户拍板拆版本:4.34.0(storage-backend-hardening)→ 4.35.0(server-backup-sync)→ **5.0.0(本 change)** → 5.1.0(`v51-harness-extensions`,纯加法,依赖 5.0)。

2026-12-29 三次三路只读评审把原方案从「35 顶层键 + 12 capabilities」缩减。**2026-12-31 两轮团队评审**(11 名评审与核实员,109 条发现;高 / 中优先级 59 条全部经对抗核实,0 条被推翻)结论:方向成立,但不能开工。按评审结论再次修订:

- 原方案是「归组」多、「裁剪」少:只删了约 5 个重复开关,约 180 个配置点原样搬家;本次把死键、被覆盖键、零使用的调参挡在 5.0 之外。
- 原方案的「依赖自动补齐」会推翻用户显式写的 `false`;改为统一规则:未传的依赖自动补齐,显式关闭的依赖保持关闭。
- 原方案把 `onEvent` / `debug` / `subagents` 这些高频键压到第 3、4 层,把同一主题拆进两个组;本次按用法频率调整(`context` 合并、三个键回顶层,共 18 个顶层键)。
- 原方案有 6 处按字面实施就会丢能力或改变行为却未登记(如 `subagent:{enabled:false}` 无落点、`tools` 与 `confirm` 并存的迁移方向、`/query` 子路径连带失效、`DataConfig.resources` 未提);本次逐条补上。
- 原任务顺序从第 1 个任务起仓库不可构建,要到倒数第二个任务才恢复;本次改为阶段化,先做零行为变化的归一化。
- 「断言数不低于基线」证明不了功能不减;本次改为对拍基线 + 模块级下限 + 功能矩阵。

原始 4.x 问题(已核实):

- 重复开关:`capabilities.summarization` 对 `contextOptions`;`humanConfirm` 对 `approval.humanConfirmTool`;`capabilities.subagent` 对 `subagent.enabled`;`capabilities.verify` 对 `verify.enabled`;`capabilities.automation` 对平铺预算键;`storage.enabled` 对 `storage:false`。
- 平铺:上下文 / 摘要 / 标题 9 个键、运行时限制 10 个键、数据安全 5 个键散落顶层。
- 接口重复:`sessions` Ref 对 `listSessions()`;`inspect()` 含 `context` 又有 `inspectContext()`;`afterRound()` 对 `flushStorage()`;`getFocus()` 对 `getFocuses()`。
- 死键与「配置了不生效」:顶层 `maxAutoRetries` 从未被读取;`contextOptions.toolResultMaxChars` 零读取点;预算三键须另开 automation;automation 的自动重试须另配 checkpoint;`conflictPolicy` 须配 `conflictWatchFields`。
- 遗留:`LLMConfig`、`SubagentLlmConfig`、`LoopProgress.budgetHinted`、`ContextManagerOptions.getRegisteredSlots`、`backends/storage.ts` 的弃用 `PersistedSkill` 副本。

## What Changes

1. **配置 v5:18 个顶层键(16 核心 + `features` + `advanced`)**
   ```ts
   interface ChatSdkOptions {
     container?: string | HTMLElement
     ui?: false | DialogConfig
     id?: string
     model: ModelInput
     storage?: false | StorageBackendType | StorageConfig
     session?: { id?: string; autoResume?: boolean; title?: string; autoTitle?: boolean; titleModel?: ModelInput; shareContext?: boolean }
     prompt?: { system?: string; appendWriteRules?: boolean; augment?: (ctx: SystemAugmentContext) => string | undefined }
     data?: DataOptions
     tools?: StructuredToolInterface[]
     skills?: false | SkillSpec[]
     subagents?: false | SubagentConfig[]
     memory?: false | MemorySource
     debug?: boolean
     onEvent?: SdkEventHandler
     i18n?: I18nOptions
     context?: ContextOptions
     features?: FeaturesConfig
     advanced?: AdvancedOptions
   }
   ```
   - `features` 是能力开关面板(缺省默认、`false` 关闭、对象 / `true` 开启);`skills` / `memory` / `subagents` 声明即开、`false` 关闭。删除顶层 `capabilities`。
   - **统一依赖规则**:依赖未传时自动补齐并留痕;依赖被显式关闭时能力保持关闭并警告。
   - `context` 合并为单组,只有调参;`advanced.context` 取消。`debug` / `onEvent` / `subagents` 回顶层。
   - 裁剪:顶层 `contextWindow` / `maxOutputTokens` 并入 `ModelConfig`;`summaryTemperature` / `summaryMaxTokens` / `decisionMaxTokens` 与 `contextOptions` 的 3 个无效键删除;`contextInspector` 开关删除(中间件恒装)。
2. **`model` 两形态 + `defineModel`**:`ModelConfig` 替代 `LLMConfig`,`SubagentLlmConfig` 并入;`defineModel(instance, caps?)` 把 caps 记在实例的全局 Symbol 属性上(跨构建产物可见);继续读实例自有属性;子 agent 的 caps 来源写明。
3. **`normalizeOptions` 单一归一产物**:分两步落地 —— 先读 4.x 键(零行为变化,可单独合入),再切 v5 形状;下游只读归一结果,静态 grep 门禁。`resolveCapabilities` 签名不变。
4. **`approval` 简化**:`rules` 单枚举、存在即安装、唯一判定序列、`deny` 的结果与留痕、`timeoutMs: 0` 统一为不超时;`humanConfirmation` 独立;配置类型与中间件类型分离;`createApprovalMiddleware` 直接调用时缺省不变。
5. **`ChatSdk` 最小接口调整**:`flush` 返回 `FlushResult`(信号来源明确);`hook` 改 `on` 并带类型过滤;`listSessions` 改 `refreshSessions`;删 `inspectContext` / `getFocus` / `AgentInfo.focus`;`inspect().model` 改 `ModelInfo`;`setLlm` 改 `setModel`。不做 16 命名空间重排。
6. **公共导出处置**:逐名清单与保留规则(附件 `exports-disposition.md`);`/query`、`/llm`、`/storage` 三个子路径保留;`CAPABILITIES` 一族与 `resolveCapabilities` 不变。
7. **轻量校验 `SdkConfigError`**:顶层键封闭 + 旧键提示;配置组第一层封闭;数组项与透传字段开放;缺前置条件的配置在构造期警告。
8. **`automation` 与存档接线**:`maxAutoRetries` 真正生效;自动重试与 `batch()` 的存档不再依赖 `features.checkpoint`。
9. **迁移与验证(功能不减)**:阶段化(归一化先行)、完整映射表(单一来源)、codemod(显式解析器 + 夹具 + 人工清单量化)、对拍基线、模块级通过数下限、功能矩阵、修正性 breaking 22 条、主 spec 同步。

## Capabilities

### New Capabilities

- `sdk-surface-v5`:18 顶层键配置 / 统一依赖规则 / `ModelInput` 两形态 + `defineModel` / `normalizeOptions` 单一归一 / `ChatSdk` 最小接口调整 / 导出处置 / 轻量校验 / `automation` 接线 / 迁移与验证。
- `approval-config-v5`:简化 `ApprovalConfig`(rules 单枚举、存在即安装、唯一判定序列、`humanConfirmation` 独立、中间件类型分离)。

### Modified Capabilities

- `storage-backend-reliability`:宿主控制面 `flushStorage` 改名 `flush` 并返回 `FlushResult`。
- `server-backup-sync`:`flushStorage({sync:true})` 改 `flush({sync:true})`,语义不变。
- `storage-local-first-sync`:`sdk.flushStorage()` 改 `sdk.flush()`,等待范围不变。
- `model-text-locale`:运行时重配置入口 `setLlm` 改 `setModel`。

## Impact

- **破坏性(5.0.0)**:配置键迁到 v5、`llm → model`、顶层 `capabilities` 删除、22 条修正性 breaking(design D9)、`afterRound` / `flushStorage` → `flush`、`hook → on`、`listSessions → refreshSessions`、删 `inspectContext` / `getFocus` / `AgentInfo.focus`、`inspect().model → ModelInfo`、根导出按逐名表收缩;无运行时兼容别名。
- **代码**:`sdk/{options,optionsResolver,createChatSdk,llmResolver,presets,contextPreset,toolRegistry,toolAssembly}.ts`、`capabilities.ts`、`harness/{createAgent,approval,humanConfirm,verify,subagent,htmlSubagent,ragSubagent,usageHints}.ts`、`toolsets.ts`、`backends/storage.ts`(删弃用类型;`flush` 返回结果)、`types/*.d.ts`、`index.ts` / `index.headless.ts`、测试 / 示例 / 文档 / skills / runtime。
- **不在范围**:harness 原始 API `createAgent` 的 `llm` 与平铺键、`createProxyLlm` 与 `/llm` 子路径名;`ChatSdk` 16 命名空间重排(登记 deferred,后续 major);5.1 的 `HarnessProfile` / permission ask / 子 agent v2。
- **风险**:迁移面大 → 阶段化 + 对拍基线;无 deprecation 窗口 → hint 表 + 三个子路径保留;默认行为变化 → 清单置顶与构造期警告。
