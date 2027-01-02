# 测试迁移映射(v5-api-config-redesign 任务 0.5 初表)

> 由 `scripts/test-inventory.mjs` 生成(只读扫描),**勿手改前四列**;`node scripts/test-inventory.mjs` 原地重新生成(`--check` 只校验),两次生成一致。不要用 `>` 重定向回本文件:shell 会先清空它,手工填的第五列就丢了。
> 基线:page-agent-sdk 4.35.0 + sec-154 / sec-155。第五列「迁移去向」现在留空,每个文件迁完后手工补(按文件名回填,重生成不丢)。

## 口径

- **扫描范围**:selftest 150 个(src/core/__tests__/modules/sec-*.ts)、e2e 49 个(tests/e2e/*.mjs = 47 个模块 + _helpers / _stub-model 2 个共享桩)、browser 29 个(tests/browser/*.spec.ts)、runtime 18 个(tests/runtime/**/*.{mjs,ts},真 LLM 套件与夹具);共 246 个文件。
- **旧配置键**:`MIGRATION_MAP` 里的 4.x 路径 —— 顶层 66 键 + 映射表登记过的 69 个嵌套键(`src/core/sdk/migrationMap.ts`,单一来源)。按 AST 统计,注释与字符串里的命中不算。
- 键按**从配置根算起的点分路径**报:`capabilities: { skills: false }` 是 `capabilities.skills`(5.0 搬成顶层 `skills`),不算顶层 `skills`。表里顶层键单列,嵌套键挂在父键后:`capabilities{skills,memory}`。
- **只认配置上下文**:① `createChatSdk(...)`(含测试里把形参转交给它的包装函数)的直接实参及其嵌套对象 —— 允许 `as any` 包装;② 赋给变量且该变量被传进 `createChatSdk` 调用(作为某键的值时按该键作前缀:`capabilities: MIN_CAPS` → `capabilities.*`);③ 没有引用关系可依时做**结构判定**:对象的顶层键必须全部能挂到映射表同一个前缀下(顶层键是封闭集合,混进 `allTools` / `hasActions` / `bind` 就不是配置),且变量名像配置(`opts` / `config` / `caps` / `base` / `preset` 等词段)或含 ≥2 个「独特键」。
  「独特键」= 顶层键去掉通用名(id / data / tools / memory / session / storage / streaming / debug / images)后的 57 个(llm / capabilities / systemPrompt / ui / verify ... 几乎只会出现在配置里);≥2 的门槛滤掉只借了一两个键名的 mock 与普通数据对象(`{ subagent: { active: [] } }`、`{ id, title }`)。
- **明确不算**:`createAgent` / `createHtmlSubagent` / `createDataOps` / `defineTool` 等其它工厂的直接实参(共 20 个名字;被它们引用的变量也不算)—— 它们的 `llm` / `maxRetries` 不是 ChatSdkOptions 顶层键,5.0 也不改这些工厂的入参名。类型字面量 / interface 里的 `key?:`(`as unknown as { __sdk: { proposals } }` 这类)同样不算。
- **shorthand 也算**:`createChatSdk({ llm, data })` 这种无冒号写法在 AST 下零成本,漏掉会低估。
- **待改名接口成员**(`MIGRATION_API` 方法级 7 个):属性访问 `sdk.setLlm(...)`、解构 `const { hook } = sdk`、下标 `sdk['hook']`、`'hook' in sdk`。`hook` 只认调用 / 解构形态,不认把它当普通对象键的 `{ hook: fn }`。断言文案里的字符串(如「✓ setLlm 改名后 …」)**不算**。同名不同物会混入:`SessionStore.listSessions()`(selftest 的存储层用例)与要删的 `ChatSdk.listSessions()` 同名。
- **模块说明**:文件头部第一段注释的首行;没有头部注释时退回第一个 `test(...)` / `test.describe(...)` 标题(browser spec 多数如此);再退回文件内第一条 `//` 注释(跳过 `declare const process` 上方那句样板;老 selftest 模块都是 import 直接开头、说明写在 import 之后);都没有则「(无头部注释)」。
- **已知误判**(看结果时带着这个滤镜):
  - 结构判定是兜底:一个与配置无关的对象字面量只要顶层键全在映射表里且含 ≥2 个独特键(如伪造的 inspect() 返回值 `{ llm, capabilities }`),会被算成配置。
  - 变量名像配置但与配置无关(`baseXxx` / `defaults`)且顶层键封闭时会被算进去;反之,配置片段起了个不像配置的名字、只有 1 个独特键、又没被直接传进 `createChatSdk` 时会漏(如 `const verify = { maxAttempts: 2 }`)。
  - 跨文件引用看不到:`_helpers.mjs` 导出的 `MIN_CAPS` 在被 import 的文件里以常量名出现,子键不算该文件的(只算共享桩那一行,靠「键全部能挂到 `capabilities.` 下」推出来)。
  - browser spec 多经 `window.__sdk` 驱动 demo 页,SDK 实例由 `examples/*/main.ts` 创建 —— 那些配置在 codemod(任务 4.1)范围,不在本表。
  - 事件 / 消息载荷里的同名字段若恰好构成「顶层键封闭 + ≥2 独特键」的对象,会被误算。

## 汇总:顶层旧配置键 × 文件数

| 键 | 文件数 | selftest | e2e | browser | runtime |
|---|---:|---:|---:|---:|---:|
| `llm` | 49 | — | 46 | — | 3 |
| `ui` | 48 | — | 46 | — | 2 |
| `capabilities` | 48 | — | 46 | — | 2 |
| `id` | 47 | — | 46 | — | 1 |
| `storage` | 47 | — | 46 | — | 1 |
| `data` | 35 | — | 32 | — | 3 |
| `autoTitle` | 26 | — | 26 | — | — |
| `tools` | 15 | — | 15 | — | — |
| `subagents` | 10 | — | 10 | — | — |
| `onEvent` | 9 | — | 9 | — | — |
| `memory` | 8 | — | 8 | — | — |
| `skills` | 6 | — | 6 | — | — |
| `conflictWatchFields` | 6 | — | 6 | — | — |
| `maxToolRounds` | 6 | — | 3 | — | 3 |
| `session` | 5 | — | 5 | — | — |
| `middleware` | 5 | — | 5 | — | — |
| `systemPrompt` | 4 | — | 1 | — | 3 |
| `subagent` | 4 | — | 4 | — | — |
| `approval` | 4 | — | 4 | — | — |
| `contextOptions` | 4 | — | 4 | — | — |
| `maxParallelTools` | 3 | — | 3 | — | — |
| `checkpoint` | 3 | — | 3 | — | — |
| `mcp` | 3 | — | 3 | — | — |
| `shareContext` | 2 | — | 2 | — | — |
| `augmentSystem` | 2 | — | 2 | — | — |
| `skillStorage` | 2 | — | 2 | — | — |
| `vfs` | 2 | — | 2 | — | — |
| `conflictPolicy` | 2 | — | 2 | — | — |
| `maxMemoryRounds` | 2 | — | 2 | — | — |
| `contextWindow` | 2 | — | 2 | — | — |
| `screenshot` | 2 | — | 2 | — | — |
| `contextPreset` | 2 | — | 1 | — | 1 |
| `summaryLlm` | 2 | — | 2 | — | — |
| `container` | 1 | — | 1 | — | — |
| `appendReliableWriteRules` | 1 | — | 1 | — | — |
| `actions` | 1 | — | 1 | — | — |
| `permissions` | 1 | — | 1 | — | — |
| `onAudit` | 1 | — | 1 | — | — |
| `maxPlanRevisions` | 1 | — | 1 | — | — |
| `maxRetries` | 1 | — | 1 | — | — |
| `streamStallMs` | 1 | — | 1 | — | — |
| `streamMaxDurationMs` | 1 | — | 1 | — | — |
| `toolTimeoutMs` | 1 | — | 1 | — | — |
| `tokenBudget` | 1 | — | 1 | — | — |
| `roundTokenBudget` | 1 | — | 1 | — | — |
| `timeBudgetMs` | 1 | — | 1 | — | — |
| `staleReadInvalidation` | 1 | — | 1 | — | — |
| `maxAutoRetries` | 1 | — | 1 | — | — |
| `images` | 1 | — | 1 | — | — |
| `verify` | 1 | — | 1 | — | — |
| `titleLlm` | 1 | — | 1 | — | — |
| `dialog` | 1 | — | — | — | 1 |
| `i18n` | 1 | — | 1 | — | — |
| `hostWatch` | 1 | — | 1 | — | — |
| `proposals` | 1 | — | 1 | — | — |
| `schemaHint` | 0 | — | — | — | — |
| `maxSnapshots` | 0 | — | — | — | — |
| `debug` | 0 | — | — | — | — |
| `maxOutputTokens` | 0 | — | — | — | — |
| `humanConfirm` | 0 | — | — | — | — |
| `summaryTemperature` | 0 | — | — | — | — |
| `summaryMaxTokens` | 0 | — | — | — | — |
| `summaryTimeoutMs` | 0 | — | — | — | — |
| `decisionTimeoutMs` | 0 | — | — | — | — |
| `decisionMaxTokens` | 0 | — | — | — | — |
| `streaming` | 0 | — | — | — | — |

文件数为 0 的键 = 四组测试都没有直接用到(迁移时不涉及测试,但功能矩阵 0.3 要确认有间接覆盖);共 11 个。
`src/core/__tests__/modules/sec-155.ts`(v5 工具产物)不计入上面的汇总:它把顶层 66 个、嵌套 37 个旧键各喂了一遍 `normalizeOptions`,不是功能用例。它仍在下面的逐文件表里,阶段 2 切到 v5 键时要整体重写。

## 汇总:嵌套旧键 × 文件数(只列命中 ≥1 的)

| 嵌套键 | 文件数 | selftest | e2e | browser | runtime |
|---|---:|---:|---:|---:|---:|
| `capabilities.memory` | 27 | — | 27 | — | — |
| `capabilities.skills` | 26 | — | 26 | — | — |
| `capabilities.planning` | 24 | — | 23 | — | 1 |
| `capabilities.summarization` | 24 | — | 24 | — | — |
| `capabilities.fetch` | 22 | — | 21 | — | 1 |
| `capabilities.subagent` | 20 | — | 20 | — | — |
| `capabilities.vfs` | 19 | — | 17 | — | 2 |
| `capabilities.dataOps` | 9 | — | 9 | — | — |
| `capabilities.domInspect` | 7 | — | 6 | — | 1 |
| `capabilities.draftWrite` | 5 | — | 3 | — | 2 |
| `session.id` | 5 | — | 5 | — | — |
| `approval.tools` | 4 | — | 4 | — | — |
| `capabilities.focus` | 4 | — | 4 | — | — |
| `approval.timeoutMs` | 3 | — | 3 | — | — |
| `capabilities.missionAnchor` | 3 | — | 2 | — | 1 |
| `capabilities.workingMemory` | 3 | — | 2 | — | 1 |
| `capabilities.inspectEnv` | 3 | — | 3 | — | — |
| `capabilities.domEdit` | 3 | — | 3 | — | — |
| `subagent.maxParallel` | 2 | — | 2 | — | — |
| `subagent.timeoutMs` | 2 | — | 2 | — | — |
| `approval.remember` | 2 | — | 2 | — | — |
| `capabilities.contextInspector` | 2 | — | 2 | — | — |
| `screenshot.renderer` | 2 | — | 2 | — | — |
| `session.autoResume` | 2 | — | 2 | — | — |
| `subagent.allowedTools` | 1 | — | 1 | — | — |
| `subagent.maxDepth` | 1 | — | 1 | — | — |
| `subagent.thinkingMode` | 1 | — | 1 | — | — |
| `verify.enabled` | 1 | — | 1 | — | — |
| `verify.maxAttempts` | 1 | — | 1 | — | — |
| `verify.adversarial` | 1 | — | 1 | — | — |
| `approval.humanConfirmTool` | 1 | — | 1 | — | — |
| `approval.preview` | 1 | — | 1 | — | — |
| `approval.previewWrite` | 1 | — | 1 | — | — |
| `capabilities.verify` | 1 | — | 1 | — | — |
| `capabilities.automation` | 1 | — | 1 | — | — |
| `capabilities.agentCompression` | 1 | — | 1 | — | — |
| `vfs.maxBytes` | 1 | — | 1 | — | — |
| `session.title` | 1 | — | 1 | — | — |
| `contextOptions.enableRecall` | 1 | — | 1 | — | — |
| `contextOptions.enableLLMSummary` | 1 | — | 1 | — | — |
| `contextOptions.promptSoftCapTokens` | 1 | — | 1 | — | — |
| `contextOptions.preserveLastToolResults` | 1 | — | 1 | — | — |
| `contextOptions.contextWindow` | 1 | — | 1 | — | — |
| `contextOptions.windowRounds` | 1 | — | 1 | — | — |
| `contextOptions.summaryThresholdRounds` | 1 | — | 1 | — | — |

## 汇总:待改名接口成员 × 文件数

| 接口成员 | 文件数 | selftest | e2e | browser | runtime |
|---|---:|---:|---:|---:|---:|
| `hook` | 17 | — | 14 | — | 3 |
| `setLlm` | 7 | 1 | 4 | 2 | — |
| `listSessions` | 6 | 3 | 3 | — | — |
| `getFocus` | 3 | 1 | 2 | — | — |
| `afterRound` | 2 | — | 2 | — | — |
| `flushStorage` | 2 | — | 2 | — | — |
| `inspectContext` | 1 | — | 1 | — | — |

## 逐文件表

「旧配置键」列:顶层键 + 花括号里的嵌套键(如 `capabilities{skills,memory}`),顺序同映射表;「—」= 该文件没有命中。

### selftest(src/core/__tests__/modules/sec-*.ts;150 个)

| 文件 | 模块说明 | 旧配置键 | 待改名接口 | 迁移去向 |
|---|---|---|---|---|
| sec-01.ts | dataOps:单主对象 基础(write/read + schema 校验) | — | — |  |
| sec-02.ts | dataOps:write(edit)+ 快照(单主对象) | — | — |  |
| sec-03.ts | vfs | — | — |  |
| sec-04.ts | todos 中间件 | — | — |  |
| sec-05.ts | skills 中间件 | — | — |  |
| sec-06.ts | permissions 中间件 | — | — |  |
| sec-07.ts | memory 中间件 | — | — |  |
| sec-08.ts | middleware 执行器 | — | `listSessions` |  |
| sec-09.ts | retry(模型调用重试 + abort 判定) | — | — |  |
| sec-10.ts | pool(并发池:createAgent 同轮工具 / subagent 多子任务 共用) | — | — |  |
| sec-100.ts | sec-100:stale-read-invalidation Phase 2(createAgent 循环接线层) | — | — |  |
| sec-101.ts | sec-101:gateChain 抽取(evidence-audit-gate Phase 0)+ 完结门禁子栈豁免(评审 A-3 存量缺陷修复) | — | — |  |
| sec-102.ts | sec-102:evidence-audit-gate A1+A2(evidence 审计门禁) | — | — |  |
| sec-103.ts | sec-103:tool-call-economy C2(错误即向导 + 同参重复检测) | — | — |  |
| sec-104.ts | sec-104:render-check(渲染级自检) | — | — |  |
| sec-105.ts | sec-105:subtree-summary Phase 0(大子树摘要泛化 + 三通道) | — | — |  |
| sec-106.ts | sec-106:subtree-summary Phase 1(read-before-write 守卫) | — | — |  |
| sec-107.ts | sec-107:section-orchestrator Phase 0b(欠委派 nudge) | — | — |  |
| sec-108.ts | sec-108:flow-robustness Phase 0 | — | — |  |
| sec-109.ts | sec-109:write-conflict-final-hash(C 形态)—— dataOps 闭包级并发写互锁 + ask 拆段 + 裁决恢复点校验。 | — | — |  |
| sec-11.ts | subagent(子 agent 中间件结构 + wrapToolCall) | — | — |  |
| sec-110.ts | sec-110 —— approval/humanConfirm 无响应自动拒 + hold() 接管(flow-robustness P1#3) | — | — |  |
| sec-111.ts | sec-111 —— storage 挂起/异常面收口(flow-robustness P1#5) | — | — |  |
| sec-112.ts | sec-112 —— flow-robustness Phase 2:P1 崩溃/行为偏差三件(deepClone 环防御 / checkpoint save 兜底 / transitional 问号豁免) | — | — |  |
| sec-113.ts | 工具步骤展示映射(dialog.toolStepView;用户诉求:原始工具名 read/write/use_html 对终端用户不友好, | — | — |  |
| sec-114.ts | sec-114:llm-summary-cache-session-epoch(team-audit-hardening P1#2) | — | — |  |
| sec-115.ts | sec-115:html-design-skill(createHtmlSubagent 内置 web-design-engineer 设计品味 skill) | — | — |  |
| sec-116.ts | sec-116:eval-trailing-return(2026-08-27 诊断驱动,complex-demo 真 LLM 事故) | — | — |  |
| sec-117.ts | sec-117:ui-quick-wins Q1/Q4(2026-09-03 立项,openspec/changes/2026-09-03-ui-quick-wins) | — | — |  |
| sec-118.ts | sec-118:ui-quick-wins Q3 —— write 审批 diff 预览(previewWrite 纯函数,2026-09-03) | — | — |  |
| sec-119.ts | sec-119:eval-toolkit 判定核(2026-09-04;openspec/changes/2026-09-03-eval-toolkit) | — | — |  |
| sec-12.ts | mcp(extractText 纯函数:MCP callTool 结果 → 文本) | — | — |  |
| sec-120.ts | sec-120 —— Batch B2:gateChain 口径对齐三层三样收口(flow 审计 #1/#2,2026-09-09) | — | — |  |
| sec-121.ts | sec-121 —— Batch B 杂项单元:llmResolver 实例内层重试检测(B3) | — | — |  |
| sec-122.ts | sec-122 —— Batch B9/B10/B11:dataOps 互锁补面 + restore 裁决校验(2026-09-09 六路审计 conc) | — | — |  |
| sec-123.ts | sec-123 —— Batch C1/C2/C3:性能包行为守卫(2026-09-09 六路审计 perf) | — | — |  |
| sec-124.ts | sec-124 —— F0b controller 载体类型化(ControllerCarrier/ReconfigureHookCarrier/GetControllerCarrier) | — | — |  |
| sec-125.ts | sec-125 —— F2a sessionVars 收敛(sdk/sessionLifecycle.ts) | — | — |  |
| sec-126.ts | sec-126 —— page-quote 划词引用 + pageContext 页面锚点(纯函数面) | — | — |  |
| sec-127.ts | sec-127 —— take_screenshot(page-screenshot)纯函数面 + 装配引导面 | — | — |  |
| sec-128.ts | sec-128 —— dom-edit(DOM 编辑工具族)纯函数面 + 行为面 | — | — |  |
| sec-129.ts | sec-129:S2 宿主变更驱动的页面读失效(host-integration-contract,invalidatePageReads 纯函数白盒) | — | — |  |
| sec-13.ts | beforeReturn 自纠钩子(runBeforeReturn 执行器:agent 返回前拦截自纠) | — | — |  |
| sec-130.ts | sec-130:S3 页面断言零依据门禁(host-integration-contract,gateChain 4.5 层) | — | — |  |
| sec-131.ts | sec-131:S4 引用 DOM 锚点(host-integration-contract,quoteInput 纯函数白盒) | — | — |  |
| sec-132.ts | sec-132:A8 能力门控漏网三处(host-integration-contract;「勿教不存在的工具」纪律同族遗漏) | — | — |  |
| sec-134.ts | sec-134:auto-host-watch —— hostWatcher 纯函数域(createHostWatcher 工厂 + reason 生成) | — | — |  |
| sec-135.ts | sec-135:content-proposals 纯函数域(proposalOps:lineDiff / applyProposalOps / hashContent / countOccurrences) | — | — |  |
| sec-136.ts | sec-136:useChat editAndResend(编辑已发送 user 消息并从该点重跑,edit-and-resend) | — | — |  |
| sec-137.ts | sec-137 —— approval 一次性授权(remember/grants,4.26) | — | — |  |
| sec-138.ts | sec-138 —— content-proposals 读通道故障口径(4.26.1) | — | — |  |
| sec-139.ts | sec-139:deferredWrite 动作结局回传(action-resolve-outcome,2026-10-16) | — | — |  |
| sec-14.ts | verify 中间件(createVerifyMiddleware:check → beforeReturn 包装) | — | — |  |
| sec-140.ts | sec-140 —— content-trust-and-observability:围栏单源 / 注入扫描 / approval_resolved 外发 / outcomeNotice 工厂 / PIN 补键 | — | — |  |
| sec-141.ts | sec-141:useChat retry/regenerate 附带字段与尾态补答(chat-refresh) | — | — |  |
| sec-142.ts | sec-142:fix-silent-data-loss ① 同批 patches 位移(batched-patch-write) | — | — |  |
| sec-143.ts | sec-143:fix-silent-data-loss ② 写后读回验证对数组位移免疫(write-back-verification) | — | — |  |
| sec-144.ts | sec-144:fix-silent-data-loss ④ 并行委派互不干扰(parallel-delegation-isolation) | — | — |  |
| sec-145.ts | sec-145:fix-covered-patch-replay 被整体写入覆盖的后续 patch 不重复应用(batched-patch-write) | — | — |  |
| sec-146.ts | sec-146:fix-common-path-failures —— 常见场景直接坏 / 静默失效的 12 条(源码层回归) | — | `setLlm` |  |
| sec-147.ts | sec-147:structure-tool-outcomes —— 工具结果的结构化成败元数据 | — | — |  |
| sec-148.ts | sec-148:enforce-write-authorization —— 统一工具效果描述 + 守卫迁移 + 五条授权纠偏 + permissions 读侧过滤 | — | — |  |
| sec-149.ts | sec-149:contain-untrusted-execution —— 不可信输入收口 | — | — |  |
| sec-15.ts | approval 中间件(人工确认:wrapToolCall 拦截 → approval_request → resolve) | — | — |  |
| sec-150.ts | sec-150:model-text-i18n —— 模型可见文本目录(工具描述 / usageHints / 门禁回灌) | — | — |  |
| sec-151.ts | sec-151:memory-architecture-fixes —— 长短期记忆链路数据完整性 | — | — |  |
| sec-152.ts | sec-152 — storage-backend-hardening(4.34.0)自测 | — | `listSessions` |  |
| sec-153.ts | sec-153 — server-backup-sync(4.35.0)自测 | — | `listSessions` |  |
| sec-154.ts | sec-154 — v4→v5 迁移映射(v5-api-config-redesign 任务 0.1)自测 | — | — |  |
| sec-155.ts | sec-155 — normalizeOptions 归一化(v5-api-config-redesign 任务 1.0「归一化先行」)自测 | `container`, `ui`, `llm`, `id`, `storage`, `session{id,autoResume,title}`, `shareContext`, `systemPrompt`, `appendReliableWriteRules`, `augmentSystem`, `tools`, `actions`, `skills`, `skillStorage`, `memory`, `data`, `schemaHint`, `permissions`, `middleware`, `vfs{initialFiles,maxBytes,poolBytes}`, `maxSnapshots`, `conflictPolicy`, `conflictWatchFields`, `onAudit`, `maxMemoryRounds`, `debug`, `onEvent`, `maxToolRounds`, `maxPlanRevisions`, `maxRetries`, `streamStallMs`, `streamMaxDurationMs`, `toolTimeoutMs`, `tokenBudget`, `roundTokenBudget`, `timeBudgetMs`, `staleReadInvalidation`, `maxAutoRetries`, `maxParallelTools`, `contextWindow`, `maxOutputTokens`, `images`, `screenshot{renderer}`, `capabilities{focus,skills,memory,verify,domInspect,pageContext,domEdit,draftWrite,automation,agentCompression}`, `subagent{enabled,allowedTools,systemPrompt,temperature,maxTokens,skills,llm,maxDepth,maxParallel,timeoutMs,thinkingMode}`, `subagents`, `verify{maxAttempts,adversarial}`, `humanConfirm`, `approval{tools,remember,timeoutMs,preview,previewWrite}`, `checkpoint`, `mcp`, `contextOptions{recallTopK}`, `contextPreset`, `summaryLlm`, `titleLlm`, `autoTitle`, `summaryTemperature`, `summaryMaxTokens`, `summaryTimeoutMs`, `decisionTimeoutMs`, `decisionMaxTokens`, `streaming`, `dialog`, `i18n`, `hostWatch`, `proposals` | — | 阶段 2 随 `normalizeOptions` 改读 v5 键整体重写:表驱动用例的 4.x 键入参全部要换;静态门禁(下游零直读)原样保留,白名单与透传入口名单按新入口签名复核 |
| sec-16.ts | humanConfirm 中间件(LLM 主动征询:request_human_confirmation) | — | — |  |
| sec-17.ts | checkpoint 中间件(会话级回滚:save/list/restore + 自动存档中间件) | — | — |  |
| sec-18.ts | createWriteBackCheck(写后读回验证,单主对象) | — | — |  |
| sec-19.ts | 页面标题 | — | — |  |
| sec-20.ts | 模型能力自适应 + token 估算 + offload 阈值 | — | — |  |
| sec-21.ts | 压缩预设档位 resolveContextOptions | — | — |  |
| sec-22.ts | 树形(递归 children)声明与读写(单主对象) | — | — |  |
| sec-23.ts | 安全:merge 原型污染 + jsonPath 边界 | — | — |  |
| sec-24.ts | trimMemoryMessagesImpl(内存轮数上限裁剪:旧摘要合并,防逐级丢失) | — | — |  |
| sec-25.ts | DeepSeek-v4 长 tool-call 链下退化的 DSML / tool 段标记(实测 ?deep=1 暴露,此前漏匹配致静默截断) | — | — |  |
| sec-26.ts | 乐观锁(3.32 单旋钮:conflictWatchFields 为是否校验的唯一依据,expectedHash 已废弃)—— | — | — |  |
| sec-27.ts | 代理连接模块(proxy 代理模式 / direct 直连模式)——防 apiKey 泄露 | — | — |  |
| sec-28.ts | 页面标题 | — | — |  |
| sec-29.ts | memory 动态化 | — | — |  |
| sec-30.ts | deepClone:深拷贝独立 | — | — |  |
| sec-31.ts | 用户名 | — | — |  |
| sec-32.ts | contextIndex | — | — |  |
| sec-33.ts | vfs JSON 工具(vfs_json_read / vfs_json_patch / vfs_write jsonString) | — | — |  |
| sec-34.ts | sec-34:自适应规划(add-adaptive-planning) | — | — |  |
| sec-35.ts | sec-35:mission 任务目标锚定(revive-mission-anchor Phase 1) | — | — |  |
| sec-36.ts | sec-36:宿主动作 actions + DOM 读取纯函数 domToStructure + DOM 检视工具族(dom_search/dom_info) | — | — |  |
| sec-37.ts | sec-37:大 schema 分层披露(add-schema-tiered-disclosure) | — | — |  |
| sec-38.ts | sec-38:跨压缩工作记忆(revive-cross-round-working-memory Phase 1) | — | — |  |
| sec-39.ts | sec-39:环境探查工具 inspect_env + safeSerialize + getEnvSummary(排查调试默认工具) | — | — |  |
| sec-40.ts | sec-40:useChat loading 中排队续跑 + 撤销/修改(修"生成中回车输入丢失"bug) | — | — |  |
| sec-41.ts | sec-41:draft_write / draft_commit(分块构建超大 JSON)+ commitSetToBind 纯函数 | — | — |  |
| sec-43.ts | sec-43:structured-todos-tier(Phase 2 层级依赖) | — | — |  |
| sec-44.ts | sec-44:subagent-writable(Phase 2 子 agent 写权限 + path guard) | — | — |  |
| sec-45.ts | proxyLlm direct 生产安全闸(throwOnDirectInProduction)—— 防 apiKey 泄露 | — | — |  |
| sec-46.ts | ① 代码围栏内的 <invoke> 示例 → 剥离围栏后不解析(null,不当真执行) | — | — |  |
| sec-47.ts | 无重名 → 全保留,零 collisions | — | — |  |
| sec-48.ts | sec-48:createSerialRunner 串行化运行器(P1-2,arch-review) | — | — |  |
| sec-49.ts | sec-49:deriveTitle 会话标题自动生成(session-history,首条 user 截取) | — | — |  |
| sec-50.ts | context-inspector:analyzeContext 纯函数(分类切分 + token 估算) | — | — |  |
| sec-51.ts | sec-51:Markdown 安全纯函数(主流程审查 P0-2) | — | — |  |
| sec-52.ts | sec-52:useChat.reset() 会话切换状态收口(主流程审查 P1-b) | — | — |  |
| sec-53.ts | LLM 构造工厂 constructLlm(Anthropic 开箱:provider 抽离,openai 同步 / anthropic 动态 import) | — | — |  |
| sec-54.ts | 上下文聚焦 focus 中间件(focus-context:目标/视野/范围三层收敛;wrapToolCall 写越界 PATH_DENIED) | — | `getFocus` |  |
| sec-55.ts | sec-55:harden-context-resilience Phase 1(上下文健壮性地基) | — | — |  |
| sec-56.ts | sec-56:focus-auto-switch Phase 1(usageHints focus 引导) | — | — |  |
| sec-57.ts | sec-57:focus-auto-switch Phase 2(focus 持久化 · storage kind 往返) | — | — |  |
| sec-58.ts | sec-58:placeholder-protected-read-write Phase 1(受保护资源基础设施) | — | — |  |
| sec-59.ts | sec-59:placeholder-protected-read-write Phase 2(freeze 接入 dataOps) | — | — |  |
| sec-60.ts | sec-60:placeholder-protected-read-write Phase 3(verbatim + 资源池生命周期) | — | — |  |
| sec-61.ts | sec-61:placeholder-protected-read-write Phase 4(跨压缩 pin) | — | — |  |
| sec-62.ts | sec-62:agent-driven-compression Phase A(触发预检 + 决策 schema 纯函数) | — | — |  |
| sec-63.ts | sec-63:agent-driven-compression Phase B(inspect_context 工具) | — | — |  |
| sec-64.ts | sec-64:agent-driven-compression Phase C(summaryLlm.decide 两段式工具循环) | — | — |  |
| sec-65.ts | sec-65:agent-driven-compression Phase D(compress 决策改造) | — | — |  |
| sec-66.ts | sec-66:chatContext(ChatDialog 拆分枢纽)逻辑 | — | — |  |
| sec-67.ts | sec-67:capability-packs(专用子 agent 工厂 + 子 agent 架构扩展) | — | — |  |
| sec-68.ts | sec-68:子 agent 观察层(subagent-observability) | — | — |  |
| sec-69.ts | sec-69:fix-hang-and-feedback(挂起与反馈)单元层 | — | — |  |
| sec-70.ts | sec-70:fix-main-sub-isolation(主×子协同隔离)单元层 | — | — |  |
| sec-71.ts | sec-71:fix-data-integrity(会话生命周期完整性 + 白名单深投影 + 压缩/渲染性能)单元层 | — | — |  |
| sec-72.ts | sec-72:HTML 格式校验(tools/htmlValidate + createHtmlSubagent 校验链) | — | — |  |
| sec-73.ts | sec-73:code-as-data-asset 阶段 A —— read 大文本字段摘要(主 scope 标记驱动) | — | — |  |
| sec-74.ts | sec-74:code-as-data-asset 阶段 B —— __pgId 注入(extend schema + afterWrite 联动) | — | — |  |
| sec-75.ts | sec-75:code-as-data-asset 阶段 C —— createCodeAssetMiddleware checkout/commit 钩子(单模式核心) | — | — |  |
| sec-76.ts | sec-76:agent 自感知预算(context-economy-phase2 阶段 C;A1 后 token 维度 = 纯函数持续注入) | — | — |  |
| sec-77.ts | sec-77:组件锁与同组件单委派互斥(parallel-subagent-delegation 第二批) | — | — |  |
| sec-78.ts | sec-78:team-review-hardening 阶段 A/B —— 写能力标注单一真相源 + __pgId 补齐全写路径 | — | — |  |
| sec-79.ts | sec-79: 团队审查加固(D 段 - 沙箱静态扫描 + 环境探查脱敏) | — | — |  |
| sec-80.ts | sec-80:team-review-hardening 阶段 E(E1-E5 行为批) | — | — |  |
| sec-81.ts | 对话框图标自定义(dialog.icons 局部覆盖默认 emoji;用户实测诉求:默认 🤖/🎯 与业务品牌不符) | — | — |  |
| sec-82.ts | round2-review-hardening 修复锁(A2/A3/A4):主栈 scope token / query+get 大文本摘要 / 失败读不刷基线 | — | — |  |
| sec-83.ts | 对话框文案集(顶层 i18n:{ locale, messages };openspec 2026-08-16-dialog-i18n Phase 1 + Phase 2;3.22 两键合并为 i18n 配置组) | — | — |  |
| sec-85.ts | 图片输入(image-input-vision Phase 1)—— 纯函数域自测: | — | — |  |
| sec-86.ts | sec-86 —— baseline-guard 基线守卫白盒单测(editor_fangzhou「自冲突」根因修) | — | — |  |
| sec-87.ts | sec-87 —— 诊断报告聚合(diagnostics)白盒单测 | — | — |  |
| sec-88.ts | sec-88 —— conflictWatchFields 白名单监听 + 默认不检测(3.32 opt-in 翻转;editor_fangzhou 频繁误报根因修) | — | — |  |
| sec-89.ts | sec-89 —— 指令执行力增强(instruction-adherence):完结门禁 + 问句意图守卫 | — | — |  |
| sec-90.ts | sec-90 —— applyThinkingMode 纯函数(subagent-thinking-mode-lock 核心;output-quality-uplift 批) | — | — |  |
| sec-91.ts | sec-91 —— 会话恢复提示(resume-notice):恢复非空历史后首轮注入「数据可能已变,先核实」 | — | — |  |
| sec-92.ts | sec-92 —— path-scoped-validation(write 校验局部化:兄弟脏数据不株连) | — | — |  |
| sec-93.ts | sec-93 —— 方案确认留痕(save-and-plan-gates 3c:lastPlanConfirmation) | — | — |  |
| sec-94.ts | sec-94 —— measureWriteScale 写触达量纲(原 bulk-change-guard 的量纲函数) | — | — |  |
| sec-95.ts | sec-95 —— imperative-zero-tool-gate 纯函数(操作祈使判定 + 事实清单 + 零等效写判定) | — | — |  |
| sec-98.ts | sec-98:stale-read-invalidation Phase 0(写成功判定 isSuccessfulWriteResult) | — | — |  |
| sec-99.ts | sec-99:stale-read-invalidation Phase 1(readInvalidation 纯函数白盒) | — | — |  |

### e2e(tests/e2e/*.mjs = 47 个模块 + _helpers / _stub-model 2 个共享桩;49 个)

| 文件 | 模块说明 | 旧配置键 | 待改名接口 | 迁移去向 |
|---|---|---|---|---|
| _helpers.mjs | e2e 共享:环境 stub / 断言工厂 / 常用配置 | `capabilities{fetch,planning,vfs,skills,summarization,memory,subagent}` | — |  |
| _stub-model.mjs | stub BaseChatModel —— node e2e 运行时测基建:可控响应队列驱动真实 agent ReAct 循环(不发 HTTP) | — | — |  |
| action-semantics.mjs | action-host-semantics:宿主 action 语义标记(readsHostState / deferredWrite) | `ui`, `llm`, `id`, `storage`, `tools`, `actions`, `onEvent`, `capabilities`, `autoTitle` | — |  |
| agent-compression.mjs | agent-driven-compression:capabilities.agentCompression 开关 + requires summarization + 导出可用 + 装配不崩 | `ui`, `llm`, `id`, `storage`, `maxMemoryRounds`, `capabilities{summarization,agentCompression}`, `contextOptions`, `summaryLlm`, `autoTitle` | — |  |
| authorization-surface.mjs | fix-authorization-surface e2e:子 agent 授权面运行时验证(真跑 ReAct 循环,stub model 驱动) | `ui`, `llm`, `id`, `storage`, `tools`, `skills`, `memory`, `data`, `permissions`, `capabilities{vfs}`, `subagents`, `approval{tools,humanConfirmTool,preview,previewWrite}` | — |  |
| auto-title.mjs | autoTitle 标题路径(F0c 2026-09-10,拆分前置):storage.mjs 已有「LLM 标题写-读时序」+「unmount 迟到守卫」 | `ui`, `llm`, `id`, `storage`, `capabilities`, `titleLlm`, `autoTitle` | `listSessions` |  |
| automation.mjs | automation(Phase 4 无人值守自动化):capabilities.automation 反映 + budget 中间件装载 + batch API + 配置项 + opt-in 边界 | `ui`, `llm`, `id`, `storage`, `session{id}`, `tools`, `data`, `conflictPolicy`, `conflictWatchFields`, `onEvent`, `tokenBudget`, `timeBudgetMs`, `maxAutoRetries`, `capabilities{planning,subagent,automation}`, `approval{tools,timeoutMs}`, `checkpoint`, `autoTitle` | `hook` |  |
| boundary.mjs | 边界:checkpoint 空操作 / messages 初始 / id 不传 warn / mount 重复 + unmount 后 inspect | `ui`, `llm`, `id`, `storage`, `maxToolRounds`, `capabilities` | `setLlm` |  |
| capability-packs.mjs | 能力包(createRagSubagent / createHtmlSubagent 专用子 agent)+ 子 agent 架构扩展(allowedTools/middleware/summarization/vfsWrite) | `ui`, `llm`, `id`, `storage`, `tools`, `data`, `middleware`, `maxParallelTools`, `capabilities{fetch,planning,skills,summarization,memory}`, `subagent{timeoutMs}`, `subagents` | `hook` |  |
| conflict.mjs | 乐观锁冲突人工介入:pendingConflict / resolveConflict 暴露 + onConflict 机制 | `ui`, `llm`, `id`, `storage`, `tools`, `data`, `conflictPolicy`, `conflictWatchFields`, `onEvent`, `maxParallelTools`, `capabilities{fetch,planning,skills,summarization,memory}` | `hook` |  |
| context-economy.mjs | context-economy-phase2:上下文经济性二阶段 e2e | `ui`, `llm`, `id`, `storage`, `tools`, `maxToolRounds`, `roundTokenBudget`, `contextWindow`, `capabilities`, `contextOptions{promptSoftCapTokens}`, `autoTitle` | — |  |
| custom-injection.mjs | 自定义注入:tools(source=user) / middleware / skills + memory / 配置项可传 / llm 配置 | `ui`, `llm`, `id`, `storage`, `augmentSystem`, `tools`, `skills`, `skillStorage`, `memory`, `data`, `middleware`, `vfs{maxBytes}`, `onAudit`, `maxMemoryRounds`, `maxRetries`, `maxParallelTools`, `capabilities{fetch,planning,vfs,skills,summarization,memory,subagent}`, `contextOptions{preserveLastToolResults}`, `autoTitle` | `hook` |  |
| data-slots.mjs | data:schema 类型(8 种字段)+ 嵌套字段 + 空 / 不传 | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{fetch,planning,skills,summarization,memory,subagent}` | — |  |
| diagnostics.mjs | 诊断报告导出(sdk.exportDiagnostics):完整日志文件一键复制交排查(editor_fangzhou 实测需求) | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{dataOps,fetch,planning,skills,summarization,memory}` | — |  |
| dom-edit.mjs | dom-edit(capabilities.domEdit):条件注入 / requires 归一 / ReAct 全链(dom_edit 落地 + dom_restore 回滚)/ usageHints 引导 | `ui`, `llm`, `id`, `storage`, `tools`, `capabilities{dataOps,domInspect,domEdit}`, `autoTitle` | `hook` |  |
| dynamic-register.mjs | 单主对象:setData / getData + inspect().data 同步 + dataOps 关闭 no-op | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{dataOps}` | — |  |
| eval-toolkit.mjs | eval-toolkit:真 LLM 回归判定核导出面(2026-09-04;openspec/changes/2026-09-03-eval-toolkit) | `ui`, `llm`, `id`, `storage`, `data`, `capabilities` | — |  |
| events.mjs | 事件:hook 返回取消函数 / onEvent + hook 联动 / 多监听器 + off 重复调用安全 | `ui`, `llm`, `id`, `storage`, `data`, `onEvent`, `capabilities{vfs,draftWrite}`, `approval{tools,remember,timeoutMs}`, `autoTitle` | `hook` |  |
| evidence-audit.mjs | evidence-audit e2e:evidence 审计门禁 A2 + A1 rider(stub model 驱动真 ReAct) | `ui`, `llm`, `id`, `storage`, `tools`, `data`, `capabilities{fetch,vfs,skills,summarization,memory,subagent}` | — |  |
| exports.mjs | 导出项:完整导出(39+ 函数/组件) + 工具函数可用(isQuotaError/estimateTokens/jpEval/searchJson) + source=builtin | `container`, `ui`, `llm`, `id`, `storage`, `data`, `capabilities{planning,missionAnchor,workingMemory,focus,inspectEnv,vfs,skills,summarization,memory,subagent,contextInspector}` | — |  |
| focus.mjs | focus 上下文聚焦:setFocus/getFocus/clearFocus API + inspect().focus + set_focus/clear_focus 工具 + capabilities.focus | `ui`, `llm`, `id`, `storage`, `data`, `onEvent`, `capabilities{fetch,planning,focus,skills,summarization,memory,subagent}`, `subagents`, `autoTitle` | `getFocus`, `setLlm` |  |
| full-stack.mjs | full-stack(三面组合回归):大 JSON 读写/冲突检测 × HTML 生成委派 × DOM 读写/视觉工具,拼进同一实例验证共存。 | `ui`, `llm`, `id`, `storage`, `data`, `conflictWatchFields`, `screenshot{renderer}`, `capabilities{dataOps,fetch,planning,skills,summarization,memory,subagent,domInspect,domEdit}`, `subagents`, `autoTitle` | — |  |
| hang-feedback.mjs | fix-hang-and-feedback e2e:挂起有界收口 + 可见性(真跑顶层 send/batch/mount,stub model 驱动) | `ui`, `llm`, `id`, `storage`, `tools`, `skills`, `memory`, `data`, `vfs`, `conflictWatchFields`, `onEvent`, `maxToolRounds`, `streamStallMs`, `streamMaxDurationMs`, `toolTimeoutMs`, `capabilities{dataOps,fetch,planning,skills,summarization,memory,subagent}`, `approval{tools,remember,timeoutMs}`, `mcp`, `autoTitle` | `hook` |  |
| headless-subpath.mjs | headless 子路径(page-agent-sdk/headless):纯核心产物 page-agent-sdk.headless.js | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{planning,vfs,skills,summarization,memory,subagent}` | — |  |
| host-integration.mjs | host-integration-contract S2:宿主变更驱动的页面读失效(notifyHostChange) | `ui`, `llm`, `id`, `storage`, `tools`, `data`, `capabilities{domInspect}`, `autoTitle` | — |  |
| host-watch.mjs | auto-host-watch:hostWatch 声明式自动报案(node e2e:fake window 事件源注入)+ 服务端 no-op 反射 | `ui`, `llm`, `id`, `storage`, `tools`, `capabilities`, `autoTitle`, `hostWatch` | — |  |
| images.mjs | images 图片输入(image-input-vision Phase 1):多模态直发 content parts / 非 vision 诚实拒 / describe 旁路转述注入 / | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{fetch,planning,skills,summarization,memory,subagent}`, `autoTitle` | `hook` |  |
| inspect.mjs | inspect 反映配置:tools / middleware / id / model / subagent / verify / mcp / 初始状态 | `ui`, `llm`, `id`, `storage`, `augmentSystem`, `tools`, `memory`, `data`, `maxPlanRevisions`, `capabilities{dataOps,fetch,planning,missionAnchor,workingMemory,focus,inspectEnv,vfs,skills,summarization,memory,subagent,verify,domInspect,draftWrite,contextInspector}`, `subagent{allowedTools,maxDepth,maxParallel}`, `subagents`, `verify{enabled,maxAttempts,adversarial}`, `mcp`, `contextPreset`, `autoTitle` | `afterRound`, `hook`, `inspectContext`, `setLlm` |  |
| instruction-adherence.mjs | instruction-adherence e2e:完结门禁 + 问句意图守卫(stub model 驱动真 ReAct) | `ui`, `llm`, `id`, `storage`, `tools`, `data`, `capabilities{fetch,vfs,skills,summarization,memory,subagent}` | `hook` |  |
| legacy-subpath.mjs | legacy 子路径(page-agent-sdk/legacy):es2017 全量打包产物 page-agent-sdk.legacy.js | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{planning,vfs,skills,summarization,memory,subagent}` | — |  |
| llm-provider.mjs | LLM provider 配置(Anthropic 开箱):provider 字段 + constructLlm + setLlm 同步契约 | `ui`, `llm`, `id`, `storage`, `contextWindow`, `capabilities{subagent}`, `subagents`, `autoTitle` | `setLlm` |  |
| main-sub-isolation.mjs | fix-main-sub-isolation e2e:主×子协同隔离运行时验证(真跑 ReAct 循环,stub model 驱动) | `ui`, `llm`, `id`, `storage`, `skills`, `memory`, `data`, `conflictWatchFields`, `onEvent`, `capabilities{vfs}`, `subagent{maxParallel,timeoutMs}` | — |  |
| mcp.mjs | MCP 真实 e2e:spawn 真实 mock MCP server(StreamableHTTP)走完整链路 —— connectMcp 握手 → 工具注入 → | `ui`, `llm`, `id`, `storage`, `data`, `capabilities`, `mcp` | `hook` |  |
| memory-architecture.mjs | memory-architecture-fixes:agent 长短期记忆链路数据完整性(顶层运行时集成) | `ui`, `llm`, `id`, `storage`, `session{id}`, `memory`, `data`, `middleware`, `capabilities{memory}`, `checkpoint`, `autoTitle` | — |  |
| model-text-i18n.mjs | model-text-i18n e2e:模型可见文本跟随 i18n.locale(装配层 + 门禁 + 子 agent 栈,真跑 ReAct 循环 stub 驱动) | `ui`, `llm`, `id`, `storage`, `data`, `images`, `capabilities{fetch,planning,focus,inspectEnv,vfs,skills,summarization,memory,subagent,domInspect,domEdit,draftWrite}`, `subagents`, `checkpoint`, `autoTitle`, `i18n` | — |  |
| presets.mjs | presets:三预设(pageBuilder/researcher/minimal)spread mount 成功 + minimal 反映精简 | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{fetch,planning,skills,summarization,memory}` | — |  |
| proposals.mjs | content-proposals:read/propose 通道装配 + ReAct 全链(ops 增量)+ 基底锚定 + 去重/替换 + 裁决闭环 + 谎报回灌 | `ui`, `llm`, `id`, `storage`, `capabilities`, `autoTitle`, `proposals` | `hook` |  |
| quote.mjs | quote 划词引用(page-quote)+ read_page 正文提取 + pageContext 页面锚点: | `ui`, `llm`, `id`, `storage`, `capabilities{dataOps,fetch,planning,skills,summarization,memory,subagent}`, `autoTitle` | — |  |
| resources.mjs | 受保护资源(精确值保护):data.resources 配置 → 资源工具暴露 + resourcesPin 中间件 + SDK API + 未配置不暴露 | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{vfs}` | — |  |
| screenshot.mjs | take_screenshot(page-screenshot):条件注入 + 分层图通道 + describe 旁路 + 事件富化。 | `ui`, `llm`, `id`, `storage`, `screenshot{renderer}`, `capabilities{dataOps,fetch,planning,skills,summarization,memory,subagent}`, `autoTitle` | `hook` |  |
| session-integrity.mjs | fix-data-integrity e2e:会话生命周期完整性运行时验证(真跑 createChatSdk 顶层) | `ui`, `llm`, `id`, `storage`, `shareContext`, `skills`, `memory`, `data`, `conflictWatchFields`, `capabilities{fetch,planning,vfs,skills,memory,subagent}`, `contextOptions{enableRecall,enableLLMSummary,contextWindow,windowRounds,summaryThresholdRounds}`, `summaryLlm`, `autoTitle` | — |  |
| size-budget.mjs | 体积预算真相源的行为测试(fix-stall-attribution-and-size-guard,2026-12-23) | — | — |  |
| stale-read-invalidation.mjs | stale-read-invalidation e2e:写驱动过期读失效(stub model 驱动真 ReAct + wrapModelCall 捕获请求消息) | `ui`, `llm`, `id`, `storage`, `data`, `middleware`, `staleReadInvalidation`, `capabilities{fetch,vfs,skills,summarization,memory}`, `subagents` | — |  |
| storage-server-backup-sync.mjs | server-backup-sync e2e(4.35.0): | `ui`, `llm`, `id`, `storage`, `session{id,autoResume,title}`, `capabilities{memory}`, `autoTitle` | `flushStorage`, `listSessions` |  |
| storage-sync.mjs | storage-backend-hardening e2e: | `ui`, `llm`, `id`, `storage`, `session{id}`, `onEvent`, `capabilities`, `autoTitle` | `afterRound`, `flushStorage`, `hook` |  |
| storage.mjs | 存储:switchSession(开/未开/指定 id) / 后端 session/local / 对象配置 / shareContext 开/关 | `ui`, `llm`, `id`, `storage`, `session{id,autoResume}`, `shareContext`, `skillStorage`, `data`, `onEvent`, `capabilities{skills}`, `autoTitle` | `listSessions` |  |
| subagents.mjs | 子 agent:预声明 subagents → middleware + 详细配置可传 | `ui`, `llm`, `id`, `storage`, `data`, `capabilities{fetch,planning,vfs,skills,summarization,memory,subagent}`, `subagents` | `getFocus` |  |
| systemprompt.mjs | systemPrompt 相关:默认 / 自定义覆盖 / 能力概述 / reliableWriteRules 拼接 | `ui`, `llm`, `id`, `storage`, `systemPrompt`, `appendReliableWriteRules`, `tools`, `skills`, `memory`, `data`, `middleware`, `capabilities{dataOps,planning,skills,memory,domInspect}`, `autoTitle` | — |  |
| thinking-mode.mjs | subagent-thinking-mode-lock e2e:思考深度锁定(output-quality-uplift 批;stub model 驱动真 ReAct) | `ui`, `llm`, `id`, `storage`, `capabilities{fetch,planning,vfs,skills,summarization,memory}`, `subagent{thinkingMode}`, `subagents` | — |  |

### browser(tests/browser/*.spec.ts;29 个)

| 文件 | 模块说明 | 旧配置键 | 待改名接口 | 迁移去向 |
|---|---|---|---|---|
| actions-demo.spec.ts | actions-demo(宿主动作 + 裁决回传):update_preferences(deferredWrite)→ 草稿面板 → 保存/放弃 → | — | — |  |
| common-path-failures.spec.ts | fix-common-path-failures:界面三条(排队附件 / 新建 skill 当轮可读 / 大图还原滚动) | — | `setLlm` |  |
| complex-demo.spec.ts | complex-demo: 真实复杂度(30 类型 + 70 实例) | — | — |  |
| customize-demo.spec.ts | customize-demo: headless 自建对话框 + 低代码 + 聚焦 | — | — |  |
| docs-demo.spec.ts | 划词引用 page-quote(docs-demo) | — | — |  |
| edit-resend.spec.ts | edit-resend: 编辑已发送消息重跑 | — | — |  |
| error-recovery.spec.ts | 错误恢复:写违反 schema → SCHEMA_INVALID 回灌 → 自纠 | — | — |  |
| header-labels.spec.ts | 顶部按钮自适应文字标签 | — | — |  |
| html-page-demo.spec.ts | html-page-demo 浏览器 E2E(createHtmlSubagent 单模式 code-as-data-asset) | — | — |  |
| human-confirm-demo.spec.ts | human-confirm-demo: 两层确认 | — | — |  |
| i18n.spec.ts | 国际化(i18n.locale / i18n.messages) | — | — |  |
| icons.spec.ts | 对话框图标自定义(dialog.icons) | — | — |  |
| images.spec.ts | 图片输入(image-input-vision) | — | `setLlm` |  |
| lifecycle.spec.ts | 生命周期:流式 unmount → abort 收口 + 重新 mount 无残留 | — | — |  |
| memory-sync-demo.spec.ts | memory-sync-demo(server-backup-sync):SDK createServerSyncStorage 正式入口 | — | — |  |
| multi-agent-demo.spec.ts | multi-agent-demo: 浮层层叠(Debug 抽屉 × drawer 聊天窗) | — | — |  |
| nested-demo.spec.ts | nested-demo: 嵌套子路径写 + 确认 gating + checkpoint 回滚 | — | — |  |
| page-demo.spec.ts | page-demo: read → write → read | — | — |  |
| perf-stress.spec.ts | UI 压力基准(MessageList 无虚拟化 + 思考流 + 大 markdown 消息;2026-08-28 性能定位用) | — | — |  |
| proposals-demo.spec.ts | proposals-demo(content-proposals):read → propose(增量 ops,baseHash 从上轮工具结果动态提取)→ | — | — |  |
| queue.spec.ts | queue: 生成中排队 + 撤销/修改 | — | — |  |
| quick-actions.spec.ts | 快捷指令 quickActions(ui-quick-wins Q1) | — | — |  |
| quick-ask-demo.spec.ts | quick-ask-demo: 选区一次性问答(无历史 headless) | — | — |  |
| rag-demo.spec.ts | rag-demo: memory 异步注入链路 | — | — |  |
| render-check.spec.ts | render-check 浏览器 E2E(真沙箱 iframe;2026-08-24) | — | — |  |
| scrollbar.spec.ts | 滚动条优化(OverlayScrollbars + 细条兜底) | — | — |  |
| session-transfer.spec.ts | 会话导出/导入 sessionTransfer(ui-quick-wins Q2) | — | — |  |
| streaming-false.spec.ts | streaming:false 路径(P2#9 改走 core.stream 包装) | — | — |  |
| xss-sanitize.spec.ts | xss-sanitize: Markdown sanitize 真行为(P0-2) | — | — |  |

### runtime(tests/runtime/**/*.{mjs,ts},真 LLM 套件与夹具;18 个)

| 文件 | 模块说明 | 旧配置键 | 待改名接口 | 迁移去向 |
|---|---|---|---|---|
| _real-llm-lib.mjs | 真 LLM 回归共享库(real-llm-framework):三套浏览器路径脚本(uispec/rag/parallel)的公共基础设施。 | — | `hook` |  |
| complex-ops-real-llm.mjs | complex-demo 调整/修改操作真 LLM 实测(deepseek v4 flash,Anthropic 协议组 VITE_ANTHROPIC_*) | — | — |  |
| docs-qa-real-llm.mjs | docs-qa 真 LLM 套件(host-integration-contract A10):4.15-4.17「宿主页面伴随」线 | — | — |  |
| draft-real-llm.ts | draft-write-commit 真 LLM 实测(非 mock) | `ui`, `llm`, `systemPrompt`, `data`, `maxToolRounds`, `capabilities{vfs,domInspect,draftWrite}` | `hook` |  |
| section-fixture-main.ts | section-orchestrator initialPage 双臂 fixture(section-orchestrator 真 LLM 门禁专用) | `llm`, `id`, `storage`, `systemPrompt`, `data`, `maxToolRounds`, `dialog` | — |  |
| image-input-real-llm.mjs | image-input 识图转述旁路真 LLM 实测(modelverse deepseek-v4-flash-vision-exp + 主模型 deepseek-v4-flash-sg) | — | — |  |
| maliang-real-llm.ts | 码良级任务真 LLM 实测(#57,非 mock) | `ui`, `llm`, `systemPrompt`, `data`, `maxToolRounds`, `capabilities{fetch,planning,missionAnchor,workingMemory,vfs,draftWrite}`, `contextPreset` | — |  |
| modes-real-llm.mjs | 真 LLM 实测:三档判档(快速/方向闸/详细)+ Q5e 剩余项(墙钟并行/人工并发 keep_external) | — | — |  |
| page-demo-real-llm.mjs | 真 LLM 嵌套场景回归(page-demo,Playwright 浏览器路径)—— 瀑布流/轮播/卡片嵌套 + 纯代码组件 | — | `hook` |  |
| parallel-delegation-real.mjs | 真 LLM 复验:同轮并行委派是否实际发生(P3d,第二批组件锁的前置证据) | — | — |  |
| proposals-real-llm.mjs | proposals 真 LLM 套件(content-proposals 校准):增量 ops 提案的 token 经济性 + 链路正确性 + 诚实性。 | — | — |  |
| quality-compare-real-llm.mjs | 真 LLM 质量对比验收(output-quality-config Phase 3):同 prompt 跑新旧配置各 N 轮,量化质量 uplift。 | — | — |  |
| rag-demo-real-llm.mjs | rag-demo 四模式真 LLM 回归(Playwright 浏览器路径;Anthropic 协议 modelverse) | — | — |  |
| real-llm.mjs | 真 LLM 回归统一入口(npm run test:real)—— real-llm-framework | — | — |  |
| render-check-real-llm.mjs | render-check 真 LLM 实测(deepseek v4 flash)—— 坏 script 自检-修复-复检闭环 | — | — |  |
| section-orchestrator-real-llm.mjs | section-orchestrator initialPage 双臂真 LLM 实测(deepseek v4 flash) | — | — |  |
| subtree-real-llm.mjs | subtree-summary + 守卫 + orchestrator 真 LLM 实测(deepseek v4 flash) | — | — |  |
| uispec-real-llm.mjs | 真 LLM 全场景回归(Playwright 浏览器路径,仓库版)—— 模拟真实用户操作流,尽量发现问题 | — | — |  |

— 生成自 scripts/test-inventory.mjs;MIGRATION_MAP 顶层 66 键 / 嵌套 69 键;文件 246 个;回填「迁移去向」1 条。
