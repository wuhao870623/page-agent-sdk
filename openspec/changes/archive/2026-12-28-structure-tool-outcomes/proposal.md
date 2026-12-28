# Proposal

## Why

工具结果是 harness 里「这一步到底做成了没有」的唯一载体,但它只有 `content` 和 `status` 两个字段:成败信息靠 `ERROR:` 前缀字符串传递,框架内部全靠嗅探。2026-12 的全项目评审与架构调研把它定位成多轮补丁式修复的共同根因。

- **嗅探误伤**:`writeGate` 用 `includes('未写入')` 判写成败,而 write 的成功回执会回显数据的前 600 字符 —— 数据里只要出现「未写入」三个字,成功的写就被判成失败,而且有粘性(评审报告 #46)。后果是写后读失效不触发、零工具门禁少计成功写、evidence 审计漏路径。
- **嗅探漏判**:dataOps 的业务失败(`SCHEMA_INVALID` / `PATH_DENIED` / `VERSION_CONFLICT`…)是 `return toolError(...)`、`status` 仍是 `done`,而连续写失败计数只认 `status === 'error'`,「同一路径已连续写失败」的提醒对最常见的失败形态永不触发(报告 #49)。
- **协议不统一,四个版本各补一处**:4.9.1 被拒委派没有 `ERROR:` 前缀致计数失明;4.26.1 `CONTENT_READ_FAILED`(实测模型对同一句裸字符串原样重调 5 次);4.26.2 `ACTION_FAILED`;以及至今仍在的「`spawn_agents` 全部失败的结果不带前缀,被零工具门禁计成等效写」。每次都是把一处产出改成 `ERROR:`,消费侧继续嗅探。
- **产出侧没有唯一入口**:`toolError()` 在 7 个文件里使用,但 `screenshot.ts` / `domEdit.ts` / `domTool.ts` 手拼 `'ERROR: '` 前缀,`fetchDoc.ts` / `domTool.ts` / `proposals.ts` / `mcp/client.ts` 返回无前缀的中文串。

调研清点(行号为 2026-12-24):嗅探 9 处、分布在 7 个文件 —— `harness/writeGate.ts:36,40`、`harness/delegateNudge.ts:185-186`(与 writeGate 重复同一判定)、`harness/verify.ts:99,206`、`harness/createAgent.ts:1244,1286`、`sdk/createChatSdk.ts:354`、`sdk/subtreeGuard.ts:95`、`tools/dataOps.ts:1453`。

## What Changes

- **工具结果带结构化成败字段**:`ToolExecResult` 增加可选的 `outcome`(`{ ok, code?, written? }`),在唯一归一点产生 —— 工具没有显式上报时,由现有的 `ERROR:` 协议和抛错机械派生。`status` 与 `content` 的现有语义不变。
- **框架内消费点一律读字段**:上表 9 处嗅探改为读 `outcome`,`delegateNudge` 不再重复 writeGate 的判定。
- **写工具精确上报**:`written` 只在数据真的被改了的时候为真(dryRun、保留外部修改、被拒都为假);没有上报的写工具按 `ok` 推定。
- **内置工具的业务失败统一经共享错误助手产出**:三个手拼前缀的文件改走 `toolError()`(消息文本逐字不变);四个返回裸中文串的文件给出错误码;`spawn_agents` 全部失败时结果带 `ERROR:` 结构。
- 定级 **minor**:`ToolExecResult` 是对外类型,新增字段属加法;三个裸串产出的 LLM 可见文本会变,属有意修复。

## Capabilities

### New Capabilities

- `tool-outcome-metadata`: 工具结果的结构化成败元数据 —— 唯一派生点、消费点只读字段、错误产出统一入口、写工具的 `written` 口径。

### Modified Capabilities

(无。)

## Impact

- **代码**:`harness/middleware.ts`(类型)、`harness/createAgent.ts`(归一点与 3 处消费)、`harness/writeGate.ts`、`harness/delegateNudge.ts`、`harness/verify.ts`、`sdk/subtreeGuard.ts`、`sdk/createChatSdk.ts`、`tools/dataOps.ts`(写返回点上报 + 批量查询的逐条判定)、`tools/toolError.ts`(上报辅助)、产出侧 7 个文件、`harness/subagent.ts`(`spawn_agents` 全失败)。
- **公共面**:`ToolExecResult.outcome`(加法),`types/index.d.ts` 与 `types/headless.d.ts` 同步;中间件作者可以直接读字段。
- **测试**:selftest 新模块(派生规则、推定规则、消费点等价表);e2e 三条纠偏的回归(#46 / #49 / `spawn_agents`);迁移产出的文本冻结锁。
- **不做**:不改 `status` 的语义(返回 `ERROR:` 字符串的工具调用 `status` 仍是 `done`);不改 dataOps 既有回执文案(sec-54 的负向断言锁着「未写入 / 无需删除」这些活性词);不向上报辅助导出公共 API(集成方需要时再加);`ToolCallContext`、事件载荷不动。
- **后续**:`enforce-write-authorization` 以本 change 的 `outcome` 为前置(守卫要读结构化结果)。
