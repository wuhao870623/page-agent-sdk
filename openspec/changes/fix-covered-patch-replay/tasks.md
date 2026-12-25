# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。各组自带该组的测试与文档;第 4 组只做跨组集成检查与登记。回归用例先在当前代码上跑红再修;探针在 `local/review-2026-12-24/probes/main/p-covered.ts` 与 `p-covered2.ts`(`npx tsx <文件>` 可重跑)。

## 1 · 回归用例与差分门禁(先红)

- [x] 1.1 形态回归用例:selftest(sec-142 之后新起一个模块)落规格「被整体写入覆盖的后续 patch 不重复应用」的场景,再加探针里规格没单列的形态(整体替换后追加到其内部数组、追加的新元素内部再重排与再追加)。一致性断言走函数级:`applyPatchesToBind({ dryRun: true })` 的 clone 与落盘后的 bind 深比较,并断言期望终态。验证:当前代码上运行,坏形态的断言全红,红法与探针一致(删一个变删两个、move 落空或重复、追加变两份、凭空多出残缺元素);「顺序相反时维持现状」为绿(现状锁)。
  - 注(2026-12-26):落在新模块 sec-145。对着「本 change 之前的快照」(git 暂存区里的 dataOps.ts,即 followups 做完、本 change 未动的版本,用 `git checkout-index` 解到临时目录跑)实测:45 通过 / 40 失败,红法与探针一致;三个现状锁(顺序相反、同路径 set+append、叶子首段 + 次段)为绿。实施期又并进 8 个同族形态(见 2.1 的注),其中 3 个在那个快照上也是红的。
- [x] 1.2 随机批差分扩形态:生成器加进整体替换(整个数组、元素对象、元素内部的数组)、嵌套数组内部的 set / merge / append / remove、跨数组与跨边界的 move、字符串追加;另写一份不依赖 SDK 的参考实现(几十行的直接应用器),断言「预览 == 落盘 == 参考」。验证:当前代码上为红;2.2 完成后为绿;现有元素级生成器(400 批)与它的参考模型原样保持绿。
  - 注:生成器 16 种操作,参考实现是 50 行的直接应用器。修前 800 批里 89 批不一致,修后 0。另写了一个不进自测的加压版(`probes/main/p-fuzz-heavy.ts`:数据模型加进嵌套的字符串数组、code 分块追加、merge、整体替换 conf / sections,每批 3–8 条),8 个 seed 共 23 万批,修后 0 不一致 —— 加压版抓到了自测生成器抓不到的三处(见 2.1 的注)。剩下的「两侧同样被拒」都是删一个此刻不存在的键,属既有语义。

## 2 · 写回:被终值覆盖的 patch 不重放

- [x] 2.1 `src/core/tools/dataOps.ts`:按 design D1 / D2 在 `applyPatchesToBind` 的应用循环里登记终值对象(`set` / `merge` / `append`),对每条后续 patch 判定它改动的东西是否落在更早的终值子树里;被覆盖的 patch 不重放(`remove` / `append` / `appendStr` 与两端都在覆盖子树里的 `move`),嵌套的 `set` / `merge` 在 `validateWriteLocally` 里跳过;`setCoveredJps` 并入这条规则后删除。验证:1.1 的断言除跨边界 move 的两个场景外全绿;批内没有整体写入的既有用例(sec-142 的元素级场景、随机批差分 400 批)结果不变。
  - 注:落点 —— `applyPatchesToBind` 的应用循环里登记终值对象(`registerFinalizer`)并逐条算 `cover`(`coveredObj` / `coveredSlot`),`validateWriteLocally` 据此跳过 set / merge 并给 remove / move / append 打标记,写回循环里跳过;`setCoveredJps` 删除。**实施期并入的同族修复(超出规划,已补进 proposal / spec / design)**:① 字符串追加的目标类型改按应用时刻判定、终值按锚读 —— 修前按终态 clone 的原路径现判,叶子随元素被同批其后的 remove / move 挪了位置时,字符串追加被误判成数组追加,片段静默丢失(加压差分抓到;规格 1.2 的验收含字符串追加,不修门禁过不了);② merge 的原始值键之后再做字符串追加会写两遍(叶子上的 set 原先靠 `setCoveredJps` 挡着,merge 的键漏着)→ 叶子 set 与 merge 键按「槽位」算终值;③ set / merge 的目标被同批后面的整体替换覆盖掉时被误拒(`SCHEMA_INVALID`)→ 身份锚改为在所有批次里都传给校验(此前只在批内有 remove / move 时才传)。踩的坑:槽位规则第一版把字符串追加自己的锚也算了进去,同一个叶子上第二次追加被吞掉 —— 字符串追加只带片段、不是终值来源,已改。
- [x] 2.2 跨边界 move 的半程重放:源在覆盖子树里、目标在外面 → 只插不删(元素取 move 发生那一刻的深拷贝,按 `moveByPath` 回传的落点下标);目标在里面、源在外面 → 只删不插。`src/core/tools/jsonUtils.ts` 从 `moveByPath` 里抽出插入动作,半程重放与它共用。验证:1.1 剩下的两个场景绿;1.2 的差分全绿;`moveByPath` 的六条落点直测(sec-142)不变。
  - 注:`jsonUtils.ts` 从 `moveByPath` 里抽出 `placeMovedElement`(数组本身 = 追加 / 自动建容器 / 下标 = 插入),`moveByPath` 与「只插不删」共用;它只在模块内导出,不进包入口。元素快照只在「源在终值子树里」时才深拷贝(应用循环里取),落点取 `moveByPath` 的出参。
- [x] 2.3 回归保护:`__pgId` 跟随元素、保护字段强制、append 回执下标、同批 set + append 同路径(分块写)这些既有断言结果不变;抽查 `eval_script` 的两种 transform(同样经 `applyPatchesToBind`)。验证:`npm test` 汇总失败数为 0,原有断言一条不少。
  - 注:`npm test` 4154 / 0(原 4061 + sec-145 的 93 条),`npm run test:e2e` 1422 / 0,原有断言一条不少;eval 的两种 transform 与 write 走同一个 `applyPatchesToBind`,e2e 的 eval / data-slots 用例全绿。写路径性能抽查(`probes/main/p-perf.ts`):3000 条叶子 set 31ms(评审 A 测的静态重基口径约 693ms),3000 条整体替换元素 + 3000 条字符串追加 259ms。
- [x] 2.4 文档:CHANGELOG `[Unreleased]` 的 Fixed 补一条(写回重复应用,列出代表性后果与修法);CLAUDE.md 的「patches 位移取值按元素身份锚定」契约句补上终值覆盖规则(删掉对 `setCoveredJps` 的单独描述);usage-guide 中英若有相关表述同步。验证:各处表述与规格一致,`node scripts/check-test-counts.mjs` 一致。
  - 注:CHANGELOG 新增三条(写回重复应用 / 字符串追加位移丢片段 / merge 与 set 的目标被整体替换时误拒);CLAUDE.md 的契约句补上终值覆盖规则与差分门禁的第二个生成器;usage-guide 无需改(纯缺陷修复,没有新的用法)。

## 3 · dryRun 预览脱敏

- [x] 3.1 `src/core/tools/dataOps.ts` 的 `writeSlot`:三个 dryRun 分支(edit / set / delete)统一先走 `redactPgInPlace` 再拼串。先写红测试(配了 `pgIdPaths` 的数据槽,dryRun 回执里现在带着 `__pgId` 与 `__pgNotes`)。验证:规格「dryRun 预览不含内部字段」绿;真实写入后两个字段仍在数据里;成功回执与 read 投影的既有断言不变。
  - 注:红测试先确认 edit 与 delete 两个分支泄露(`__pgId`、`__pgNotes`),set 分支因预览只含新值而未泄露,一并脱敏保持同源。真实写入后字段仍在,成功回执的脱敏不变。
- [x] 3.2 文档:CHANGELOG `[Unreleased]` 的 Fixed 补一条。验证:与规格一致。
  - 注:CHANGELOG 的 Fixed 补一条。

## 4 · 集成门禁与登记

- [x] 4.1 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`。验证:各命令退出码 0。
  - 注(2026-12-26 实测):build ✓;`npm test` 4154 / 0(140 个模块);`npm run test:e2e` 1422 / 0;`npm run test:browser` 194 passed + 1 skipped;exports 25 / 0、types、types-alignment、types-novue 全过;`test:size` 27 / 0。浏览器套件第一遍 190 过 / 4 败、耗时 9.8 分钟 —— 四条全是 60 秒的页面加载 / 对话框出现超时,不是断言失败;当时机器负载偏高(1 分钟负载 7.85),单独重跑那四个文件 76 / 0,再独占跑全量 194 / 0(1.3 分钟),判为环境抖动。另用排除 `__tests__` 的 tsconfig 核过 `src/core`:strict + noUnusedLocals 下 0 错。
- [x] 4.2 声明对账与计数:CHANGELOG `[Unreleased]` 里归属本 change 的每条声明,逐条给出代码位置与测试位置;计数按实测同步到 CLAUDE.md 与 README 中英文。验证:没有 NOT FOUND;`node scripts/check-test-counts.mjs` 一致。
  - 注:逐条对账,全部有代码 + 测试(行号为 2026-12-26 工作区):① 写回重复应用 → `dataOps.ts:410` PatchCover、`:884` coveredObj、`:892` coveredSlot、`:1033` 跳过、`:1042` / `:1043` 半程重放、`:680` / `:712` set 与 merge 的跳过,`jsonUtils.ts:302` placeMovedElement;sec-145(形态 + 差分)。② 字符串追加位移 → `dataOps.ts:952` 类型按应用时刻、`:622` 终值按锚;sec-145。③ 目标被整体替换不误拒 → `dataOps.ts:1015`(锚恒传);sec-145。④ dryRun 脱敏 → `dataOps.ts:2151`、`:2174`、`:2193`;sec-145:187–191。类型声明:`LocalWriteBack` 在两个 d.ts 里补上 src 早有的 `appendStr` / `str` 与本次新增的 `covered` / `partial` / `elem`(此前就漂着)。计数 selftest 4061 → **4154**(+93,新模块 sec-145)、e2e 1422 未变、browser 194 未变;`check-test-counts` ✓。
- [x] 4.3 真 LLM 抽查:`npm run test:real uispec`(含批量写与调序场景),确认写回规则改动后真实链路无劣化。验证:套件通过;无 key 时自动 skip,并在 4.4 的登记里写明待补跑。
  - 注(2026-12-26 实跑,dev server 新起后):`uispec` 10 场景 25 条断言,首轮 23 过 2 败 —— S6「删除组件」与 S9「不存在的组件」。查明原因:这两个场景里模型都没有直接执行,而是调了 `request_human_confirmation`,测试框架的自动应答策略是「选末位」,这次末位恰好是「取消,不删了」,模型照办;S6 里模型调用的 4 次 write 全部成功、eval 读回的数据正确,写路径无报错。单独重跑这两个场景 2 / 2 通过。基线对比(2026-09-29 录制)多处 ▲(prompt +46% ~ +306%),与 `parallel` 套件同一原因 —— 基线陈旧,多个 minor 的累积;基线是入库文件,留到发布时统一重录。
- [x] 4.4 登记:`openspec/deferred.md` 2026-12-25 段里「实施期新发现」的两条改为已立项(本 change),`fix-silent-data-loss-followups` 的 design 末尾「实施期新发现」一节加指向;`openspec/changes/README.md` 与 `openspec/project.md` 的状态改为实际进度。验证:`openspec validate fix-covered-patch-replay --strict` 通过;索引里的链接可达。
  - 注:deferred 2026-12-25 段里两条「实施期新发现」改为已实施;`fix-silent-data-loss-followups` 的 design 末尾一节加指向;索引与 project.md 改为「实施完成、未提交」;评审汇总 `local/review-2026-12-24/SUMMARY.md` 同步。

## Workflow follow-up

- 建议与 `fix-silent-data-loss`、`fix-silent-data-loss-followups` 同版发布;发布后按「先那两个、后本 change」的顺序归档(本 change 的 ADDED 要求挂在它们首次新增的能力下)。
