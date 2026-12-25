# Design

## Context

动机与规模见 proposal.md「Why」。塑造方案的事实(2026-12-24 勘察):

- `i18n.locale`(`sdk/options.ts:388`)已有三处消费:UI 文案包、默认 systemPrompt(`promptBuilder.ts:113-123`,en 时用 `reliableWriteRulesEn` / `answerLanesEn`)、autoTitle。语言解析已有现成入口。
- 工具 description 是 `defineTool` / `tool()` 的字符串参数,在工具工厂(dataOps / vfs / resources / focus 等)里拼装;usageHints(`harness/usageHints.ts`)按能力开关拼教学段;门禁回灌集中在 `gateChain.ts` 与 `actionGate.ts`,另有 approval / conflict 的一小部分。
- 文本里有动态插值(路径名、阈值数字、组件名),需要模板机制,不是简单的键值对。
- 跨通道一致性锁:UNTRUSTED 围栏(「输出逐字一致」是验收线)、冻结占位符(workingMemory / restore 有解析面)。这两处不动。

## Goals / Non-Goals

**Goals:**

- zh 缺省逐字节不变(回归锁);en 下模型可见面无 CJK。
- 目录一处定义,插值用模板;取值函数签名简单 `t(key, params?)`。

**Non-Goals:**

- 不做第二期(toolError 的 message / hint、offload 文案、runPool 等零散回执);不做 UI(已有文案包);不导出目录给集成方覆盖模型文本(有需要再说)。
- 不改 autoTitle / UI 行为(已在 3.22 覆盖)。

## Decisions

### D1 · 语言跟随 `i18n.locale`,不新增配置项

`i18n.locale` 的语义从「UI + 默认 prompt」扩展为「SDK 对用户与模型说话的完整语言」。缺省 `'zh-CN'` 零变化。en 变体缺失的键回退中文 —— 渐进迁移,允许 en 先覆盖第一期三块。

### D2 · 目录 = 键 → 双语模板字符串;插值用 `{name}` 占位

```ts
// harness/modelText.ts
export const MODEL_TEXT = {
  'tool.write.desc': { zh: `……{hint}……`, en: `……` },
  'gate.completion.feedback': { zh: `…「已完成」用 update_todo 标记…`, en: `…` },
} as const
export function resolveModelText(locale, key, params?): string
```

- zh 值逐字取现状文案(迁移时机械搬移,不改写);en 值新写,以「LLM 指令清晰度」为准,不求与中文逐句对应。
- 动态插值用 `{name}`,取值时替换;模板里没出现的 params 忽略。

### D3 · locale 传递:工厂参数优先,运行时经 callConfig

- 工具工厂(dataOps / vfs 等)与 usageHints、门禁中间件在**装配期**接收 locale(它们在装配期生成静态文本);`coreExecTool` 产生的运行时回执(工具不存在、看门狗超时)经 callConfig 带 locale。子 agent 栈从主装配继承(子栈工具是同一批实例,天然一致)。
- **备选(否决)**:全局单例 locale。多实例不同语言的集成方会互相污染;装配期参数没有这个问题。

### D4 · 迁移按文件分批,每批一个回归锁

顺序:① 目录模块 + zh 逐字搬移(先只搬 dataOps 九工具 + usageHints,回归锁 = 系统段与工具 schema 快照不变)→ ② en 值补齐 + 无 CJK 断言 → ③ gateChain / actionGate / approval / conflict 回灌 → ④ 其余工具描述。每批:zh 快照锁不破、en 补齐、静态检查。

### D5 · 静态完整性检查做成 selftest

三条断言:zh/en 键集一致;en 值无 CJK(正则 `[一-鿿]`);抽查内联(在 gateChain / usageHints / dataOps 的工厂函数体内 `rg` 模型可见的中文字符串字面量,应只剩目录调用)。第三条允许注释与 debugLogs 例外。

## Risks / Trade-offs

- [en 文案质量影响指令遵循] → en 以现有英文变体(`reliableWriteRulesEn` / `answerLanesEn`)的口径为范;门禁文案带真 LLM 复验(`test:real` uispec 套件在 en locale 下跑一轮)。
- [zh 快照锁让迁移变成纯机械] → 这是有意的:先把「搬家」与「翻译」分开,锁保证搬家零漂移。
- [模板插值写错参数名] → 取值函数对未知 `{name}` 保留原样并在 selftest 抽查;不抛错。
- [范围蔓延到全仓库中文字符串] → 第一期三块写死在 proposal;toolError 等第二期另立项。

## Migration Plan

无配置迁移(新能力靠 `i18n.locale: 'en-US'` 触发,缺省零变化)。发 minor。可与其余 change 并行实施(不碰 `dataOps.ts` 的写链、`createAgent.ts` 的主循环)。
