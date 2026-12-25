# Proposal

## Why

2026-12 评审核实出一组「不可信输入能驱动 SDK 做出超出预期的事」的缺陷。它们分散在四个模块,主题相同:**模型生成的代码、外部抓取的内容、模型回复里的 HTML,以及工具对宿主页面的写入,这些入口的闸门都比文档承诺的窄。**

- **eval_script 沙箱可外发数据**(报告 #1,`tools/sandbox.ts:56-70`)。入口静态扫描只匹配点号或标识符形态的 `constructor` / `prototype`,`self["constructor"]["prototype"]["fetch"]` 零命中;运行时锁只锁 `self` 的自有属性,原型链上的 `fetch` 原样可达。transform 模式拿到的 `data` 又是占位符替换之前的原值,可含受保护字段的真值。浏览器实测:接收端收到了 POST。`openspec/deferred.md:266` 把沙箱判为低危的前提「数据发不出」不成立。
- **诊断导出明文带出子 agent 的 apiKey**(报告 #36,`sdk/createChatSdk.ts:2078`)。`inspect()` 把子 agent 的整份配置(含 `llm.apiKey`)带出,`exportDiagnostics` 只剥 schema、不按键名打码;诊断报告的用途正是交给别人排查。
- **LLM 回复的 markdown 净化沿用 DOMPurify 默认白名单**(报告 #13,`composables/useMarkdown.ts:72-74`)。`<style>` / `<form>` / `<input>` / `<dialog>` 全放行,被注入的回复可以零脚本做出假登录覆盖层或把宿主整页隐藏。
- **dom_edit 的危险闸有旁路**(报告 #12,`tools/domEdit.ts:38-41,163-196`)。`set_html` 与 `insert` 的 `html` 直写 innerHTML 不过校验;`\x01javascript:` 能过 URL 闸;`srcdoc` 不在 URL 属性表;对 SDK 根的祖先 `set_html` 会清掉对话框自身。
- **`search_data` 的正则模式可冻结页面**(报告 #14,`tools/dataSlotQuery.ts:375-381,418`)。模型给的正则在主线程同步跑遍全部数据,无回溯防护;实测叶子 26 字符 556ms,代码字段形态 4.5 秒。
- **不可信围栏可被正文伪造**(`tools/untrustedContent.ts:18-27`)。分隔标记是固定字符串,正文里出现一行 END 标记就能提前闭合围栏。
- **`fetch_document` 无体积与类型闸**(报告 #23)。几 MB 的文本或二进制全量进内存;超池的结果进 vfs 后触发强删,连带删掉整池的受保护引用。

## What Changes

- **沙箱改为全局白名单**:Worker 启动后只保留一份明确的安全全局集合,其余自有属性与原型链上的入口一律遮蔽;静态扫描补上字符串下标形态;transform 与 query 的入参改用占位符替换后的投影,受保护字段真值不进沙箱。文档如实说明边界。
- **诊断导出按键名打码**:凭据类键名在所有分区递归打码;URL 里的凭据参数在所有字符串字段打码,不再只盖 `environment.url`。
- **markdown 净化改用显式白名单**:只放行文档与排版类标签;样式表、表单控件、对话框等一律剥除。
- **dom_edit 补齐危险闸**:`set_html` 与 `insert` 的 HTML 经同一套净化;URL 闸按浏览器的解析规则;不得摘除宿主的安全属性;SDK 自身 DOM 保护覆盖祖先;行内样式不得用于覆盖整页。
- **外部输入有界**:`fetch_document` 流式读取并限体积、拒非文本类型;`search_data` 的正则模式做静态复杂度检查并限制测试长度;围栏标记每次唯一且正文中的同名行被中和。
- 不新增配置项。定级 **minor**:以收紧为主,`set_html` 等过去放行的内容现在会被净化。

## Capabilities

### New Capabilities

- `sandbox-code-containment`: eval_script 与 skill exec 的沙箱 —— 全局白名单、入口扫描、受保护值隔离、边界如实说明。
- `rendered-content-sanitization`: 模型回复的 markdown 净化白名单。
- `dom-edit-danger-gates`: dom_edit 写入宿主 DOM 的危险闸。
- `untrusted-input-bounds`: 诊断导出的凭据打码、外部抓取的体积与类型闸、检索正则的复杂度限制、不可信围栏的完整性。

### Modified Capabilities

- `content-trust-fencing`: 围栏标记由固定字符串改为每次唯一(既有 4.28 的 trusted / untrusted 分级语义不变,`fetch_document` 的 trusted 回执文本因此变化,在 CHANGELOG 明示)。

## Impact

- **代码**:`tools/sandbox.ts`、`tools/dataOps.ts`(eval 入参投影、fetch 与 search 的调用点)、`tools/dataSlotQuery.ts`、`tools/fetchDoc.ts`、`tools/untrustedContent.ts`、`composables/useMarkdown.ts`、`tools/domEdit.ts`、`sdk/diagnostics.ts`、`sdk/createChatSdk.ts`(诊断组装点)。
- **行为变化**:沙箱里用到白名单之外 API 的脚本会被拒;`set_html` 里的内联事件被剥;回复里的 `<style>` 不再生效;超过体积上限的抓取被拒;带嵌套量词的正则被拒。每项都给出可操作的回执与修正提示。
- **测试**:browser E2E(沙箱外发、dom_edit 旁路、markdown 覆盖层需要真实浏览器)与 selftest(打码、体积闸、正则检查、围栏完整性、静态扫描)并行;回归用例取自评审复现 `local/review-2026-12-23/repro/security-build/`、`repro/host-tools/`、`repro/dataops-write/r5-sandbox.ts`,先红后绿。
- **不做**:把沙箱换成带 CSP 的 iframe(更硬的边界,改动面大;先看白名单方案的实测效果);RAG 语料经 `vfs_grep` / `vfs_read` 读取时无围栏(评审子 agent 域的未展开疑点);图片类外链的隐私面(放行图片是聊天界面的常见预期)。
- **顺序**:与 `enforce-write-authorization`、`structure-tool-outcomes` 相互独立,可并行,但都动 `dataOps.ts`,建议串行。
