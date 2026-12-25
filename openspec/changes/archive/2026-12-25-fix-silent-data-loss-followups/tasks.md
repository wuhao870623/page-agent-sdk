# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。第 1 到 4 组是 `fix-silent-data-loss` 的发布前置,第 5 组不阻断发布;各组自带该组的测试与文档,第 6 组只做跨组集成检查。回归用例先在当前代码上跑红再修;对应的评审探针在 `local/review-2026-12-24/probes/`(`npx tsx <文件>` 可重跑),结论在 `local/review-2026-12-24/reports/{A,B,C}.md`。

## 1 · 同批 patches:位移取值按元素身份锚定

- [x] 1.1 回归用例先红:sec-142 增补规格 `batched-patch-write` 的新场景 —— 目标自身后移、追加到数组末尾、移到越界下标(必填字段与可选字段各一条)、两位数下标的兄弟位移、两位数的目标下标、对象的类数字键、祖先被 move;把「目标随后被删」改成「兄弟字段是脏值」的变体并补 merge 键随元素被移走。一致性断言改成函数级(`applyPatchesToBind({ dryRun: true })` 的 clone 与落盘 bind 深比较)。验证:当前代码上运行,除「位移形态下的非法值仍被拒」(现状已满足,留作现状锁)外的新断言全红,红法与探针 `probes/main/p-*.ts`、`probes/A/p1`–`p4`、`probes/A/p7` 一致。
  - 注(2026-12-25):直跑 sec-142 在修前代码上 22 通过 / 23 失败,红法与探针一致(目标得到兄弟旧值、请求值丢失、越界下标被拒、record 键被拒或被改写、祖先后移写进兄弟 section)。
- [x] 1.2 随机批差分门禁:selftest 里加固定 seed 的批次生成器(design D2,可从 `probes/A/p5-fuzz.ts` 移植),每批断言 dryRun 预览与落盘深比较相等,并逐元素断言「没被本批写到的字段保持原值、被写到的字段等于最后一次写入值」。验证:当前代码上为红(探针口径为 400 批里 23 批不一致);1.3 完成后为绿。
  - 注:生成器比探针的更密(12–14 个元素、每批 2–5 条 patch、move 目标三形态),修前 400 批里 53 批不一致;逐元素性质用「参考模型」表达 —— 按语义直接改一份副本,断言「预览 == 落盘 == 参考模型」。
- [x] 1.3 `src/core/tools/dataOps.ts`:按 design D1 在 `applyPatchesToBind` 的应用循环里为 set / merge 记锚,并在 remove / move 应用时维护;批内含位移操作时校验值与写回值改读锚;删除 `rebasePatchTarget`、`shiftSiblingIndex`、`splitPathLast`、`isIndexSeg`、`isSameOrAncestorPath`;move 的落点下标取自 `moveByPath` 的实际行为(design 的 Open Question 二选一,在任务行下注明所选)。验证:1.1、1.2 全绿;`npm test` 汇总失败数为 0,原有断言一条不少。
  - 注:Open Question 取「出参」—— `moveByPath` 加可选第 4 参 `landing?: { index: number }`,三个成功分支各回写一次,不在别处复述移动语义。维护规则比 design 多一条:整体 `set` 替换掉旧值时,挂在旧值子树里的锚一并失效(否则读到已摘除的对象)。批内无 remove / move 时不建锚、走原路径直读,零行为变化。`npm test` 4017 / 0(sec-110 有一条 40ms 定时器的断言在全量跑时偶发差 1 毫秒,单跑 6 次全绿,与本 change 无关)。
- [x] 1.4 `__pgId` 跟随元素:整体 set 写回数组元素时继承原位的 `__pgId`(经 `applyPatchesToBind` 的注入回调),位移批次不再依赖事后的按位置兜底。先写红测试。验证:规格「新建元素的 __pgId 跟随元素本身」两个场景绿;自测里既有的 `__pgId` 回填用例(内容相等匹配、位置兜底、新增补齐)结果不变。
  - 注:实施时发现问题比规格列的大(探针 `probes/main/p-pgid.ts` G1–G5)—— 事后按位置兜底在任何有位移的批次里都会错位:删末位 + 追加的新元素拿到被删元素的 id、前删 + 追加与现存元素重复、move 后整体替换拿到别人的 id;另外「内容相等匹配」会把追加的相同内容元素认成现有元素。做法因此是:patch 写回路径在**每条整体 set 写回之前**调 `internalOnReplace` 就地回填(受跟踪数组本身 / 其祖先下的数组 / 元素级继承),全部写回之后只 `supplementPgId`(整体替换类写路径 `commitSetToBind` / eval 整体替换仍用原两段式,不变)。规格相应补了三个场景(位移之后整体替换 / 追加的新元素不继承被删元素的 id / 追加内容相同的元素也拿新 id)。
  - ⚠️ 实施期新发现(未修,另行上报):「整体 set 一个容器 + 其后对容器内部做结构性 patch」的写回会重复应用 —— 删一个变删两个、move 落空或重复、嵌套 set 凭空造出元素。HEAD 上即如此(`probes/main/p-container-set.ts` H1–H7),本 change 的身份锚定没有改变它;属于写回模型的既有缺陷,不在本 change 规格面内。
- [x] 1.5 append 回执:写回全部结束后按元素引用重算新元素下标。先写红测试(同批两次追加再前删 → 回执索引重复且过期)。验证:规格「同批多次追加后的回执索引」绿;单次追加的回执格式不变。
  - 注:修前的推算是「起始下标到数组末尾」,同批第二次追加的起始下标等于数组长度、一条都报不出来;新元素在批内被 move 走时仍报原位。现在按元素引用在 raw bind 上 `indexOf`。
- [x] 1.6 类型与文档:`types/index.d.ts` 与 `types/headless.d.ts` 的 `applyPatchesToBind` 返回类型补 `appendLanded?`;CHANGELOG `[Unreleased]` 的 patches 条目、CLAUDE.md 的「patches 位移重基」契约句改述为元素身份锚定的口径。验证:`npm run test:types-alignment`、`npm run test:types`、`npm run test:exports` 通过;两处文档不再有「静态重基」的表述。
  - 注:两个 d.ts 同步的还有 `moveByPath` 的可选出参 `landing`、`applyPatchesToBind` 的可选入参 `internalOnReplace`、`validateWriteLocally` 的可选入参 `anchors`;顺手对齐了 headless.d.ts 里 `EditOp` 漏掉的 `'move'`(主 d.ts 有、headless 没有)。四道门禁(exports / types / types-alignment / types-novue)全过;另用排除 `__tests__` 的临时 tsconfig(`local/review-2026-12-24/tsconfig.src.json`)单独核过 `src/core` 在 strict + noUnusedLocals 下 0 错 —— 官方的 src 真错门禁会被测试树的语法噪声盖住。第 1 组结束时 `npm test` 4027 / 0。

## 2 · verify:读回判定逐条化

- [x] 2.1 回归用例先红:sec-143 增补规格 `write-back-verification` 的新场景 —— 同一批次里的 remove 不误报、位移之后的写入照常判定、位移轮里不含下标的路径照常判定、被拒绝的位移不计入。验证:当前代码上四条全红(结论同探针 `probes/A/p8-verify.ts` 的 V1–V4)。
  - 注:当前代码上 6 条新断言全红(同一批次里的 remove 误报、位移之后的写被放过、位移轮里根路径被跳过、被拒的 move 触发免检、record 键被当成下标、文案没有观察事实)。
- [x] 2.2 `src/core/harness/readInvalidation.ts`:把「写记录 → `(path, op, value)` 列表」的展开导出成纯函数,`effectiveWritePaths` 改用它。验证:自测里 stale-read 失效的既有用例全绿,零行为变化。
  - 注:导出 `expandWriteOps(rec): WriteOpPair[] | null`,`effectiveWritePaths` 改用它(零行为变化,sec-99 / sec-128 直跑全绿)。
- [x] 2.3 `src/core/harness/verify.ts`:`extractWrites` 与位移判定改用 2.2 的展开,删除 `roundHasArrayDisplacement` 与 `args.jsonPath` 的死分支;位移判定按 design D5 逐条化(该写之后存在成功的位移写,且路径含数组下标,才跳过逐路径判定);读回不符的回灌带上观察到的事实。验证:2.1 全绿;sec-18 与 sec-143 里的文案断言同步更新;没有位移的写,判定结果与修前一致。
  - 注:位移判定需要的「这段是不是数组下标」要读 live root —— 路径字面上分不出 record 的类数字键;父容器此刻不存在时保守按数组算(可能是被同批的删除带走了)。「是否数组元素」同样用于被删路径本身。整体 schema 校验改为每次 check 只算一次,文案逐条产出保持原样;被跳过的写在循环后补一次。去重仍按 path 保留最后一次操作,位移写的序号单独收集(不随去重丢失)。sec-143 由 7 条增至 13 条,sec-18 的 22 条文案断言不改即绿(保留了「读回与预期不符」字样,前面加观察事实)。
- [x] 2.4 文档:CHANGELOG 的 verify 条目与 CLAUDE.md 的「写后读回对数组位移免疫」契约句改为逐条口径(去掉「本轮」)。验证:两处表述与规格 `write-back-verification` 一致。
  - 注:规格 `write-back-verification` 另补一个场景「对象键的删除不计入位移」。

## 3 · 会话恢复:无法确认已存内容按读失败

- [x] 3.1 回归用例先红:e2e `storage` 增补 —— 存储未就绪时以显式 id 启动、就绪后发消息(原会话不被覆盖、实际 id 不同、事件带两个 id);未就绪期间调 `switchSession`(调用失败、当前会话不变);WebStorage 的 meta 记录损坏(初始化与 `switchSession` 两个入口)。验证:前两组在当前代码上为红(结论同探针 `probes/B/p1-session-restore-ready-timeout.ts`);损坏记录的两个入口若现状已满足,在任务行下注明并保留用例作现状锁(design 的 Open Question)。
  - 注:e2e `storage` 由 78 条增至 91 条。未就绪窗口用极简伪造 IndexedDB 复现(`open` 可挂起、稍后释放):挂起期间会有两个 store 打开同一个库(会话存储与 skill 存储),释放时必须一起放行 —— 第一版只放了最后一个,会话 store 仍挂着,「新消息覆盖 S1」那条断言在修前假绿,靠对照探针(`probes/main/e2e-notready.mjs`)查出来。「已存记录损坏」两个入口在当前代码上确认是坏的(design 的 Open Question 结案:WebStorage 后端把解析失败降级成 undefined,不会抛错),不是「现状已满足」。
- [x] 3.2 `src/core/backends/storage.ts`:按 design D6,就绪状态未落定的窗口内 `load` 以明确的错误拒绝(`listSessions` 维持现状);WebStorage 后端区分「不存在」与「解析失败」。验证:3.1 全绿;既有 storage e2e(含 5 秒放行、降级内存、坏记录不拖垮列表的用例)不变。
  - 注:落在 `createSessionStoreImpl`:`settled` 标记 + `durablePending()`(目标后端是持久后端、未注入后端、尚未落定),`load` 在这一窗口抛错;`listSessions` 与写路径不变(窗口内照常走内存)。损坏记录没有动公开的 `get` —— sec-08 钉着 P1-12「损坏记录返 undefined」,写路径也靠它自愈;改为 WebStorage 后端额外挂一个模块内部的严格读(`STRICT_GET` symbol,不在 `StorageBackend` 接口上),只有 `load` 用它。既有 storage e2e 与 sec-08 / sec-111 全绿。
- [x] 3.3 `src/core/sdk/createChatSdk.ts`:`SESSION_RESTORE_FAILED` 的每个发出点写一条 debugLogs,context 带上拿得到的 id;清掉引用了不存在的函数名的注释和 `requestedId` 的死分支。验证:e2e 断言降级后 debugLogs 含该 code 与实际会话 id。
  - 注:`createChatSdk` 里加一个初始化期缓冲(`initLogs`):降级发生时 agent 还没构造,先缓冲,`createAgent` 之后补写。`safeList` 失败路径原先自己发一条不带 id 的事件,改为交给 `startDegradedSession`(发事件 + 留痕都带实际 id),发出点收敛到一处;引用了不存在的 `emitRestoreFailed` 的注释一并改正。
- [x] 3.4 文档:`fix-silent-data-loss` 的 design D3 加一行勘误(未就绪路径由本 change 补齐);CHANGELOG 的恢复条目与 CLAUDE.md 的「恢复读失败降级会话」契约句补上未就绪与记录损坏两种触发;usage-guide 中英同步。验证:各处表述与规格 `session-restore-safety` 一致。
  - 注:原 change 的 design D3 勘误在规划时已加;本任务补的是 CHANGELOG(新增一条「读失败的另外两个入口」)、CLAUDE.md 契约句、usage-guide 中英。

## 4 · 并行委派:补全隔离与留痕

- [x] 4.1 todos 中间件按委派实例化:先写红测试(先后两次委派清单互不继承、并行委派的同轮计数互不干扰);按 design D4 把 `SubagentConfig.middleware` 与 `SubagentOptions.middleware` 放宽为可含工厂条目,html 子 agent 的 todos 条目改成工厂,两个 d.ts 同步。验证:规格「子栈中间件按委派实例化」两个场景绿;`npm run test:types-alignment`、`npm run test:types-novue`、`npm run test:exports` 通过;e2e `subagents` 的既有用例不变。
  - 注:类型放宽落在 `harness/subagent.ts`(`SubagentMiddlewareEntry = Middleware | (() => Middleware)`,`runSubagent` 装配子栈时逐条解析),html 子 agent 的 todos 条目改工厂,`createChatSdk` 装配期做 `_setGetController` 注入时跳过工厂条目。测试三层:配置层(条目是工厂、两次实例化清单与同轮计数互不相通 —— 并行那条是确定性模拟「兄弟的 beforeModel 插在本委派同轮两次 write_todos 之间」)、真实 `use_<id>` 委派(探针工厂被调两次、各跑各的 beforeAgent)、e2e `capability-packs`(真 html 子 agent,第二次委派的提示词里没有上一会的未完成项;修前红)。踩坑:自测里的桩模型要声明 `contextWindow = 200000`,否则子 agent 装配的「上下文 ≥200K」校验先把它拦了,工厂根本没被调用(第一版测试因此误红)。d.ts 只动了 `SubagentOptions.middleware`(`SubagentConfig.middleware` 在 d.ts 里本就是 `any[]`,不收紧)。
- [x] 4.2 结构校验:触达集存在(哪怕为空)就只扫触达集,不再回退全量。先写红测试(空触达集 + 兄弟坏文件 → 反馈含兄弟文件)。验证:规格「零触达的委派不检查兄弟文件」绿;触达集缺失时的回退用例不变。
  - 注:判据从「触达集非空」改成「触达集不是 undefined」。提交侧本来就有兜底:`pendingRetry` 里的文件 commit 前会跑同一个校验器,空触达集不校验不会放过半成品。
- [x] 4.3 渲染检查:`__pgBindNew` 在 `beforeAgent` 初始化为空集,新建组件的差集跟踪从 `write` 扩到 `eval_script`;改写 sec-144 ③(先给渲染检查注入控制器,让被测分支真的执行)并补「空集」「缺失」两种对照。验证:规格「渲染检查只覆盖本委派的文件与新建组件」两个场景绿;临时去掉过滤那一行时断言变红(证明不再是空测试)。
  - 注:sec-144 ③ 重写为六个断言:先 `setGetController` 接线,再分别断言「没有新建集 → 兄弟进面(回退,现状)」「有新建集 → 兄弟不进」「空集 → 一个都不进」「真实 codeAsset 的 beforeAgent 给出空集 + 纯 vfs_edit 委派不渲染兄弟新组件」「新建组件的委派渲染自己的」「eval_script 新建也计入」。
- [x] 4.4 提交跳过留痕:code-asset 中间件加可选的日志回调,世代过期与半成品两种跳过各写一条 debugLogs;`__pgGenSuperseded` 在 `beforeAgent` 初始化(三行赋值并一行)。验证:规格「被跳过的提交可见」两个场景绿;sec-144 ② 补上「兄弟的最终稿进入 data.code」的正向断言。
  - 注:codeAsset 加可选 `onLog`(条目形状与 debugLogs 同构,装配期直接 push 进主 agent 的 debugLogs —— 子 agent 的日志本就下沉到主);没有回调时退回 console.warn(直接构造的测试不丢痕迹)。`__pgGenSuperseded` 在 beforeAgent 初始化,三行赋值并一行;组件名用 `name || pgId`。keep_external 那条**保留** console.warn(e2e 钉着既有契约),只另补一条 debugLogs —— 第一版把它也换掉,e2e「H1 人工并发留痕」变红。
- [x] 4.5 新建写法全文一致:删掉 `htmlSubagent.ts` 新建条目里「N = 数组长度」的残留句(N 明确为回执给出的下标),`skills/html-fragment/SKILL.md` 与过期注释同步;改写 sec-144 ⑤(改成对内置提示词与 skill 文档的断言,并配上 `__pgId` 注入);加一条机械化的文档一致性检查(内置 system prompt、skill 文档内容、`skills/` 与 `doc/`)。验证:规格「文档一致性检查」绿;把 `skills/html-fragment/SKILL.md` 临时改回下标写法时该检查变红。
  - 注:机械扫描放在 sec-144 ⑤(`node:fs` 读 `skills/html-fragment/SKILL.md`、usage-guide 中英、README 中英,禁 `op:'set',jsonPath:'components.N'` 与「N = 数组长度」两类写法;`del components.N`、`validate_code({jsonPath:'components.N.code'})` 这类合法用法不误伤)。⑤ 的 read 投影断言配上了 `pgIdPaths`,不再是恒真。
- [x] 4.6 文档:CHANGELOG 与 CLAUDE.md 的「并行委派互不干扰」按实际落地的内容改写。验证:6.2 的声明对账里不再有 ❌ 与 ⚠️。
  - 注:CHANGELOG 的四条并行委派条目按实际落地内容重写,新增「子 agent 提交被跳过只有 console.warn」一条与 `### Added` 段(工厂条目 / `moveByPath` 出参 / 纯函数签名 / debugLogs 新条目);CLAUDE.md 契约句重写;usage-guide 中英的 `SubagentConfig.middleware` 说明补工厂写法。
- [x] 4.7 真 LLM 验证:`npm run test:real parallel`,再 `--baseline-diff`。验证:套件通过且无劣化;无 key 时自动 skip,并在 5.4 的 deferred 登记里写明待补跑。
  - 注(2026-12-25 实跑,dev server 新起后):`parallel` 7/7 全过(同轮 2 个 use_html、子 agent 时间窗真并发、两个 custom 组件落地、主 write 穿插、标题改写、零致命错误);模型自发用追加语义新建(task 文本写的就是「追加到 components 数组末尾」)。基线对比(2026-09-29 录制):prompt 135847 → 163228(+20% ▲)、completion −39% ▼、toolCount 31 → 34、耗时 183s → 176s —— 相对上一个提交上的实测(+24% / +13%)无劣化,▲ 是多个 minor 的累积;基线是入库文件,留到发布时统一重录(已登记 deferred)。

## 5 · 文档、计数与小修

- [x] 5.1 `scripts/check-test-counts.mjs`:CHANGELOG 有 `[Unreleased]` 时以它为准。验证:在尚未折叠 `[Unreleased]` 的提交上运行,输出计数一致(当前为红)。
  - 注:判据 = `[Unreleased]` 段里有「X → **Y**」计数箭头就取它,否则(发布后被搬空的壳)回落最新版本段 —— 保留了 2026-09-30 那次修的初衷(空壳不能当基准)。修前在 HEAD 上报「计数漂移」,现在 ✓。
- [x] 5.2 勘误:CHANGELOG 里 e2e 新增断言数的标注改为实际数、#40 条目的文件位置;CLAUDE.md 里「集成层 e2e」的旧计数;`fix-silent-data-loss` 的 tasks 5.1 所述 Changed 项数。验证:5.1 的脚本在 HEAD 上为绿;各处与事实一致。
  - 注:e2e 的增量按实测重标 —— 对 HEAD(4.29.2)产物逐模块计数:storage 66 → 91(+25:原 change 的恢复安全 10、本 change 15)、capability-packs 178 → 181(+3);「+6」原标注既不是原 change 的实际增量也不是总数增量。#40 的文件位置、CLAUDE.md 两处旧计数、原 change 的 tasks 5.1 / 5.2 / 6.2 勘误均已改。
- [x] 5.3 小修:`src/core/tools/jsonUtils.ts` 里的裸 NUL 字节改成 `\u0000` 转义写法;`verify.ts` 的 JSDoc 按新语义更新;`tests/browser/complex-demo.spec.ts` 的 `openComplexDemo` 支持带参数的路径,并把 `?huge=1`、`?deep=1`、`?shot=1` 四处统一走它。验证:`file src/core/tools/jsonUtils.ts` 报告为文本;`npm run test:browser` 独占运行全绿。
  - 注:另顺手给了 sec-110 一条 40ms 定时器断言 5ms 的时钟粒度容差(全量自测里偶发差 1 毫秒,单跑恒绿;纯测试,不改行为)。`file jsonUtils.ts` 现报告 Unicode text;`npm run test:browser` 独占跑 194 passed + 1 skipped。
- [x] 5.4 收尾登记:4.7 若因无 key 被跳过,在 `openspec/deferred.md` 2026-12-25 段登记待补跑;`openspec/changes/README.md` 与 `openspec/project.md` 里本 change 的状态描述改为实际进度(规划时已登记,索引与 deferred 的条目见这两处)。验证:`openspec validate fix-silent-data-loss-followups --strict` 通过;索引里的链接可达。
  - 注:4.7 已实跑,无需登记待补跑。deferred 2026-12-25 段新增两小节:实施期新发现两处既有缺陷(整体 set 容器 + 其后容器内部的结构性 patch → 写回重复应用,建议优先处理;write 的 dryRun 预览未脱敏 `__pg*`)与真 LLM 基线陈旧;并更正了「回执当前值取落盘数据」条目里一处不准确的表述(成功回执其实已脱敏)。索引与 project.md 已改为「实施完成、待提交」。

## 6 · 集成门禁(只做跨组检查)

- [x] 6.1 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`。验证:各命令退出码 0。
  - 注(2026-12-25 实测):build ✓;`npm test` 4061 / 0;`npm run test:e2e` 1422 / 0;`npm run test:browser` 194 passed + 1 skipped;exports 25 / 0、types、types-alignment、types-novue 全过;`test:size` 先红(7 处文档里的 headless 体积 800KB → 810KB 过期),按约定 `node tests/size-check.mjs --write-docs` 写回后 27 / 0(headless 807.9KB ≤ 880KB,余量 8.2%)。另用排除 `__tests__` 的 tsconfig 单独核过 `src/core`:strict + noUnusedLocals 下 0 错。全量自测第一次跑出一条红:sec-67 既有断言「html 子 agent 的 middleware[0] 是 todos 实例」—— 工厂化后它本来就是函数,按新契约改写(sec-67 一条,数目不变)。
- [x] 6.2 声明对账复跑:对 CHANGELOG `[Unreleased]` 里归属这两个 change 的每条声明,逐条给出代码位置与测试位置。验证:没有 NOT FOUND;`node scripts/check-test-counts.mjs` 一致;`npm pack --dry-run` 的文件清单不含 `.env`、`src`、`examples`、`local`、`openspec`。
  - 注:逐条对账,全部有代码 + 测试(行号为 2026-12-25 工作区):① patches 按元素身份取值 → `dataOps.ts:304` WriteAnchor / `:347` shiftAnchorsForMove / `:365` maintainAnchors / `:612`、`:644` 取值;sec-142。② `__pgId` 回填 → `dataOps.ts:785`、`:1193` internalOnReplace、`:1211` internalAfterPatches;sec-142。③ append 回执 → `dataOps.ts:881`、`:917`;sec-142、sec-144 ④。④ verify 逐条豁免 → `verify.ts:114`、`:131`、`:143`、`:243`,解析同源 `readInvalidation.ts:144`;sec-143、sec-18。⑤ 恢复读失败降级 → `createChatSdk.ts:2272`、`:2280`;e2e storage:468、:513。⑥ 读失败的另两个入口 → `storage.ts:310`、`:318`、`:424`、`:598`;e2e storage:619、:628、:667、:675;debugLogs `createChatSdk.ts:2260`、`:2552`,e2e storage:474。⑦ 结构校验只扫触达集、空集不回退 → `htmlSubagent.ts:248`;sec-144 ①。⑧ 回流 + 提交跳过留痕 → `codeAssetMiddleware.ts:204`、`:412`、`:433`、`:441`,`createChatSdk.ts:1098`;sec-144 ②(含「各改各的组件两份终稿都进 data.code」的正向对照)。⑨ 渲染检查只认本委派新建、每次委派即有空集、eval_script 计入 → `htmlRenderCheck.ts:374`,`codeAssetMiddleware.ts:281`、`:358`;sec-144 ③。⑩ 新建一律 append(三处提示 + 随包 skill) → `htmlSubagent.ts:126`、`:163`、`:182`,`codeAssetMiddleware.ts:322`,`skills/html-fragment/SKILL.md:19`;sec-144 ④⑤、sec-75:211。⑪ todos 按委派实例化 + 工厂条目 → `subagent.ts:728`、`:731`、`:519`,`htmlSubagent.ts:376`,`createChatSdk.ts:1103`;sec-144 ⑥、e2e capability-packs:368、sec-67。⑫ `moveByPath` 出参 → `jsonUtils.ts:283`;sec-142 六条直测。`npm pack --dry-run` 25 个文件,不含 `.env` / `src` / `examples` / `local` / `openspec`;`check-test-counts` ✓。
- [x] 6.3 计数同步:CLAUDE.md 与 README 中英文的计数按 6.1 的实测更新。验证:与 6.1 的输出一致。
  - 注:最终计数 selftest 3984 → **4061**(+77:sec-142 +49、sec-143 +6、sec-144 +22)、e2e 1404 → **1422**(+18:storage +15、capability-packs +3)、browser 194 未变;CLAUDE.md(自测行、计数同步行、两处命令注释)、README 中英文徽章与 e2e 注释、CHANGELOG 计数行同步;README 里两条早已过期的 e2e 注释(1048 / 1151)一并改成实际值。

## Workflow follow-up

- 与 `fix-silent-data-loss` 同版发布;发布后先归档 `fix-silent-data-loss`,再归档本 change —— 本 change 的 `MODIFIED` 指向的四个能力由前者首次新增,顺序反了归档会被拒。
