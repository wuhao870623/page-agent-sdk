# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5,其中第 2 组与后面没有依赖,可以先做先发。回归用例取自评审复现 `local/review-2026-12-23/repro/`(security-build / host-tools / dataops-write 各子目录),先红后绿。

## 1 · 基线与兼容样本(动代码之前)

- [x] 1.1 采集沙箱兼容样本:从 `doc/usage-guide*.md`、`examples/`、既有 selftest 里出现的全部沙箱脚本,连同各自的输入与期望输出,整理成 selftest 的常驻样本集。验证:样本集在当前代码上全部通过。
  - 实施注记:检索 `doc/usage-guide*.md`/`examples/` 没有内嵌 `eval_script` 脚本样例(只有能力描述行),既有 selftest 的沙箱用例以静态扫描拒绝路径为主;兼容样本固化在 `sec-149` C1b(filter/map、reduce 聚合、字符串 split/join)与 C3(白名单内 Array/JSON 照常),另在 browser `page-demo.spec.ts` 新增一条真实 Worker 执行样本(数组 reduce、字符串 trim/toUpperCase、encodeURIComponent、Date.toISOString、Promise.all + setTimeout 异步等待)。
- [x] 1.2 采集净化与围栏的基线快照:一组典型 Markdown(含任务清单、表格、代码块)的渲染结果;`fetch_document` 与 RAG untrusted 回执的现文本。验证:快照断言在当前代码上全绿。
  - 实施注记:围栏现文本基线在 `sec-140`(fetch 回执 + RAG 单源)与 e2e `capability-packs`/`inspect`;净化渲染依赖真实 DOM(DOMPurify 在 node 返回空串),Markdown 结构基线(标题/表格/引用/代码块/链接/任务清单复选框)落在 browser `xss-sanitize.spec.ts` 新增用例;selftest `sec-149` D1–D5 锁白名单配置内容。

## 2 · 诊断打码与抓取限额(小而独立)

- [x] 2.1 诊断导出按键名打码(#36、#34):`sdk/diagnostics.ts` 的遍历里对凭据类键名打码、对所有字符串值做 URL 凭据打码(设计 D5)。回归用例取自 `repro/security-build/diag-url-mask.mts`。验证:修前报告含明文密钥与 `?token=`(红),修后均为打码占位;`tokenCount` 一类字段原样保留。
  - 实施注记:`isCredentialKey`(小写去 `_-` 后精确匹配:apikey/token/accesstoken/refreshtoken/secret/clientsecret/password/authorization/auth)、`sanitizeDeep` 与截断共用同一次遍历(凭据键整值打码 `***`,字符串 URL 凭据打码);`maskUrlCredentials` 扩展覆盖独立 `sig` / `*_sig` 参数且不误伤 `design`;`info`/`messages`/`debugLogs`/`extra` 全分区走 `sanitizeDeep`(environment.url 照旧)。`sec-149` A1–A9。
- [x] 2.2 `fetch_document` 流式限额与类型闸(#23):上限 2MB,非文本类型拒绝,回执带建议(设计 D6)。回归用例取自 `repro/host-tools/r10-fetchdoc.mts` 与 `r11-vfs-oom.mts`。验证:修前 8MB 文本与二进制都原样返回并触发 vfs 强删(红),修后被拒且 vfs 里既有的大结果不受影响。
  - 实施注记:`FETCH_MAX_CHARS = 2MB`;`isTextContentType` 放行 `text/*`、JSON(`+json`)、XML(`+xml`)、`application/markdown`,缺 header 容错(测试桩);`readTextLimited` 优先 `res.body.getReader()` 流式逐段计量,超限 `reader.cancel()` + `controller.abort()`,无 body 时退 `res.text()` 后计量;错误码 `FETCH_TOO_LARGE` / `FETCH_UNSUPPORTED_TYPE` 带 hint。`sec-149` B1–B9(8MB 多 chunk 流中止未读完 + 二进制拒 + 正常流式 + 回退路径)。

## 3 · 沙箱(#1)

- [x] 3.1 入口扫描补字符串下标形态:计算成员访问与拼接取名里能静态看出的形态一律拒绝,回执说明原因。回归用例取自 `repro/dataops-write/r5-sandbox.ts` 与 `repro/security-build/sandbox-bypass.mjs`。验证:修前放行(红),修后被拒;1.1 的兼容样本不受影响。
  - 实施注记:新增三条模式——方括号字符串字面量命中 `constructor|prototype|__proto__|getPrototypeOf|setPrototypeOf|getOwnPropertyDescriptor|defineProperty|Reflect`;方括号内字符串拼接;方括号内模板插值。`sec-149` C1 六形态 + C1b 正常脚本不误拒;browser `page-demo.spec.ts` 验证拼接取名脚本回执为「沙箱拒绝执行…禁用模式」。
- [x] 3.2 运行时全局白名单(设计 D1):Worker 前导脚本收敛全局与原型链,置空函数构造器。验证:browser E2E 新增「外发拦截」用例 —— 评审里的拼接取名脚本在真实浏览器里执行,接收端零请求;`(() => {}).constructor("return 1")` 抛错;1.1 的兼容样本结果逐一相同。
  - 实施注记:`hardenSandboxGlobal(target, allowList = SANDBOX_GLOBAL_ALLOWLIST)`(list 以第二参注入 Worker 前导,避免 toString 丢失模块常量;tsx/esbuild 转译注入的 `__name` 由 vm 测试桩提供,生产 Vite 构建无此依赖):枚举 self 自有+原型链(到 Object.prototype 前)全部属性名,白名单外用不可配置访问即抛错的 getter 遮蔽;`Function`/异步/生成器/异步生成器原型 `constructor` 置空。Worker 代码顺序改为「捕获 `__pgF = Function` 与 `__pgPost = postMessage.bind(self)` → 挂 `onmessage` → 收敛」,脚本经 `new __pgF` 编译、回执经 `__pgPost` 发出。旧 `lockSandboxGlobal` 保留导出(sec-21/79 既有断言零破坏)。browser 新增 2 条:拼接取名 + 绕过扫描的 `self["fetch"]` 均不可达且接收端零请求;`constr\u0075ctor` 运行时取不到函数构造器。`sec-149` C2/C3(vm 独立内建上下文验白名单、构造函数链、纯计算可用)。
- [x] 3.3 受保护字段真值不进沙箱:transform 与 query 的入参改用占位符投影(设计 D2);写回的保护字段强制保持既有行为。验证:冻结字段在脚本里读出的是占位符;写回后冻结值不变;既有的 eval transform 用例(含 `fix-silent-data-loss` 新增的那组)仍绿。
  - 实施注记:`evalScript` 在克隆传 Worker 前对 `source` 调 `renderReadPlaceholders`(按 jp 子树路径);transform 返回含占位符的数据写回时经 `applyPatchesToBind`/`enforce` 还原当前值(freeze 原样保留、verbatim 句柄展开),与 write 整体 set 同口径。`sec-149` C9–C12(query 入参占位/回执无真值/transform 回写保冻结/普通字段照常改)。
- [x] 3.4 文档与 deferred:`doc/usage-guide*.md` 的 eval_script 一节写明边界与建议;`openspec/deferred.md:266` 的条目按新边界重新评估并留痕。验证:文档里没有「数据发不出」这类绝对表述。
  - 实施注记:中英手册 3.6 补 eval_script 白名单/占位符/纵深防御边界与 CSP/关闭建议;`deferred.md:266` 追加 2026-12-28 重评(新三层防线、边界口径、持续观察 vs 「数据发不出」绝对不保证;重启触发不变)。

## 4 · 净化白名单与 dom_edit 危险闸(#13、#12)

- [x] 4.1 净化改显式白名单(设计 D3),任务清单复选框的例外带断言。回归用例取自 `repro/security-build/markdown-dompurify-profile.mjs`。验证:修前 `<style>` / `<form>` 放行(红),修后被剥;1.2 的 Markdown 基线快照逐一相同;既有的 xss-sanitize browser 用例不红。
  - 实施注记:新增共享 `tools/htmlSanitize.ts`(显式 `SANITIZE_ALLOWED_TAGS`/`SANITIZE_ALLOWED_ATTR`、`ALLOW_DATA_ATTR:false`/`ALLOW_ARIA_ATTR:false`);DOMPurify `afterSanitizeAttributes` 钩子只保留 `input[type=checkbox][disabled]`(其余 input 移除);useMarkdown 的 `sanitizeMarkdownHtml` 改为调用 `sanitizeHtmlFragment`。**副作用**:domEdit 也 import 该共享模块 → headless 产物纳入 dompurify(830→872KB),`tests/size-budget.mjs` 阈值按「实测×约10%」重校 880→960KB、README/文档体积数字 `--write-docs` 写回,并更正 README「drops dompurify」表述为保留 dompurify 给 dom_edit 净化。browser `xss-sanitize` 新增 2 条(style/form 剥除且宿主不受影响;行内 style 剥、任务清单 2 个禁用复选框保留、常规 Markdown 结构不变)。`sec-149` D1–D5。
- [x] 4.2 `set_html` 与 `insert` 的 HTML 走同一净化。回归用例取自 `repro/security-build/domedit-gate-bypass.mjs`。验证:browser E2E 里 `set_html` 与 `insert` 的 `onerror` 不执行(修前执行,红)。
  - 实施注记:`applyPatch` 的 `set_html` 与 `insert.html` 赋值前调 `sanitizeHtmlFragment`;browser `docs-demo.spec.ts` 新增用例:set_html/insert 均带 `onerror="window.__pwned=…"` → `__pwned` 未定义、img 无 onerror、合法 `<p class="note">你好 <strong>世界</strong></p>` 逐字一致、insert 正常子节点保留。
- [x] 4.3 URL 闸、`srcdoc`、安全属性、SDK 祖先保护、行内样式限制(设计 D4 的 1、2、3、4、5)。验证:browser E2E 每条一个用例(控制字符前缀的 `javascript:`、iframe 的 `srcdoc`、摘除 `sandbox`、对 SDK 根祖先 `set_html`、`position: fixed` 覆盖层),全部被拒且宿主页面无变化;既有的 dom-edit browser 用例不红。
  - 实施注记:`isDangerousUrl` 先去掉全部 `\u0000-\u0020` 再判协议;`checkAttrValue` 拒 `srcdoc`、URL 协议、`style` 内 `position`/`z-index`;`SAFETY_ATTRS`(sandbox/integrity/nonce/crossorigin/referrerpolicy)在 `remove_attr` 拒绝;`set_style` 键拒绝 position/z-index;`guardSdkAncestor`(元素后代含 `SDK_UI_SELECTOR`)只作用于 `set_html`/`remove`(并在 probe 原子检查阶段拦);**踩坑**:首版把祖先检查放进通用 `guardSdkUi` 导致 insert 到 body 直属容器(父元素为 SDK 祖先)被误拒,已拆分——insert 仍只查「在 SDK 内」。browser 新增 docs-demo 危险闸用例(6 类一次脚本 + 页面/DOM/SDK 原样断言)+ 既有 dom_edit highlight/restore 用例仍绿;`sec-149` D6–D20(静态校验逐条)。
- [x] 5.1 `search_data` 正则模式的星高检查与测试长度上限(设计 D7)。回归用例取自 `repro/security-build/redos-search.ts`。验证:`(\w+\s?)+$` 被拒并给建议(修前 26 字符叶子 556ms,红);`^banner$`、`卡\d+` 照常;长叶子场景在预算内返回。
  - 实施注记:`checkRegexSafety` 括号栈计算嵌套量词(星高>1);`searchJson` regex 模式先检查(不安全抛「正则过于复杂…」),`dataOps.search_data` 映射 `REGEX_TOO_COMPLEX` + 改 substring/fuzzy 建议;叶子测试截到 `REGEX_MAX_LEAF_CHARS=2000`,整次检索 `REGEX_TIME_BUDGET_MS=500`(叶子间检查)。`sec-149` E1–E8(含长叶子截断证明:完整串才会命中的正则被截断后不命中且 <200ms)。
- [x] 5.2 围栏标记带唯一标识并中和正文同形行(设计 D8);更新锁定字面值的快照。验证:`repro/host-tools/r6-fence-image-mcp.mts` 里围栏提前闭合的断言转绿;两通道输出仍逐字一致(既有单源断言);两次调用的标识不同;trusted 回执逐字节不变。
  - 实施注记:`UNTRUSTED_BEGIN_MARK`/`END_MARK` 改为前缀常量;`newFenceId()`(crypto.randomUUID 优先,退化计数器+时间戳+随机);`neutralizeFenceMarkers` 把行首 `--- BEGIN/END UNTRUSTED CONTENT…` 的 `---` 换全角破折号(保留前导空白);`wrapUntrustedContent` 输出 `--- BEGIN UNTRUSTED CONTENT #<id> ---` / `--- END UNTRUSTED CONTENT #<id> ---`。适配:`sec-140`(改结构+同 id+脱敏 id 单源全等,警示行常量不变)、e2e `capability-packs`(逐行结构 + 两 hit 标识不同 + load_doc 同款)、`inspect`(正则带标识);trusted 断言未动。`sec-149` E9–E16。

## 6 · 文档、计数与门禁

- [x] 6.1 `doc/usage-guide.md` 与 `.en.md`:eval_script 的边界、dom_edit 的限制(哪些属性与样式不可设)、fetch_document 的体积与类型上限、search_data 正则的限制、围栏标记形态。`CHANGELOG.md`:Fixed(七条,各附修前实测)、Changed(净化与围栏带来的文本与放行范围变化)。`CLAUDE.md`:对应五处契约句。验证:中英文档同步。
  - 实施注记:usage-guide 中英 3.6(eval_script 白名单/占位符/纵深防御边界、fetch 2MB+文本类型、search_data 正则上限)、6.x(围栏 `#<id>` 形态)、7.4(dom_edit 危险闸 + 模型回复渲染白名单)全部更新;CHANGELOG `[Unreleased]` 新增 contain-untrusted-execution 段(Added 无公开导出 / Changed / Fixed 7 条 / 测试计数 selftest 4424 → **4586**、e2e 1439 不变、browser 198 → **204**);CLAUDE.md 新增「不可信输入边界」契约句、DOM 编辑句补加固说明、contentTrust 围栏句补唯一标识、tools 清单加 htmlSanitize、计数/模块数(144);size-budget 阈值/注册表/文档数字写回。
- [x] 6.2 评审报告标注:`local/review-2026-12-23/REPORT.md` 的 #1、#12、#13、#14、#23、#34、#36 标注已修。验证:`openspec validate contain-untrusted-execution --strict` 通过。
  - 实施注记:REPORT.md 七条均标 `〔已修:contain-untrusted-execution, 2026-12-28〕`;`openspec validate contain-untrusted-execution --strict` 通过。
- [x] 6.3 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`(browser 套件独占跑);真 LLM 复跑 `npm run test:real` 的 `uispec` 套件,确认净化收紧后正常回复的渲染没有误伤。验证:各命令退出码 0,计数与 CLAUDE.md 一致。
  - 实施注记:build ✓;selftest **4586 / 0**;全量 e2e **1439 / 0**(含围栏断言适配与 headless bundle 断言更新:dompurify 因 dom_edit 共享净化白名单有意保留,改为断言不含 overlayscrollbars);浏览器 **204 passed + 1 skipped**(workers:4,2.7m);exports 25 / types / alignment / novue / size 25 / counts 一致 / src tsc 真错 0 / pack 25 文件。真 LLM `uispec` 复跑:**23/25 断言通过**,失败 2 条为模型决策方差而非净化误伤 —— S5 `banner 落地`:模型发现 banner schema 无 subtitle 字段,write 被 SCHEMA_STRIP 拒后调 `request_human_confirmation` 给出 3 个方案(未落盘);S9 `明确告知不存在`:模型调 `request_human_confirmation` 询问而非直接文字告知(零误写通过);两场景 reply 为空系 RHC 收口清理,无 error/fatal;正常回复渲染场景(S1–S4/S6–S8/S10)全部通过(含 markdown/表格/卡片渲染),基线对比有 8 项指标超阈值(主要是模型本轮多调工具/S3·S6·S10 用量波动),无功能性回归;基线未整体更新。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」询问用户是否发布;发 minor。第 2 组可单独先发一个 patch。
- 发布后归档:确认 `openspec archive` 把四个新 capability 落到 `openspec/specs/`,并把 `content-trust-fencing` 的 MODIFIED 增量合入既有 spec;从 `openspec/changes/README.md` 移除条目。
