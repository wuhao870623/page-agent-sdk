# Proposal

## Why

2026-12-28 二次三路评审后,用户拍板**拆版本**:5.0.0(`v5-api-config-redesign`)只做破坏性配置/接口简化与去包袱;借鉴 Deep Agents 的三项**纯新增能力**移出 major,作为加法型 **5.1.0(minor)** 独立立项与验证,避免破坏面、迁移面与新功能回归面互相放大。本 change 以 5.0 最终公共面(`model`/`prompt`/`data`/`context`/`features`/`advanced`/`features.approval.rules`/`SdkConfigError`/`flush`;5.0 不做命名空间重排)为前提,只做加法:无新配置时现有行为/字节/类型完全不变。

2026-12-31 可拓展性评估(`doc/前景规划.md` §6)后并入两项。它们都是「让第三方能力包能插进内置层之间」的最小扩展点,同为加法:**中间件相对锚点**(5.1 第一项)与**收口门禁注册槽位**(`responseFormat` 作为第一个注册门禁)。审批事件外发与 `sdk.resolveApproval` 归属后续 change `ui-bridge-protocol`,不在本 change。

## What Changes

1. **中间件相对锚点(`Middleware.order`)**(5.1 第一项)
   - `Middleware` 增可选 `order?: { after: string } | { before: string }`:相对**内置中间件名**声明位置(紧跟某内置层之后,或紧挨某内置层之前)。例如 `order:{ after:'permissions' }` 的审计中间件,能看到通过了权限检查、还没走到人工确认的调用。不带 `order` 的用户中间件行为不变(尾随内置层,保持声明序)。
   - 可用锚点就是内置中间件名(`inspect().middleware` 已按生效顺序列出);**内置优先级数字不公开**(`MIDDLEWARE_PRIORITY` 保持内部,以后内部调序不构成 breaking)。未知锚点名、或两参都没给 → 构造期抛 `SdkConfigError`,提示可用锚点。
   - 守卫与范围:SDK 自带的最后观察者(`sdk-events`)恒为栈尾,用户中间件排不到它后面;锚点只作用于主栈,子 agent 栈的顺序规则不变。
   - 文档写明:**中间件与宿主同权**(能读全部消息、能直接调用工具、能绕过外层守卫),只装可信来源;SDK 不提供中间件沙箱。
2. **HarnessProfile(显式 opt-in,收敛为最小有用面)**
   - `profile?: false | 'auto' | HarnessProfile`,**默认 `false`(空 profile)**;`'auto'` 为显式 opt-in,按 provider/model 查内置注册表(注册表条目必须逐条有真 LLM 证据与独立快照;无条目时 `'auto'` 等于空;默认路径永不改变 5.0 字节)。
   - `HarnessProfile = { id?: string; baseSystemPrompt?: string; systemPromptSuffix?: string; excludedTools?: string[] }`。**不提供** `excludedMiddleware`/`extraMiddleware`(与 `features`/`advanced.middleware` 形成第二套控制面,违背简化;禁用能力用 `features`,追加中间件用 `advanced.middleware`)。
   - Prompt 顺序定稿:`USER(prompt.system/默认身份+写规则) → BASE → SDK 现有顺序段 → SUFFIX → replaceSystem 轮次 extras`;空字段零字节、零 `systemSegments` 新段;非空 BASE/SUFFIX 纳入 base 预算 fatal、`systemSegments`(pin、dropped=false)、`MODEL_TEXT` 中英目录;`prompt.augment` 幂等契约不变;不新增 `prompt.cache`(仍用 `ModelConfig.cacheControl`),不重排现有段。
   - `excludedTools` 只接受静态可选工具白名单 `OPTIONAL_TOOL_NAMES`(如 `take_screenshot/view_image/dom_search/dom_info/fetch_document/inspect_env/load_skill` 等独立可选工具);核心 dataOps 工具、框架工具(RHC/todos/checkpoint/query/search 等)或其他名字(含 MCP/action/动态名)一律构造期 **throw `SdkConfigError`**(提示用 `features` 关闭整族或不要传该工具;不做半运行期语义)。排除后 usageHints 不再教被排除工具,默认身份不提及;`inspect().tools` 反映过滤结果。
3. **Permission `ask`(原 interrupt 改名,与 `features.approval.rules` 的 `'ask'` 同词)**
   - `PermissionRule.mode?: 'allow'|'deny'|'ask'`(first-match-wins 不变)。
   - 写:显式 scopes + 整体写候选键路径枚举(沿 deny 同套枚举/上限 8 层 4000 条;overflow 且存在写 ask 规则 → 保守挂起确认);任一命中 deny → 拒(优先),否则任一命中 ask → 挂起审批。
   - 读:显式带 scope 读:请求路径与任一读 deny 命中(自身/祖先) → 拒;与任一读 ask 命中(自身/祖先/**后代**——读父容器包含受保护子项也需确认) → 挂起;整体读 / `query_data` / `search_data` **不再静默放行**:命中读 ask 的路径按 deny 同级遮蔽(独立占位/提示「需显式 jsonPath 读取并确认」),`readPolicy` 同步支持 allow/deny/ask 三态分类;无 deny/ask 时零变化。
   - 挂起复用 `approval_request/approval_resolved` 事件与 hold/timeout/abort 通道,`source` 并集增 `'permission'`;无 `approval` 配置时含 ask 规则自动安装审批中间件;允许后在当前调用 `callConfig` 打标让内层 `approval` 跳过(不二次挂起);拒绝/超时/abort 不执行;`approval.remember` grants **永不旁路** permission ask。
4. **子 agent v2(独立 guard 覆盖 + `responseFormat`)**
   - `SubagentConfig` 增 `permissions?`/`approval?`:缺省继承主(共享 guard/通道/主 grants);显式提供 → 按该子配置实例化独立 permissions/approval 中间件**整体替换**(不合并);`baselineGuard` 保留共享;`writablePaths`/`allowedTools` 双门不变(无 `writablePaths` 无写工具;permissions 只拦不授);子 approval grants 独立(按子配置维度,跨委派保留至会话 switch/reset 或 `revokeApprovalGrants()` 撤销,不串主);嵌套子 agent 继承最近祖先有效 guard;继承矩阵写入文档。
   - `SubagentConfig.responseFormat?: ZodType | { schema: ZodType; maxAttempts?: number }`(单一写法,删 `responseFormatMaxAttempts`;默认 attempts 2)。
   - 校验挂在**收口门禁注册槽位**上(第一个注册门禁,不是子栈特判分支):内置收口层与 verify 通过之后、final 返回之前;normal 最终回复与 maxToolRounds 耗尽的 wrap-up 最终回复均校验;工具调用轮不校验;与 `maxVerifyAttempts`/formatCheck 预算独立互不抢占;解析 trim 后裸 JSON 或单个 ```json fence;失败回灌 Zod issues 重试,耗尽置结构化错误标记。
   - 结果契约:**仅配置了 `responseFormat` 的预声明子 agent**(`use_<id>`)父收到的工具结果为 JSON 文本:成功 `{"data":..., "warnings"?:[{code,message}], "notes"?:string[]}`;耗尽 `{"error":{message, issues?, lastText?}}`;`craftNotes` `[note]` 先提取并移出解析面、入 `notes`;`keep_external`/`superseded` 注记入 `warnings`;超时/abort 保持既有抛错/工具层 toolError 语义(不承诺 JSON);`spawn_agent`/`spawn_agents` 动态委派无此字段不受影响;未配置 responseFormat 的子 agent 行为/文本与 5.0 逐字一致。组件锁持有至重试/收口完成(`streamP` settle 后释放,既有机制自然覆盖)。
5. **收口门禁注册槽位(内部)**:收口门禁链增一个注册槽位,注册门禁在内置收口层与 verify 放行之后、最终返回之前执行,各有独立预算;内置六层原样保留(顺序、预算、文案与 5.0 逐字节一致);注册表 5.1 不对外导出。
6. **迁移与测试**:5.1 纯加法,现有 5.0 测试全部保持通过零改(除新增断言);新增测试覆盖五项特性全部场景;文档/类型/d.ts(主+headless)/示例同步;`doc/usage-guide` 中英新增章节;release note 明示 5.1 新增面。

## Capabilities

### New Capabilities

- `middleware-ordering`:中间件相对锚点 `Middleware.order`(按内置中间件名定位;内置优先级数字不公开;`sdk-events` 恒为栈尾;只影响主栈)。
- `finish-gate-registry`:收口门禁注册槽位(内置六层逐字节不变;`responseFormat` 作为第一个注册门禁;注册表不导出)。
- `harness-profile`:显式 profile 选择(默认 false、auto opt-in 注册表)、BASE/SUFFIX 组装顺序/预算/PIN/i18n、`excludedTools` 白名单校验与提示一致、复用 cacheControl。
- `permission-ask`:`PermissionRule.mode:'ask'` 读写边界/整体读遮蔽/三态 readPolicy、审批链复用/无二次挂起/永不 remember 旁路/自动装配、事件 source。
- `subagent-v2`:子 agent permissions/approval 独立 guard 工厂与继承矩阵/grants 生命周期、`responseFormat` 收口门禁/四路径结果契约/结构化注记/锁与预算。

### Modified Capabilities

(无;5.0 主 spec 尚未归档,本 change 为独立新增能力。)

## Impact

- **公共面(加法/minor)**:`ChatSdkOptions.profile`(opt-in)、`HarnessProfile`/`'auto'` 内置注册表、`PermissionRule.mode` 增 `'ask'`、事件 `source` 增 `'permission'`、`SubagentConfig.permissions/approval/responseFormat`、`Middleware.order`(相对锚点);无破坏性变化(默认行为/字节/类型不收紧;`OPTIONAL_TOOL_NAMES` 等常量导出按公共面纪律入 d.ts/exports)。
- **代码**:`promptBuilder.ts`/`createAgent.ts`/`capabilities.ts`/`createChatSdk.ts`/`permissions.ts`/`dataOps.ts`(readPolicy 三态)/`approval.ts`/`subagent.ts`/`htmlSubagent.ts`/`gateChain.ts`/`componentLock.ts`/`types/*.d.ts`/`index*.ts`;新增 `harness/profile.ts`、`harness/responseFormatGate.ts`;`sdk/middlewareStack.ts`(锚点排序)与 `harness/gateChain.ts`(注册槽位)。
- **与 5.0/4.34**:依赖 5.0 的最终名称(`model/approval.rules/host 等`);4.34 storage 无交互;实施顺序在 5.0.0 发布之后(或同分支开发按 5.0 名称写)。
- **风险**:内置 profile 改变显式 opt-in 用户提示 → 每条内置 profile 需快照+真 LLM 回归;permission ask 读遮蔽不完整 → 三态 readPolicy 单源+整体读/query/search 测试;responseFormat 改动子收口链路 → 仅配置时生效+未配置回归锁;子 approval 事件路由/锁/预算 → 独立测试矩阵;中间件锚点改变用户中间件在洋葱里的位置 → 不带 `order` 零变化 + 单测锁定 `sdk-events` 栈尾;收口门禁注册槽位多了一个回灌来源 → 无注册门禁时逐字节一致。
