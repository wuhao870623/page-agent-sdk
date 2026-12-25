# Proposal

## Why

同批 patches 里,只要有一条的写回值是「某块数据的全批终值」—— 整体 set 一个对象或数组、merge、append 进来的新元素 —— 其后同一批里再改这块数据内部的 patch 就会被**重复应用**:前者的写回值已经包含了后续改动的效果,而后续 patch 写回时照常再重放一次。后果是静默改坏数据:dryRun 预览和成功回执显示的是正确终态,落盘却是另一回事。

这是在实施 `fix-silent-data-loss-followups` 时撞见的**既有缺陷**(在已提交的 `3f41bc6` 上即如此,身份锚定没有改变它)。可重跑的探针:`local/review-2026-12-24/probes/main/p-covered.ts` 与 `p-covered2.ts`,当前工作区上 14 个形态「预览 ≠ 落盘」。代表性的几个:

- 整体替换组件数组后删掉一个 → **删掉两个**。
- 整体替换数组后重排 → 挪了两次。
- 整体替换某个 section 后,把别处的块挪进去 → 块**重复**;把里面的块挪出去 → **挪错了元素**。
- append 进来的新 section,内部再删一项、再重排、再追加 → 全部应用两遍;新 section 自己挪了位置之后照样如此。
- 整体替换后改内部字段、再删前面的元素 → 凭空多出一个残缺元素。

唯一已经修过的特例是「set 之后同路径 append」(`setCoveredJps`),它正是同一个问题的最小形态。现有随机批差分的生成器只有元素级操作(没有整体替换、没有嵌套数组之间的移动),所以门禁一直是绿的。

规划后又用更丰富的数据模型加压跑了 23 万批(嵌套数组、字符串分块追加、merge、整体替换),同一族里又露出三处:同一批里「追加新组件带首段 code、再追加两段 code」会把 code 写成 `ABCBC`;字符串追加的目标被同批其后的删除挪了位置时片段静默丢失;`merge` 的目标被同批后面的整体替换覆盖掉时,合法批次被误判 `SCHEMA_INVALID`。三处一并纳入本 change。

## What Changes

- **被终值覆盖的后续 patch 不再重放**:patch 应用循环里登记每块「以终值写回」的数据;其后的 patch 如果改动的只是这块数据内部,写回时跳过(效果已经在那次整体写入的终值里)。「set 之后同路径 append」并入这条通用规则。
- **跨边界的 move 只重放一半**:一端在这块数据内部、另一端在外部时,只重放未被覆盖的那一半(只插不删,或只删不插),元素的最终位置与内容与预览一致。
- **同族的另外三处一并修**:append 的目标类型按应用时刻判定(不再按终态原路径现判)、字符串追加的终值按叶子的实际位置读;set / merge 的目标被同批后面的整体替换覆盖掉时直接跳过,不再误拒;merge 的原始值键之后再做字符串追加不再写两遍。
- **随机批差分扩形态**:生成器加进整体替换、嵌套数组内部的增删改、跨数组与跨边界的移动、字符串追加;并配一份不依赖 SDK 的参考实现,断言「预览 == 落盘 == 参考」。
- **dryRun 预览脱敏**:write 的 dryRun 预览与成功回执一样不输出 `__pg*` 内部字段(现在预览里带着 `__pgId` 与 `__pgNotes`)。
- 不新增配置项,不新增包导出;定级 patch。

## Capabilities

### New Capabilities

(无。)

### Modified Capabilities

`batched-patch-write` 由 `fix-silent-data-loss` 首次新增、尚未归档到 `openspec/specs/`;本 change 以 ADDED 要求的形式给它加两条,**须在 `fix-silent-data-loss` 与 `fix-silent-data-loss-followups` 归档之后再归档**。

- `batched-patch-write`: 新增「被整体写入覆盖的后续 patch 不重复应用」(含跨边界 move 的半程重放、随机批差分的形态扩展)与「dryRun 预览不泄露内部字段」两条要求。

## Impact

- **代码**:`src/core/tools/dataOps.ts`(`applyPatchesToBind` 的应用循环与写回重放、`validateWriteLocally` 的跳过判定、`writeSlot` 的 dryRun 分支)、`src/core/tools/jsonUtils.ts`(从 `moveByPath` 里抽出的插入动作,半程重放与它共用)。
- **公共面**:无变化。抽出的插入函数只在模块内部导出,不进包入口。
- **测试**:selftest(形态回归 + 差分生成器扩形态);沿用 `fix-silent-data-loss-followups` 建立的「预览 == 落盘 == 参考」口径。
- **发布**:建议与 `fix-silent-data-loss`、`fix-silent-data-loss-followups` 同版 —— 同一个主题(写回把数据改坏)、同一处代码,分开发布等于明知有坑先发一版。归档顺序:先那两个,后本 change。
- **不做**(已在 `openspec/deferred.md` 登记):重写写回模型(整体回写 clone / 三路合并);write 成功回执的「当前值」改取落盘后的数据。
