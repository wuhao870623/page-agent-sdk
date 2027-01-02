# 附:根导出逐名处置表(416 个符号)

> 来源:2026-12-31 评审员 R4 的只读扫描(解析 `src/core/index.ts` 416 个符号 / `index.headless.ts` 384 个,逐个统计 doc、README 中英、skills、examples、e2e、browser、runtime、selftest、src 内部、d.ts 的引用)。下表为扫描原表,**「处置」列是扫描桶,不是最终结论**;最终结论按下面的规则得出,由任务 2.8 执行并回填。

## 处置规则(先于表格)

| 扫描桶 | 数量 | 最终处置 |
|---|---|---|
| KEEP(plan) 规划点名保留 | 29 | 保留 |
| KEEP(UI) / KEEP(UI+docs) | 5 / 14 | 保留,仅主包(UI 组件、composable、i18n 与图标常量) |
| KEEP?(未在规划保留清单,但被 doc / README / skills / examples 引用) | 103(类型 58 / 值 45) | **保留** —— 被集成方可见面教用的导出一律保留 |
| REMOVE?(规划曾点名移出,但文档 / 示例 / skill 有引用) | 32 | **保留**,原点名作废 |
| REMOVE(plan) 点名移出且零外部引用 | 35 | 移出根出口 |
| TEST-ONLY?(仅 e2e / browser / runtime 经 dist 用到) | 6 | 任务 2.8 逐个定:保留,或改由 src 侧测试覆盖后移出 |
| UNREFERENCED(全仓零引用) | 191(类型 120 / 值 71) | 移出根出口;例外清单见下 |

**例外(零引用也保留)**:`createHumanConfirmTool` / `createHumanConfirmMiddleware` / `HUMAN_CONFIRM_TOOL_NAME` / `PlanConfirmationRecord`(RHC 是默认开启的能力)、`ApprovalGrantResolve` / `ApprovalWritePreview` / `ApprovalPreviewItem` / `HumanConfirmOptions`(审批公共类型的组成部分)、`CAPABILITIES` / `Capability` / `CapabilityFlags`(`resolveCapabilities` 的配套,签名 5.0 不变)。

**其他约束**:
- 配置类型主包与 headless 两侧同加(4.x 的 `I18nOptions` / `QuickActionItem` / `ApprovalWritePreview` / `ApprovalPreviewItem` 只在主包,5.0 补齐);UI 组件与常量仅主包。
- `/query`、`/llm`、`/storage` 三个既有子路径是对根入口的别名(同一个 bundle),全部保留,不新建独立 entry。
- 想翻转某一行时,在该行的处置列写明理由,迁移文档列出所有移出项及替代写法。

## 扫描原表


主包符号:416 · headless:384 · 并集:416 · 仅主包:32 · 仅 headless:0

口径:docs/skills = 裸名词边界(含注释,偏高);examples/examplesBare = 结构化导入 + 裸名;e2e/browser/runtime/selftest/srcInternal/scripts = 仅结构化命名导入(经 dist 或相对 src 路径);dts = types/*.d.ts 出现。

| 符号 | 类 | 主 | hl | 来源 | docs | skills | ex | exBare | e2e | brw | rt | self | srcInt | d.ts | 处置 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `domTools` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 2 | INTERNAL?(src imports via root) |
| `agentError` | V | ✓ | ✓ | tools/toolError | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `AgentError` | T | ✓ | ✓ | tools/toolError | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `AgentImage` | T | ✓ | ✓ | types | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `AgentInfo` | T | ✓ | ✓ | types | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `AgentMessage` | T | ✓ | ✓ | types | 3 | 1 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `analyzeContext` | V | ✓ | ✓ | utils/contextAnalysis | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `applyPatchToClone` | V | ✓ | ✓ | tools/jsonUtils | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `applyProposalOps` | V | ✓ | ✓ | tools/proposalOps | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `asAgentError` | V | ✓ | ✓ | tools/toolError | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `buildDataPrompt` | V | ✓ | ✓ | sdk/promptBuilder | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `Capability` | T | ✓ | ✓ | capabilities | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `ChatSdk` | T | ✓ | ✓ | sdk/createChatSdk | 4 | 3 | 0 | 27 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `ChatSdkOptions` | T | ✓ | ✓ | sdk/createChatSdk | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `CheckpointMeta` | T | ✓ | ✓ | harness/checkpoint | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `ConflictInfo` | T | ✓ | ✓ | tools/dataOps | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `connectMcp` | V | ✓ | ✓ | mcp/client | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `constructLlmFromConfig` | V | ✓ | ✓ | llm/constructLlm | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `createAgent` | V | ✓ | ✓ | harness/createAgent | 6 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `CreateAgentOptions` | T | ✓ | ✓ | harness/createAgent | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `createCraftNoteCheck` | V | ✓ | ✓ | sdk/htmlSubagent | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `createDataOps` | V | ✓ | ✓ | tools/dataOps | 3 | 0 | 0 | 1 | 2 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `createEvalHarness` | V | ✓ | ✓ | sdk/evalToolkit | 6 | 0 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `createProxyLlm` | V | ✓ | ✓ | llm/proxyLlm | 5 | 3 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `createWriteBackCheck` | V | ✓ | ✓ | harness/verify | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `DataConfig` | T | ✓ | ✓ | tools/dataOps | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `DataOpsOptions` | T | ✓ | ✓ | tools/dataOps | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `defineDataToolset` | V | ✓ | ✓ | toolsets | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 2 | KEEP?(referenced by docs/examples/skills) |
| `detectGarbledToolCall` | V | ✓ | ✓ | harness/createAgent | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `DialogConfig` | T | ✓ | ✓ | sdk/createChatSdk | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `DialogIcons` | T | ✓ |  | components/icons | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP?(referenced by docs/examples/skills) |
| `DialogMessages` | T | ✓ |  | components/messages | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP?(referenced by docs/examples/skills) |
| `diffReport` | V | ✓ | ✓ | sdk/evalToolkit | 3 | 0 | 0 | 1 | 1 | 0 | 1 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `estimateMessageTokens` | V | ✓ | ✓ | composables/contextIndex | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `estimateRoundTokens` | V | ✓ | ✓ | composables/contextIndex | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `EvalDiffResult` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `EvalReport` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `fetchDocTools` | V | ✓ | ✓ | tools/fetchDoc | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `fetchTools` | V | ✓ | ✓ | toolsets | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 2 | KEEP?(referenced by docs/examples/skills) |
| `Focus` | T | ✓ | ✓ | harness/state | 4 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `HarnessState` | T | ✓ | ✓ | harness/state | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `hashContent` | V | ✓ | ✓ | tools/proposalOps | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `HLJS_BLOCK_MAX_CHARS` | V | ✓ |  | composables/useMarkdown | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP?(referenced by docs/examples/skills) |
| `htmlFragmentSkill` | V | ✓ | ✓ | sdk/htmlSubagent | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `htmlOrchestratorPrompt` | V | ✓ | ✓ | presets | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `isChatModel` | V | ✓ | ✓ | sdk/llmResolver | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `isQuotaError` | V | ✓ | ✓ | backends/storage | 0 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `lineDiff` | V | ✓ | ✓ | tools/proposalOps | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `LLMConfig` | T | ✓ | ✓ | sdk/createChatSdk | 3 | 4 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `McpConnection` | T | ✓ | ✓ | mcp/client | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `MessageQuote` | T | ✓ | ✓ | types | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `MESSAGES_EN_US` | V | ✓ |  | components/messages | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP?(referenced by docs/examples/skills) |
| `MESSAGES_ZH_CN` | V | ✓ |  | components/messages | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP?(referenced by docs/examples/skills) |
| `Middleware` | T | ✓ | ✓ | harness/middleware | 2 | 2 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `MIN_CONTEXT_WINDOW` | V | ✓ | ✓ | utils/modelCaps | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `Mission` | T | ✓ | ✓ | harness/state | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `ModelRequest` | T | ✓ | ✓ | harness/middleware | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `PermissionRule` | T | ✓ | ✓ | harness/permissions | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `PlanConfirmationRecord` | T | ✓ | ✓ | harness/humanConfirm | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `QuoteAnchor` | T | ✓ | ✓ | types | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `RagHit` | T | ✓ | ✓ | sdk/ragSubagent | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `resolveContextOptions` | V | ✓ | ✓ | sdk/contextPreset | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `resolveDialogMessages` | V | ✓ |  | components/messages | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP?(referenced by docs/examples/skills) |
| `resolveLlm` | V | ✓ | ✓ | sdk/llmResolver | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `restoreInPlace` | V | ✓ | ✓ | tools/jsonUtils | 2 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `restoreLive` | V | ✓ | ✓ | tools/jsonUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `ReviewableProposal` | T | ✓ | ✓ | sdk/proposals | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `routeError` | V | ✓ | ✓ | tools/toolError | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `runSandboxedScript` | V | ✓ | ✓ | tools/dataSlotQuery | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `sanitizeMessageHtml` | V | ✓ |  | components/iconHtml | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP?(referenced by docs/examples/skills) |
| `SdkEvent` | T | ✓ | ✓ | types | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SdkEventHandler` | T | ✓ | ✓ | types | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SessionMeta` | T | ✓ | ✓ | backends/storage | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SessionSnapshot` | T | ✓ | ✓ | backends/storage | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SessionStore` | T | ✓ | ✓ | backends/storage | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SkillsController` | T | ✓ | ✓ | harness/skills | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SkillSpec` | T | ✓ | ✓ | harness/skills | 2 | 3 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SkillStore` | T | ✓ | ✓ | backends/skillStore | 3 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SkillStoreConfig` | T | ✓ | ✓ | backends/skillStore | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `StorageBackend` | T | ✓ | ✓ | backends/storage | 4 | 2 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `StorageConfig` | T | ✓ | ✓ | backends/storage | 2 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `StorageEnvelope` | T | ✓ | ✓ | backends/storage | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `StorageEvent` | T | ✓ | ✓ | backends/storage | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `StorageKind` | T | ✓ | ✓ | backends/storage | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `StorageStatus` | T | ✓ | ✓ | backends/storage | 2 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `StreamEvent` | T | ✓ | ✓ | types | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SubagentConfig` | T | ✓ | ✓ | harness/subagent | 2 | 2 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SubagentLlmConfig` | T | ✓ | ✓ | harness/subagent | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SubagentOptions` | T | ✓ | ✓ | harness/subagent | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `SubagentsController` | T | ✓ | ✓ | harness/subagent | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `Todo` | T | ✓ | ✓ | harness/state | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `tokenize` | V | ✓ | ✓ | composables/contextIndex | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `TokenUsage` | T | ✓ | ✓ | types | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `ToolCallContext` | T | ✓ | ✓ | harness/middleware | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `toolError` | V | ✓ | ✓ | tools/toolError | 1 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `ToolExecResult` | T | ✓ | ✓ | harness/middleware | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `ToolStep` | T | ✓ | ✓ | types | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `validateHtmlFormat` | V | ✓ | ✓ | tools/htmlValidate | 2 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `VersionedResult` | T | ✓ | ✓ | backends/storage | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `VfsFile` | T | ✓ | ✓ | harness/state | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `VfsPoolKey` | T | ✓ | ✓ | backends/vfs | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `VfsStore` | T | ✓ | ✓ | backends/vfs | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `WorkingMemory` | T | ✓ | ✓ | harness/state | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `zodError` | V | ✓ | ✓ | tools/toolError | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP?(referenced by docs/examples/skills) |
| `buildSystemPrompt` | V | ✓ | ✓ | sdk/promptBuilder | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `captureSelectionQuote` | V | ✓ | ✓ | tools/quoteInput | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `compressImage` | V | ✓ | ✓ | tools/imageInput | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createApprovalMiddleware` | V | ✓ | ✓ | harness/approval | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createChatSdk` | V | ✓ | ✓ | index.ts | 15 | 8 | 1 | 28 | 45 | 0 | 2 | 0 | 1 | 2 | KEEP(plan) |
| `createCheckpointMiddleware` | V | ✓ | ✓ | harness/checkpoint | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createHtmlSubagent` | V | ✓ | ✓ | sdk/htmlSubagent | 9 | 1 | 0 | 4 | 3 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createHttpStorageBackend` | V | ✓ | ✓ | backends/serverSync | 6 | 3 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createMemoryBackend` | V | ✓ | ✓ | backends/storage | 0 | 1 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createRagSubagent` | V | ✓ | ✓ | sdk/ragSubagent | 7 | 1 | 0 | 2 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createServerSyncStorage` | V | ✓ | ✓ | backends/serverSync | 8 | 4 | 0 | 2 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createSessionStore` | V | ✓ | ✓ | backends/storage | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createSessionStoreWithBackend` | V | ✓ | ✓ | backends/storage | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createSkillStore` | V | ✓ | ✓ | backends/skillStore | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createSubagentMiddleware` | V | ✓ | ✓ | harness/subagent | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createSyncedBackend` | V | ✓ | ✓ | backends/storage | 5 | 3 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createUsageHintsMiddleware` | V | ✓ | ✓ | harness/usageHints | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createVerifyMiddleware` | V | ✓ | ✓ | harness/verify | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createVfs` | V | ✓ | ✓ | backends/vfs | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `createWebStorageBackend` | V | ✓ | ✓ | backends/storage | 0 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `DEFAULT_SYSTEM_PROMPT` | V | ✓ | ✓ | sdk/promptBuilder | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `defineSkill` | V | ✓ | ✓ | harness/skills | 7 | 7 | 0 | 4 | 3 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `defineTool` | V | ✓ | ✓ | sdk/defineTool | 6 | 5 | 0 | 4 | 17 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `presets` | V | ✓ | ✓ | presets | 2 | 2 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `resolveCapabilities` | V | ✓ | ✓ | capabilities | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `resolveModelCaps` | V | ✓ | ✓ | utils/modelCaps | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `selectBuiltinTools` | V | ✓ | ✓ | toolsets | 2 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `systemPromptHelpers` | V | ✓ | ✓ | presets | 3 | 5 | 0 | 3 | 3 | 0 | 0 | 0 | 1 | 2 | KEEP(plan) |
| `z` | V | ✓ | ✓ | zod | 8 | 7 | 0 | 29 | 39 | 0 | 0 | 0 | 0 | 2 | KEEP(plan) |
| `chatContextKey` | V | ✓ | ✓ | composables/chatContext | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | KEEP(UI) |
| `createChatContext` | V | ✓ | ✓ | composables/chatContext | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI) |
| `MessageList` | V | ✓ |  | components/message/MessageList.vue | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI) |
| `MessageRow` | V | ✓ |  | components/message/MessageRow.vue | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI) |
| `useChatContext` | V | ✓ | ✓ | composables/chatContext | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI) |
| `ApprovalBar` | V | ✓ |  | components/ApprovalBar.vue | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `ChatDialog` | V | ✓ |  | components/ChatDialog.vue | 7 | 5 | 0 | 5 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `ChatHeader` | V | ✓ |  | components/ChatHeader.vue | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `ChatInput` | V | ✓ |  | components/ChatInput.vue | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `CodePreview` | V | ✓ |  | components/CodePreview.vue | 1 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `ConflictBar` | V | ✓ |  | components/ConflictBar.vue | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `DebugDrawer` | V | ✓ |  | components/DebugDrawer.vue | 7 | 4 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `FocusBar` | V | ✓ |  | components/FocusBar.vue | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `markedToHtml` | V | ✓ |  | composables/useMarkdown | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP(UI+docs) |
| `MessageContent` | V | ✓ |  | components/MessageContent.vue | 1 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `QueuedBar` | V | ✓ |  | components/QueuedBar.vue | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `renderMarkdownHtml` | V | ✓ |  | composables/useMarkdown | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | KEEP(UI+docs) |
| `SkillPanel` | V | ✓ |  | components/SkillPanel.vue | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `useChat` | V | ✓ | ✓ | composables/useChat | 6 | 3 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | KEEP(UI+docs) |
| `applyPatchesToBind` | V | ✓ | ✓ | tools/dataOps | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `commitSetToBind` | V | ✓ | ✓ | tools/dataOps | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `ConflictManager` | T | ✓ | ✓ | sdk/conflictManager | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `createConflictManager` | V | ✓ | ✓ | sdk/conflictManager | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `createSdkEvents` | V | ✓ | ✓ | sdk/events | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `createSubagentTracker` | V | ✓ | ✓ | harness/subagent | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `deepClone` | V | ✓ | ✓ | tools/jsonUtils | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `deleteByPath` | V | ✓ | ✓ | tools/jsonUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `describeSchemaNode` | V | ✓ | ✓ | tools/schemaUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `diffObjects` | V | ✓ | ✓ | tools/jsonUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `extractSchemaHint` | V | ✓ | ✓ | presets | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `getByPath` | V | ✓ | ✓ | tools/jsonUtils | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `getSchemaTopKeys` | V | ✓ | ✓ | tools/schemaUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `hashValue` | V | ✓ | ✓ | tools/jsonUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `indexSummarize` | V | ✓ | ✓ | composables/contextIndex | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `isPathAllowed` | V | ✓ | ✓ | tools/schemaUtils | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `isUnsafePath` | V | ✓ | ✓ | tools/jsonUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `jpEval` | V | ✓ | ✓ | tools/dataSlotQuery | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `moveByPath` | V | ✓ | ✓ | tools/jsonUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `projectBySchema` | V | ✓ | ✓ | tools/schemaUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `projectBySchemaDeep` | V | ✓ | ✓ | tools/schemaUtils | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `recallRounds` | V | ✓ | ✓ | composables/contextIndex | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `resolveDialogConfig` | V | ✓ | ✓ | sdk/optionsResolver | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `resolvePromptSoftCap` | V | ✓ | ✓ | composables/contextIndex | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `resolveStorage` | V | ✓ | ✓ | sdk/optionsResolver | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `safeMerge` | V | ✓ | ✓ | tools/jsonUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `safeSerialize` | V | ✓ | ✓ | tools/envTool | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `safeStringify` | V | ✓ | ✓ | tools/jsonUtils | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `SdkEvents` | T | ✓ | ✓ | sdk/events | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `searchJson` | V | ✓ | ✓ | tools/dataSlotQuery | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `setByPath` | V | ✓ | ✓ | tools/jsonUtils | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `shouldTriggerCompression` | V | ✓ | ✓ | composables/contextIndex | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | REMOVE?(plan says remove but referenced externally!) |
| `actionsToInspectInfo` | V | ✓ | ✓ | sdk/actions | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `actionsToTools` | V | ✓ | ✓ | sdk/actions | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `arrayMinLength` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `CONTEXT_PRESETS` | V | ✓ | ✓ | sdk/contextPreset | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `ContextCategory` | T | ✓ | ✓ | utils/contextAnalysis | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `ContextOptionsInput` | T | ✓ | ✓ | sdk/contextPreset | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `ContextPreset` | T | ✓ | ✓ | sdk/contextPreset | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `countOccurrences` | V | ✓ | ✓ | tools/proposalOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `DEFAULT_PROMPT_SOFT_CAP` | V | ✓ | ✓ | composables/contextIndex | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `elementSchemaCandidates` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `findStrippedKeys` | V | ✓ | ✓ | tools/jsonUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `formatConstraints` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `getSchemaAtPath` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `JpNode` | T | ✓ | ✓ | tools/dataSlotQuery | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `LocalValidationPlan` | T | ✓ | ✓ | tools/dataOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `LocalWriteBack` | T | ✓ | ✓ | tools/dataOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `maybeParseValue` | V | ✓ | ✓ | tools/jsonUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `measureWriteScale` | V | ✓ | ✓ | harness/delegateNudge | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `PathSchemaResolution` | T | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `projectFields` | V | ✓ | ✓ | tools/jsonUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `renderSchemaHint` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `renderSchemaOverview` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `renderSchemaShallow` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `schemaHasRefinement` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `SchemaNodeDesc` | T | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `SearchHit` | T | ✓ | ✓ | tools/dataSlotQuery | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `SearchMode` | T | ✓ | ✓ | tools/dataSlotQuery | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `SOFT_CAP_MIN_WINDOW` | V | ✓ | ✓ | composables/contextIndex | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `SubagentTracker` | T | ✓ | ✓ | harness/subagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `unwrapSchema` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `validateAtPath` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `ValidateAtPathResult` | T | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `validateRootValueLocally` | V | ✓ | ✓ | tools/dataOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `validateWriteLocally` | V | ✓ | ✓ | tools/dataOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `WriteScaleResult` | T | ✓ | ✓ | harness/delegateNudge | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | REMOVE(plan) |
| `CompressDecisionSchema` | V | ✓ | ✓ | sdk/compressDecision | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | TEST-ONLY?(e2e/browser/runtime via dist) |
| `createHtmlFormatCheck` | V | ✓ | ✓ | sdk/htmlSubagent | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | TEST-ONLY?(e2e/browser/runtime via dist) |
| `createIdleDetector` | V | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 0 | 1 | 0 | 1 | 0 | 0 | 2 | TEST-ONLY?(e2e/browser/runtime via dist) |
| `estimateTokens` | V | ✓ | ✓ | utils/modelCaps | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | TEST-ONLY?(e2e/browser/runtime via dist) |
| `offloadPassThroughChars` | V | ✓ | ✓ | utils/modelCaps | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | TEST-ONLY?(e2e/browser/runtime via dist) |
| `offloadThresholdChars` | V | ✓ | ✓ | utils/modelCaps | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | TEST-ONLY?(e2e/browser/runtime via dist) |
| `ActionDef` | T | ✓ | ✓ | sdk/actions | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ActionMap` | T | ✓ | ✓ | sdk/actions | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `AgentConfig` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `AgentInstance` | T | ✓ | ✓ | harness/createAgent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `AgentState` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `AnalyzeContextOptions` | T | ✓ | ✓ | utils/contextAnalysis | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `applyPatchToLive` | V | ✓ | ✓ | tools/jsonUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ApprovalOptions` | T | ✓ | ✓ | harness/approval | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ApprovalPreviewItem` | T | ✓ |  | harness/approval | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ApprovalWritePreview` | T | ✓ |  | harness/approval | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `BatchProgress` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `BatchResult` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `BeforeReturnContext` | T | ✓ | ✓ | harness/middleware | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `BeforeReturnHook` | T | ✓ | ✓ | harness/middleware | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `buildCollectorJs` | V | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `buildCssPath` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `buildDiagnosticsReport` | V | ✓ | ✓ | sdk/diagnostics | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `buildHtmlFragmentSkill` | V | ✓ | ✓ | sdk/htmlSubagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `buildSandboxSrcdoc` | V | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CAPABILITIES` | V | ✓ | ✓ | capabilities | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CapabilityFlags` | T | ✓ | ✓ | capabilities | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ChatContext` | T | ✓ | ✓ | composables/chatContext | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ChatContextOptions` | T | ✓ | ✓ | composables/chatContext | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CheckpointDeps` | T | ✓ | ✓ | harness/checkpoint | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CheckpointManager` | T | ✓ | ✓ | harness/checkpoint | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `composeStructureThenRender` | V | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CompressDecision` | T | ✓ | ✓ | sdk/compressDecision | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CompressDecisionInput` | T | ✓ | ✓ | sdk/compressDecision | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CompressionStats` | T | ✓ | ✓ | composables/useContextManager | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ConflictPolicy` | T | ✓ | ✓ | sdk/conflictManager | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ConflictResolution` | T | ✓ | ✓ | tools/dataOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `constructOpenLlmSync` | V | ✓ | ✓ | llm/constructLlm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ConstructOpts` | T | ✓ | ✓ | llm/constructLlm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ContextInspectorMiddleware` | T | ✓ | ✓ | harness/contextInspector | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ContextInspectorOptions` | T | ✓ | ✓ | harness/contextInspector | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ContextManagerOptions` | T | ✓ | ✓ | composables/useContextManager | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ContextSnapshot` | T | ✓ | ✓ | utils/contextAnalysis | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `copyText` | V | ✓ | ✓ | utils/clipboard | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createCheckpointManager` | V | ✓ | ✓ | harness/checkpoint | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createContextInspectorMiddleware` | V | ✓ | ✓ | harness/contextInspector | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createHtmlRenderCheck` | V | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CreateHtmlSubagentOptions` | T | ✓ | ✓ | sdk/htmlSubagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createHumanConfirmMiddleware` | V | ✓ | ✓ | harness/humanConfirm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createHumanConfirmTool` | V | ✓ | ✓ | harness/humanConfirm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createMemoryMiddleware` | V | ✓ | ✓ | harness/memory | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CreateRagSubagentOptions` | T | ✓ | ✓ | sdk/ragSubagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createSandboxRunner` | V | ✓ | ✓ | tools/sandbox | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createSerialRunner` | V | ✓ | ✓ | utils/serialRunner | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `createSubagentsMiddleware` | V | ✓ | ✓ | harness/subagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `CreateSyncedBackendOptions` | T | ✓ | ✓ | backends/storage | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DataAuditEntry` | T | ✓ | ✓ | tools/dataOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DataInfo` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DataOpsController` | T | ✓ | ✓ | tools/dataOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DataSnapshotEntry` | T | ✓ | ✓ | tools/dataOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DebugLog` | T | ✓ | ✓ | harness/createAgent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `decorateModelUnavailable` | V | ✓ | ✓ | harness/errors | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DEFAULT_COMPUTED_STYLES` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DEFAULT_DIALOG_ICONS` | V | ✓ |  | components/icons | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | UNREFERENCED |
| `DEFAULT_SYSTEM_PROMPT_EN` | V | ✓ | ✓ | sdk/promptBuilder | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `deriveTitle` | V | ✓ | ✓ | sdk/llmResolver | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `detectTransitionalReply` | V | ✓ | ✓ | harness/createAgent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DiagnosticsDataSummary` | T | ✓ | ✓ | sdk/diagnostics | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DiagnosticsInput` | T | ✓ | ✓ | sdk/diagnostics | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DialogLocale` | T | ✓ |  | components/messages | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | UNREFERENCED |
| `DiffRow` | T | ✓ | ✓ | tools/proposalOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DomElementInfo` | T | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `domInfoTool` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `domInspectSkill` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DomNode` | T | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DomReadOptions` | T | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `DomSearchHit` | T | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `domSearchTool` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `domToolsStatic` | V | ✓ | ✓ | toolsets | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `domToStructure` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `EditOp` | T | ✓ | ✓ | tools/jsonUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ElementInfoOptions` | T | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ensureDomListenerRecorder` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ErrorRouting` | T | ✓ | ✓ | tools/toolError | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ErrorSeverity` | T | ✓ | ✓ | tools/toolError | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `EvalDiffField` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `EvalDiffOptions` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `EvalHarness` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `EvalIdleDetectorOptions` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `EvalResult` | T | ✓ | ✓ | tools/dataSlotQuery | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `EvalSample` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `EvalSdkLike` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `extractReasoningDelta` | V | ✓ | ✓ | utils/contentParts | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `extractText` | V | ✓ | ✓ | mcp/client | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `extractTextDelta` | V | ✓ | ✓ | utils/contentParts | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `extractUsage` | V | ✓ | ✓ | utils/contentParts | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `formatZodIssues` | V | ✓ | ✓ | tools/toolError | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `getDomTool` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `getElementInfo` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `getEnvSummary` | V | ✓ | ✓ | tools/envTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `getRecordedListeners` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `getSandboxLifecycle` | V | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `HostWatchConfig` | T | ✓ | ✓ | sdk/createChatSdk | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `HTML_VOID_TAGS` | V | ✓ | ✓ | tools/htmlValidate | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `HtmlFormatCheckOptions` | T | ✓ | ✓ | sdk/htmlSubagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `HtmlFormatIssue` | T | ✓ | ✓ | tools/htmlValidate | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `HtmlRenderCheck` | T | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `HtmlRenderCheckOptions` | T | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `HttpStorageBackendOptions` | T | ✓ | ✓ | backends/serverSync | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `HUMAN_CONFIRM_TOOL_NAME` | V | ✓ | ✓ | harness/humanConfirm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `I18nOptions` | T | ✓ |  | sdk/createChatSdk | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | UNREFERENCED |
| `IconGlyph` | V | ✓ |  | components/IconGlyph.vue | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | UNREFERENCED |
| `IdleVerdict` | T | ✓ | ✓ | sdk/evalToolkit | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ImageInputError` | V | ✓ | ✓ | tools/imageInput | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ImagesConfig` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `InjectionHint` | T | ✓ | ✓ | tools/untrustedContent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `inspectEnvTool` | V | ✓ | ✓ | tools/envTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `inspectTools` | V | ✓ | ✓ | tools/envTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `isContextLengthError` | V | ✓ | ✓ | harness/errors | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `isIconHtml` | V | ✓ |  | components/iconHtml | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | UNREFERENCED |
| `isModelUnavailableError` | V | ✓ | ✓ | harness/errors | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `jsonParseError` | V | ✓ | ✓ | tools/toolError | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `limitDepth` | V | ✓ | ✓ | tools/jsonUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `LoopProgress` | T | ✓ | ✓ | harness/state | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `LOW_CAPS_HINT_BASELINE` | V | ✓ | ✓ | utils/modelCaps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `lowCapsHint` | V | ✓ | ✓ | utils/modelCaps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `maskUrlCredentials` | V | ✓ | ✓ | sdk/diagnostics | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `McpServerConfig` | T | ✓ | ✓ | mcp/client | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `McpTransport` | T | ✓ | ✓ | mcp/client | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `MemorySource` | T | ✓ | ✓ | harness/memory | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `MODEL_UNAVAILABLE_GUIDANCE` | V | ✓ | ✓ | harness/errors | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ModelCaps` | T | ✓ | ✓ | utils/modelCaps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ModelResponse` | T | ✓ | ✓ | harness/middleware | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `normalizeBaseUrl` | V | ✓ | ✓ | llm/constructLlm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `normalizeRenderResult` | V | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `normalizeUsage` | V | ✓ | ✓ | utils/contentParts | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `PendingApproval` | T | ✓ | ✓ | composables/useChat | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `PendingConflict` | T | ✓ | ✓ | sdk/createChatSdk | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `PermissionOp` | T | ✓ | ✓ | harness/permissions | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `PersistedSkill` | T | ✓ | ✓ | backends/skillStore | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ProposalOp` | T | ✓ | ✓ | tools/proposalOps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ProposalsConfig` | T | ✓ | ✓ | sdk/createChatSdk | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ProxyLlmMode` | T | ✓ | ✓ | llm/proxyLlm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ProxyLlmOptions` | T | ✓ | ✓ | llm/proxyLlm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `QuickActionItem` | T | ✓ |  | sdk/createChatSdk | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | UNREFERENCED |
| `RagLoader` | T | ✓ | ✓ | sdk/ragSubagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `RagRetrieveOptions` | T | ✓ | ✓ | sdk/ragSubagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `RagRetriever` | T | ✓ | ✓ | sdk/ragSubagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `RawRenderResult` | T | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `renderInSandbox` | V | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `RenderMetrics` | T | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `RenderSignal` | T | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `RenderVerdict` | T | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ResolvedCapabilities` | T | ✓ | ✓ | capabilities | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `resolveDialogIcons` | V | ✓ |  | components/icons | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | UNREFERENCED |
| `resolveSchemaPath` | V | ✓ | ✓ | tools/schemaUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ResourceProtectSpec` | T | ✓ | ✓ | tools/resources | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SandboxResult` | T | ✓ | ✓ | tools/sandbox | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SandboxRunOptions` | T | ✓ | ✓ | sdk/htmlRenderCheck | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `sanitizeGarbledContent` | V | ✓ | ✓ | harness/createAgent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `sanitizeIconHtml` | V | ✓ |  | components/iconHtml | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | UNREFERENCED |
| `SchemaHintOptions` | T | ✓ | ✓ | presets | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `searchDom` | V | ✓ | ✓ | tools/domTool | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ServerSyncStorageOptions` | T | ✓ | ✓ | backends/serverSync | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SkillInfo` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SkillMeta` | T | ✓ | ✓ | harness/state | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SkillRefSpec` | T | ✓ | ✓ | harness/skills | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `StateUpdate` | T | ✓ | ✓ | harness/middleware | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `STOP_WORDS` | V | ✓ | ✓ | composables/contextIndex | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `StorageBackendMeta` | T | ✓ | ✓ | backends/storage | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `StorageBackendType` | T | ✓ | ✓ | backends/storage | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `StreamHandler` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `stringifyDiagnosticsReport` | V | ✓ | ✓ | sdk/diagnostics | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `stripStainlessFetch` | V | ✓ | ✓ | llm/constructLlm | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SubagentInfo` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SubagentRunState` | T | ✓ | ✓ | harness/subagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SubagentStep` | T | ✓ | ✓ | harness/subagent | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SummarizationEvent` | T | ✓ | ✓ | harness/state | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SummarizationOptions` | T | ✓ | ✓ | harness/summarization | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `SystemAugmentContext` | T | ✓ | ✓ | sdk/createChatSdk | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `tableMaxOutputTokens` | V | ✓ | ✓ | utils/modelCaps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `TodoStatus` | T | ✓ | ✓ | harness/state | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ToolErrorInput` | T | ✓ | ✓ | tools/toolError | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ToolInfo` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ToolStepView` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `ToolStepViewFn` | T | ✓ | ✓ | types | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `UNSAFE_KEYS` | V | ✓ | ✓ | tools/jsonUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `UseChatOptions` | T | ✓ | ✓ | composables/useChat | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `UseChatReturn` | T | ✓ | ✓ | composables/useChat | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `VerifyCheck` | T | ✓ | ✓ | harness/verify | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `VerifyCheckContext` | T | ✓ | ✓ | harness/verify | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `VerifyCheckResult` | T | ✓ | ✓ | harness/verify | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `VerifyMiddlewareOptions` | T | ✓ | ✓ | harness/verify | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `VfsOptions` | T | ✓ | ✓ | backends/vfs | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `VfsPersist` | T | ✓ | ✓ | backends/vfs | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
| `watchFieldsHash` | V | ✓ | ✓ | tools/jsonUtils | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | UNREFERENCED |
