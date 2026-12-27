# Design

## Context

动机见 proposal.md「Why」。本节只列塑造方案的事实(2026-12-24/25 评审期对源码与探针核实):

- **patches 的应用与校验分两段**(`src/core/tools/dataOps.ts` 的 `applyPatchesToBind`):应用循环逐条 `applyPatchToClone` 到 clone,之后 `enforcePatches`(保护字段)和 `validateWriteLocally` 在终态 clone 上校验,最后按 `plan.writeBacks` 在 live 上按原序重放。set / merge 的校验值与写回值是同一个东西:终态 clone 上「目标元素」的值。原 change 用静态算术(`rebasePatchTarget` 等 5 个辅助函数)把原路径换算成终态下标,等于在 `moveByPath` 之外写了第二份移动语义。
- **身份在现有机制里是现成的**:clone 由 `deepClone` 得到,树内无别名;应用循环已经在用引用捕获后续改动(`appendCaptures` / `moveCaptures` 的注释:引用在 clone 内,后续 patch 继续改这些对象,校验时取到的即最终态)。`remove` 对数组元素是 splice、对对象键是 delete;`move` 复用同一个元素对象。
- **verify 的读回是会话级的**(`src/core/harness/verify.ts` 的 `extractWrites`):扫整段 messages、按路径去重保留最后一次操作,每轮重新判定所有历史写。写参数的展开目前有三份(`extractWrites`、`roundHasArrayDisplacement`、`readInvalidation.ts` 的 `effectiveWritePaths`),三份已经分叉:只有第三份认 `patch` / `patches` 里的 `remove`。
- **存储的未就绪窗口**(`src/core/backends/storage.ts`):后端预置为内存,`ready` 落定时整体换后端。窗口内 `load` 读内存后端返回 `undefined`(不抛),`createChatSdk` 的 `resolveAndLoad` 把它当成「读正常但无快照」。`switchSession`(`sessionLifecycle.ts:215`)首次 `load` 抛错时在改动任何状态前上抛,返回 `undefined` 时则用目标 id 建空会话。WebStorage 后端把解析失败的记录降级成 `undefined`。
- **子栈中间件**:`createHtmlSubagent()` 在工厂期建好中间件数组,`configToSubOpts` 每次委派按引用透传同一个数组。todos 中间件的清单与本轮计数、修订计数全部在闭包里。
- **作用集的三处口径**:结构校验读 `state.__pgTouched`,提交读 `__pgTouched ∪ pendingRetry`,渲染检查读 `__pgTouched ∪ bind 中 vfs 未检出的组件`;`__pgBindNew` 只在 `write` 调用后懒创建,`beforeAgent` 不初始化。

## Goals / Non-Goals

**Goals:**

- 每个 P1 / P2 缺陷都有一条在当前代码上确定性变红的回归用例,修后转绿。
- 「预览 = 落盘」不再靠人列举形态,而是有随机批差分门禁守着。
- 修法落在既有机制的延长线上:不新增配置项、不新增导出;唯一的类型放宽是加法。

**Non-Goals:**

- 重写 patches 的写回模型(整体回写 clone、三路合并)。写回顺序与保护字段强制不动。
- 把 verify 的读回改成按元素身份核对(`__pgId`)。仍是「出现过位移就跳过逐路径判定」的保守做法,只是把判定做准。
- 结构校验 / 渲染检查 / 提交三处的作用集收敛成单一来源;`__pgBindNew` 改按 write 回执归属。登记 deferred。
- 评审报告里其余待实施 change 的内容。

## Decisions

### D1 · 位移取值:应用循环里按元素身份锚定,取代静态重基

- **做法**:应用循环里每条 set / merge 应用之后记一个锚 `{ holder, key }`(holder = 目标的父容器在 clone 里的引用,key = 末段)。之后应用 remove / move 时同步维护已记下的锚:
  - remove 数组下标 i(父数组 A):holder 是 A 的锚,key 等于 i 的失效,大于 i 的减一;holder 在被移除元素子树里的失效。
  - remove 对象键 k(父对象 P):`{P, k}` 的锚失效;holder 在被移除值子树里的失效。
  - move 源 `(A, i)` 到落点 `(D, j)`:holder 是 A 的锚,key 大于 i 的减一、等于 i 的改记为 `{D, j}`;holder 是 D(且 D 不是 A)的锚,key 不小于 j 的加一。holder 在被移动元素内部的锚不用动,引用跟着元素走。
  - 落点下标以 `moveByPath` 的实际行为为准(由它回传),不在别处复述「先删后插、越界 clamp、数组本身 = 追加」。
- **取值**:批内含 remove / move 时,set / merge 的校验值与写回值直接读 `holder[key]`;锚已失效就跳过该条(merge 是该键)。批内不含位移操作时维持现有直读路径,行为不变。
- **record 的类数字键**:位移维护只在父容器是数组且末段是整数时触发,对象键天然不动。
- **为什么这样写回仍然正确**:与原 design D1 相同 —— 重放顺序不变,仍是「先在原路径写入,再由其后的 remove / move 带走」,写进原路径的值是该元素的终值。区别只是终值不再靠算术找,而是拿着元素的引用直接读。
- **为什么不修算术**:就地修要动四处(数值比较、去掉 `-1`、越界与追加型目标回退快照、判父容器类型),修完仍是 `moveByPath` 语义的第二份实现;追加型与越界目标拿不到终态下标,只能退成「按本条应用后的快照校验」。首版算术在评审的随机批差分里 400 批错了 23 批,就是这种实现的下场。
- **备选(否决,留作退路)**:静态算术就地修。若实施中锚的维护遇到硬阻碍,可退回此方案;本 change 的回归用例与差分门禁原样适用。

### D2 · 随机批差分进自测

- **做法**:固定 seed 的线性同余生成器;数组 12 到 14 个元素(保证出现两位数下标);每批 2 到 5 条 patch(set 叶子 / merge / remove / move 到下标、数组本身、越界下标),只生成能成功应用的批次。每批断言两件事:dryRun 返回的 clone 与落盘后的 bind 深比较相等;逐元素看,没被本批写到的字段保持原值,被写到的字段等于本批最后一次写入的值。
- **来源**:评审探针 `local/review-2026-12-24/probes/A/p5-fuzz.ts` 可直接移植(修前 125 批、当前 23 批不一致)。
- **为什么是它**:原 design 自己列了风险「重基算错会把错误放大」,承诺的五形态回归只落了三形态。靠人列举形态守不住,差分是把这条风险变成机制。

### D3 · `__pgId` 跟随元素;append 回执按引用重算

- **`__pgId`**:整体 set 写回一个数组元素时,若写入的对象没有 `__pgId` 而原位元素有,写回那一刻就继承原位的 id,之后由同批的 remove / move 写回带着走。事后的按位置兜底只对没有位移的批次成立,不再承担位移批次。继承动作经 `applyPatchesToBind` 的注入回调完成,与现有 `internalAfterWrite` 同一层,dataOps 不需要知道 `__pgId` 的含义。
- **append 回执**:每条 append 记下自己推入 live 的元素引用,全部写回结束后按引用在数组里的位置算下标;不再用「起始下标到数组末尾」推算。

### D4 · 子栈中间件按委派实例化

- **做法**:`SubagentConfig.middleware` 与 `SubagentOptions.middleware` 的类型放宽为可含工厂条目 `() => Middleware`;`runSubagent` 装配子栈时逐次调用工厂。html 子 agent 的 todos 条目改成工厂。装配期遍历中间件做注入的地方(`createChatSdk` 给 validate 中间件注入控制器)跳过函数条目。两个 d.ts 同步,types-alignment 的断言跟着更新。
- **为什么动公共类型**:集成方照文档给自定义子 agent 挂 `createTodosMiddleware()` 时是同样的共享;只修内置的一处,等于留一个文档仍在推荐的坑。加法不破坏任何现有传值,非工厂条目行为不变。
- **备选一(否决)**:todos 中间件带一个内部复制钩子,由 `runSubagent` 调用。不动公共类型,可按 patch 发,但只救 todos 一类,且是没写进文档的内部协议。若发布时坚持 patch 定级,用这条。
- **备选二(否决)**:todos 的状态迁到 agent state。主栈也要跟着验,改动面超出本 change。

### D5 · verify:写参数解析单一来源,位移判定逐条化

- **解析单一来源**:`readInvalidation.ts` 把「写记录 → `(path, op, value)` 列表」的展开导出成一个纯函数,`effectiveWritePaths`、verify 的 `extractWrites`、位移判定三处共用。`extractWrites` 按路径去重的语义保留。
- **逐条判定**:每条写记录带消息序号。对某条写 W,如果存在序号不早于 W 的、成功的位移写(删除数组元素,或 move),并且 W 自己的路径含数组下标段,就跳过 W 的逐路径判定。「成功」以该写的 ToolMessage 不匹配拒绝正则为准。整体 schema 校验的口径不变。
- **为什么不是「本轮」**:读回检查本来就扫整段会话,历史轮的写每轮重新判。原规格写「本轮」、实现扫全会话,是第一处分叉;如果只把位移判定改成「本轮」,历史轮删过的下标会每轮重新误报。逐条判定同时消掉「一次位移永久关闭读回」和「历史位移反复误报」两头。
- **文案**:读回不符的回灌在「读回与预期不符」之外带上观察到的事实(例如「删除后读回仍有值」),比只有一句泛称更好诊断;不恢复「疑似未生效」这种定性。

### D6 · 会话恢复:无法确认已存内容一律按读失败

- **做法在存储层**:`createSessionStore` 记录就绪状态是否落定。未落定(超时放行窗口内)且后端不是显式 memory 时,`load` 以一条明确的错误拒绝;`listSessions` 维持现状(窗口内返回空列表,不会造成覆盖)。就绪后落定为降级内存时也维持现状 —— 那时内存就是全部状态。
- **损坏记录**:WebStorage 后端区分「不存在」与「解析失败」:扫描(列表)路径继续跳过坏记录,守住「列表不因坏记录永久失败」;`load` 读会话 meta 时让解析失败抛出。
- **调用方不用改**:`resolveAndLoad` 的 `safeLoad` 已经把失败接到降级会话;`switchSession` 的首次 `load` 抛错时在改动任何状态之前上抛;`exportSession` 在窗口内会明确失败,而不是导出一份空快照。
- **为什么不在 `resolveAndLoad` 里判就绪超时**:未就绪是存储自己的状态;只在初始化的显式 id 分支处理,会漏掉 `switchSession`(它在该窗口里会用目标 id 建空会话)。
- **留痕**:`SESSION_RESTORE_FAILED` 的每个发出点都写一条 debugLogs(初始化时 agent 尚未构造,落定后补写),context 带上拿得到的 id。

### D7 · 并行委派:作用集补全与留痕

- **结构校验**:触达集是 `undefined` 才回退到全前缀扫描;是集合(哪怕为空)就只扫它。空触达集的委派没有待提交的文件,全量扫不是提交口径。
- **渲染检查**:code-asset 中间件在 `beforeAgent` 里把 `__pgBindNew` 初始化为空集(与 `__pgTouched` 同一点),没有新建组件的委派就有一个明确的空集,过滤对每次委派都生效。新建组件的差集跟踪从 `write` 扩到 `eval_script`。
- **留痕**:code-asset 中间件加一个可选的日志回调(装配期传入 debugLogs 的写入口),世代过期跳过与半成品跳过各写一条带 stage、组件名、原因的记录。`__pgGenSuperseded` 也在 `beforeAgent` 初始化。
- **文档**:内置提示词里的 N 明确为回执给出的下标,删掉「N = 数组长度」的残留句;`skills/html-fragment/SKILL.md` 同步为追加写法。配一条机械化的文档一致性检查。

### D8 · 测试口径

- 一致性断言走函数级:`applyPatchesToBind({ dryRun: true })` 返回的 clone 与落盘后的 bind 深比较,不从回执里被截断的字符串上抽 JSON。
- 每条回归用例先在当前代码上跑红。
- 三处空测试改写:sec-142 的「目标随后被删」用「兄弟字段是脏值」的变体(修前会误读脏兄弟而误拒,修后跳过);sec-144 ③ 先给渲染检查注入控制器,让被测分支真的执行;⑤ 改成对提示词的断言,并配上 `__pgId` 注入。

## Risks / Trade-offs

- [锚的维护漏掉某种 remove / move 形态] → 随机批差分(覆盖下标 / 数组本身 / 越界 / 嵌套)加逐元素性质断言;原有自测一条不少;不含位移操作的批次走原路径,零变化。
- [存储层在窗口内拒绝读,波及其它调用方] → 已盘点 `store.load` 的调用点(初始化两处、`switchSession` 两处、`exportSession`);只在未落定窗口生效,落定后的行为逐处不变。
- [中间件类型放宽与装配代码] → 装配期跳过函数条目;types-alignment、exports、types-novue 三道门禁;集成方传实例数组的行为不变。
- [verify 口径变化] → 没有位移的写判定不变;有位移时只跳路径里含下标的写,根字段照常。
- [提示词改动需要真机验证] → `parallel` 真 LLM 套件加 `--baseline-diff`。
- [随机批差分误报] → 生成器只产能成功应用的批次;seed 固定,失败可复现。

## Migration Plan

无配置迁移、无数据迁移。公共面只有加法(中间件数组的类型放宽、`applyPatchesToBind` 返回类型补齐已有的 `appendLanded`)。

发布与归档:本 change 与 `fix-silent-data-loss` 是同一个发布单元,第 1 到 4 组完成之前不发布后者。归档顺序是先 `fix-silent-data-loss`、后本 change —— 本 change 的 `MODIFIED` 指向的四个能力由前者首次新增,`openspec validate` 目前对此给出「目标 spec 不存在」的提示,前者归档后消失。

回滚:整体 revert。

## Open Questions(实施期已结案)

- **「已存记录损坏」的两个入口**:红测试确认现状不满足 —— WebStorage 后端把解析失败降级成 `undefined`,不抛错,显式会话 id 被沿用、新消息覆盖仍完好的对话记录。按 3.2 实施:后端另挂一个模块内部的严格读,`load` 用它,公开的 `get` 口径不变。
- **move 的落点下标怎么拿到**:取「出参」—— `moveByPath` 加可选第 4 参 `landing?: { index: number }`,三个成功分支各回写一次(sec-142 六条直测)。

## 实施期新发现(不在本 change 范围;✅ 两条已随 [`fix-covered-patch-replay`](../fix-covered-patch-replay/) 实施完成,2026-12-26)

- **整体 set 一个容器之后,同批又对容器内部做结构性 patch,写回会重复应用**(删一个变删两个、move 落空或重复、嵌套 set 凭空造出元素)。既有缺陷,在 HEAD `3f41bc6` 上即如此,与身份锚定无关(探针 `local/review-2026-12-24/probes/main/p-container-set.ts`)。成因是写回模型只对同路径的 append 判断「已被更早的整体 set 覆盖」。随机批差分的生成器目前只有元素级操作,所以门禁是绿的 —— 补这个形态时要把它加进生成器。建议与身份锚定一起修(同一处代码)。
  - 立项时核实:范围比这里写的宽 —— append 进来的新元素同样是终值来源(它自己挪了位置之后也是),共 14 个坏形态;修法、备选与差分扩形态见 `fix-covered-patch-replay` 的 design。
- **write 的 dryRun 预览没有脱敏 `__pg*`**(成功回执有):一行修,待定归属。
