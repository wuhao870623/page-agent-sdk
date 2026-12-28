# Proposal

## Why

SDK 的模型可见文本 —— 工具 description、usageHints 教学、默认 system prompt、门禁与收口的回灌文案 —— 全部是中文。README 有完整英文版、npm 面向开源分发,但模型读到的是中文:英文集成方的宿主里,模型用中文工具说明操作英文页面,体验割裂;且 LLM 对英文指令的遵循普遍更稳。2026-12-24 的讨论把它列为受众决策,用户拍板:国际化。

现有基础(3.22 的先例):`i18n.locale` 已驱动 UI 文案包、默认 systemPrompt 与 autoTitle 的语言;`systemPromptHelpers` 已导出英文变体(`reliableWriteRulesEn` / `answerLanesEn`)。缺的是工具描述与门禁回灌这两大块 —— 它们是模型每轮都读的高频文本。

规模勘察(2026-12-24,`rg '[一-鿿]'` 非测试、非 vue、非 designSkill):中文文本集中在 `createChatSdk.ts`(839 行)、`tools/dataOps.ts`(660)、`harness/createAgent.ts`(467)、`sdk/options.ts`(316,含 JSDoc)、`harness/subagent.ts`(304)、`sdk/htmlSubagent.ts`(196)。其中**模型可见**的只是子集(注释、JSDoc、debugLogs 不算)。

## What Changes

- **新增模型文本目录(单一真相源)**:所有模型可见的固定文本收进一个目录模块,键为稳定 id,中文与英文两套值;缺键回退中文。第一期覆盖三块:
  1. **内置工具 description**(dataOps 九工具、vfs、focus、resources、eval 等,约 40 条);
  2. **usageHints**(能力开关驱动的教学段);
  3. **门禁与收口回灌**(gateChain 的 transitional / 完结 / 零工具 / 状态询问 / 页面断言文案、approval 与冲突的回执措辞)。
- **语言跟随 `i18n.locale`**(不新增配置项):`'zh-CN'`(缺省)下所有文本与现状逐字一致(零行为变化);`'en-US'` 下上述三块切英文。schema_data 注入的数据描述、占位符形态(`⟦frozen:` 等)、`UNTRUSTED` 围栏文案**不在第一期**(围栏被规格锁定逐字一致,占位符有下游解析面)。
- 默认 systemPrompt 的英文变体已存在,第一期只做接线核对,不重写。
- 定级 **minor**:新能力(`i18n.locale: 'en-US'` 的语义扩展),默认零变化。

## Capabilities

### New Capabilities

- `model-text-locale`: 模型可见文本的语言目录 —— 单一真相源、跟随 `i18n.locale`、缺省逐字一致、缺键回退。

### Modified Capabilities

(无。)

## Impact

- **代码**:新增 `harness/modelText.ts`(目录 + 取值函数);`tools/dataOps.ts`、`tools/vfs.ts`、`harness/usageHints.ts`、`harness/gateChain.ts`、`harness/actionGate.ts`、`harness/approval.ts`、`sdk/conflictManager.ts` 等改从目录取文;locale 经 callConfig / 工厂参数传到取值点。
- **公共面**:无新配置、无类型变化(目录模块不导出给集成方,先内用)。
- **测试**:zh 缺省的逐字节回归锁(系统段与工具描述的快照对照);en 下的「无 CJK 泄漏」断言;目录完整性(每键两语都有)。
- **不做**:JSDoc 与代码注释(开发者可见,不国际化);debugLogs(排障文本,维护者是中文);schema_data 的数据描述(宿主提供,超出 SDK 范围);占位符与围栏;toolError 的 message 与 hint(量太大,第二期);`.vue` UI 文案(已有 3.22 文案包)。
- **顺序**:纯增量,与其余 change 无文件冲突,可随时插入实施序。
