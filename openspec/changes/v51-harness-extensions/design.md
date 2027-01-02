# Design

## Context

5.0.0(`v5-api-config-redesign`,规划中)交付最终配置/接口面:18 顶层键(16 核心 + `features` 能力开关面板 + `advanced`;`debug` / `onEvent` / `subagents` 在顶层,`context` 为单组只含调参)、统一依赖规则、`model: ModelInput` + `defineModel`(caps 记在实例的全局 Symbol 属性)、`prompt`、`features.approval.rules` 与唯一判定序列、`SdkConfigError`(顶层与配置组第一层封闭)、`flush`;5.0 不做 16 命名空间重排(登记 deferred)。本 change 的三项能力在原 5.0 规划评审中被认定:**纯新增、非简化所必需,应拆到 5.1.0**;同时修正了评审发现的设计缺口(profile 默认 auto 矛盾与空注册表、interrupt 读边界静默放行、responseFormat 双写法/结果契约含混/超时路径冲突、子 agent grants 生命周期未定)。项目要求:功能完整前提、简单直觉配置、不为优化而优化,无新配置时零变化。2026-12-31 可拓展性评估(`doc/前景规划.md` §6)并入两项最小扩展点:中间件相对锚点(D4,5.1 第一项)与收口门禁注册槽位(D5,`responseFormat` 作为第一个注册门禁);两者都是加法,无新配置时零变化。

## Goals / Non-Goals

**Goals:** 三项能力均可选、默认零变化、类型/文档/测试完备;所有原 5.0 测试零改通过;每项有独立场景/负例/回归测试。

**Non-Goals:** `profile:'auto'` 默认启用;`excludedMiddleware`/`extraMiddleware`;整体读同步挂起(保持 readPolicy 同步、遮蔽 + 显式读确认);`spawn_agent`/`spawn_agents` 动态 responseFormat;顶层 responseFormat;Async/Compiled/fork 子 agent;路径式 skill/memory 源。

## Decisions

### D1 · HarnessProfile(显式 opt-in,最小面)

```ts
interface HarnessProfile {
  id?: string
  baseSystemPrompt?: string
  systemPromptSuffix?: string
  excludedTools?: string[] // 仅 OPTIONAL_TOOL_NAMES
}
profile?: false | 'auto' | HarnessProfile // 默认 false
```

- **默认与注册表**:默认 `false` = 空 profile,输出与 5.0 逐字节一致(默认路径不查表)。`'auto'` 显式 opt-in,按 `modelCaps` 同源 provider/model/实例类型查 `BUILTIN_PROFILES`;每个内置条目必须是一个已评审的 `HarnessProfile`(带 zh/en 快照 + 真 LLM 回归),未登记模型等于空 profile;`BUILTIN_PROFILES` 初始可为空(框架稳定后再按证据增量登记,不制造未经声明的默认变更)。自定义对象 profile 不与 auto 合并(`'auto'` 与对象互斥,类型保证)。
- **删减**:不做 `excludedMiddleware`/`extraMiddleware` —— 禁用能力用 `features`(如 `features.summarization:false`)与 `subagents:false/skills:false/memory:false`,追加中间件用 `advanced.middleware` 数组;避免第二套控制面与 `sdk-events` 顺序陷阱(中间件的位置由 D4 的相对锚点表达,不另设控制面)。
- **组装**:`USER`(prompt.system 或默认身份;自定义 system + `appendWriteRules!==false` + `dataOps` + 已声明 data 才追加 reliableWriteRules) → `BASE`(baseSystemPrompt) → SDK 现有顺序段(不变) → `SUFFIX`(systemPromptSuffix,在用户 middleware 的 augmentPrompt 段之后、`replaceSystem` 轮次 extras 之前) → extras。空/未设字段不产生字节也不注册段;非空 BASE/SUFFIX 以 `__profile_base__/__profile_suffix__` 加入 `systemSegments`(pin=true,dropped=false),计入 base 预算 fatal(25% 窗口);实现上两者拼入 base 字符串的同时作为 pin 段登记(与现有 base fatal + drop 双路径对齐,写测试锁定不会绕过 fatal 也不会被 drop)。内置 profile 文本入 `MODEL_TEXT`(zh/en 键)并更新 `sec-150` 目录完整性;`prompt.augment` 幂等契约不变。
- **excludedTools**:`OPTIONAL_TOOL_NAMES` 为静态允许清单(由内置工具表中**独立可选**工具构成,至少含 `take_screenshot`、`view_image`、`dom_search`、`dom_info`、`fetch_document`、`inspect_env`、`load_skill`;核心 dataOps 工具、框架/门禁工具 `request_human_confirmation`/`write_todos`/`update_todo`/`restore_last_checkpoint`/`list_checkpoints`/`read_content`/`propose_content` 不在清单,排除即 throw 提示改 `features`)。
  - 装配期过滤内置工具(`inspect().tools` 与工具池一致);校验纯静态不访问 DOM/MCP,允许清单外(含 MCP/action/自定义/动态 `use_<id>` 名)→ `SdkConfigError`(提示:自定义工具不要传即可、可选工具用白名单、整族关闭用 `features`)。不采用 warn 放行 + 运行期语义(避免半运行期不可预期)。
  - 提示一致:`usageHints` 按实际生效工具集省略被排除工具的条目(保留能力级门控);`promptBuilder` 默认身份不提及被排除工具;reliableWriteRules 不涉及可选工具不受影响;若排除使某可选能力全空不报错。
- **缓存**:仍只用 `ModelConfig.cacheControl`;不新增 `prompt.cache`;不把 SystemMessage 改 content blocks;稳定前缀顺序天然为 USER+写规则+BASE 最前连续。

### D2 · Permission `ask`(安全边界完整)

- 类型:`PermissionRule.mode: 'allow' | 'deny' | 'ask'`;求值保持 first-match-wins(每条路径/候选独立按规则声明序)。
- **写操作**(`eff.kind==='write'`,非 dom 域):
  - 先对 `eff.scopes` 逐个 `decideAccess`;再走与 4.x deny 相同的候选枚举(整体 set/merge/patches 值/无路径 patch/不可枚举整体写;上限 8 层/4000 条)。对每个候选路径及其**祖先**逐段求值:出现 `deny` → 立即拒;无 deny 但任一 `ask` → 记录命中并走审批;枚举 overflow 且存在任意写 `ask` 规则 → 保守走审批(内容说明「触碰路径过多,无法逐路径核对,需确认」);不可枚举整体写(`eff.whole && 无候选`)存在写 `ask` 规则同理走审批。无 deny/ask 时保持 4.x 早退零开销。
  - 审批允许 → 执行写;拒绝/超时/abort → `status:'error'` 结构化拒文(经 modelText 中英,留痕 debugLogs/observable 与事件)。
- **读操作**:
  - `ReadPathPolicy` 升级为三态 `classify(path): 'allow'|'deny'|'ask'`(向后兼容 `canRead` 派生 = classify !== 'deny';无 read deny/ask 规则时返回 undefined,零变化)。`dataOps` 投影/检索对 `ask` 路径与 `deny` 同级遮蔽(独立占位文案/说明「需显式 jsonPath 读取并确认」),整体 read 不再把 ask 路径原样给模型;`query_data`/`search_data` 经同一 policy 过滤。
  - 显式 scoped 读(`read` 带 jsonPath/jsonPaths/path 等,`eff.scopes` 非空):对请求 scope 与其祖先/后代关系求值:若请求路径或其祖先命中 `deny` → 拒;否则若请求路径自身/祖先命中 ask,或请求路径是某个 ask 命中路径的**祖先**(读父容器包含受保护子项)→ 走审批;允许才执行。`readPolicy` 不挂起(同步),显式读的 ask 在 permissions 中间件层处理。
  - 整体读/query/search 本身不挂起(同步投影遮蔽);模型可用带路径 read 触发确认获取。
- **审批链复用**:抽取共享 `requestApproval` 助手(现有 approval 中间件内部逻辑),permissions ask 复用 `approval_request`/`approval_resolved`/`hold()`/超时(30s 无响应自动拒,`approval.timeoutMs` 可覆盖)/`remember` 载荷/`choice`/abort 收口;事件 `source: 'permission'`。
  - 无 `approval` 配置但存在任意 ask 规则 → 自动安装审批中间件(事件通道 + UI/headless 超时自动拒 + observable);已有 `approval.rules`/`confirm` 时不重复安装。
  - 无二次挂起:审批通过后在当前工具调用 `ctx.callConfig` 设内部标记(每调用独立对象,并发安全);内层 `approval` 中间件检测该标记跳过自身 rule 判定直接放行本次。
  - grants:`approval.remember` 的 grants 只服务 approval.rules 的 ask;permission ask **永不**被 grants 旁路(每次按规则确认);`revokeApprovalGrants()` 语义不变。
  - 允许/拒绝/超时/abort 全部留痕(debugLogs + 现有 observable 码;新增拒文 modelText 键 zh/en)。
- **与自建 UI 的关系**:`approval_request` 对 `sdk.on` 可见、由 `sdk.resolveApproval` 收口,这两项归属后续 change `ui-bridge-protocol`;本 change 的 headless 路径沿用 30 秒自动拒,内置 UI 不变。

### D3 · 子 agent v2(独立 guard 覆盖 + responseFormat)

**配置**:`SubagentConfig` 增 `permissions?: PermissionRule[]`、`approval?: ApprovalConfig`、`responseFormat?: ZodType | { schema: ZodType; maxAttempts?: number }`(**仅此一种写法**,删除原 `responseFormatMaxAttempts` 提议;`maxAttempts` 整数 ≥1 默认 2,非法构造期 `SdkConfigError`)。

**权限/审批覆盖(独立 guard 工厂):**
- 缺省未提供:`permissions`/`approval` 继承主配置同一共享实例(同事件通道、同主 grants 生命周期,行为与 5.0 完全一致)。
- 提供时:按该子配置实例化独立 permissions/approval 中间件**整体替换**(不合并主规则);`baselineGuard` 永远保留共享主实例(框架基线不可被覆盖);`writablePaths`/`allowedTools` 仍是工具授予/白名单双门——**只有** `writablePaths` 命中才把写工具放进子池,permissions 只拦不授;无 `writablePaths` 子无写工具(文档修正场景:主子 permissions deny `a.*`;子提供 permissions allow `a.*`/ask `b.*` + `writablePaths:['a','b']`,则子写 a 放行、b 挂起;主写 a 仍被主规则拒)。
- 子 approval 独立 grants:按子配置维度保存(跨委派保留,便于同子 agent 重复委派时「不再询问」生效),与主 grants 互不串扰;生命周期随 SDK 会话,`session.switch/reset` 清空、`revokeApprovalGrants()` 一并撤销;UI/事件通道仍经主循环透传(`approval_request` 转发已有 `emitToMain` 路径),`source` 语义不变。
- 子 permissions 的 `getTools` 传子工具池;嵌套子 agent 继承最近祖先已生效 guard(或覆盖);继承矩阵写入 usage-guide:继承 `permissions/approval(缺省共享)/context 缺省/staleReadInvalidation/thinkingMode 缺省/主 model(未传)`;不继承主对话/主 todos/mission/focus;`writablePaths` 不继承(每个子配置显式)。

**responseFormat 收口门禁:**
- 新内部模块 `harness/responseFormatGate.ts` + `createAgent` 内部扩展选项(仅子栈装配传入,不暴露公共 createAgent 面或作为内部字段);挂载方式是 D5 的收口门禁注册槽位(第一个注册门禁,不是子栈特判分支):在子 agent final 收口路径执行——normal 最终文本与 `maxToolRounds` 耗尽 wrap-up 最终文本都过门禁;工具调用轮不校验;发生在 verify 链通过之后、最终返回/事件 `done` 之前(与 `maxVerifyAttempts` 独立预算,不依赖其 >0;与 formatCheck/validate_code 独立)。
- 解析与重试:取子最终纯文本 trim;允许裸 JSON 或单个 ```json / ``` fence 包裹(去首尾围栏);`JSON.parse` + `schema.safeParse`;失败生成 Zod issues 摘要,经既有无标记反馈通道(`sdkFeedback` 类,不计入用户消息/门禁误判)回灌续跑,消耗独立 attempts(默认 2);耗尽设 `state.__pgResponseFormatError = { message, issues, lastText(截断摘要) }`,子返回原文本完成收口(不抛未捕获)。
- 结果契约(仅当预声明子 agent 配了 responseFormat):`runSubagent` 在 `await streamP` 后读 `child.getState()`;成功 → `JSON.stringify({ data: parsed, ...(warnings/notes 存在时) })`;耗尽 → `JSON.stringify({ error: { message, issues?, lastText? } })`;由 `use_<id>` 工具返回给父(纯文本 JSON 字符串)。未配置 responseFormat:返回文本/注记/行为与 5.0 **逐字一致**。
- 注记归属:`craftNotes` 的 `[note]` 行提取先于 responseFormat 校验(提取后从待校验文本移除,`notes: string[]` 入成功 JSON 或错误 JSON 附加字段?——定:成功 `notes`,失败 `error.notes` 或顶层 `notes`;统一顶层 `notes` 与 `warnings` 并列,错误时仍可带 `notes`);`decorateSubagentResult` 的 keep_external/superseded 在配置了 responseFormat 时不再尾追加,改为 `warnings: Array<{code:'keep_external'|'superseded', message}>`;未配置保持尾追加原文。
- 非成功路径:超时/abort 保持 `runSubagent` 抛错由工具层转结构化 toolError(不在本 change 承诺 JSON 包装,requirement 明示);`spawn_agent`/`spawn_agents`(动态配置无 responseFormat)行为不变;子组件锁仍随 `streamP` settle 释放(门禁在子 stream 内完成,重试/收口全程持锁;超时/abort 既有释放逻辑不变)。
- 校验:构造期 `responseFormat` 须为 Zod-like(`safeParse` 函数/schema 形状)或 `{schema: Zod-like, maxAttempts: 正整数}`;非法 throw `SdkConfigError`;html/rag 子 agent 工厂不默认加 responseFormat(用户传 SubagentConfig 时可用);`SubagentConfig.middleware` 工厂/实例语义不变。

### D4 · 中间件相对锚点(5.1 第一项)

- 类型:`Middleware.order?: { after: string } | { before: string }`(可选,两种形态互斥)。语义是相对**内置中间件名**定位:`after:'permissions'` 表示紧跟在权限层之后,`before:'approval'` 表示紧挨在人工确认层之前;同一位置的多个用户中间件按声明序。不带 `order` 的用户中间件行为不变(尾随内置层,保持声明序)。
- 为什么不用数字优先级:数字要有意义,就得公开内置优先级表;那等于把内部装配顺序冻结成公共面,以后任何调序都是 breaking。锚点用名字:内置中间件名已经是公共可见面(`inspect().middleware` 按生效顺序列出名字),内部重新编号不影响任何人。
- 实现(`sdk/middlewareStack.ts`,保持纯函数):内置中间件沿用内部优先级表(不导出);带 `order` 的用户中间件按锚点折算排序键(`after` 取锚点键之后的一档,`before` 取锚点键之前的一档),同键按声明序;不带 `order` 的仍是 Infinity 尾随。
- 校验(构造期抛 `SdkConfigError`):锚点名不在内置表;运行时传入的 `order` 两参都没给。提示里列出可用锚点名。
- 守卫:`sdk-events`(最后观察者)不进表,恒为栈尾;用户中间件拿不到排在它之后的键。用单测锁定:任意 `order` 组合下它仍是最后一个。
- 范围:只影响主栈。子 agent 栈由 `childGuards` 加子配置中间件按既有规则组装,本 change 不变。中间件清理钩子(`dispose`)与运行时增删中间件不在本 change(见 `openspec/deferred.md` 2026-12-31 段)。
- 文档:中间件与宿主同权(可读全部消息、可直接调用工具、能绕过外层守卫),只装可信来源;SDK 不提供中间件沙箱。

### D5 · 收口门禁注册槽位(内部)

- 现状:`harness/gateChain.ts` 的 `runFinishGates` 是手写的六层判定(过渡表态、完结、evidence 审计、零工具、状态询问、页面断言,外加耗尽留痕),各层自带预算;新增一种收口校验只能改这个函数,或另起特判分支。
- 做法:给收口链增一个**注册槽位**(内部类型 `FinishGate { name; maxAttempts; run(ctx) }`)。注册门禁在内置六层放行、`beforeReturn`(verify)也放行之后、最终返回之前按注册序执行;每个门禁有独立预算,回灌文本则主循环继续,耗尽由门禁自己留痕并放行。
- 内置六层原样保留,不重写成注册条目:顺序、预算、文案与 5.0 逐字节一致。注册表先提供槽位,不为改写而改写。
- `responseFormat` 门禁是第一个注册门禁:只在配置了 `SubagentConfig.responseFormat` 的子栈注册,主栈不注册;解析与回灌规则见 D3。
- 不在本 change:`beforeReturn` 仍受 `maxVerifyAttempts` 门控、仍与 verify 共用预算(改它是行为变化);注册表不对外导出,等第二个真实门禁出现再定公共形状。

### D6 · 测试与发布

- 5.1 纯加法:5.0 基线的 selftest/e2e/browser 全部原用例零改通过;新增断言独立计数并同步 CLAUDE/README/CHANGELOG;新 capability 场景全测:
  - profile:默认 false 字节与 5.0 一致;自定义顺序/空字段零段/超预算 fatal/PIN/systemSegments/i18n;`excludedTools` 白名单校验、核心工具 throw、MCP/动态名 throw、提示一致、inspect 反射;cacheControl 请求形状不变;`'auto'` 空/有条目行为与 `profile:false` 覆盖。
  - 中间件锚点:不带 `order` 的顺序与 5.0 对拍一致;`after` / `before` 在各锚点的位置;同位置按声明序;未知锚点与两参皆缺报错;`sdk-events` 恒为栈尾;子 agent 栈顺序不变。注册槽位:无注册门禁时收口判定与 `inspect().gates` 与 5.0 一致。
  - permission ask:写显式/整体枚举/overflow/不可枚举;读显式自身/祖先/后代、整体 read/query/search 遮蔽、readPolicy 三态;允许/拒/超时/abort/无 approval 自动装配/callConfig 跳过内层不二次挂起/grants 永不旁路/事件 source/文案中英/并发隔离。
  - subagent v2:继承/覆盖矩阵、baselineGuard 共享、writablePaths 双门、子 grants 独立与撤销、嵌套;responseFormat 成功/重试/耗尽/wrap-up/裸 JSON/fence/非法 schema 构造期/notes/warnings/锁/预算独立/未配置逐字回归/超时保持抛错/spawn 不受影响。
- 文档/类型:`types/index.d.ts`+`headless.d.ts` 同步(`HarnessProfile`、`PermissionRule.mode`、`SubagentConfig` 新字段、`OPTIONAL_TOOL_NAMES` 等导出);`test:types`/`alignment`/`novue`/`exports`/`size`/counts 全绿;`doc/usage-guide` 中英新增章节、`doc/system-prompt.md`(profile 段)、`doc/architecture.md` 相关段、`doc/migration-v5.md` 注记「5.1 新增项」;CHANGELOG `[5.1.0]`;真 LLM 冒烟(无 key skip 注明):permission ask 代表场景、responseFormat 子 agent、若有内置 profile 逐条回归。

## Risks / Trade-offs

- 内置 profile 改变显式开启者提示 → 默认 false + 每条目独立快照/真 LLM 回归 + 初始注册表可为空(按证据增量)。
- permission ask 读遮蔽遗漏 → 三态 readPolicy 单源驱动 dataOps 投影/query/search + 显式读覆盖祖先/后代 + 专项测试。
- 子审批事件/grants/锁/预算复杂 → 独立 guard 工厂 + 继承矩阵 + 独立测试矩阵;缺省路径复用主实例零变化。
- responseFormat 改动子收口 → 仅配置时生效 + 未配置逐字回归锁 + wrap-up/超时边界明确 + 独立 budget。

- 中间件锚点改变用户中间件在洋葱里的位置(能观察到什么、能拦到什么)→ 不带 `order` 零变化 + `sdk-events` 栈尾单测 + 文档写明「中间件与宿主同权」。
- 收口门禁注册槽位多了一个回灌来源 → 内置六层逐字节保留 + 无注册门禁时对拍一致;`beforeReturn` 的门控与共用预算本 change 不动。

## Migration Plan

**5.1.0(minor,纯加法)**;依赖 5.0.0 已发布(或同分支按 5.0 最终名开发);无破坏性迁移;更新 CHANGELOG/文档/类型;旧测试零改通过 + 新增测试;按发布 checklist 由用户确认发布时机。
