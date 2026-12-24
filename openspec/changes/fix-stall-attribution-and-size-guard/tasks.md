# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。各组自带该组的测试与文档,第 5 组只做跨组集成检查。顺序有依赖:1 → 2 → 3(需要含修复的重新构建)→ 4 → 5。

## 1 · 修超时归因(先红后绿)

- [x] 1.1 `src/core/__tests__/modules/sec-69.ts` 新增慢时钟三用例 R1 / R2 / R3(+5 断言):`Date.now` 桩以 1/10 速推进、`finally` 还原(design D2)。验证:修复尚未落地时单跑 sec-69,R1 / R2 的 4 条断言确定性红(现状必误报 Stalled),R3 绿。
  - 注:实测修复前恰好 4 红 1 绿,与设计一致。
- [x] 1.2 `src/core/utils/stallTimeout.ts` 落地 D1:`byDeadline` 在排定时器时定死错误类型,回调不再读时钟,补注释说明原因。验证:单跑 sec-69 全绿;`rg -n "Date.now\(\)" src/core/utils/stallTimeout.ts` 只剩 deadline 与 remain 两处;`npx tsc -p tsconfig.json --noEmit 2>&1 | grep 'error TS' | grep -v __tests__ | grep -v examples/` 输出为空。
  - 注:`Date.now()` 代码命中恰 2 处(deadline / remain),第 3 处为新注释里的历史说明。
- [x] 1.3 稳定性:用临时脚本(不入库)单跑 sec-69 连跑 20 次,并把原断言的 `dripForever(10), 0, 100` 形态单独循环 200 次。验证:零失败(修前同参数 200 次误判 4 次)。
  - 注:20 连跑 + 200 次循环均零失败(后台实测)。

- [x] 1.4 启动闸受总时长上限约束(stall-launch-max,发布前行为验证时发现的既有缺口):`src/core/harness/createAgent.ts` 的启动闸此前只在 `streamStallMs > 0` 时生效 —— `streamer.stream()` 的 Promise 要等首个 chunk 产出才 resolve,总时长看门狗包在其后的迭代阶段,所以关掉间隔看门狗只留 `streamMaxDurationMs` 时首 chunk 前的黑洞流永挂;间隔阈值大于总时长上限时启动阶段报成「停滞」。改为取「间隔阈值 / 总时长上限」先到者并按其归因(超时后 abort 底层流请求);`withStallTimeout` 增可选起点参数,迭代阶段的总时长从单次调用起点计(启动阶段耗时计入)。验证:先红后绿 —— e2e `hang-feedback.mjs` 新增两用例(+4;`tests/e2e/_stub-model.mjs` 加 `blackHole` 形态)修前 4 红(仅开总时长上限时 send 挂满 3s;400ms / 60ms 组合 402ms 报停滞),修后全绿;selftest sec-69 起点参数 +2。
  - 注:自 3.25.0 引入,4.29.1 同样存在;默认配置(90s / 1800s)行为不变(启动闸仍取间隔阈值)。顺带更正 usage-guide 中英里总时长默认值的笔误(600s → 1800s)与 `createChatSdk.ts` 装配处注释的同一笔误。发布门禁实测:selftest 3953 / e2e 1394 / size 27;browser 见 5.1 追加注记。

## 2 · 体积真相源(模块 + 脚本 + e2e)

- [x] 2.1 新建 `tests/size-budget.mjs`:`PRODUCTS`(六个产物:id / 文件 / 阈值 / 说明,阈值先填 design D3 的目标值)、`DOC_SITES`(design D3 清单的 21 个注册位)、纯函数 `limitBytes` / `measure` / `formatSize` / `checkDocSite` / `applyDocSite` / `assessHeadroom`。验证:`node -e "import('./tests/size-budget.mjs').then(m => console.log(Object.keys(m).join(',')))"` 列出全部导出,且 import 本身无任何输出与副作用(不读写文件、不退出进程)。
  - 注:实施修正两处 —— ① `DOC_SITES.source` 用普通字符串镜像真实行(含反引号;String.raw 拼接在模板串里写不了反引号,且初版漏写表格里的代码反引号致 21 条全零命中);② KB 档格式化一度改成整 KB,提交后评审发现与 spec / design 不一致,已回归规格口径「取整到 10KB」(现四处一致;整 KB 会让几乎每次改动产物的发布都对账变红)。
- [x] 2.2 `tests/size-check.mjs` 改为薄 CLI:阈值与注册表改为 import;逐产物输出「断言 + 实测 + 余量%」,余量低于 3% 给非致命预警;说明文字去掉手写的「实测」值;文档对账(严格相等,正则恰好命中一次);`--write-docs` 原子写回。验证:对当前 dist 运行,产物断言与改前同样是 6 项通过;文档对账因数字过期报红,逐条列出「文件 / 文档值 / 实测值」并提示 `node tests/size-check.mjs --write-docs`。
  - 注:实测 6 产物全过(余量 9.1%–10.9%)、21 条对账全红且 exit=1;失败信息含文件、文档值、实测值与写回命令。
- [x] 2.3 新 e2e `tests/e2e/size-budget.mjs` 并在 `tests/e2e-integration.mjs` 注册:`formatSize` 边界(1MB 临界、10KB 取整)/ `checkDocSite`(一致通过、数值漂移、零命中、多次命中)/ `applyDocSite`(写回后数字变,分隔与加粗不变)/ `assessHeadroom`(余量 2.3% 判低、9% 不判低)/ `limitBytes` 与 size-check、e2e 同源 / 注册表每个正则在真实文档中恰好命中一次。验证:`npm run test:e2e` 新模块全绿,汇总数 1339 → 1339 + N。
  - 注:单跑 38/0。实施修正四处:① UNIT_RE 内层 `(KB|MB)` 改非捕获(占位符组号按 2 计,内层捕获致第二数字起索引错位);② `~?` 收进占位符展开、DOC_SITES.source 去掉字面单位;③ 测试自身两处 bug(跨块引用、1.05MB 断言选的输入比 0.05MB 少 0.8 字节);④ 中文标识符 `const一致` 缺空格被并成一个 token。断言数:1MB 边界 5、余量 4、真相源 13、checkDocSite 6、applyDocSite 3、注册表×真实文档 1 = 32 断言(38 含其余)。
  - 注(2026-12-24 评审修复后):模块重写为 51 断言,见文末「评审修复」附录。
- [x] 2.4 e2e `tests/e2e/headless-subpath.mjs:112` 与 `legacy-subpath.mjs:77` 写死的阈值(800 / 3350)改为 `limitBytes('headless' / 'legacy')`;过期日志文案(`:98` 的「≤ 790KB」、`:73` 的「≤ 3.35MB」)改为打印实际阈值,注释更正。验证:`rg -n "sizeKB <= " tests/e2e` 查不到硬编码数字;两模块断言数不变。
  - 注:headless 12/0、legacy 11/0;`rg "sizeKB <= [0-9]"` 零命中。

## 3 · 阈值重校与文档写回(须在 1、2 完成并重新构建之后)

- [x] 3.1 `npm run build`,按当次实测把 `PRODUCTS` 阈值定稿为「实测 × 约 10%,向上取整到整数单位」(目标见 design D3 的表)。验证:`npm run test:size` 产物断言 6 / 6 通过,每项余量落在 9%–11%,无贴线预警。
  - 注:修复只动注释与测试,产物尺寸与重校基线一致(799.7KB / 1341.7KB / 1094.7KB / 2274.2KB / 3347.4KB / 88.3KB);阈值即 D3 目标值,余量 9.1%–10.9%,零预警。
- [x] 3.2 `node tests/size-check.mjs --write-docs` 写回 6 个文档的 21 个注册位。验证:`git diff --stat` 只涉及 README.md、README.zh-CN.md、CLAUDE.md、doc/usage-guide.md、doc/usage-guide.en.md、skills/page-agent-sdk-integrate/SKILL.md;逐文件 `git diff` 确认三元组之外零改动;随后 `npm run test:size` 全绿。
  - 注:逐文件 diff 人工过目 —— 每行只动数字三元组,分隔/加粗/反引号保留;写回后 test:size 27/0、exit=0。
- [x] 3.3 `openspec/specs/page-agent-core.md`「headless 子路径」requirement 的两句手工改为引用式:描述段括注与「纯净性约束」条(design D4)。验证:`rg -n "600KB|333KB|106KB|789KB" openspec/specs/page-agent-core.md` 零命中。
  - 注:首版历史注记里留了「600KB」字样,按验证口径二次改掉(数字留着仍会腐化,注记只说「原固定字面上限已作废」)。

## 4 · 文档、计数与索引

- [x] 4.1 `CLAUDE.md`:常用命令行与计数同步行的 selftest / e2e 新值;e2e 模块数 39 → 40 并在清单补 `size-budget`;「发布前必跑顺序」里的 `test:size` 补「含文档体积对账,漂移先 `--write-docs`」;体积知识点指向 `tests/size-budget.mjs` 与重校策略;流超时知识点补「归因由收口约束决定」。验证:`node scripts/check-test-counts.mjs` 输出「✓ 计数一致」且无解析警告。
  - 注:selftest 3946→3951(sec-69 +5)/ e2e 1339→1377(size-budget +38);流超时契约句补在「挂起有界收口三契约」① 内(4.29.2 标注)。
- [x] 4.2 `README.md` / `README.zh-CN.md` 的 selftest 徽章同步新值;`CHANGELOG.md` 新增 `[Unreleased]` 条目(Fixed:超时归因;Changed:体积门禁与文档对账;含计数箭头)。验证:`node scripts/check-test-counts.mjs` 仍一致。
- [x] 4.3 `.claude/commands/test-all.md` 预期表去掉硬编码计数(指向 CLAUDE.md 与对账脚本)并补齐 `test:types-alignment`、`test:types-novue`;`.claude/skills/page-agent-sdk-release/SKILL.md` 步骤 4 补 `npm run test:size` 与对账说明。验证:两文件内 `rg` 查不到 631、210、`4 passed` 等旧数;按 test-all 的命令串可执行。
  - 注:顺带把 test-all 命令串修成与 CLAUDE.md 发布顺序一致(build 在前、补对账脚本);release skill 步骤 4 的 build 描述补全四产物(build:headless / build:legacy 此前就缺)。
- [x] 4.4 OpenSpec 索引:`openspec/changes/README.md` 顶部登记本 change(活跃数 +1);`openspec/project.md`「进行中的 change」补一行;`openspec/deferred.md` 新增 2026-12-23 段,登记单调时钟 deadline 与主 spec 迁入 CLI 布局两项(各带核心理由与重启触发条件)。验证:`openspec validate fix-stall-attribution-and-size-guard --strict` 通过;索引里的链接可达。
  - 注:deferred 段顺带登记评审报告指针与 fix-silent-data-loss 关系(实施时发现这两条信息只存在于会话里,索引无落点)。

## 5 · 集成门禁(只做跨组检查)

- [x] 5.1 全量:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`。验证:各命令退出码 0,计数与 CLAUDE.md 一致。

  - 注:2026-12-24 实跑 —— selftest 3951/0、e2e 1377/0、browser 194 passed(2.9m)、exports 25/0、types/alignment/novue 退出码 0、size 27/0。browser 首跑 195 全失败为环境问题(Playwright chromium_headless_shell-1234 二进制缺失),`npx playwright install chromium` 后全绿,与代码无关。
  - 注(发布前终版门禁,含 1.4 启动闸修复与评审修复):selftest 3953 / 0、e2e 1394 / 0、browser 194 passed(独占跑 3.8m)、exports 25 / 0、types ×3 退出码 0、size 27 / 0、计数对账一致、pack 25 files 无泄漏。期间两次 browser 抖动均为环境因素:① `check-test-counts --run` 时并发跑着调试探针,负载下 2 条重试通过(192 passed + 2 flaky);② 两个 `?shot=1` 截图用例在 `page.goto` 上 60s 超时 —— 页面的外部图片(picsum)在导航期间真实走网络,外网慢时 `load` 迟迟不触发;已把路由拦截挪到 goto 之前(`tests/browser/complex-demo.spec.ts`),复跑全绿。
- [x] 5.2 收尾对账:`node scripts/check-test-counts.mjs` 一致;`npm pack --dry-run` 的文件清单不含 `.env` / `src` / `examples` / `local` / `openspec`。验证:两条命令的输出符合预期。

## 附:提交后评审修复(2026-12-24)

提交 `87020a1` 后做了独立审查 + 自查,共 8 条,全部在本 change 新增的体积对账代码上(超时归因修复未发现问题)。随第二个提交修复;修复后 selftest 3951 / e2e 1390 / `test:size` 27 全绿,browser 与其余门禁随发布门禁复跑。

- **写回永不收敛**(`applyDocSite`):原实现按「替换首个相同字符串」,同一注册位两个数字文本相同或前一个的新值等于后一个的旧值时写错位置并陷入不动点。改为按捕获组位置替换(`compile` 加 `d` 标志取 `indices`,从右往左),直接返回整篇文档;`size-check --write-docs` 消费整篇文本,去掉 `indexOf(original)` 拼接。
- **取整规则与规格不一致**:`formatSize` 回归 spec / design 的「KB 档取整到 10KB」,JSDoc 与头注释同步。
- **余量预警漏报**:`assessHeadroom` 的 `low` 按原始值判定(修 2.95%–3% 被显示值四舍五入吞掉)。
- **e2e 钉死字面阈值**:两条「与 PRODUCTS 同源」断言改为与 `PRODUCTS` 条目比较,重校阈值不再需要改测试。
- **`require()` 加载 ESM**:`size-budget.mjs` 与 `headless-subpath.mjs` 两处改静态 `import`(Node 20.19 之前 `require(esm)` 会抛错)。
- **注册表健壮性**:`compile` 导出供 e2e 复用(不再手抄正则);占位数与 `targets` 不一致、产物缺失时返回干净的 `arity` / `nodist`,不抛 TypeError;删未使用的 `ROOT`;更正 `compile` 的错误注释。
- **sec-69 慢时钟桩**:还原为原函数引用(此前留下的是 `bind` 副本);注释里桩窗时长更正。
- **杂项**:三处注释的 change 名拼写更正;`size-check.mjs` 去掉两个未使用导入,阈值显示改用 KB(不再出现 0.86MB)。

- **发布前行为验证另发现并修复(任务 1.4)**:启动闸不受总时长上限约束 —— 既有缺口,与本次归因修复同机制,一并修掉并补 e2e 与规格场景。

顺带发现、不在本 change 范围:`.github/workflows/ci.yml` 陈旧(只构建 lib + iife 却要跑 e2e 与 `test:size`,步骤名还是远古计数)。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」停下来询问用户是否发布。发布时再 bump patch(4.29.1 → 4.29.2,`package-lock.json` 同 commit),并把 CHANGELOG 的 `[Unreleased]` 折叠为 `[4.29.2]`。
- 发布后归档本 change:确认 `openspec archive` 把 `stream-stall-watchdog` 与 `bundle-size-budget` 两个新 capability 落到 `openspec/specs/`。`page-agent-core.md` 的体积句已在任务 3.3 手工同步,归档不涉及它。
- 归档后从 `openspec/changes/README.md` 移除条目。
