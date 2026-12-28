# Design

## Context

动机见 proposal.md「Why」。塑造方案的事实(2026-12-24 核对):

- `ToolExecResult` 只有 `{ content: string; status: 'done' | 'error' }`(`harness/middleware.ts:77-80`),且已投射到 `types/index.d.ts` 与 `types/headless.d.ts`。
- `coreExecTool` 的归一在 `harness/createAgent.ts` 约 858-866 行:工具返回非字符串就 `JSON.stringify`,随后做大结果外存,一律 `status: 'done'`;只有抛错和看门狗超时才给 `status: 'error'`。也就是说返回 `ERROR:` 字符串的调用 `status` 是 `done`。
- 守卫类中间件(`permissions` / `focus` / `componentLock` 的写守卫)在 `wrapToolCall` 里直接返回 `{ content, status: 'error' }`,不经过 `coreExecTool` 的归一段。所以归一点不能放在 `coreExecTool` 里,要放在**洋葱外层、结果回到执行器的地方**。
- 9 处嗅探点里,7 处是 `startsWith('ERROR:')`,2 处是 `includes('未写入')` / `includes('无需删除')`,1 处是 13 个词的关键词正则(`verify.ts:99`)。
- dataOps 的写回执分三类文本:成功(回显当前值)、dryRun(「未实际写入」)、冲突保留外部(「已保留外部修改(未写入)」)。`writeGate` 靠后两类里的活性词判「没写」—— 这正是数据里含「未写入」时误判的原因。
- `delegateNudge.ts:185-186` 把 `writeGate` 的判定重写了一遍。
- 产出侧:`toolError()` 在 7 个文件使用;`screenshot.ts`(9 处)、`domEdit.ts`(7 处)、`domTool.ts`(5 处)手拼 `'ERROR: '`;`fetchDoc.ts`、`domTool.ts:508`、`proposals.ts`(3 处)、`mcp/client.ts:62` 返回无前缀中文。

## Goals / Non-Goals

**Goals:**

- 成败判定在框架内只有一种做法:读 `outcome`。
- 迁移过程做到可证零漂移:语义一一对应的消费点行为不变,文本冻结有测试锁。
- 三处已知的嗅探错判(#46、#49、`spawn_agents` 全失败)被纠正并有回归用例。

**Non-Goals:**

- **不改 `status` 的语义。** 把 `ERROR:` 回执改成 `status: 'error'` 会波及 UI 的错误样式、事件载荷和一批现有断言,而 `outcome` 已经足够表达成败。
- **不改 dataOps 的回执文案。** sec-54 的负向断言与 tool-call-economy 的静态锁都盯着这些活性词。
- **不做工具结果的通用元数据总线。** 只加成败这一个字段;耗时、路径等元信息不进 `outcome`。
- **不导出上报辅助的公共 API。** 框架内部先用;集成方有需要再作为加法导出。

## Decisions

### D1 · 归一点放在执行器收口处,而不是 `coreExecTool`

- **做法**:在工具调用结果回到执行器的地方加一个纯函数 `withDerivedOutcome(result)`:`outcome` 已存在则原样返回;否则 `status === 'error'` 或 `content` 以 `ERROR:` 开头 → `{ ok: false, code }`,其余 → `{ ok: true }`。抛错、超时、工具不存在在各自的产生点直接给出带码的 `outcome`。
- **为什么**:守卫中间件短路返回的结果不经过 `coreExecTool`,归一点放在里面会漏掉一整类结果。
- **`ERROR:` 里的错误码怎么取**:截取前缀后的 JSON 取 `error` 字段;解析失败时 `code` 省略、`ok` 仍为假。只看开头一小段,不受大结果外存影响(外存发生在归一之前,但前缀不会被截掉)。

### D2 · 精确上报走一个识别得出的返回形态

- **做法**:共享助手旁加 `withToolOutcome(content, outcome)`,返回 `{ __pgToolOutcome, content }`。`coreExecTool` 在 `JSON.stringify` 之前识别这个形态,取出 `content` 与 `outcome`。
- **为什么不用别的方式**:工具的返回值类型是字符串,直接改类型会波及所有工具与中间件;用 `String` 子类挂属性会被 `typeof` 判成对象而进 `JSON.stringify`。识别一个固定键最局部。
- **谁用得上**:目前只有 dataOps 的写返回点(成功、dryRun、冲突保留外部)。其余写工具不上报,走推定。

### D3 · `written` 的判定规则:显式优先,缺省推定

```
写工具且 outcome.written === true → 已写
写工具且没上报 written            → 按 outcome.ok 推定
其余                               → 未写
```

- **推定的理由**:`defineTool` 创建的集成方工具也带写标注,它们不会上报 `written`;「调用成功即视为已写」是唯一合理的缺省。
- **与现状的差异**:现状靠活性词识别「没写」,新口径靠 dataOps 显式上报。对集成方工具,现状与新口径等价(成功回执里通常没有「未写入」)。
- `writeGate` 的函数签名不变(仍是 `isSuccessfulWriteResult(tool, args, result)`),`delegateNudge` 改为调用它,不再自带一份判定。

### D4 · 消费点迁移分两步:先机械等价,再纠偏

| 消费点 | 现状 | 改读 | 语义是否变化 |
|---|---|---|---|
| `subtreeGuard.ts:95` | `ERROR:` 前缀 | `!outcome.ok` | 不变 |
| `createChatSdk.ts:354` | `ERROR:` 前缀 | `!outcome.ok` | 不变 |
| `dataOps.ts:1453` | 逐条结果 `ERROR:` 前缀 | 逐条结果走同一派生函数 | 不变 |
| `createAgent.ts:1286` 被拒委派 | `ERROR:` 前缀 | `!outcome.ok` | `spawn_agents` 全失败改产出 `ERROR:` 后才被计入 |
| `createAgent.ts:1244` 连续写失败 | `status === 'error'` 或 `ERROR:` 前缀 | 写工具且 `!outcome.ok` | 纠偏:业务失败计入(#49) |
| `verify.ts:206` | 13 词关键词正则 | 写工具且 `!outcome.ok` | 纠偏:不再靠「不存在」这类词识别被拒 |
| `writeGate.ts:36,40` | `ERROR:` 前缀或活性词 | D3 规则 | 纠偏:数据含活性词不再误判(#46) |
| `delegateNudge.ts:185-186` | 重复 writeGate | 调用 `writeGate` | 不变 |

- 第一步(前四行)行为不变,可以一次性迁移并用表驱动断言锁住「新旧判定在既有用例上逐一相同」。
- 第二步(后四行)每一处先移植评审复现为红用例,再改判定。
- `verify.ts:99` 的关键词正则迁移后删除;`WRITE_REJECTED_RE` 没有其他使用方。

### D5 · 产出侧迁移与文本冻结

- **手拼前缀的三个文件**:把 `'ERROR: ' + 文案` 改成 `toolError({ code, message: 文案 })` 时,输出文本会从 `ERROR: <文案>` 变成 `ERROR: {"error":…,"message":…}` —— 这不是逐字不变。为了不违背规格「既有回执文本逐字不变」,这类回执改走助手的裸文案形态:助手增加一个只包前缀、不包 JSON 的出口,专供迁移;新写的错误一律用带码的结构形态。
- **返回裸串的四个文件**:文本会变,是有意的。每个给出错误码与修正提示,逐一列进 CHANGELOG。
- **冻结锁**:迁移前先把这三个文件所有错误回执的文本采集成快照,作为 selftest 的固定对照。

### D6 · 定级 minor

`ToolExecResult` 是对外类型,新增可选字段是加法;中间件作者读到新字段不会破坏既有代码。四个裸串产出的 LLM 可见文本变化属于修复,不构成语义反转。

## Risks / Trade-offs

- [`ok` 只表达「工具自身目的达成」,不区分「失败」与「被拒」] → 目前的消费点都只需要这两类;`code` 保留了机器可读的错误码,需要区分时读 `code`,不在 `outcome` 上预先造枚举。
- [集成方工具返回的文本恰好以 `ERROR:` 开头] → 派生规则与现状一致(现状各消费点也是这样判的),没有引入新的误判面。
- [`spawn_agents` 全失败改成 `ERROR:` 结构后,部分成功的形态仍是普通文本] → 只在「全部子任务失败」时加前缀;部分成功的回执保持原样,零工具门禁对它的口径不变。
- [迁移面有 7 个产出文件] → 文本冻结锁 + 先机械后纠偏的顺序,把「文本变了」和「判定变了」分开验证。

## Migration Plan

无配置迁移。发 minor。实施顺序:类型与归一点 → 机械等价的消费点 → 产出侧(带冻结锁)→ 三处纠偏(各自先红后绿)→ 类型声明与文档。
