# 从 4.x 迁移到 5.0

> 5.0.0 是大版本,没有运行时兼容别名:旧键不再被识别,构造时会报错并指出新位置。本文是唯一的迁移参考。
> 标注「自动生成」的三节由 `scripts/gen-migration-doc.mjs` 从 `src/core/sdk/migrationMap.ts` 生成,不要手改;其余章节在发布前补齐。

**状态:实施中。** 现在只有第 2 到第 4 节(完整映射)和第 6 节(发布与回滚)是定稿;第 1、5、8 节还是提纲。

## 1. 先看这里:最常见的变化

(待补:按出现频率排的前 10 项,每项给改前改后的最小示例。)

## 2. 修正性 breaking 清单(自动生成)

这些是 4.x 的合法写法在 5.0 行为变了的地方。单纯改名的键不在这张表里,见第 3 节。

<!-- gen:breaking:start -->
| # | 写法 | 4.x | 5.0 |
|---|---|---|---|
| 1 | contextOptions:false | 关闭 summarization 中间件(4.36.0 起;此前构造期抛错) | 该取值删除;改写 features.summarization:false,语义不变 |
| 2 | verify:{} | 关闭自检 | 开启(默认 createWriteBackCheck,maxAttempts:2) |
| 3 | verify.maxAttempts:0 | 静默关闭自检 | 构造期报错 |
| 4 | approval:{} 或只有 timeoutMs / preview | 不安装审批中间件 | 安装但全放行,并在构造期警告 |
| 5 | approval:{ remember: true }(没有 tools / confirm) | 全部工具都要确认 | 全放行;迁移时补 rules: { "*": "ask" } |
| 6 | approval 同时有 tools 与 confirm | confirm 完全覆盖 tools | 迁移时只保留 confirm;写成 rules 加 confirm 时,未命中规则的工具不再走 confirm |
| 7 | approval.timeoutMs:0 | SDK 层按 30 秒,中间件层表示不超时 | 统一为不超时 |
| 8 | 依赖没有传 | 能力被静默关掉(例如开了 domEdit 没开 domInspect,结果两个都没开) | 依赖自动补齐并留痕;依赖被显式关闭时能力保持关闭并警告 |
| 9 | 只配 screenshot、没开 domInspect | 静默不装截图工具 | 自动带 dom.inspect |
| 10 | 主模型缺 apiKey | 构造成功,首次请求才报错 | 构造期报错(无 key 的网关传任意占位符);摘要、标题等辅助模型缺 key 保持警告与降级 |
| 11 | 顶层 maxAutoRetries | 是死键(被 send 的参数名遮蔽,从未被读取) | 生效,作为 send / batch 的缺省重试次数 |
| 12 | automation 开了但没配 checkpoint | 自动重试永不触发 | 可触发(内部懒建一个只供重试的存档) |
| 13 | { ...presets.minimal, skills: [x] } | 保持关闭(预设里的 capabilities.skills:false 仍在) | 声明即开启;预设改为函数,并对分组对象深合并 |
| 14 | summaryLlm 配置里的 temperature / maxTokens | 被顶层键覆盖,不生效 | 生效;顶层 summaryTemperature / summaryMaxTokens / decisionMaxTokens 删除,缺省值不变(0.3 / 2048 / 2048) |
| 15 | contextOptions 的 toolResultMaxChars / llmInvoke / getRegisteredData / getRegisteredSlots | 经 SDK 配置本就无效 | 删除 |
| 16 | capabilities.contextInspector:false | 可以关闭 | 开关删除、中间件恒装;inspect().context 恒可用 |
| 17 | getData() 的形状 | 随 dataOps 开关变化(开:三键;关:含 resources 与透传键) | 统一为 schema / bind / description / resources 四键 |
| 18 | capabilities.X:false 与 X 的配置对象同传 | X 的显式 false 生效 | 结果相同;对象键丢弃并进人工复核清单 |
| 19 | 预算三键开了却没开 automation | 无效 | codemod 不自动迁入 features.automation(否则会把 automation 打开),进人工复核清单 |
| 20 | ui:true 与 ui:"default" | 合法 | 改用 {} 或省略 |
| 21 | inspect().model | 字符串 | ModelInfo 对象 |
| 22 | 接口改名与删除、导出收缩 | afterRound / flushStorage、hook、listSessions、inspectContext、getFocus、AgentInfo.focus、setLlm | flush、on、refreshSessions、inspect().context、getFocuses、AgentInfo.focuses、setModel;类型改名见接口表;根导出按逐名处置表收缩 |
<!-- gen:breaking:end -->

## 3. 配置键完整映射(自动生成)

<!-- gen:config-map:start -->
共 66 个顶层键、69 个嵌套键。「搬家」表示值原样挪到新位置;「搬家并改写」表示值或子键还要跟着变,见说明。

### 3.1 顶层 66 个键

| 4.x 键 | 5.0 位置 | 类型 | 行为变化(见第 2 节) | 说明 |
|---|---|---|---|---|
| `container` | `container` | 不变 | — |  |
| `ui` | `ui` | 搬家并改写 | 第 20 条 | true 与 "default" 两个取值不再存在,改用 {} 或省略;false 仍表示 headless |
| `llm` | `model` | 改名 | 第 10 条 | 配置对象 14 个字段不变(LLMConfig 改名 ModelConfig);主模型配置对象缺 apiKey 时构造期报错,4.x 是首请求才报错 |
| `id` | `id` | 不变 | — |  |
| `storage` | `storage` | 搬家并改写 | — | 删除 enabled:false;4.x 其余 8 个字段全部保留 |
| `session` | `session` | 不变 | — | 原三个字段不变;另并入 shareContext / autoTitle / titleLlm |
| `shareContext` | `session.shareContext` | 搬家 | — | 没有稳定 id 时构造期警告(4.x 同样匹配不上,只是没有针对性提示) |
| `systemPrompt` | `prompt.system` | 搬家 | — |  |
| `appendReliableWriteRules` | `prompt.appendWriteRules` | 搬家 | — |  |
| `augmentSystem` | `prompt.augment` | 搬家 | — |  |
| `tools` | `tools` | 不变 | — |  |
| `actions` | `features.actions` | 搬家 | — |  |
| `skills` | `skills` | 不变 | 第 13 条 | 声明即开启;4.x「声明了 skills 但用 capabilities.skills:false 关掉」的形态不再保留 |
| `skillStorage` | `advanced.skillStorage` | 搬家 | — |  |
| `memory` | `memory` | 不变 | 第 13 条 | 声明即开启;原 capabilities.memory:false 改写 memory:false |
| `data` | `data` | 不变 | 第 17 条 | 策略键(schemaHint / maxSnapshots / conflict / onAudit)并入;getData() 统一返回四键,4.x 的形状随 dataOps 开关变化 |
| `schemaHint` | `data.schemaHint` | 搬家 | — |  |
| `permissions` | `advanced.permissions` | 搬家 | — |  |
| `middleware` | `advanced.middleware` | 搬家 | — |  |
| `vfs` | `features.vfs` | 搬家 | — | 与 capabilities.vfs 合并成一个键;poolBytes 类型补上内部早已支持的第四池 resources |
| `maxSnapshots` | `data.maxSnapshots` | 搬家 | — |  |
| `conflictPolicy` | `data.conflict.policy` | 搬家 | — | 没有声明 watchFields 时构造期警告(4.x 同样是空操作,只是没有提示) |
| `conflictWatchFields` | `data.conflict.watchFields` | 搬家 | — |  |
| `onAudit` | `data.onAudit` | 搬家 | — |  |
| `maxMemoryRounds` | `context.tuning.maxMemoryRounds` | 搬家 | — |  |
| `debug` | `debug` | 不变 | — |  |
| `onEvent` | `onEvent` | 不变 | — |  |
| `maxToolRounds` | `advanced.limits.maxToolRounds` | 搬家 | — |  |
| `maxPlanRevisions` | `advanced.limits.maxPlanRevisions` | 搬家 | — |  |
| `maxRetries` | `advanced.limits.maxRetries` | 搬家 | — |  |
| `streamStallMs` | `advanced.limits.stream.stallMs` | 搬家 | — |  |
| `streamMaxDurationMs` | `advanced.limits.stream.maxDurationMs` | 搬家 | — |  |
| `toolTimeoutMs` | `advanced.limits.toolTimeoutMs` | 搬家 | — |  |
| `tokenBudget` | `features.automation.tokenBudget` | 搬家并改写 | 第 19 条 | 仅当同批 capabilities.automation 为字面量 true 时才迁入;否则 4.x 本就无效,进人工清单 |
| `roundTokenBudget` | `advanced.limits.roundTokenBudget` | 搬家 | — |  |
| `timeBudgetMs` | `features.automation.timeBudgetMs` | 搬家并改写 | 第 19 条 | 同 tokenBudget |
| `staleReadInvalidation` | `features.staleReadInvalidation` | 搬家 | — |  |
| `maxAutoRetries` | `features.automation.maxAutoRetries` | 搬家并改写 | 第 11 条 | 4.x 顶层键是死键(被 send 的参数名遮蔽),5.0 起作为 send / batch 的缺省重试次数生效;仅当 capabilities.automation 为字面量 true 时才迁入(同 tokenBudget) |
| `maxParallelTools` | `advanced.limits.maxParallelTools` | 搬家 | — |  |
| `contextWindow` | `model.contextWindow` | 搬家并改写 | — | 顶层声明并入模型配置对象;llm 是实例时改用 defineModel(instance, { contextWindow }),进人工清单 |
| `maxOutputTokens` | `model.maxOutputTokens` | 搬家并改写 | — | 同 contextWindow |
| `images` | `features.images` | 搬家 | — |  |
| `screenshot` | `features.dom.screenshot` | 搬家 | 第 9 条 | 自动带 dom.inspect;4.x 只配 screenshot 而没开 domInspect 时静默不装 |
| `capabilities` | `features`、`skills`、`memory`、`subagents` | 拆分 | — | 20 个子键逐个拆分,见下方 capabilities.* 条目 |
| `subagent` | `advanced.subagent` | 搬家并改写 | — | 对象字面量可自动迁;enabled 改名 spawn,llm 改名 model |
| `subagents` | `subagents` | 不变 | — |  |
| `verify` | `features.verify` | 搬家并改写 | 第 2 条 | 删除 enabled;空对象 {} 在 4.x 是关闭、5.0 是开启 |
| `humanConfirm` | `features.humanConfirmation` | 搬家并改写 | — | 与 approval.humanConfirmTool 取 AND 合成一个布尔 |
| `approval` | `features.approval` | 搬家并改写 | 第 4 条 | tools 改 rules(每个工具名对应 ask);空对象与只有 timeoutMs / preview 的配置在 4.x 不装中间件、5.0 装但全放行并警告 |
| `checkpoint` | `features.checkpoint` | 搬家 | — |  |
| `mcp` | `features.mcp` | 搬家 | — |  |
| `contextOptions` | `context.tuning` | 搬家并改写 | 第 1 条 | false 的文档语义是「关闭 summarization 中间件」:4.36.0 之前构造期抛错(从未真正可用),4.36.0 起生效;5.0 删除该取值,改写 features.summarization:false(语义相同);只保留经 SDK 真正生效的 11 个键 |
| `contextPreset` | `context.preset` | 搬家 | — |  |
| `summaryLlm` | `context.summary.model` | 搬家 | 第 14 条 | 配置对象里的 temperature / maxTokens 在 4.x 被顶层键覆盖、5.0 起生效 |
| `titleLlm` | `session.titleModel` | 搬家 | — |  |
| `autoTitle` | `session.autoTitle` | 搬家 | — |  |
| `summaryTemperature` | 删除 | 删除 | 第 14 条 | 改用 context.summary.model 的 temperature;缺省 0.3 为内部常量 |
| `summaryMaxTokens` | 删除 | 删除 | 第 14 条 | 改用 context.summary.model 的 maxTokens;缺省 2048 为内部常量 |
| `summaryTimeoutMs` | `context.summary.timeoutMs` | 搬家 | — |  |
| `decisionTimeoutMs` | `features.agentCompression.timeoutMs` | 搬家并改写 | — | 仅在 agentCompression 开启时才有意义;对象形态由 codemod 合并 |
| `decisionMaxTokens` | 删除 | 删除 | 第 14 条 | 内部常量 2048 |
| `streaming` | `ui.streaming` | 搬家 | — |  |
| `dialog` | `ui` | 合并 | — | 18 个字段原样并入 ui |
| `i18n` | `i18n` | 不变 | — |  |
| `hostWatch` | `features.hostWatch` | 搬家 | — |  |
| `proposals` | `features.proposals` | 搬家 | — |  |

### 3.2 嵌套键(69 个)

| 4.x 键 | 5.0 位置 | 类型 | 行为变化(见第 2 节) | 说明 |
|---|---|---|---|---|
| `subagent.enabled` | `advanced.subagent.spawn` | 搬家并改写 | — | 只关自由 spawn;全部关闭写 subagents:false(等价原 capabilities.subagent:false) |
| `subagent.allowedTools` | `advanced.subagent.allowedTools` | 搬家 | — |  |
| `subagent.systemPrompt` | `advanced.subagent.systemPrompt` | 搬家 | — |  |
| `subagent.temperature` | `advanced.subagent.temperature` | 搬家 | — |  |
| `subagent.maxTokens` | `advanced.subagent.maxTokens` | 搬家 | — |  |
| `subagent.skills` | `advanced.subagent.skills` | 搬家 | — |  |
| `subagent.llm` | `advanced.subagent.model` | 搬家 | — |  |
| `subagent.maxDepth` | `advanced.subagent.maxDepth` | 搬家 | — |  |
| `subagent.maxParallel` | `advanced.subagent.maxParallel` | 搬家 | — |  |
| `subagent.timeoutMs` | `advanced.subagent.timeoutMs` | 搬家 | — |  |
| `subagent.thinkingMode` | `advanced.subagent.thinkingMode` | 搬家 | — |  |
| `verify.enabled` | 删除 | 删除 | 第 18 条 | false 迁为 features.verify:false 并丢弃同对象的其余键 |
| `verify.check` | `features.verify.check` | 搬家 | — |  |
| `verify.maxAttempts` | `features.verify.maxAttempts` | 搬家 | 第 3 条 | 0 在 4.x 是静默关闭自检、5.0 构造期报错 |
| `verify.adversarial` | `features.verify.adversarial` | 搬家 | — |  |
| `approval.tools` | `features.approval.rules` | 搬家并改写 | 第 6 条 | 每个工具名对应 ask;与 confirm 并存时只保留 confirm(4.x 里 confirm 完全覆盖 tools) |
| `approval.confirm` | `features.approval.confirm` | 搬家 | — |  |
| `approval.remember` | `features.approval.remember` | 搬家 | 第 5 条 | 只写 remember:true 而没有 tools / confirm 时,4.x 全部工具确认、5.0 全放行;迁移时补 rules: { "*": "ask" } |
| `approval.timeoutMs` | `features.approval.timeoutMs` | 搬家 | 第 7 条 | 0 在 4.x 的 SDK 层落 30 秒、中间件层表示不超时,5.0 统一为不超时 |
| `approval.humanConfirmTool` | `features.humanConfirmation` | 搬家并改写 | — | 与顶层 humanConfirm 取 AND 合成一个布尔 |
| `approval.preview` | `features.approval.preview` | 搬家 | — |  |
| `approval.previewWrite` | `features.approval.previewWrite` | 搬家 | — |  |
| `capabilities.dataOps` | `features.dataOps` | 搬家 | — |  |
| `capabilities.fetch` | `features.fetch` | 搬家 | — |  |
| `capabilities.planning` | `features.planning` | 搬家 | — |  |
| `capabilities.missionAnchor` | `features.missionAnchor` | 搬家 | — |  |
| `capabilities.workingMemory` | `features.workingMemory` | 搬家 | — |  |
| `capabilities.focus` | `features.focus` | 搬家 | — |  |
| `capabilities.inspectEnv` | `features.inspectEnv` | 搬家 | — |  |
| `capabilities.vfs` | `features.vfs` | 合并 | — | false 迁为 features.vfs:false;true 与顶层 vfs 对象合并成一个键 |
| `capabilities.skills` | `skills` | 合并 | 第 13 条 | false 迁为 skills:false |
| `capabilities.summarization` | `features.summarization` | 搬家 | — |  |
| `capabilities.memory` | `memory` | 合并 | 第 13 条 | false 迁为 memory:false |
| `capabilities.subagent` | `subagents` | 合并 | — | false 迁为 subagents:false;只关自由 spawn 用 advanced.subagent.spawn:false |
| `capabilities.verify` | `features.verify` | 合并 | 第 18 条 | false 恒赢:迁为 features.verify:false 并丢弃 verify 对象 |
| `capabilities.domInspect` | `features.dom.inspect` | 搬家 | — |  |
| `capabilities.pageContext` | `features.pageContext` | 搬家 | — |  |
| `capabilities.domEdit` | `features.dom.edit` | 搬家 | 第 8 条 | 依赖未传时自动补齐 dom.inspect;依赖显式关闭时保持关闭并警告 |
| `capabilities.draftWrite` | `features.draftWrite` | 搬家 | 第 8 条 | 依赖未传时自动补齐 dataOps 与 vfs;依赖显式关闭时保持关闭并警告 |
| `capabilities.automation` | `features.automation` | 搬家 | 第 12 条 | 未配 checkpoint 时自动重试从「不触发」变为「可触发」 |
| `capabilities.contextInspector` | 删除 | 删除 | 第 16 条 | 开关删除,中间件恒装;false 的写法需人工删除 |
| `capabilities.agentCompression` | `features.agentCompression` | 搬家 | — |  |
| `vfs.initialFiles` | `features.vfs.initialFiles` | 搬家 | — |  |
| `vfs.maxBytes` | `features.vfs.maxBytes` | 搬家 | — |  |
| `vfs.poolBytes` | `features.vfs.poolBytes` | 搬家 | — |  |
| `vfs.poolBytes.largeResults` | `features.vfs.poolBytes.largeResults` | 搬家 | — |  |
| `vfs.poolBytes.drafts` | `features.vfs.poolBytes.drafts` | 搬家 | — |  |
| `vfs.poolBytes.userFiles` | `features.vfs.poolBytes.userFiles` | 搬家 | — |  |
| `vfs.poolBytes.resources` | `features.vfs.poolBytes.resources` | 搬家 | — | 4.x 公开类型漏了这一池(运行时早已支持),5.0 补进类型 |
| `screenshot.renderer` | `features.dom.screenshot.renderer` | 搬家 | — |  |
| `screenshot.focusSelector` | `features.dom.screenshot.focusSelector` | 搬家 | — |  |
| `session.id` | `session.id` | 不变 | — |  |
| `session.autoResume` | `session.autoResume` | 不变 | — |  |
| `session.title` | `session.title` | 不变 | — |  |
| `contextOptions.enableRecall` | `context.tuning.enableRecall` | 搬家 | — |  |
| `contextOptions.recallTopK` | `context.tuning.recallTopK` | 搬家 | — |  |
| `contextOptions.enableLLMSummary` | `context.tuning.enableLLMSummary` | 搬家 | — |  |
| `contextOptions.summaryThresholdRatio` | `context.tuning.summaryThresholdRatio` | 搬家 | — |  |
| `contextOptions.windowRatio` | `context.tuning.windowRatio` | 搬家 | — |  |
| `contextOptions.promptSoftCapTokens` | `context.tuning.promptSoftCapTokens` | 搬家 | — |  |
| `contextOptions.preserveLastToolResults` | `context.tuning.preserveLastToolResults` | 搬家 | — |  |
| `contextOptions.contextWindow` | `context.tuning.contextWindow` | 搬家 | — | 只有 0 有独立含义(切到按轮数压缩);非零请用模型配置的 contextWindow |
| `contextOptions.windowRounds` | `context.tuning.windowRounds` | 搬家 | — | 与 contextWindow:0 配合生效 |
| `contextOptions.summaryThresholdRounds` | `context.tuning.summaryThresholdRounds` | 搬家 | — | 与 contextWindow:0 配合生效 |
| `contextOptions.toolResultMaxChars` | 删除 | 删除 | 第 15 条 | 4.x 就没有任何读取点 |
| `contextOptions.llmInvoke` | 删除 | 删除 | 第 15 条 | 4.x 经 SDK 配置会被装配层覆盖,不生效 |
| `contextOptions.getRegisteredData` | 删除 | 删除 | 第 15 条 | 同上 |
| `contextOptions.getRegisteredSlots` | 删除 | 删除 | 第 15 条 | 同上;装配层早已不读 |
| `storage.enabled` | 删除 | 删除 | — | false 迁为 storage:false;true 直接去掉这个键 |

#### codemod 能自动处理到什么程度

| 条目 | 旧键 | 程度 |
|---|---|---|
| `ui` | `ui` | 字面量自动 |
| `storage` | `storage` | 字面量自动 |
| `tokenBudget` | `tokenBudget` | 字面量自动 |
| `timeBudgetMs` | `timeBudgetMs` | 字面量自动 |
| `maxAutoRetries` | `maxAutoRetries` | 字面量自动 |
| `contextWindow` | `contextWindow` | 字面量自动 |
| `maxOutputTokens` | `maxOutputTokens` | 字面量自动 |
| `capabilities` | `capabilities` | 人工 |
| `subagent` | `subagent` | 字面量自动 |
| `verify` | `verify` | 字面量自动 |
| `humanConfirm` | `humanConfirm` | 字面量自动 |
| `approval` | `approval` | 字面量自动 |
| `contextOptions` | `contextOptions` | 字面量自动 |
| `summaryTemperature` | `summaryTemperature` | 人工 |
| `summaryMaxTokens` | `summaryMaxTokens` | 人工 |
| `decisionTimeoutMs` | `decisionTimeoutMs` | 字面量自动 |
| `decisionMaxTokens` | `decisionMaxTokens` | 人工 |
| `dialog` | `dialog` | 字面量自动 |
| `subagent.enabled` | `subagent.enabled` | 自动 |
| `verify.enabled` | `verify.enabled` | 字面量自动 |
| `approval.tools` | `approval.tools` | 字面量自动 |
| `approval.humanConfirmTool` | `approval.humanConfirmTool` | 字面量自动 |
| `capabilities.vfs` | `capabilities.vfs` | 字面量自动 |
| `capabilities.skills` | `capabilities.skills` | 字面量自动 |
| `capabilities.memory` | `capabilities.memory` | 字面量自动 |
| `capabilities.subagent` | `capabilities.subagent` | 字面量自动 |
| `capabilities.verify` | `capabilities.verify` | 字面量自动 |
| `capabilities.contextInspector` | `capabilities.contextInspector` | 人工 |
| `contextOptions.toolResultMaxChars` | `contextOptions.toolResultMaxChars` | 字面量自动 |
| `contextOptions.llmInvoke` | `contextOptions.llmInvoke` | 字面量自动 |
| `contextOptions.getRegisteredData` | `contextOptions.getRegisteredData` | 字面量自动 |
| `contextOptions.getRegisteredSlots` | `contextOptions.getRegisteredSlots` | 字面量自动 |
| `storage.enabled` | `storage.enabled` | 字面量自动 |
<!-- gen:config-map:end -->

## 4. 接口与类型改名(自动生成)

<!-- gen:api-map:start -->
| 4.x | 5.0 | 类型 | 行为变化 | 说明 |
|---|---|---|---|---|
| afterRound() + flushStorage() | flush(opts?): Promise<FlushResult> | 改名 | 第 22 条 | flush 不 reject;不需要等落盘时写 void sdk.flush() |
| hook(handler) | on(handler) / on(type, handler) | 改名 | 第 22 条 |  |
| listSessions() | refreshSessions() + sessions | 改名 | 第 22 条 |  |
| inspectContext() | inspect().context | 改名 | 第 22 条 |  |
| getFocus() | getFocuses() | 改名 | 第 22 条 |  |
| setLlm(input) | setModel(input) | 改名 | 第 22 条 |  |
| AgentInfo.focus | AgentInfo.focuses | 改名 | 第 22 条 |  |
| inspect().model(string) | inspect().model: ModelInfo | 形状变化 | 第 21 条 |  |
| LLMConfig / SubagentLlmConfig | ModelConfig | 改名 | 第 22 条 |  |
| ApprovalOptions | ApprovalConfig(配置)/ ApprovalMiddlewareOptions(中间件) | 改名 | 第 22 条 |  |
| DataConfig(含策略键的 4.x 形状) | DataOptions(配置入参)/ DataConfig(四键读视图) | 形状变化 | 第 17 条 |  |
| presets.X(对象,浅展开) | presets.X(overrides)(函数,分组对象深合并) | 形状变化 | 第 22 条 | 浅展开会让用户的 features 整块替换预设的 features |
| 根导出全集 | 按 exports-disposition.md 收缩 | 形状变化 | 第 22 条 |  |
| deriveCapabilities / DerivedCapabilities | (不新增) | 新增 | — | 旧方案里的名字,4.x 从未存在;5.0 也不导出 |
| defineModel / SdkConfigError | (新增导出) | 新增 | — |  |
<!-- gen:api-map:end -->

## 5. 兼容策略

- **没有过渡版本。** 5.0 不单独发一个「新旧键都认」的过渡 minor(4.36.0 是普通的缺陷修复版本,不含任何 5.0 的配置形状),也不保留运行时别名。这是项目公共面纪律的一次显式例外,依据是:配置改动靠类型错误就能全部暴露,而别名会让两套键长期并存。
- **找到旧写法有三条路**:构造期的错误提示(每个旧顶层键都指向新位置,见第 3 节)、codemod、TypeScript 编译错误。
- **根导出收缩**:逐名处置见 `openspec/changes/v5-api-config-redesign/exports-disposition.md`;被文档、示例、skill 引用的导出全部保留。

## 6. 发布与回滚

### 分支

- 日常修复继续在 `develop` 上发 4.36.x,不受 5.0 影响。
- 5.0 的「准备」阶段不改行为,已在 `develop` 上完成,已随 4.36.0 发布。
- 「归一化先行」阶段同样不改行为,在长生命周期分支 `v5` 上做,完成并通过全量门禁后合回 `develop`。这样做是为了让 `develop` 随时可以单独发一个只含缺陷修复的补丁版本。
- 从切换到新配置形状开始,在长生命周期分支 `v5` 上推进;全部完成后合回 `develop`,再按发布 checklist 发 5.0.0。

### 发布

- 版本号 5.0.0(major)。`CHANGELOG.md` 的 `[5.0.0]` 段列出全部 breaking。
- 发布前给留在 4.x 的用户留一个稳定标签:`npm dist-tag add page-agent-sdk@4.36.0 v4`。之后安装 4.x 用 `npm i page-agent-sdk@v4`。
- 其余步骤同常规发布。发布后的验证多两项:用一份 4.x 的配置实际构造,确认错误提示指向新位置;三个子路径(`/query`、`/llm`、`/storage`)仍可导入。

### 回滚

- 把 `latest` 指回 4.36.0:`npm dist-tag add page-agent-sdk@4.36.0 latest`。
- 已经升到 5.0 的用户:把依赖版本改回 `^4.36.0` 并还原配置。5.0 没有运行时兼容别名,配置不能两边通用。
- 会话数据的格式 5.0 不变,回退后可以继续读取。

## 7. 工具

- **codemod**:`scripts/migrate-v5.mjs`。默认只出报告,加 `--write` 才改文件。用法与边界见 `tests/codemod/README.md`,发布前并入本文。
- **对拍**:`tests/parity/parity.mjs`。在 4.36.0 发布构建上采集了一批代表性配置(61 个)的工具集、中间件顺序、系统提示词等派生物;迁移后比较,证明行为没有变。

## 8. 逐主题迁移指南

(待补:模型、审批、子 agent、存储、上下文、导出。)
