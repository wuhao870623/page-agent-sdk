# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5。行号是 2026-12-24 的快照。五条纠偏的回归用例来自评审复现:`local/review-2026-12-23/repro/repro-auth.mts`(§A–§D)与 `repro-parallel.mts`;权限那条用 `repro/gates/r5-permissions-bypass.ts`。这些脚本用仓库的 tsx 直接跑(`NODE_PATH=<仓库根>/node_modules`),是评审员的原始形态,移植成回归用例时要改成直接驱动被测模块。

## 1 · 效果描述模块与标注

- [x] 1.1 新建 `harness/toolEffect.ts`:`ToolEffect { kind, scopes, whole, domain }`、通用提取器(四种 jsonPath 形态 + move 目标 + restore / draft 路径)、`describeToolEffect(tool, args)`;`isWriteCapableTool` 改建在它之上,签名不变。验证:selftest 新模块覆盖规格 `tool-effect-descriptor`「工具效果由定义点声明并经统一函数取得」的四个场景,全绿;既有 `isWriteCapableTool` 断言一条不变。
  - 实施注记:`ToolEffect` 含 `domain: 'data'|'vfs'|'resource'|'dom'|'other'`(D2 引入);标注挂在工具对象 `__pgEffect` 键(`annotateToolEffect`);条件写用 `kind: (args) => kind` 函数(不做整体 spec 函数,便于 isWriteCapableTool 在无 args 时保守判写)。`describeToolEffect` 接受工具对象或内置工具名(permissions 单测无工具对象时按名回退 `BUILTIN_TOOL_EFFECTS`);对象无标注时按内置名回退(Proxy/测试桩);旧 `writeCapable` 保留兼容折算(先于内置名回退,false 可覆盖内置写)。`isWriteCapableTool` 保持既有语义(字符串恒 false,既有 sec-44 断言不变),子 agent.ts 的导出改为委托 toolEffect 的同名函数。通用提取器 `extractEffectScopes` 返回 `{ scopes, whole? }`(`whole` 仅显式真时给出:无 jsonPath 的 patch / 空 patches;scopes 为空时由 `describeToolEffect` 置 `whole=true`)。测试:`sec-148` A 组。
- [x] 1.2 在工具定义点标注:数据写工具(含 `restore_data`、`resource_update`、`resource_delete`、eval 的条件写)、读工具(`read` / `query_data` / `search_data` / `history_data` / `diff_data`)、vfs 读写工具(`backends/vfs.ts`,域为 `vfs`)、宿主 DOM 工具(域为 `dom`)。验证:`rg -n "writeCapable' in|as any\)\.writeCapable" src/core` 零命中;表驱动断言「每个内置工具都能给出效果,且 `kind` 与其调用行为一致」。
  - 实施注记:标注统一取自 `BUILTIN_TOOL_EFFECTS` 常量表并在定义点 attach —— dataOps 写工具经 `markWrite`(改名不改调用点,内部按名字取表)+ 返回前循环补齐读工具;vfs 在 `createVfsTools` 返回前按名字循环 attach;domEdit 在 `createDomEditTools` 末尾 `annotateToolEffect`(原 `writeCapable = true` 移除);`draft_write` 归 vfs 域(写 drafts 池文件)。`rg` 两条模式在 src/core 全零命中(旧测试里 `'writeCapable' in` 的四处已改用效果描述/工具对象取值)。内置标注断言在 `sec-148` A10–A17。`eval_script` query 保持 `none`(不参与 permissions 写校验,与既有语义一致)。

## 2 · 守卫迁移(机械等价优先)

- [x] 2.1 先锁基线:对一组「工具 + 参数」样本,断言迁移后各守卫(permissions、聚焦 strict、`writablePaths`、组件锁)的判定与迁移前逐一相同。验证:基线断言在动守卫之前全绿。
  - 实施注记:基线样本固化在 `sec-148` B 组(permissions 3 条 / 聚焦 4 条 / writablePaths 4 条 / 组件锁 7 条)。注意 B6 用尾部下标 set(`components.<len>`)而非 `patch.op:'append'` 到容器路径 —— 聚焦守卫既有语义里 append 的 jsonPath 是数组容器,本身就不在焦点子树内(非本次变化);尾部下标放行是既有豁免。
- [x] 2.2 逐个迁移到 `describeToolEffect`:`focus.ts`(删本地 `extractScopes` 与 `WRITE_TOOLS`)、`subagent.ts` 路径守卫(删 `extractWritePaths`)、`componentLock.ts`(删本地提取、`as any` 重读与 `EXCLUDED_WRITE_TOOLS`,改按 `domain` 分流)、`permissions.ts` 的写判定、`writeGate.ts` 的写标注读取。每迁一个跑一次 `npm test`。验证:全部迁完后基线仍全绿;`rg -n "a\.jsonPath|p\.jsonPath" src/core/harness/permissions.ts src/core/harness/focus.ts src/core/sdk/componentLock.ts` 零命中(规格「不存在第二份路径提取」)。
  - 实施注记:全部完成。额外迁移:`delegateNudge.ts`(写能力判定改 `describeToolEffect`)、`createAgent.ts` 的 `isWriteToolByName`(改 `isWriteCapableTool`/效果标注)、`workingMemory.ts`(原 import subagent 的 `extractWritePaths` → `extractEffectScopes(ctx.args).scopes`)、`subagent.ts` 的 `isWriteCapableTool` 委托 toolEffect。`extractWritePaths` / 各 extractScopes 全部删除;`rg` 两条验证均零命中。`ToolCallContext` 增加可选 `tool`(执行器在 ctx 构造时写入当前工具对象;守卫优先用它,缺失按名回退)。`componentLock` 的 `isCreateOnlyScope` 读 args 的 `op === 'append'`/`jsonPath`(创建豁免,非路径提取),其 `enumerableWriteKeys` 用于整体写顶层键判定。旧测试适配:`sec-06`(整体 set 含 `secret` 由「根 scope 不误伤」改为「按实际键路径命中 deny」—— 本次有意收紧)、`sec-44`(改测 `extractEffectScopes`)、`sec-78`/`sec-128`(改断效果标注)、`sec-147`(旧判定基线去掉 `'writeCapable' in`)。

## 3 · 五条纠偏(各自先红后绿)

- [x] 3.1 自授剥离不漏 vfs 写工具(#37):回归用例取自 `repro-auth.mts` §A / §B —— `spawn_agent({ tools: ['vfs_ls','vfs_write','vfs_edit','vfs_json_patch','vfs_rm'] })` 无 `writablePaths` 时写工具全部被剥;有 `writablePaths` 时保留但受 3.2 约束;改写共享工作副本后下一次 `use_html` 不得把注入内容提交进 `data.code`。验证:修前 vfs 写工具留在子池(红),修后转绿。
  - 实施注记:vfs 写工具补齐效果标注后 `isWriteCapableTool` 判写,`stripSelfGrantedWriteTools` 直接剥掉;`sec-148` C 组断言剥后只留 `vfs_ls`、未知名保留。§B 的完整 use_html commit 链路由既有 codeAsset e2e 覆盖(vfs 写被剥后子 agent 根本拿不到写工具,链路不可达)。
- [x] 3.2 写范围覆盖 move 目标与 vfs 工作副本(#38):回归用例取自 `repro-auth.mts` §C —— `writablePaths: ['components']` 时 `move components.0 → secret` 被 `PATH_OUT_OF_SCOPE` 拒;`vfs_write` 写范围之外组件的工作副本被拒(设计 D5 的映射)。验证:修前放行(红),修后拒且数据不变。
  - 实施注记:通用提取器把 `patch.op==='move'` 的 `value`(目标路径)加入 scopes → `wrapWithPathGuard` 拦截,`sec-148` D1/D2。D5 实现:`PathGuardOptions.resolveVfsPath` + `SubagentOptions.getCodeAssetMap`(createChatSdk 从 codeAsset 配置注入 writablePaths+codeVfsPrefix;`configToSubOpts` 透传,同时补上原先漏传的 `getBind`——子 focus 尾部追加判定与 vfs 映射都依赖它);`buildVfsGuardOptions` 按 `__pgId` 扫 bind 的 code-asset 数组把 `html/<pgId>.<ext>` 映射成 `components.<i>` 再按前缀判定;映射不到组件的文件放行。`sec-148` D3–D5 用导出的 `wrapWithPathGuard` + resolver 断言三态。
- [x] 3.3 聚焦 strict 覆盖所有写通道(#47):回归用例 —— 焦点 `components.0` 下 `restore_data({})` 与焦点外的 `resource_update` 均被 `PATH_DENIED`,`restore_data({ path: 'components.0' })` 照常通过。验证:修前两者放行(红),修后符合预期。
  - 实施注记:focus 守卫按效果 `kind==='write' && (domain data|resource)` 判定;vfs/dom 不属焦点数据范围(既有语义保持)。**实现补充**:`restore_data` 原先只接受 `id`(没有 path 参数,zod 会剥离未知键),带路径回退是本次新增实现 —— schema 加可选 `path`,带 path 时只回退该子树(读快照该路径 set/delete 回 bind + 路径内受保护字段回填当前值 + 禁止直接回退受保护路径),`sec-148` E1–E10 + J1–J3。
- [x] 3.4 代码字段守卫按触及判定(#54):回归用例取自 `repro-auth.mts` §D —— 整元素 set、del、`restore_data({ path })`、eval transform 均被 `CUSTOM_CODE_DELEGATION` 拒;新建元素(`components.<len>`)与 append 照常通过(设计 D6)。验证:修前四条放行(红),修后拒;既有的新建用例不红。
  - 实施注记:`touchesCodeField` 三向(写 code 本身/子路径、写包含它的祖先元素);整体写细化 —— 能枚举顶层键的整体写(`write({value})` / 根 merge)只判被触及的顶层键(只改 `title` 不碰 `components` 时放行,否则既有 e2e `Conflict×html Arm A/B` 的全量 set title 会被误拒,修后重跑通过),不可枚举的整体写(整体回退 / draft_commit / 整体 eval transform)一律拒;新建豁免 `isCreateOnlyScope`(append 容器或数组尾部下标)。`sec-148` F1–F12。

## 4 · permissions 按实际触达面生效(#2)

- [x] 4.1 写侧:整体 set 与 merge 的键路径枚举 + 祖先求值(设计 D4,上限 8 层 / 4000 条,超限保守拒绝);带路径的回退按路径;整体回退在存在任何写 deny 规则时拒;`resource_update` 纳入。回归用例取自 gates 域的权限复现 —— `deny secrets.*` 下 `write({ value: { …, secrets } })` 被拒、`write({ value: { title } })` 通过、整体回退被拒、`resource_update` 写被 deny 的路径被拒。验证:修前四条全部放行(红),修后符合预期;超限用例给出引导增量 patch 的回执。
  - 实施注记:permissions 重写(不再有 WRITE_TOOLS/READ_TOOLS 手工名单,效果描述取 kind/domain/scopes/whole)。写候选 = 显式 scopes 逐条 `decideAccess(scope)` + 值枚举候选(整体 value / merge / set 值,解析 JSON 字符串,候选+祖先逐段求值;`set patch` 的嵌套值一并枚举,比 D4 略严)。超限/不可枚举整体写在有写 deny 规则时拒(回执提示带路径回退或增量 patch)。`sec-148` G1–G13;e2e `authorization-surface` 新增装配回归。**行为变化**:`sec-06` 原用例「整体 set value 含 secret 按根 scope 不误伤」已按新语义改为拒绝(见 Changed)。
- [x] 4.2 读侧过滤(设计 D3):dataOps 工厂增可选路径策略;整体读里被 deny 的子树渲染 `⟦denied:路径⟧`;检索、历史、差异去掉该路径下的条目;显式点名被 deny 路径的读在中间件层拒。回归用例 —— `deny read secrets.*` 下 `read()` 不含 secrets 的值、`search_data({ query: 'SECRET' })` 不含 `secrets.*` 的命中、`history_data` 与 `diff_data` 不含其值、`read({ jsonPath: 'secrets.apiKey' })` 被拒。验证:修前四处全部泄露(红),修后符合预期;未配置 permissions 时 `read` 的回执逐字节不变。
  - 实施注记:新增 `DataOpsOptions.readPolicy`(类型 `ReadPathPolicy`,dataOps 只 type-import 避免环);`createReadPathPolicy(rules)` 仅在存在读 deny 规则时返回策略,`canRead` 对路径及全部祖先逐段求值;`maskRead` 在 read(multi+single)/query_data/search_data/history_data/diff_data 落位,query_data/search_data 额外过滤命中条目,eval_script query 模式对输入做掩码(transform 用真实数据);中间件对显式 scopes 的读逐条 `canRead` 拒绝(整体读不拒,交给 dataOps 过滤)。`sec-148` H0–H13 + e2e 装配断言。
- [x] 4.3 子 agent 栈同样受约束:预声明的子 agent 与 `spawn_agent` 出去的子 agent 尝试写被 deny 的路径,均被拒。验证:两条断言通过。
  - 实施注记:`sec-148` I1(spawn_agent 经 writablePaths 拿写工具后写 `secrets.token` 被 permissions 拒)/ I2(预声明 `use_worker` 同装配同样被拒):两条都验证子模型看到「权限拒绝」ToolMessage 且 bind 未变。子栈把 permissions 实例经 `guardMiddleware` 继承,本次未新增管道。

## 5 · 文档、计数与门禁

- [x] 5.1 `doc/usage-guide.md` 与 `.en.md`:permissions 一节重写 —— 规则按实际触达面生效、读侧占位符的形态、整体回退的行为;子 agent 一节补「vfs 写范围由 `writablePaths` 推出」。`CHANGELOG.md`:Added(效果描述、读侧过滤)、Fixed(五条,各附修前实测)、Changed(过去能通过现在被拒的形态清单)。`CLAUDE.md`:授权面与 permissions 两处契约句改为「守卫只经 `describeToolEffect` 取效果」。验证:中英文档同步,无单边遗漏。
  - 实施注记:usage-guide 中英 permissions 段重写(写规则触达面 / 读侧占位符 / 整体回退 / 子 agent 同约束)、子 agent writablePaths 句补 vfs 与 move 约束;CHANGELOG `[Unreleased]` 新增 enforce-write-authorization 段(Added/Changed/Fixed/测试计数 selftest 4320 → **4424**、e2e 1436 → **1439**、browser 198 不变);CLAUDE.md 编码规范新增「工具效果描述单一真相源」契约句、授权面句补 vfs 剥离与 writablePaths 约束、计数与模块数(143)同步;README 中英计数同步。
- [x] 5.2 评审报告标注:`local/review-2026-12-23/REPORT.md` 的 #2、#37、#38、#47、#54 标注已修;`openspec/deferred.md` 更新 `deferred.md:266` 的沙箱条目交叉引用(本 change 不含沙箱,属 `contain-untrusted-execution`)。验证:`openspec validate enforce-write-authorization --strict` 通过。
  - 实施注记:REPORT.md 五条均标 `〔已修:enforce-write-authorization, 2026-12-27〕`;deferred.md:266 已有 `contain-untrusted-execution` 交叉引用(本 change 未动沙箱);deferred #19/#24 已在 structure change 说明仍未顺手做(#48 同样未做,`remove_focus` 交后续);changes/README 状态更新与 `openspec validate --strict` 通过。
- [x] 5.3 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`(browser 套件独占跑);真 LLM 复跑 `npm run test:real` 的 `parallel` 套件,确认聚焦与子 agent 场景没有因收紧而误伤。验证:各命令退出码 0,计数与 CLAUDE.md 一致,`--baseline-diff` 无劣化。
  - 实施注记:build ✓;selftest 4424 / 0;全量 e2e **1439 / 0**(修复后重跑);browser **198 passed + 1 skipped**;**环境说明**:`npm run test:browser`(workers:4)两次在机器高负载(load avg 17–24,宿主机 VMware/Trae 占满 CPU)下 4 个 worker 同时首次用例挂起 15 分钟后判超时(失败用例散布在 queue/docs-demo/complex-demo 等不相关 spec,单独跑 `queue.spec.ts` 4/4 通过),改用 `npx playwright test --workers=1` 重跑 198 passed + 1 skipped(3.4m)全绿 —— 非本次改动回归,记录备查;exports 25 / types / alignment / novue / size 25 / counts 一致 / src tsc 真错 0 / `npm pack --dry-run` 25 文件无禁入项。真 LLM `npm run test:real -- parallel` 复跑:首轮 6/7(R5「主 agent write 与委派同轮/穿插」未命中 —— 各轮工具序列显示 write 在第 2/4 轮而同轮并行委派在第 3 轮,属模型排程方差;R1–R4 并行/并发/落地与 R6 标题改写/R7 零致命错误均通过,基线对比 token -43%、toolCount -28%、elapsed -18% 无劣化);第二次复跑 **7/7 全通过**(R5 命中,耗时 153s;基线对比 prompt -51% / completion -28% / toolCount -21% / elapsed -21% 无劣化)。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」询问用户是否发布;发 minor。
- 发布后归档:确认 `openspec archive` 把三个新 capability 落到 `openspec/specs/`,并从 `openspec/changes/README.md` 移除条目。
