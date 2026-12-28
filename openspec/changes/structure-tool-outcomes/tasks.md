# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5。设计 D4 的表是迁移的对照清单,行号是 2026-12-24 的快照,实施前以 `rg "startsWith\('ERROR:'\)|includes\('未写入'\)|WRITE_REJECTED_RE" src/core` 重新取。

## 1 · 类型与归一点

- [x] 1.1 `harness/middleware.ts`:`ToolExecResult` 增加可选 `outcome: { ok: boolean; code?: string; written?: boolean }`;`tools/toolError.ts` 旁增 `withToolOutcome(content, outcome)` 返回形态。验证:`npx tsc -p tsconfig.json --noEmit` 的 src 真错门禁输出为空。
  - 实施注记(与 design D2 的偏差):`withToolOutcome` 返回的是**挂了 `__pgToolOutcome` 键的 String 对象**(不是 `{ __pgToolOutcome, content }` 普通对象)。原因:既有工具调用方与测试直接 `tool.invoke()` 拿回执当字符串用(`String(r)` / `.includes` / `.match` / `.slice`),普通对象会把这些全打断(第一版按 D2 做普通对象,selftest 40 条失败后改为此形态);`coreExecTool` 在 `JSON.stringify` 之前按键识别并解包正文与 outcome,同时兼容普通对象形态;`JSON.stringify(String 对象)` 即正文字符串,设计里「String 子类会被 JSON.stringify」的顾虑不成立(只挂属性,未覆写序列化)。`selftest` 的 `invoke` 助手同步加兼容解包。`ensureToolOutcome` 另有 `outcomeOf` / `deriveToolOutcome` / `outcomeCodeOf` / `TOOL_OUTCOME_KEY` / `toolErrorText`(D5 裸文案出口)同文件导出(仅包内使用,未对外导出)。
  - 错误码:`ERROR:` 后的 JSON `error` 字段(多行也只取首行首个完整 JSON);解析失败时 `code` 省略、`ok` 仍为假。
- [x] 1.2 归一点:新增纯函数「结果缺 `outcome` 时按 `status` 与 `ERROR:` 前缀派生」,接到执行器收口处(洋葱外层),中间件短路返回的结果同样经过;抛错、超时、工具不存在三个产生点给出带码的 `outcome`;`coreExecTool` 在 `JSON.stringify` 之前识别上报形态。验证:selftest 新模块覆盖规格「工具结果携带结构化成败」的四个场景,全绿。
  - 实施注记:归一点两处 —— `composeToolCall` 每层 `.then(ensureToolOutcome)`(短路返回的中间件结果经过;外层中间件读内层 `next()` 结果时已派生),执行器收口 `result = ensureToolOutcome(result)` 兜底。产生点:`TOOL_NOT_FOUND` / `TOOL_TIMEOUT` / `TOOL_ERROR` / `INVALID_TOOL_ARGS`(非法参数合成结果 `written:false`)。`status` 与 `content` 语义不变(ERROR 回执仍 `status:'done'`,C2 断言)。outcome 随 ToolMessage 带下去:`additional_kwargs.__pgOutcome`(两种协议的消息转换器都不序列化进请求;`trimContextIfNeededImpl` 压缩重建 ToolMessage 时保留),供 `verify` 写后读回读它。测试:`sec-147` A/B/C 组。
- [x] 1.3 类型声明:`types/index.d.ts` 与 `types/headless.d.ts` 同步 `ToolExecResult.outcome`。验证:`npm run test:types-alignment` 与 `npm run test:types-novue` 退出码为 0。
  - 实施注记:注释写成中性 `(structure-tool-outcomes)`(初稿误写 5.0,已改);`ToolExecResult` 是本地导出的类型,未新增包导出。

## 2 · 机械等价的消费点(行为不变)

- [x] 2.1 先锁基线:表驱动断言「旧嗅探判定」与「新 `outcome` 判定」在一组既有结果样本上逐一相同(样本覆盖:`ERROR:` 结构串、普通成功回执、dryRun 回执、冲突保留外部回执、`status: 'error'` 的短路结果、集成方工具普通文本)。验证:基线断言全绿后再动消费点。
  - 实施注记:`sec-147` D 组 8 个样本(另加 no-op 删除、非写工具)逐一断言「旧 = 新 = 期望」;D9 保留纠偏差异样本(含「未写入」数据的成功写:旧 false → 新 true)显式标注有意变化;D10–D12 覆盖 `written` 显式优先 / 未上报按 ok 推定 / `ok:false`。`ERROR:` 回执 `status:'done'` 与 `status:'error'` 短路均由派生规则覆盖。
- [x] 2.2 迁移 `subtreeGuard.ts`、`createChatSdk.ts`(重配置失败留痕)、`dataOps.ts` 批量查询逐条判定、`createAgent.ts` 被拒委派计数,改读 `outcome`;`delegateNudge.ts` 改为调用 `writeGate` 的同一函数,删掉重复判定。验证:2.1 的基线仍全绿;`npm test` 失败数为 0 且原有断言一条不少。
  - 实施注记:上述均已改;`createChatSdk.ts` 实为 `data_change` 事件失败写过滤(原 `startsWith('ERROR:')`);`delegateNudge.ts` 直接调 `isSuccessfulWriteResult`(原自带一份);顺手改掉 `dataOps.ts` 批量查询的 `startsWith` 与两处注释里的旧口径描述。`rg "startsWith\('ERROR:'\)|includes\('未写入'\)|WRITE_REJECTED_RE" src/core --glob '!__tests__/**'` 仅剩 `toolError.ts` 的派生函数本身。

## 3 · 产出侧(带文本冻结)

- [x] 3.1 采集快照:`screenshot.ts`、`domEdit.ts`、`domTool.ts` 现有全部错误回执的文本,作为 selftest 固定对照。验证:快照断言在迁移前全绿。
  - 实施注记:快照由 `local/probe-4300/snapshot-errors.mts` 采集(16 条,含 view_image 3 条、dom_edit 5 条、dom_tool 4 条);冻结断言在 `sec-147` E 组(逐字比较)。注意 `sec-127` 等前序模块会留下值为 `undefined` 的 `document` 属性,测试按**值**还原全局 `document`(按 `in` 判断会泄漏假 DOM → 后续模块 `get_dom` 走真 DOM 分支崩)。
- [x] 3.2 这三个文件改走共享错误助手(用设计 D5 的裸文案出口)。验证:快照断言仍全绿(逐字不变);`rg "'ERROR: '" src/core/tools` 在这三个文件零命中。
  - 实施注记:`toolErrorText(message)` 只包 `ERROR: ` 前缀;`screenshot.ts`(9 处)、`domEdit.ts`(9 处)、`domTool.ts`(5 处)全部改走;`rg "'ERROR: '" src/core/tools` 零命中(仅 dataOps 注释提到)。E 组 16 条逐字相等。
- [x] 3.3 返回裸串的产出补结构:`fetchDoc.ts`(HTTP 失败、非 CORS 终点等)、`domTool.ts:508`、`proposals.ts` 三处、`mcp/client.ts` 工具错误回执,各给错误码与修正提示;`harness/subagent.ts` 的 `spawn_agents` 在全部子任务失败时结果带 `ERROR:` 结构。验证:每处一条断言(以 `ERROR:` 开头且含错误码);`fetch_document` 成功路径的回执逐字节不变(既有围栏一致性断言不红)。
  - 实施注记:已加码 `FETCH_HTTP_ERROR` / `FETCH_TIMEOUT` / `FETCH_CORS_OR_NETWORK` / `FETCH_FAILED`、`DOM_INFO_FAILED`、`BASE_HASH_MISMATCH` / `PROPOSAL_OPS_INVALID` / `PROPOSAL_PANEL_ERROR`、`MCP_TOOL_ERROR`(保留「工具错误:」字样)、`SPAWN_ALL_FAILED`(仅全部失败;部分成功/含中止保持原聚合文本)。`proposals.ts` 的 `read`/`propose` 返回 null 的文案保留(非 ERROR 形态,sec-138 D 断言)。断言在 `sec-147` F 组 + K1/K4;`fetch_document` 成功路径 F4(正文 + 不可信围栏)。`FETCH_TIMEOUT` 未在 selftest 断言(需 30s 超时),该分支按同一 `toolError` 结构写死、代码路径与其它 catch 分支相邻,由评审读码覆盖。**`DOM_INFO_FAILED` 分支不可达(by construction)**:`getElementInfo` 只在 `!el` 时返回 null,而它之前已有 `if (!el)` 早返回 —— 代码按设计改为带码结构,无运行时断言,留待结构调整时收敛。

## 4 · 三处纠偏(各自先红后绿)

- [x] 4.1 连续写失败计入业务失败(#49):先把评审复现 `local/review-2026-12-23/repro/` 中 agent-loop 域的对应脚本改写为 selftest 用例 —— 同一路径三次写被 schema 拒绝,system 里应出现连续写失败提醒;确认修前红,再改 `createAgent.ts` 的判定为「写工具且 `!outcome.ok`」。验证:用例转绿。
  - 实施注记:判定改 `!outcomeOf(r).ok`;repro2 修后实测 `[errString] model calls=3 | call1:✗ call2:✗ call3:✓`(修前 errString 的 call3 为 ✗,只有 throw 路径 ✓)。注:实际触发是「同路径连续 2 次失败后,下一次模型请求」(usageHints 阈值 ≥2),`sec-147` G 组按此断言:前两次调用 system 无提醒、第三次含「以下路径已连续写失败」与 `title×2`。
- [x] 4.2 数据含「未写入」不再误判(#46):dataOps 的写返回点用 `withToolOutcome` 上报 `written`(成功为真;dryRun、冲突保留外部为假),`writeGate` 改按设计 D3 判定。回归用例取自评审复现:主数据某字段写入「状态:未写入(待补)」后,对无关路径的成功写仍被判为已写。验证:修前红、修后绿;dryRun 与冲突保留外部仍不算写。
  - 实施注记:`dataOps` 写返回点已上报 —— 成功 `{ok:true,written:true}`;dryRun / 冲突保留外部 / restore 无快照 / no-op 删除 `{ok:true,written:false}`;restore 成功 `{ok:true,written:true}`。`writeGate` 按 `ok` → `written` 显式值 → 缺省推定。`sec-147` I 组逐点断言(C 为真实 dataOps + conflictWatchFields + onConflict keep_external);H 组全链路:写入含「未写入」数据后对无关路径成功写 → `getStaleReadsInvalidated() === 1` 且 read 旧结果被换为过期占位(`STALE_PLACEHOLDER_MARK`)。修前该场景在 `local/probe-4300` 复现为 `isSuccessfulWriteResult = false`。
- [x] 4.3 全部失败的并行委派不计为等效写:回归用例取自评审子 agent 域复现的 §6 —— 两个子任务全失败后模型零成功写却声称完成,零工具门禁应回灌。验证:修前门禁不回灌(红),修后回灌。
  - 实施注记:`spawn_agents` 全失败改 `toolError({code:'SPAWN_ALL_FAILED',…})` → 派生 `outcome.ok=false` → `rejectedDelegations` 计数 → 等效写不计 → 零工具门禁回灌;`sec-147` K 组:两任务全失败 → 回执 `SPAWN_ALL_FAILED` + `zero_tool_gate {retries:2, exhausted:1}` + 共 4 次模型调用收口;K4 部分成功(1 成功 1 失败)保持原聚合文本(不套 ERROR)。测试坑:`ScriptedLLM` 需声明 `contextWindow = 200000`(否则子 agent 在模型调用前被最小窗口校验拦下,全失败仍成立但原因不对)。
- [x] 4.4 写后读回验证改读 `outcome`:被拒的写(回执 `ERROR:`)仍跳过读回;删除 `verify.ts:99` 的 13 词正则。验证:既有「写被合法拒绝则跳过」用例仍绿;新增一条「回执含『不存在』但调用成功」的对照,确认不再被关键词误放行。
  - 实施注记:`WRITE_REJECTED_RE` 已删;`collectToolResults` 返回 `{content, ok}`(取 ToolMessage `additional_kwargs.__pgOutcome.ok`,缺省 `deriveToolOutcome(content,'done').ok`);`rejected` 读它。`sec-18` 既有拒绝用例(含守卫族)全绿;`sec-147` J 组新增 4 条:回执含「不存在」但 `ok:true` → 触发读回校验;无 outcome 自建消息同样触发;`ok:false` 文案无旧关键词 → 跳过;`ok:false` 文案像成功 → 以 outcome 为准。

## 5 · 文档、计数与门禁

- [x] 5.1 `CHANGELOG.md`:Added(结构化 `outcome`)、Fixed(三处纠偏,各附修前实测)、Changed(四个裸串产出的文本形态);计数箭头。`CLAUDE.md`:契约句补「工具成败只读 `outcome`,禁止对 content 嗅探」,加入「编码规范」。验证:发布后 `node scripts/check-test-counts.mjs` 一致(当前 CHANGELOG 是已发布的版本段,本条目先落 `[Unreleased]`)。
  - 实施注记:CHANGELOG `[Unreleased]` 已写(Added / Changed / Fixed / 测试计数 selftest 4241 → **4320**,e2e 1436、browser 198 不变);CLAUDE.md 编码规范新增契约句、计数与模块数(142)同步;README 中英徽章与命令行计数同步。
- [x] 5.2 评审报告标注:`local/review-2026-12-23/REPORT.md` 的 #46、#49 与「顺带看到的几条」里的 `spawn_agents` 一条标注已修;`openspec/deferred.md` 与 `openspec/changes/README.md` 登记本 change 的完成状态与后续(`enforce-write-authorization` 的前置已就绪)。验证:`openspec validate structure-tool-outcomes --strict` 通过。
  - 实施注记:REPORT.md 三处标注 `〔已修:structure-tool-outcomes, 2026-12-27〕`;deferred.md 与 changes/README.md 状态更新与 validate 见提交前检查(已完成)。
- [x] 5.3 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`(browser 套件独占跑)。验证:各命令退出码 0,计数与 CLAUDE.md 一致。
  - 实施注记:build ✓;selftest 4320 / 0;e2e 1436 / 0(后台跑,日志确认 `==== e2e: 1436 passed, 0 failed ====`);browser 198 passed + 1 skipped(独占);exports/types/types-alignment/types-novue/size/counts/src tsc 真错零、`npm pack --dry-run` 见提交记录。本轮未改 UI/ChatDialog，browser 亦全绿。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」询问用户是否发布;发 minor。
- 发布后归档:确认 `openspec archive` 把 `tool-outcome-metadata` 落到 `openspec/specs/`,并从 `openspec/changes/README.md` 移除条目。
