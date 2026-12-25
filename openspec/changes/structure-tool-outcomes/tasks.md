# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5。设计 D4 的表是迁移的对照清单,行号是 2026-12-24 的快照,实施前以 `rg "startsWith\('ERROR:'\)|includes\('未写入'\)|WRITE_REJECTED_RE" src/core` 重新取。

## 1 · 类型与归一点

- [ ] 1.1 `harness/middleware.ts`:`ToolExecResult` 增加可选 `outcome: { ok: boolean; code?: string; written?: boolean }`;`tools/toolError.ts` 旁增 `withToolOutcome(content, outcome)` 返回形态。验证:`npx tsc -p tsconfig.json --noEmit` 的 src 真错门禁输出为空。
- [ ] 1.2 归一点:新增纯函数「结果缺 `outcome` 时按 `status` 与 `ERROR:` 前缀派生」,接到执行器收口处(洋葱外层),中间件短路返回的结果同样经过;抛错、超时、工具不存在三个产生点给出带码的 `outcome`;`coreExecTool` 在 `JSON.stringify` 之前识别上报形态。验证:selftest 新模块覆盖规格「工具结果携带结构化成败」的四个场景,全绿。
- [ ] 1.3 类型声明:`types/index.d.ts` 与 `types/headless.d.ts` 同步 `ToolExecResult.outcome`。验证:`npm run test:types-alignment` 与 `npm run test:types-novue` 退出码为 0。

## 2 · 机械等价的消费点(行为不变)

- [ ] 2.1 先锁基线:表驱动断言「旧嗅探判定」与「新 `outcome` 判定」在一组既有结果样本上逐一相同(样本覆盖:`ERROR:` 结构串、普通成功回执、dryRun 回执、冲突保留外部回执、`status: 'error'` 的短路结果、集成方工具普通文本)。验证:基线断言全绿后再动消费点。
- [ ] 2.2 迁移 `subtreeGuard.ts`、`createChatSdk.ts`(重配置失败留痕)、`dataOps.ts` 批量查询逐条判定、`createAgent.ts` 被拒委派计数,改读 `outcome`;`delegateNudge.ts` 改为调用 `writeGate` 的同一函数,删掉重复判定。验证:2.1 的基线仍全绿;`npm test` 失败数为 0 且原有断言一条不少。

## 3 · 产出侧(带文本冻结)

- [ ] 3.1 采集快照:`screenshot.ts`、`domEdit.ts`、`domTool.ts` 现有全部错误回执的文本,作为 selftest 固定对照。验证:快照断言在迁移前全绿。
- [ ] 3.2 这三个文件改走共享错误助手(用设计 D5 的裸文案出口)。验证:快照断言仍全绿(逐字不变);`rg "'ERROR: '" src/core/tools` 在这三个文件零命中。
- [ ] 3.3 返回裸串的产出补结构:`fetchDoc.ts`(HTTP 失败、非 CORS 终点等)、`domTool.ts:508`、`proposals.ts` 三处、`mcp/client.ts` 工具错误回执,各给错误码与修正提示;`harness/subagent.ts` 的 `spawn_agents` 在全部子任务失败时结果带 `ERROR:` 结构。验证:每处一条断言(以 `ERROR:` 开头且含错误码);`fetch_document` 成功路径的回执逐字节不变(既有围栏一致性断言不红)。

## 4 · 三处纠偏(各自先红后绿)

- [ ] 4.1 连续写失败计入业务失败(#49):先把评审复现 `local/review-2026-12-23/repro/` 中 agent-loop 域的对应脚本改写为 selftest 用例 —— 同一路径三次写被 schema 拒绝,system 里应出现连续写失败提醒;确认修前红,再改 `createAgent.ts` 的判定为「写工具且 `!outcome.ok`」。验证:用例转绿。
- [ ] 4.2 数据含「未写入」不再误判(#46):dataOps 的写返回点用 `withToolOutcome` 上报 `written`(成功为真;dryRun、冲突保留外部为假),`writeGate` 改按设计 D3 判定。回归用例取自评审复现:主数据某字段写入「状态:未写入(待补)」后,对无关路径的成功写仍被判为已写。验证:修前红、修后绿;dryRun 与冲突保留外部仍不算写。
- [ ] 4.3 全部失败的并行委派不计为等效写:回归用例取自评审子 agent 域复现的 §6 —— 两个子任务全失败后模型零成功写却声称完成,零工具门禁应回灌。验证:修前门禁不回灌(红),修后回灌。
- [ ] 4.4 写后读回验证改读 `outcome`:被拒的写(回执 `ERROR:`)仍跳过读回;删除 `verify.ts:99` 的 13 词正则。验证:既有「写被合法拒绝则跳过」用例仍绿;新增一条「回执含『不存在』但调用成功」的对照,确认不再被关键词误放行。

## 5 · 文档、计数与门禁

- [ ] 5.1 `CHANGELOG.md`:Added(结构化 `outcome`)、Fixed(三处纠偏,各附修前实测)、Changed(四个裸串产出的文本形态);计数箭头。`CLAUDE.md`:契约句补「工具成败只读 `outcome`,禁止对 content 嗅探」,加入「编码规范」。验证:发布后 `node scripts/check-test-counts.mjs` 一致(当前 CHANGELOG 是已发布的版本段,本条目先落 `[Unreleased]`)。
- [ ] 5.2 评审报告标注:`local/review-2026-12-23/REPORT.md` 的 #46、#49 与「顺带看到的几条」里的 `spawn_agents` 一条标注已修;`openspec/deferred.md` 与 `openspec/changes/README.md` 登记本 change 的完成状态与后续(`enforce-write-authorization` 的前置已就绪)。验证:`openspec validate structure-tool-outcomes --strict` 通过。
- [ ] 5.3 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`(browser 套件独占跑)。验证:各命令退出码 0,计数与 CLAUDE.md 一致。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」询问用户是否发布;发 minor。
- 发布后归档:确认 `openspec archive` 把 `tool-outcome-metadata` 落到 `openspec/specs/`,并从 `openspec/changes/README.md` 移除条目。
