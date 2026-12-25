# Design

## Context

动机见 proposal.md「Why」。塑造方案的事实(2026-12-24 核对):

- **沙箱现状**(`tools/sandbox.ts`):入口扫描 11 条正则,原型链相关只匹配 `constructor(`、`.prototype`、`getPrototypeOf`、`__proto__`、`Reflect` 的点号与标识符形态;`lockSandboxGlobal` 用不可配置的属性遮蔽 `self` 的 11 个自有入口;文件头注释自认「原型链 fetch 仍可达,靠静态扫描兜底」。Worker 代码先 `new Function("data", script)` 建出函数,再把 `self.eval` / `self.Function` 置空。
- **评审实测的外发链**:计算成员访问零命中 → `self["constructor"]["prototype"]["fetch"]` 是原生函数 → 可调用;另一条是字符串拼接出属性名(同样零命中)。transform 入参 `data = deepClone(source)`,`source` 取自 `rawB()`(`dataOps.ts:1508-1515`),在占位符替换之前。
- **净化现状**:`useMarkdown.ts:72-74` 的配置只有 `ADD_ATTR: ['data-code','data-lang','target','rel']`,其余走 DOMPurify 默认白名单(含 `style` / `form` / `input` / `button` / `dialog`,允许行内 `style`)。`MessageContent.vue:107` 用 `v-html` 渲染,对话框在 light DOM 里,`<style>` 全局生效。
- **dom_edit 现状**:`isDangerousUrl` 是 `/^\s*(javascript|vbscript)\s*:/i`,而浏览器的 URL 解析会先去掉首尾的 C0 控制字符;`URL_ATTRS` 没有 `srcdoc`;`checkCreatedNode` 只看 `tag` 与 `attrs`,不看 `html`;`set_html` 与 `insert` 的 `html` 直接赋给 innerHTML;`guardSdkUi` 只查 `closest`。
- **诊断现状**(`sdk/diagnostics.ts:74-86`):`maskUrlCredentials` 只作用于 `environment.url`;`info` / `messages` / `debugLogs` 只做 `truncateDeep`。
- **抓取现状**(`tools/fetchDoc.ts:28`):`await res.text()` 全量缓冲,不看 `content-type`。
- **检索现状**(`tools/dataSlotQuery.ts:375-381,418`):`new RegExp(query, 'i')` 后对每个叶子全文 `test`,同步。
- **围栏现状**(`tools/untrustedContent.ts:18-27`):两个导出的常量标记,`wrapUntrustedContent` 把正文原样夹在中间;4.28 的规格与测试锁定的是「警示文案 + 标记形态」在两个通道间一致。

## Goals / Non-Goals

**Goals:**

- 评审复现的每一条外发 / 越界路径都被堵住,并且有真实浏览器里的回归用例。
- 沙箱的保证不再依赖「扫描得全」:取不到就是取不到,与脚本怎么写名字无关。
- 净化只有一份配置:模型回复与 dom_edit 写入的 HTML 走同一套。

**Non-Goals:**

- **不做带 CSP 的 iframe 沙箱。** 那是更硬的边界,但要换执行引擎、重做超时与数据传递。白名单方案落地后看实测残余面再决定。
- **不在本 change 里处理 RAG 语料经 vfs 工具读取无围栏。** 那是 `contentTrust` 的覆盖面问题,另行评估。
- **不禁止模型回复里的图片。** 外链图片有隐私面,但显示图片是聊天界面的常见预期;保持现状并在文档里说明。
- **不改 `fetch_document` 的 `as` 参数语义与外存阈值。**

## Decisions

### D1 · 沙箱改为全局白名单,而不是继续补黑名单

- **做法**:Worker 前导脚本在建成脚本函数之后执行一次收敛 —— 枚举 `self` 的自有属性名与它原型链上每一层的属性名,不在白名单里的全部用抛错的桩遮蔽(自有属性不可配置、不可写;原型上的属性不可写)。白名单是一份显式清单:ECMAScript 内建全局、类型化数组、`console`、`setTimeout` / `clearTimeout`、`queueMicrotask`、`performance`、`TextEncoder` / `TextDecoder`、`URL` / `URLSearchParams`、`atob` / `btoa`、`structuredClone`、`Intl`。同时把 `Function` 及异步、生成器函数原型上的 `constructor` 置空,堵住 `(() => {}).constructor` 这条取函数构造器的路。
- **为什么不用黑名单**:评审已经证明黑名单有两个弱点 —— 名字可以拼接出来(扫描看不见),入口可以藏在原型链上(自有属性锁不到)。白名单反过来:不在清单上的,不管怎么取名都取不到。
- **兼容性怎么保**:先把使用文档、示例和既有测试里的沙箱脚本采集成一组兼容样本,白名单落地后逐一比对结果;样本里出现清单外的 API 时,逐个判断是否加进白名单(只加纯计算类的)。这份样本作为 selftest 常驻。
- **入口扫描保留并补全**:扫描是第一道(便宜、回执可操作),补上字符串下标形态;运行时白名单是第二道。
- **边界仍如实写**:前导脚本自己要用的入口(建函数、收发消息)在收敛之前完成;这是纵深防御,不是对蓄意脚本的硬隔离。文档去掉绝对表述,`deferred.md:266` 重新评估。

### D2 · 受保护字段真值不进沙箱

- **做法**:transform 与 query 的 `source` 先过与读取相同的占位符投影(冻结 / 精确值保护的字段替换成占位符),再克隆传给脚本。
- **连带影响**:脚本若读取受保护字段,看到的是占位符;写回时沿用现有的保护字段强制(写回值里的占位符被真值替换),与 `write` 整体 set 的既有行为一致。
- **备选(否决)**:在沙箱里做脱敏。数据已经进了 Worker,任何沙箱内的处理都假定脚本不会绕过;源头不传才是隔离。

### D3 · 净化白名单的取与舍

- **放行**:文档结构(标题、段落、列表、表格、引用、代码、预格式)、行内排版、链接、图片、水平线、换行、上下标、删除线、键帽、折叠块。
- **剥除**:`style`、`form`、`button`、`textarea`、`select`、`option`、`dialog`、`iframe`、`object`、`embed`、`link`、`meta`、`base`;全部行内 `style` 属性;事件属性与脚本类协议(既有)。
- **任务清单的例外**:GFM 任务清单渲染成 `<input type="checkbox" disabled>`,整体禁 `input` 会让清单丢复选框。用净化的钩子只放行「类型是复选框且禁用」的 `input`,其余 `input` 仍剥。
- **同一份配置给 dom_edit 用**:`set_html` 与 `insert` 的 `html` 调同一个净化函数;差别只在 dom_edit 不需要任务清单的例外(内容片段不解析 Markdown,不会出现这种 `input`,同一函数即可)。

### D4 · dom_edit 的五个补丁

1. **URL 闸**:先去掉首尾的 C0 控制字符与空白,再判协议。
2. **`srcdoc`**:加入可执行内容的判定,一律拒绝(它承载的是整段文档)。
3. **安全属性**:`remove_attr` 对一张小清单(`sandbox`、`integrity`、`nonce`、`crossorigin`、`referrerpolicy`)直接拒绝。
4. **SDK 自身保护**:从「目标是否在 SDK 根之内」扩成「目标与 SDK 根是否互为祖先」;互为祖先时 `set_html` 与 `remove` 拒绝。
5. **行内样式**:`set_style` 与 `style` 属性拒绝 `position` 与 `z-index`。内容编辑用不到这两个属性;要做覆盖层属于宿主自己的事。

### D5 · 诊断打码按键名,不按子串

- **键名清单**:`apiKey` / `apikey` / `api_key`、`token`、`access_token` / `accessToken`、`refresh_token` / `refreshToken`、`secret` / `client_secret` / `clientSecret`、`password`、`authorization`、`auth`。归一成小写去下划线后精确比对,所以 `tokenCount` 不会被误伤。
- **URL 凭据**:沿用已有的 `maskUrlCredentials`,在 `diagnostics.ts` 的遍历里对每个字符串值调用一次;与体积截断共用同一次遍历,不增加成本量级。
- **打码落在单点**:只在 `diagnostics.ts` 做,`inspect()` 与 `debugLogs` 的内存视图不变(调试时要看真实配置)。

### D6 · 抓取限额取「小于外存池」的值

- 上限定为 2MB 的文本正文:外存池里大结果一池是 4MB,限额取它的一半,抓取结果不会再触发强删。用流式读取逐段计量,超限即中止并释放连接。
- **类型判定**:看 `content-type`,只接受 `text/*`、JSON 与几种 XML / Markdown;其余拒绝并说明。
- **回执**:超限与类型不符都是结构化错误,附建议(换更具体的页面、让宿主提供摘要接口)。

### D7 · 正则安全:静态检查为主,长度上限兜底

- **静态检查**:计算量词嵌套深度(星高)。嵌套的量词(`(\w+)+`、`(.*)*`、`(\w+\s?)+`)是灾难性回溯的充分条件,星高大于 1 的模式直接拒绝,建议改用普通文本匹配。
- **兜底**:通过检查的模式,对每个叶子的测试长度截到 2000 字符,整次检索有时间预算(叶子之间检查)。这两条不保证根除,但把最坏耗时压到毫秒级。
- **备选(否决)**:把正则放进沙箱 Worker 跑。检索是同步接口,改异步会波及调用方;而静态检查已经挡住了全部已知的灾难性形态。

### D8 · 围栏标记带唯一标识,并中和正文里的同形行

- **标记**:`--- BEGIN UNTRUSTED CONTENT #<id> ---`,`id` 每次调用随机生成。正文里任何以 `--- BEGIN UNTRUSTED CONTENT` 或 `--- END UNTRUSTED CONTENT` 开头的行,把行首的 `---` 换成全角破折号,使其不再与标记同形。
- **会变的文本**:`fetch_document` 的回执(它对抓取内容一直套这个围栏)与 RAG 的 untrusted 回执。4.28 规格里「fetch 改造前后逐字一致」是对当时那次改造的约束;本次是对围栏本身的有意修改,写进 CHANGELOG。锁定「两通道输出逐字一致」的测试继续有效,锁定具体字面值的快照要更新。
- **trusted 回执不变**:不含围栏,零变化。

## Risks / Trade-offs

- [白名单可能挡住集成方在用的某个沙箱 API] → 兼容样本常驻 selftest;被拒时的回执点名被挡的属性,并说明可以申请加入白名单。
- [`set_html` 被净化后,过去依赖内联事件的集成方行为改变] → 这正是要堵的洞;CHANGELOG 的 Changed 段明示,回执里列出被剥除的内容。
- [任务清单例外的钩子增加净化配置的复杂度] → 只放行一种形态,带断言锁住「其他 `input` 仍被剥」。
- [正则的静态检查可能拒绝少数合法模式] → 回执给出原因与替代写法;检查规则单独可测。
- [围栏文本变化影响依赖字面值的测试与下游解析] → 警示行不变,只多了标识;使用文档说明标记形态。

## Migration Plan

无配置迁移。发 minor。实施顺序:先做兼容样本与基线快照 → 沙箱(白名单 + 扫描 + 入参投影)→ 诊断打码与抓取限额(小而独立,可先发)→ 净化白名单 → dom_edit → 正则与围栏。每块独立可发,建议分两到三个版本落地,每个版本跑一次真实浏览器回归。
