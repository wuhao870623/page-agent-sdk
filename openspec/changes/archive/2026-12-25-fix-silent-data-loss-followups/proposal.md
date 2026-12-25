# Proposal

## Why

`fix-silent-data-loss`(`00d2407` + `3f41bc6`,已提交、未发布)的四组修复经三方独立评审与逐条复核:规格里列出的场景全绿(自测 3984 / e2e 1404),新增用例放到修前代码上有 19 条变红。**但规格在若干形态下仍不成立**,而且其中三类是在原缺陷的位置上换了一种坏法:

1. **同批 patches 的静态重基算术仍有错,合法批次照样静默改坏数据**(`src/core/tools/dataOps.ts:319`、`:354-356`)。三处逻辑错:目标元素自身(或其祖先)在同数组内后移时下标算成 `d-1`;插入点比较用了字符串比较(`'10' <= '4'` 为真,下标到两位数就错位);move 到追加型目标(数组本身)时把存活的元素当成「已消失」,整条 set / merge 被跳过。另有两处同族:越界下标(clamp 到末尾)的合法写被误拒、可选字段被抹掉;record 的类数字键被当成数组下标位移(这一条是修复引入的回归,修前正确)。后果都是同一个形态 —— 兄弟元素的旧值写到目标元素上、请求的值丢失,而工具回执与 dryRun 预览显示的是请求值。随机批差分 400 批,修前 125 批「预览 ≠ 落盘」,修后仍有 23 批。
2. **两条已写进 CHANGELOG / CLAUDE.md 的修复没有代码**:「todos 中间件按委派实例化(#53)」—— `createHtmlSubagent()` 仍在工厂期只建一个实例,第二次委派带着上一次的清单(含未完成项);「被跳过的提交留 debugLogs」—— 规格与任务 4.3 都要求,实现只有 console.warn。
3. **并行委派的隔离只堵了一半**。新建组件改成追加语义之后,「零 vfs 触达」成了新建委派的常态,而结构校验在触达集为空时回退全量扫描,仍会把兄弟的半成品报给本次委派;渲染检查的收窄只对调过 `write` 的委派生效,纯 `vfs_edit` 的委派仍会把兄弟新建的组件拉进检查面。
4. **会话恢复的「读失败降级」漏了存储未就绪窗口**(`src/core/sdk/createChatSdk.ts:2293-2310`)。存储 5 秒未就绪被放行时读走内存后端、返回空快照而不抛错,显式 `session.id` 被沿用;存储就绪后的第一条新消息就覆盖原会话。原 design D3 写的是「顺带覆盖了这条路径」,实际没有。
5. **verify 的位移判定与读回口径不一致**:漏判 `patch` / `patches` 里的 `remove` 数组下标(本批主打的「先改后删」仍会误报);而会话里出现过一次位移之后,所有写的逐路径读回永久关闭,之后真实未生效的写也被放过。

这些都有可重跑的探针(`local/review-2026-12-24/probes/`,报告在 `local/review-2026-12-24/reports/{A,B,C}.md`)。原 design 自己列过风险「重基算错会把错误放大」,并承诺五形态回归,实际只落了三形态;三处新断言在修前修后都绿(空测试)。

## What Changes

- **位移取值改为按元素身份锚定**:在 patches 的应用循环里为每条 set / merge 记下目标所在的容器引用与键,后续 remove / move 应用时同步维护;校验与写回直接读「那个元素」的终值,不再用路径算术反推最终下标。删掉静态重基的五个辅助函数。批内没有 remove / move 时走原直读路径,行为不变。
- **随机批差分做成自测门禁**:固定 seed 生成批次,断言 dryRun 预览与落盘一致、每个元素的非目标字段保持原值。
- **`__pgId` 回填跟随元素**:整体 set 替换数组元素时在写回时刻继承被替换元素的 `__pgId`,随后的 remove / move 带着它走。append 落点回执按元素引用重算下标。
- **verify 的写参数解析与位移判定收敛**:解析与 stale-read 失效共用同一份 `(path, op)` 展开;位移判定逐条化 —— 一条写之后存在成功的位移写,才跳过它自己的逐路径判定,且只跳路径里含数组下标的写。
- **会话恢复**:存储就绪状态未落定、以及会话 meta 记录损坏时,读取按失败处理(降级到新会话 id),不当成「无快照」。`SESSION_RESTORE_FAILED` 进 debugLogs。
- **并行委派补全**:
  - 预声明子 agent 的中间件数组接受工厂条目,每次委派各自实例化;html 子 agent 的 todos 中间件改走工厂。
  - 结构校验:触达集存在(哪怕为空)就只扫触达集,不再回退全量。
  - 渲染检查:每次委派开始时初始化空的新建集;经 `eval_script` 新建的组件同样计入。
  - 提交因世代过期或半成品校验失败被跳过时,各写一条 debugLogs。
  - 「新建组件」的写法在全部提示词与随包分发的 skill 文档里统一为追加语义。
- **测试**:三处空测试改成有区分力的写法;补齐评审核实出的未覆盖分支。
- **文档与小修**:CHANGELOG / CLAUDE.md 的计数与位置勘误;`check-test-counts.mjs` 在有 `[Unreleased]` 时以它为准;`types/` 两个 d.ts 补 `appendLanded`;`jsonUtils.ts` 里的裸 NUL 字节改成转义写法。
- **定级**:修复为主。`SubagentConfig.middleware` / `SubagentOptions.middleware` 放宽为可含工厂条目,属加法,按公共面变更纪律记 minor;若要与 `fix-silent-data-loss` 合并按 patch 发,可改用 todos 中间件的内部复制钩子(design D4 的备选)。

## Capabilities

### New Capabilities

(无。)

### Modified Capabilities

四个能力都由 `fix-silent-data-loss` 首次新增、尚未归档到 `openspec/specs/`;本 change 修订它们的需求,**须在该 change 归档之后再归档**。

- `batched-patch-write`: 「位移后的校验与写回针对目标元素」从列举的五种形态扩到全覆盖(目标自身与祖先被 move、追加型与越界目标、两位数下标、record 键不算位移);新增「随机批次预览与落盘一致」「`__pgId` 跟随元素」两条要求。
- `write-back-verification`: 「读回判定对数组位移免疫」的口径由「本轮」改为逐条判定,`remove` 计入位移,只跳含下标路径。
- `session-restore-safety`: 「恢复失败不得覆盖已存会话」的触发条件从「读取抛错」扩到「无法确认已存内容」。
- `parallel-delegation-isolation`: 结构校验补「空触达集不回退」;渲染检查补「未新建组件的委派不纳入兄弟组件」;「被跳过的提交可见」明确 debugLogs 要求并扩到半成品跳过;新增「子栈中间件按委派实例化」「新建写法全文一致」两条要求。

## Impact

- **代码**:`src/core/tools/dataOps.ts`(patches 应用循环、`validateWriteLocally`、`__pgId` 回填、append 回执)、`src/core/harness/readInvalidation.ts`(导出写展开)、`src/core/harness/verify.ts`、`src/core/harness/subagent.ts`(子栈中间件装配)、`src/core/harness/todos.ts`(工厂形态)、`src/core/sdk/htmlSubagent.ts`、`src/core/sdk/codeAssetMiddleware.ts`、`src/core/sdk/htmlRenderCheck.ts`、`src/core/sdk/createChatSdk.ts`、`src/core/backends/storage.ts`、`scripts/check-test-counts.mjs`。
- **公共面**:`SubagentConfig.middleware` 与 `SubagentOptions.middleware` 的类型放宽(加法);`applyPatchesToBind` 的返回类型补上已有的 `appendLanded`。debugLogs 多出两类条目(提交被跳过、恢复降级)。不新增配置项、不新增导出。
- **测试**:selftest(sec-142 / 143 / 144 改写与增补、随机批差分)、e2e(`storage` 未就绪窗口、仓库文档一致性扫描)、类型对齐门禁。并行委派按约定跑真 LLM `parallel` 套件。
- **发布**:第 1–4 组是 `fix-silent-data-loss` 的发布前置 —— 它的 CHANGELOG 条目与 CLAUDE.md 契约句在本 change 完成前与代码不符。
- **不做**(登记 `openspec/deferred.md`,带触发条件):「本委派作用集」在结构校验 / 渲染检查 / 提交三处收敛成单一来源;`__pgBindNew` 改按 write 回执归属;write 成功回执的「当前值」改取落盘后的数据;评审报告里其余待实施 change 的内容不动。
