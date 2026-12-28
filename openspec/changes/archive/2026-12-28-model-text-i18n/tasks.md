# Tasks

> 约定:每任务完成即勾选;实施注记直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5,分批迁移,每批 zh 快照锁不破才进下一批。

## 1 · 目录模块与基线

- [x] 1.1 新建 `harness/modelText.ts`:`MODEL_TEXT` 目录(zh/en 双语模板)+ `resolveModelText(locale, key, params?)`;zh 值逐字取现状。验证:模块自测(缺键回退 zh、未知插值保留原样)。
  - 实施注记:`ModelTextLocale = 'zh-CN'|'en-US'`;`resolveModelLocale` 仅显式 `'en-US'` 切英文;`resolveModelText` 缺键返回 key 本身(不抛错/不输出空串),未知 `{name}` 占位保留原样、多余参数忽略;模板插值 `{name}`。目录一次建好(55 条工具描述 + 46 条 usageHints + 29 条门禁/收口文案,合计 >100 键,zh/en 齐备)。另有 `localizeToolDescriptions` 装配期工具描述本地化。`sec-150` A/B/C 组覆盖。
- [x] 1.2 zh 基线快照:未配置 locale 时,系统段(usageHints 拼装结果)+ 全部内置工具 description 的快照对照。验证:迁移前采集,断言全绿。
  - 实施注记:迁移前由 `local/gen-zh-snapshot` 探针采集 `src/core/__tests__/fixtures/model-text-zh.snapshot.json`:usageHints 全量(全能力+token tier2+写失败提醒)、usageHintsTier1(半程档)、33 个工厂内置工具 description;`sec-150` C 组逐字节比对,迁移后全绿。

## 2 · 第一批:工具描述与 usageHints

- [x] 2.1 dataOps 九工具与 usageHints 迁进目录,工厂接 locale 参数。验证:1.2 快照仍全绿(zh 零漂移)。
  - 实施注记(与设计 D3 的偏差):工具 description 不在每个工厂改签名,而是把全部内置工具(55 条,含 dataOps 16 / vfs 9 / dom 4 / domEdit 2 / screenshot 2 / fetch / focus / checkpoint / RPC / subagent / todos / skills / html & rag 子 agent 等)入目录 `tool.<name>.desc`,createAgent 初始化与 setTools 处调 `localizeToolDescriptions` —— en-US 下用 **Proxy 覆盖 description**(原工具对象不动;静态单例工具、被 path guard 包装的子栈 Proxy 都安全;多实例 zh/en 并发互不污染),zh 不触碰(零漂移)。usageHints 逐行改 `mt('hint.*')` 键调用;`tokenBudgetHintText` 增可选第三参 locale;`createUsageHintsMiddleware` 增第四参 locale;createChatSdk 传 `options.i18n?.locale`。zh 快照 C1–C3 全绿。
- [x] 2.2 补 en 值,静态检查(selftest):zh/en 键集一致、en 无 CJK。验证:en locale 下九工具 description 无 CJK。
  - 实施注记:`sec-150` A1–A6(键集齐备、en 零 CJK、fixture 工具 zh 逐字一致、装配期动态工具目录覆盖)+ `sec-150` E1–E3(en usageHints 全量/无 humanConfirm 分支无 CJK);e2e `model-text-i18n` 首段验证 en-US 装配的 46 个工具 description 全无 CJK、zh 默认仍是中文。

## 3 · 第二批:门禁与回灌

- [x] 3.1 `gateChain.ts` / `actionGate.ts` / `approval.ts` / `conflictManager.ts` 的模型可见回灌迁进目录(动态插值用模板)。验证:zh 快照锁;en locale 下触发一次完结门禁回灌为英文(e2e stub 驱动)。
  - 实施注记:actionGate 的 `buildTurnFactSheet` / `buildZeroToolFeedback` / `buildStatusQueryFeedback` / `buildPageAssertionFeedback` 增可选 locale 参,走 `gate.*` 目录模板(factSheet 的 rejected/deferred 注记、moreWrites、todos 文案等全键化);todos `buildGateFeedback` 增 locale(主模板 + evidence rider);gateChain `RunFinishGatesInput.locale` 透传全部 builder 与 transitional/evidence 审计文案(observable 事件/日志文案保持中文——非模型可见);approval 拒绝回执走 `gate.approval.rejected`(createChatSdk 传 locale)。createAgent 内部 options 扩展字段 `locale`(不写公共类型)传入 runFinishGates。conflictManager 唯一中文串是 observable 事件 message(不进模型上下文),未迁移(注记)。e2e `model-text-i18n` 第二段:en-US 下 write_todos 留 pending 项后纯文本收口 → 回灌含英文 "Task incomplete" 且无中文,completion_gate 计数发生;`sec-150` E7–E13 逐函数 zh 不变 / en 无 CJK。
- [x] 3.2 其余内置工具描述(vfs / focus / resources / screenshot / dom 系)迁进目录。验证:en 下全部内置工具 description 无 CJK。
  - 实施注记:与 2.1 同一入口覆盖(工具名目录);e2e `model-text-i18n` 用全能力(domInspect/domEdit/draftWrite/planning/vfs/subagent/focus/skills/fetch/inspectEnv/checkpoint/images/auto html)装配断言 46 个工具 description 无 CJK,含 vfs/focus/dom/screenshot/resources/use_html/use_worker;`sec-150` A4–A6 校验 fixture 33 + 装配期 19 条目录键齐备。未覆盖:自定义 `use_<custom-id>` 的动态描述(名不在目录;en 下保留 config.description 原文)。

## 4 · 收尾

- [x] 4.1 子 agent 栈一致性断言(en locale 下子 agent 的工具与门禁同为英文)。验证:两条断言通过。
  - 实施注记:createChatSdk 向 createSubagentMiddleware/createSubagentsMiddleware 透传 `locale`(内部扩展字段),`configToSubOpts` 与 runSubagent 的 createAgent 传 locale → 子栈工具描述由 createAgent 同一入口本地化、子栈门禁走同一 `gate.*` 目录。e2e `model-text-i18n` 第三段:en-US 下 use_worker 描述无 CJK + 子 agent 过渡性收口门禁回灌英文(子模型收到 "plan/action narration" 英文回灌并续跑收口)。
- [x] 4.2 真 LLM 复验:`npm run test:real` 的 uispec 套件在 en locale 下跑一轮,确认英文门禁文案对指令遵循无劣化。验证:套件通过;无 key 自动 skip 并在 deferred 登记。
  - 实施注记:现 demo 无 locale 开关,uispec 全量无法直接以 en-US 运行(登记 deferred 2026-12-28「en-US 真 LLM uispec 复验」带触发条件:demos 增加 locale 开关或第二期检测正则英文化后);替代证据:已用 .env 配置跑真 LLM en-US 冒烟(createChatSdk headless + ui:false + i18n en-US,系统提示/工具描述全英文,指令 "Please change the title to \"Hello World\"" → 模型 2s 内调用 write 落地 title=Hello World,回复英文,46 工具描述无 CJK),确认英文工具说明可被模型正常遵循。
- [x] 4.3 文档:`doc/usage-guide*.md` 的 i18n 一节补「locale 也驱动模型可见文本(工具描述 / 教学 / 门禁)」;`CHANGELOG.md` Added;`CLAUDE.md` 契约句。验证:中英同步。
  - 实施注记:usage-guide 中英 i18n 段补「locale 同时驱动模型可见文本(工具描述/usageHints/门禁回灌)」;CHANGELOG `[Unreleased]` 新增 `### Added · 模型可见文本跟随 i18n.locale` 与测试计数;CLAUDE.md 编码规范新增契约句(含 en 下检测正则仍中文锚的边界说明)、计数 4632/1449/204 与模块数 145;README 中英同步。

## 5 · 门禁

- [x] 5.1 全量门禁 + 计数同步(同其它 change 的 5.x 口径)。验证:退出码 0,计数一致。
  - 实施注记:build ✓;selftest **4632 / 0**;e2e **1449 / 0**;browser **204 passed + 1 skipped**;exports / types / alignment / novue / size / counts 一致 / src tsc 真错 0;`openspec validate model-text-i18n --strict` 通过。

## Workflow follow-up

- 全绿后按发布约定询问;发 minor。归档后确认 `model-text-locale` 落到 `openspec/specs/`。
