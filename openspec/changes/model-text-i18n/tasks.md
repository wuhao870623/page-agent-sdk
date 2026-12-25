# Tasks

> 约定:每任务完成即勾选;实施注记直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5,分批迁移,每批 zh 快照锁不破才进下一批。

## 1 · 目录模块与基线

- [ ] 1.1 新建 `harness/modelText.ts`:`MODEL_TEXT` 目录(zh/en 双语模板)+ `resolveModelText(locale, key, params?)`;zh 值逐字取现状。验证:模块自测(缺键回退 zh、未知插值保留原样)。
- [ ] 1.2 zh 基线快照:未配置 locale 时,系统段(usageHints 拼装结果)+ 全部内置工具 description 的快照对照。验证:迁移前采集,断言全绿。

## 2 · 第一批:工具描述与 usageHints

- [ ] 2.1 dataOps 九工具与 usageHints 迁进目录,工厂接 locale 参数。验证:1.2 快照仍全绿(zh 零漂移)。
- [ ] 2.2 补 en 值,静态检查(selftest):zh/en 键集一致、en 无 CJK。验证:en locale 下九工具 description 无 CJK。

## 3 · 第二批:门禁与回灌

- [ ] 3.1 `gateChain.ts` / `actionGate.ts` / `approval.ts` / `conflictManager.ts` 的模型可见回灌迁进目录(动态插值用模板)。验证:zh 快照锁;en locale 下触发一次完结门禁回灌为英文(e2e stub 驱动)。
- [ ] 3.2 其余内置工具描述(vfs / focus / resources / screenshot / dom 系)迁进目录。验证:en 下全部内置工具 description 无 CJK。

## 4 · 收尾

- [ ] 4.1 子 agent 栈一致性断言(en locale 下子 agent 的工具与门禁同为英文)。验证:两条断言通过。
- [ ] 4.2 真 LLM 复验:`npm run test:real` 的 uispec 套件在 en locale 下跑一轮,确认英文门禁文案对指令遵循无劣化。验证:套件通过;无 key 自动 skip 并在 deferred 登记。
- [ ] 4.3 文档:`doc/usage-guide*.md` 的 i18n 一节补「locale 也驱动模型可见文本(工具描述 / 教学 / 门禁)」;`CHANGELOG.md` Added;`CLAUDE.md` 契约句。验证:中英同步。

## 5 · 门禁

- [ ] 5.1 全量门禁 + 计数同步(同其它 change 的 5.x 口径)。验证:退出码 0,计数一致。

## Workflow follow-up

- 全绿后按发布约定询问;发 minor。归档后确认 `model-text-locale` 落到 `openspec/specs/`。
