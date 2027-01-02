# Tasks

> 约定:每任务完成即勾选;实施注记写任务行下。本 change 仅规划(2026-12-28 立项;2026-12-29 三次三路评审后按简化方案重写;**2026-12-31 两轮团队评审(109 条发现)后再次修订**:阶段化、18 顶层键、统一依赖规则、审批判定序列、模型 caps 链、导出逐名处置、主 spec 同步)。目标 5.0.0 major;基线(4.35.0):selftest **4883 / 148 模块**、e2e **1557 / 47 模块**、browser **208 passed + 1 skipped / 29 spec**。待用户说「开始」再实施。
>
> 版本顺序:① `memory-architecture-fixes` 已随 4.33.1 发布归档 → ② `storage-backend-hardening` 已随 4.34.0 发布归档 → ③ `server-backup-sync` 已随 4.35.0 发布归档 → ④ 本 change 发布 **5.0.0** → ⑤ `v51-harness-extensions` 发布 **5.1.0**。
>
> 实施约定:阶段 1 可单独合入 develop;阶段 2 起在 5.0 的长生命周期分支上做。每个实现任务与它的测试同一个 commit。

## 0 · 准备(零行为变化)

- [x] 0.1 **映射单一来源与事实更正**:把 66 个旧顶层键及其嵌套键的完整映射(design D1)写成代码常量 `MIGRATION_MAP`(旧路径 → v5 路径 → 类型:改名 / 搬家 / 合并 / 删除 / 修正),供校验提示表、codemod、迁移文档、覆盖测试四处共用;补机械覆盖测试「66 个旧顶层键每个都在提示表、迁移文档里,且至少有一条校验用例」;更正 3 处与代码不符的默认值注释(`maxMemoryRounds` 30、`vfs.maxBytes` 以代码常量为准、`summaryMaxTokens` 2048);`vfs.poolBytes` 类型补第四池 `resources`。出口:覆盖测试绿。
  实施注记(2026-12-31):映射落在 `src/core/sdk/migrationMap.ts`(纯数据、零运行时依赖;另含 22 条修正性 breaking 清单 `BREAKING_LIST` 与接口改名表 `MIGRATION_API`);迁移文档的三节由 `scripts/gen-migration-doc.mjs` 生成,`--check` 作门禁。覆盖测试是 `sec-154`(29 条):66 个顶层键在映射、4.x 类型、design 映射表、迁移文档四处一致,嵌套键逐组对齐。默认值的错误写法不止 3 处注释 —— `context-management` 中英、集成 skill 的 options 表、usage-guide §11 的 automation 示例(没配 checkpoint 却说会自动重试)一并更正。实测 `ContextManagerOptions` 是 14 个字段(评审写的 15 有误),design 已改。「每个键在提示表里且有校验用例」要等 2.2 的 `SdkConfigError` 落地,届时在 sec-154 里接上。
- [x] 0.2 **对拍基线**:改动前在 4.35 上用脚本采集一组代表性配置的派生物并存为基线 —— 工具名集合与顺序、中间件装载顺序、system prompt 字节、能力解析结果、各项默认值。配置集至少覆盖:默认、精简(e2e `MIN_CAPS`)、页面助手(`dataOps:false + domInspect + pageContext`)、verify / automation / approval 各形态、HTML 与 RAG 工厂、三种存储后端。出口:采集脚本可重复运行,结果已存档。
  实施注记(2026-12-31):`tests/parity/parity.mjs`(`--capture` 采集、`--compare` 比较,豁免清单 `tests/parity/allowed-diffs.json`);基线 `tests/parity/golden-4.35.0.json` 采自未改动的 4.35 构建,45 个配置 + headless 冒烟,约 1MB。(2027-01-02 更新:补盲 15 个运行时场景;发布 4.36.0 时从发布构建重采为 `golden-4.36.0.json`,61 个配置,豁免清单清空 —— 5.0 的「功能不减」以 4.36.0 行为为准。)除工具集、中间件序、首个请求的 system 全文与绑定工具外,还采了运行前后 `inspect()` 的投影、事件类型序列、工具回执全文、`resolveCapabilities` / `resolveContextOptions` 结果。复跑验证:比较零差异,两次采集逐字节相同。数值型 limits 与 `summaryLlm` / `titleLlm` 配置对象在 `inspect()` 里没有反射面,是盲区,由 selftest / e2e 守(见 `tests/parity/README.md`)。
- [x] 0.3 **功能矩阵**:建文件逐格列出 dataOps / 冲突 / 快照 / 焦点 / 记忆 / 门禁 / verify / 人机确认 / skills / vfs / 受保护资源 / proposals / actions / MCP / 图片 / dom / i18n / storage / automation / subagents / 压缩 / 会话 / 三个导出子路径,每格指向现有用例,作为「功能不减」的验收清单。出口:每格至少一条用例或写明缺口。
  实施注记(2026-12-31):`tests/feature-matrix.md`,25 张表 159 个功能格;每格指向核对过断言内容的用例文件。148 个 selftest 模块、47 个 e2e 模块、29 个 browser spec、16 个真实 LLM 套件全部有归属,没有四层全空的格。缺口 13 条,其中值得补的 6 条:冲突条 UI 在浏览器层零用例、状态询问门禁只有纯函数测试、workingMemory 与压缩联动无 e2e、multi-agent「切换」名不副实(只测抽屉层叠)、`fetch_document` 限额无 e2e、缓存 LRU 淘汰无 e2e;另有 6 条用例的名或头注与实际断言不符。这些是既有的测试欠账,已登记到 `openspec/deferred.md`,不并入 5.0 的范围。
- [x] 0.4 **codemod 选型与夹具**:选定并显式声明解析器开发依赖,先解包 `.vue` 的 script 块;夹具覆盖字面量键、多个旧键并进同一个新对象、shorthand 属性、spread 预设、常量取值(`capabilities: MIN_CAPS`)、包装函数、`as any` 接收者、注释保留。出口:仓内零未识别、dry-run 报告格式固定、二次运行零变更。
  实施注记(2026-12-31):`scripts/migrate-v5.mjs`(`npm run migrate:v5`,默认 dry-run;`--write` 落盘;`--report json`);解析器是显式开发依赖 `@babel/parser` 7.29.7,按节点范围做文本切片式改写,每个代码段改完重新解析校验。夹具 11 组,`npm run test:codemod` 269 项断言。真实仓库 dry-run(两次报告逐字节相同):302 个文件、560 个 `createChatSdk` 调用点 —— 自动 146 / 部分改写 368 / 仅人工 23 / 无需改 23;人工清单 475 条,主因是 e2e 的 `capabilities: MIN_CAPS` 这类常量取值(357 条)。全量落盘验证(把 302 个文件拷到临时目录改写):再跑一遍零改动;改写后的 ts / js 文件全部可重新解析;逐文件比对改写前后的注释数量零变化。**关于「仓内零未识别」**:按「每个调用点要么可自动改写,要么在人工清单里有明确原因」执行 —— 仓内有 22 处文档示意代码用了 `llm: { ... }` 这种占位写法,本身不是合法 JS,无法解析,已带文件与行号列入人工清单(`unparseable`),留给任务 4.3 手工改写。已知限制与各原因的处理办法见 `tests/codemod/README.md`。
- [x] 0.5 **模块级基线与迁移映射初表**:runner 输出每模块通过数并存为基线(e2e 已有模块级;selftest runner 补模块级汇总);`check-test-counts` 增加下限比较;建 `test-migration-map.md` 初表(模块 / 配置键级,语义翻转的模块登记差异)。出口:下限比较脚本可跑。
  实施注记(2026-12-31):两个 runner 增加模块级行与基线落盘(`SELFTEST_MODULE_BASELINE` / `E2E_MODULE_BASELINE`),既有汇总行格式不变;基线在 `tests/baselines/`(selftest 149 模块 4912 条,e2e 47 模块 1557 条);`node scripts/check-test-counts.mjs --floors` 逐模块比较下限,`--run` 也并入;语义翻转的模块登记在 `tests/baselines/module-deltas.json`。下限守卫用「调高基线 / 加不存在的模块 / 登记值与实际不符」三种方式验证过会判红。测试清单 `tests/test-migration-map.md` 由 `scripts/test-inventory.mjs` 按 AST 生成(245 个文件),口径与已知误判写在文件头。**清单暴露一件事**:有 12 个顶层键在全部测试的 `createChatSdk` 调用里零命中(`schemaHint` / `maxSnapshots` / `debug` / `maxOutputTokens` / `humanConfirm` / 摘要与决策调参 6 个 / `streaming`)—— 这些键搬家后不会有任何端到端用例经过,已在任务 2.6 里安排补测。
- [x] 0.6 **分支与发布方案**:5.0 在长生命周期分支推进,develop 保留可发 4.35.x 修复;发布方案写明 `npm dist-tag add page-agent-sdk@4.35.0 v4` 与回滚步骤(`latest` 指回 4.35.0)。出口:方案入 `doc/migration-v5.md` 的发布小节。
  实施注记(2026-12-31):见 `doc/migration-v5.md` §6(分支、发布、回滚;含 `npm dist-tag add page-agent-sdk@4.35.0 v4` 与回滚把 `latest` 指回 4.35.0)。该文档同时是迁移文档的骨架:第 2–4 节由映射生成,第 1、5、8 节待 4.3 补齐。注意 `doc/` 被 gitignore,提交要 `git add -f`。

## 1 · 归一化先行(零行为变化,旧键照常接受,可合入 develop)

- [x] 1.0 实现内部 `normalizeOptions(raw)`:**读 4.x 键**,产 v5 词汇的归一结果(模型、提示、`dataConfig` 与 `dataPolicy`、会话、存储、`features`、能力、上下文、限额、审批、子 agent 缺省、UI、调试与事件);下游六片(`createChatSdk / buildCore`、`llmResolver`、`sessionLifecycle`、`optionsResolver`、`toolsets / usageHints`、`promptBuilder`)全部改读归一结果;静态 grep 门禁:旧键直读归零(白名单除外)。可选:把六处模型槽位的「实例判定 + 懒构造」收成一个内部函数(对拍必须覆盖)。出口:全量门禁绿,对拍与 0.2 的基线逐项一致。
  实施注记(2027-01-02,分支 `v5`):`src/core/sdk/normalizeOptions.ts`(内部模块,不进根导出)——`normalizeOptions(raw, { agentId })` 是纯函数(同输入两次结果逐字节相同;对残缺输入只读字段填缺省,不校验、不抛、不打印),产出按 5.0 词汇分组的 `NormalizedOptions`;有副作用的步骤留在原位(建 SessionStore、构造模型实例与 Anthropic 整形、随机 id 与告警、装配期 warn 改由归一布尔驱动)。可选项只做了一半:实例判定与 caps 解析收成 `isChatModel` / `resolveModelCapsFor` 两个纯函数,**懒构造没有动**,留给 2.4 重做模型槽位时一并处理。静态门禁在 `sec-155`,分两段:按名字扫直读(键级白名单只有入口的 `options.id` 两处)与按类型扫 `ChatSdkOptions` 形参(只许登记过的透传入口且零成员访问)—— 第二段是独立验收时补的,只按名字扫会漏掉形参叫 `raw` 的入口。出口数字:selftest 5281(`sec-155` 369 条)/ e2e 1559 / 对拍 541 处差异全在豁免清单、0 处未豁免 / browser 208 + 1 skipped / 类型三项与导出通过。独立验收:主会话逐段读 diff,另派一名评审员从零审,找到 1 处真实差异(`id: ''` 时 skillStorage 缺省命名空间从 `agent::` 变成空串)并修复;设计里「下一阶段的语义变化能否都关在这一个函数里」九条逐一核过,都只需改归一函数内部。两条保留:① 留痕与 `SdkConfigError` 不能放进纯函数,2.2 / 2.3 给 `NormalizedOptions` 加 `warnings[]` / `errors[]` 由入口外发;② `useVfs`(含自动 HTML 子 agent 推断)与 `useAgentCompression`(依赖摘要模型可用)留在 buildCore 现算,是设计边界不是缺口。需知情的漂移:运行时闭包读的是装配期快照,不再是原始配置对象,构造后直接改原始对象不再生效(非文档化用法)。验收顺带发现三件事,各自另行处理:src 类型检查门禁一直是空的(另提交修复);对拍看不到数值型限额与摘要 / 标题模型参数(已于同日补上 15 个运行时场景,基线 45 → 60 个配置,新条目采自重构前的构建;变异验证过五个值全被报出);测试清单脚本用 `>` 重定向重新生成会丢手工回填的列(已修)。

## 2 · 切换到 v5 配置(每个任务与测试同 commit)

- [ ] 2.1 **类型切换**:`ChatSdkOptions` 改为 18 顶层键;按嵌套类型对照表落 `ModelConfig` / `DataOptions` / `DialogConfig`(+`streaming`)/ `session` / `ContextTuningOptions` / `advanced.subagent` / `VfsOptions` / `ScreenshotOptions` / `MemorySource` / `ApprovalConfig`;主与 headless 的 d.ts 同步(配置类型两侧同加,UI 组件仅主包);`types.test-d.ts` 与 `types-alignment.ts` 同 commit 重写;`locale` 类型放开为字符串;`_codeAsset` 等内部私有字段改 Symbol 键。出口:类型门禁三项全绿。
- [ ] 2.2 **`SdkConfigError`**:顶层键封闭 + 66 个旧键的提示;配置组第一层封闭(键集合用类型测试与 `keyof` 对齐守护);数组项与透传字段开放;「旧名落在新命名空间」的提示由映射表派生;语义规则(缺 `model`、主模型缺 `apiKey`、重复 subagent id、`rules` 非法、`maxAttempts<=0`、`storage` 形状与当前环境不可用、`container` 类型、`resolveStorage` 错误包装);构造期警告四类(`conflict.policy` 无 `watchFields`、`shareContext` 无稳定 `id`、automation 无 checkpoint、审批配置不会拦任何工具)。出口:表驱动用例覆盖每个报错分支与每条警告,含 Node 无 DOM 环境;并把 `sec-154` 的覆盖检查接上提示表与校验用例(闭环任务 0.1 的最后一项)。
- [ ] 2.3 **统一依赖规则与 features 真值表**:未传依赖自动补齐 + 留痕;显式关闭的依赖保持关闭 + 警告;四个登记的依赖对;`focus` 等装配门沿用 4.x;`contextInspector` 恒装;`dom` 裸取值语义;`features.verify:true` 单独使用必须能工作。出口:真值表逐行有表驱动用例,对拍与基线一致(`verify-true` 的差异已随缺陷修复登记在豁免清单)。
  注:4.x 的对应缺陷 —— 只开 `capabilities.verify:true` 而不传 `verify` 对象时构造期崩溃(装配 verify 中间件处用非空断言读 `options.verify!.check`)—— 已于 2027-01-01 先行修复(改为可选链,e2e 补 2 条回归),随 4.36.0 发布,不等到这里。同类既有缺陷 `contextOptions:false` 构造期抛错也已修复并随 4.36.0 发布(`false` 现在等同 `capabilities.summarization:false`,与文档一致),所以 5.0 的 `features.summarization:false` 对它是语义不变的改写。
- [ ] 2.4 **模型**:`ModelConfig` 替代 `LLMConfig`,`SubagentLlmConfig` 并入;`defineModel` 用全局 Symbol 属性;caps 来源链(`defineModel` > 实例自有属性 > 查表 > 默认);子 agent 随 `NormalizedModel` 取 caps;辅助模型缺 key 保持降级;ChatSdk 层全部 `llm` 入口改 `model`(`createAgent` 原始 API 与 `createProxyLlm` 不改,文档说明)。出口:跨入口组合(主包的 `defineModel` + headless 的 `createChatSdk`)能读到 caps;e2e stub 零改动仍过最小窗口闸。
- [ ] 2.5 **审批**:`ApprovalConfig` 与 `ApprovalMiddlewareOptions`;唯一判定序列;`deny` 的结果文案与留痕;`timeoutMs: 0` 统一为不超时;主动征询的超时来源;授权集只收 `Set`;子 agent 栈继承与方案点选持久化。出口:规格里的每个 scenario 有确定性用例;`sec-15` / `sec-110` / `sec-137` 的既有断言迁移后等价。
- [ ] 2.6 **数据与上下文**:`DataConfig` 四键与 `DataOptions` 分离,`setData` 签名不变,读视图统一四键;`contextOptions` 只留活键;`context` 合并为单组;摘要与决策的调参内化为常量;标题相关键进 `session`。出口:带 `resources` 的 `setData` 用例绿;轮数模式压缩用例绿;另外给测试清单里零命中的配置键(`schemaHint` / `maxSnapshots` 等,见任务 0.5 注记)在新位置各补一条顶层构造用例。
- [ ] 2.7 **`automation` 与存档接线**:`maxAutoRetries` 接到 `send()` 与 `batch()` 的缺省,用例断言实际重试次数;重试与批量任务存档在未开 `features.checkpoint` 时内部懒建(不装中间件、不暴露工具、不影响 `listCheckpoints()`);预算三键存在即生效。出口:重试次数用例、`listCheckpoints()` 约定用例绿。
- [ ] 2.8 **导出处置**:按 `exports-disposition.md` 的规则与例外逐名执行并回填结论;`/query`、`/llm`、`/storage` 别名保留;`CAPABILITIES` 一族与 `resolveCapabilities` 签名不变;`exports-consistency` 与 e2e `exports.mjs` 改三条断言(根白名单存在、内部件不在根、三个子路径可用)。出口:导出前缀测试与类型对齐测试绿。
- [ ] 2.9 **预设改函数**:`presets.X(overrides)` 对分组对象按叶子键深合并;JSDoc 写明浅展开的风险。出口:用 `features` 覆盖预设单项的用例绿。

## 3 · `ChatSdk` 接口

- [ ] 3.1 **`flush`**:`SessionStore.flush` 返回 `{ timedOut }`、同步排空器返回 `{ timedOut, skipped }`;`FlushResult` 的 `ok / local / sync / status` 按定义取值;不 reject;`sync:true` 保持 4.35 语义与预算。出口:结果矩阵用例(本地 ok / 超时、sync ok / 超时 / skipped、`storage:false`、server-sync 双向)绿。
- [ ] 3.2 **`on`**:`on(handler)` 与 `on(type, handler)`(入参按类型收窄、`'*'` 等同不传、未知类型注册时抛 `TypeError`);取消函数;shareContext 的监听共享。出口:过滤、通配、取消、非法类型用例绿。
- [ ] 3.3 **会话列表与清理**:删 `listSessions`,新增 `refreshSessions()`(读取失败 reject);删 `inspectContext` / `getFocus` / `AgentInfo.focus`;`setLlm` 改 `setModel`(先校验后提交,失败抛带提示的 `SdkConfigError`);`inspect().model` 改 `ModelInfo`,内置 DebugDrawer 与诊断报告同步。出口:旧成员不存在的类型与运行时断言、替代入口的等价用例绿。

## 4 · 全量迁移与文档

- [ ] 4.1 **codemod 执行**:跑 examples(含 23 个 `.vue`)、tests/runtime、文档代码块;e2e 手改常量取值、包装函数、`as any` 接收者并记录人工清单;browser 的 `__sdk` 用法同步。出口:仓内零未识别。
- [ ] 4.2 **测试全量迁移**:按迁移映射迁 selftest / e2e / browser / runtime 与类型断言;对拍与 0.2 基线逐项一致;模块级通过数不低于基线;功能矩阵逐格通过;断言总数不低于 4883 / 1557 / 208+1;`check-test-counts` 与文档计数同步。出口:四项证明全部达标。
- [ ] 4.3 **文档**:`doc/migration-v5.md`(高频项置顶 + 完整映射 + 修正性 breaking 22 条 + 超时总表);README 中英、`doc/README` 中英、usage-guide 中英、architecture、system-prompt、context-management、persistence-schema、CLAUDE.md、CHANGELOG `[5.0.0]`、skills references、examples/README、`demo/plain.html`;补 9 个没有用户文档的活键;把两条契约写进集成 skill 与 architecture(「中间件与宿主同权、能力包 = 返回部分配置的函数」;「单 bind 三不变量与宿主镜像 bind 的集成模式」,见 design D9);旧 API 残留扫描门禁(迁移文档与历史记录除外)。出口:扫描零命中;中英文同步。

## 5 · 门禁、主 spec 同步与发布准备

- [ ] 5.1 **全量门禁**:`npm test`、`npm run build && npm run test:e2e`、`npm run test:browser`、`test:types` / `test:types-alignment` / `test:types-novue` / `test:exports` / `test:size`(阈值重校 + `--write-docs`)、`check-test-counts` 下限、src `tsc` 真错为零、旧键覆盖矩阵 66 / 66、`openspec validate v5-api-config-redesign --strict`;codemod 夹具复跑。
- [ ] 5.2 **主 spec 与 5.1 文档同步**:归档时应用 4 份主 spec 的增量(design D10),其余 scenario 里的旧方法名机械替换后人工复核;`v51-harness-extensions` 残留清零(`capabilities`、`subagent:false`、顶层 `middleware`、`ApprovalRule`、`ApprovalOptions` 对旧名零命中)并复跑其 strict 校验。
- [ ] 5.3 **发布准备**(遵循 checklist,用户确认发布时机):version 5.0.0 major;CHANGELOG 定版;README 体积与计数写回;dist-tag 与回滚方案;发布后临时安装,用 4.x 配置实际构造验证提示表与三个子路径;更新 `deferred.md` 与基线。
