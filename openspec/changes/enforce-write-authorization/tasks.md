# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5。行号是 2026-12-24 的快照。五条纠偏的回归用例来自评审复现:`local/review-2026-12-23/repro/repro-auth.mts`(§A–§D)与 `repro-parallel.mts`;权限那条用 `repro/gates/r5-permissions-bypass.ts`。这些脚本用仓库的 tsx 直接跑(`NODE_PATH=<仓库根>/node_modules`),是评审员的原始形态,移植成回归用例时要改成直接驱动被测模块。

## 1 · 效果描述模块与标注

- [ ] 1.1 新建 `harness/toolEffect.ts`:`ToolEffect { kind, scopes, whole, domain }`、通用提取器(四种 jsonPath 形态 + move 目标 + restore / draft 路径)、`describeToolEffect(tool, args)`;`isWriteCapableTool` 改建在它之上,签名不变。验证:selftest 新模块覆盖规格 `tool-effect-descriptor`「工具效果由定义点声明并经统一函数取得」的四个场景,全绿;既有 `isWriteCapableTool` 断言一条不变。
- [ ] 1.2 在工具定义点标注:数据写工具(含 `restore_data`、`resource_update`、`resource_delete`、eval 的条件写)、读工具(`read` / `query_data` / `search_data` / `history_data` / `diff_data`)、vfs 读写工具(`backends/vfs.ts`,域为 `vfs`)、宿主 DOM 工具(域为 `dom`)。验证:`rg -n "writeCapable' in|as any\)\.writeCapable" src/core` 零命中;表驱动断言「每个内置工具都能给出效果,且 `kind` 与其调用行为一致」。

## 2 · 守卫迁移(机械等价优先)

- [ ] 2.1 先锁基线:对一组「工具 + 参数」样本,断言迁移后各守卫(permissions、聚焦 strict、`writablePaths`、组件锁)的判定与迁移前逐一相同。验证:基线断言在动守卫之前全绿。
- [ ] 2.2 逐个迁移到 `describeToolEffect`:`focus.ts`(删本地 `extractScopes` 与 `WRITE_TOOLS`)、`subagent.ts` 路径守卫(删 `extractWritePaths`)、`componentLock.ts`(删本地提取、`as any` 重读与 `EXCLUDED_WRITE_TOOLS`,改按 `domain` 分流)、`permissions.ts` 的写判定、`writeGate.ts` 的写标注读取。每迁一个跑一次 `npm test`。验证:全部迁完后基线仍全绿;`rg -n "a\.jsonPath|p\.jsonPath" src/core/harness/permissions.ts src/core/harness/focus.ts src/core/sdk/componentLock.ts` 零命中(规格「不存在第二份路径提取」)。

## 3 · 五条纠偏(各自先红后绿)

- [ ] 3.1 自授剥离不漏 vfs 写工具(#37):回归用例取自 `repro-auth.mts` §A / §B —— `spawn_agent({ tools: ['vfs_ls','vfs_write','vfs_edit','vfs_json_patch','vfs_rm'] })` 无 `writablePaths` 时写工具全部被剥;有 `writablePaths` 时保留但受 3.2 约束;改写共享工作副本后下一次 `use_html` 不得把注入内容提交进 `data.code`。验证:修前 vfs 写工具留在子池(红),修后转绿。
- [ ] 3.2 写范围覆盖 move 目标与 vfs 工作副本(#38):回归用例取自 `repro-auth.mts` §C —— `writablePaths: ['components']` 时 `move components.0 → secret` 被 `PATH_OUT_OF_SCOPE` 拒;`vfs_write` 写范围之外组件的工作副本被拒(设计 D5 的映射)。验证:修前放行(红),修后拒且数据不变。
- [ ] 3.3 聚焦 strict 覆盖所有写通道(#47):回归用例 —— 焦点 `components.0` 下 `restore_data({})` 与焦点外的 `resource_update` 均被 `PATH_DENIED`,`restore_data({ path: 'components.0' })` 照常通过。验证:修前两者放行(红),修后符合预期。
- [ ] 3.4 代码字段守卫按触及判定(#54):回归用例取自 `repro-auth.mts` §D —— 整元素 set、del、`restore_data({ path })`、eval transform 均被 `CUSTOM_CODE_DELEGATION` 拒;新建元素(`components.<len>`)与 append 照常通过(设计 D6)。验证:修前四条放行(红),修后拒;既有的新建用例不红。

## 4 · permissions 按实际触达面生效(#2)

- [ ] 4.1 写侧:整体 set 与 merge 的键路径枚举 + 祖先求值(设计 D4,上限 8 层 / 4000 条,超限保守拒绝);带路径的回退按路径;整体回退在存在任何写 deny 规则时拒;`resource_update` 纳入。回归用例取自 gates 域的权限复现 —— `deny secrets.*` 下 `write({ value: { …, secrets } })` 被拒、`write({ value: { title } })` 通过、整体回退被拒、`resource_update` 写被 deny 的路径被拒。验证:修前四条全部放行(红),修后符合预期;超限用例给出引导增量 patch 的回执。
- [ ] 4.2 读侧过滤(设计 D3):dataOps 工厂增可选路径策略;整体读里被 deny 的子树渲染 `⟦denied:路径⟧`;检索、历史、差异去掉该路径下的条目;显式点名被 deny 路径的读在中间件层拒。回归用例 —— `deny read secrets.*` 下 `read()` 不含 secrets 的值、`search_data({ query: 'SECRET' })` 不含 `secrets.*` 的命中、`history_data` 与 `diff_data` 不含其值、`read({ jsonPath: 'secrets.apiKey' })` 被拒。验证:修前四处全部泄露(红),修后符合预期;未配置 permissions 时 `read` 的回执逐字节不变。
- [ ] 4.3 子 agent 栈同样受约束:预声明的子 agent 与 `spawn_agent` 出去的子 agent 尝试写被 deny 的路径,均被拒。验证:两条断言通过。

## 5 · 文档、计数与门禁

- [ ] 5.1 `doc/usage-guide.md` 与 `.en.md`:permissions 一节重写 —— 规则按实际触达面生效、读侧占位符的形态、整体回退的行为;子 agent 一节补「vfs 写范围由 `writablePaths` 推出」。`CHANGELOG.md`:Added(效果描述、读侧过滤)、Fixed(五条,各附修前实测)、Changed(过去能通过现在被拒的形态清单)。`CLAUDE.md`:授权面与 permissions 两处契约句改为「守卫只经 `describeToolEffect` 取效果」。验证:中英文档同步,无单边遗漏。
- [ ] 5.2 评审报告标注:`local/review-2026-12-23/REPORT.md` 的 #2、#37、#38、#47、#54 标注已修;`openspec/deferred.md` 更新 `deferred.md:266` 的沙箱条目交叉引用(本 change 不含沙箱,属 `contain-untrusted-execution`)。验证:`openspec validate enforce-write-authorization --strict` 通过。
- [ ] 5.3 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`(browser 套件独占跑);真 LLM 复跑 `npm run test:real` 的 `parallel` 套件,确认聚焦与子 agent 场景没有因收紧而误伤。验证:各命令退出码 0,计数与 CLAUDE.md 一致,`--baseline-diff` 无劣化。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」询问用户是否发布;发 minor。
- 发布后归档:确认 `openspec archive` 把三个新 capability 落到 `openspec/specs/`,并从 `openspec/changes/README.md` 移除条目。
