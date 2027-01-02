# Spec Delta

## Purpose

5.1 子 agent v2:`permissions`/`approval` 按子配置独立 guard 工厂整体覆盖(缺省继承、baselineGuard 共享、双门保留、子 grants 独立);`responseFormat` 在子 createAgent 收口门禁校验并在配置时返回结构化 JSON(未配置逐字不变);`craftNotes`/`keep_external`/`superseded` 注记入结构字段、组件锁与预算边界明确。

## ADDED Requirements

### Requirement: 子 agent permissions/approval 覆盖与继承矩阵

`SubagentConfig` SHALL 支持 `permissions?`/`approval?`:未提供 SHALL 继承主配置共享实例(同通道/同主 grants);显式提供 SHALL 为该子配置实例化独立 permissions/approval 中间件并**整体替换**(不合并),`baselineGuard` SHALL 保留共享主实例;`writablePaths`/`allowedTools` SHALL 仍是工具授予/白名单双门(无 `writablePaths` 子无写工具;permissions 只拦不授);子 approval grants SHALL 独立(按子配置维度跨委派保留、switch/reset 清空、`revokeApprovalGrants()` 一并撤销,不串主);嵌套子 agent SHALL 继承最近祖先生效 guard(或自身覆盖);继承矩阵 SHALL 写入文档。

#### Scenario: 子权限替换与双门

- **GIVEN** 主 `permissions` deny `a.*`;子 `writablePaths:['a','b']` + `permissions:[{operations:['write'],scopes:['a.*'],mode:'allow'},{operations:['write'],scopes:['b.*'],mode:'ask'}]`;另一个子不提供 permissions;另一个子无 writablePaths
- **WHEN** 子写 `a.1`/`b.1`,主写 `a.1`,检查无 writablePaths 子的工具池
- **THEN** 子写 a.1 放行、b.1 挂起走审批;主写 a.1 仍被主规则拒;子未提供 permissions 时沿用主规则;子无 writablePaths 时没有写工具可调

#### Scenario: 子审批覆盖、独立 grants 与继承

- **GIVEN** 子提供 `approval:{rules:{write:'ask'},remember:true}`、主 approval 配置 remember;或子/嵌套子均不提供 approval
- **WHEN** 子多次委派并选择「不再询问」、主调 write、session.switch/reset、`revokeApprovalGrants()`
- **THEN** 子按自身规则/独立 grants(不串主)运行,同会话内跨委派保留、switch/reset/revoke 后清空;未提供时继承主通道与主 grants;嵌套子继承最近祖先 guard;事件转发与主审批通道一致

### Requirement: 子 agent responseFormat 收口门禁与结果契约

`SubagentConfig.responseFormat?: ZodType | { schema: ZodType; maxAttempts?: number }`(单一写法,默认 attempts 2)SHALL 作为收口门禁注册槽位的第一个注册门禁,在 verify 通过后、最终返回前执行(预算独立,不依赖 `maxVerifyAttempts`);仅配置它的预声明子代理结果为 JSON 文本 `{"data":...}` 或 `{"error":{message,issues?,lastText?}}`;解析/Zod 失败回灌重试,耗尽返回结构化错误不抛;未配置时行为/文本与 5.0 逐字一致;超时/abort 保持抛错,`spawn_agent`/`spawn_agents` 不受影响。

#### Scenario: 成功、重试与耗尽

- **GIVEN** 子配置 `responseFormat: z.object({verdict: z.enum(['pass','fail']), reasons: z.array(z.string()) })`;首次返回非法 JSON 第二次合法;或持续非法;或 maxToolRounds 耗尽后 wrap-up 文本待校验;门禁覆盖 normal 与 wrap-up 最终回复(工具调用轮不校验),解析 trim 后裸 JSON 或单个 ```json/``` fence,与 `maxVerifyAttempts`/formatCheck 预算互不抢占
- **WHEN** 委派收口
- **THEN** 父收 `{"data":{"verdict":...}}`(重试成功亦然);工具调用轮不校验;verify/formatCheck 与 responseFormat 预算互不抢占;耗尽收 `{"error":{message,issues,lastText?}}` 含最后原文摘要;wrap-up 最终回复同受校验;非法 schema/maxAttempts 构造期抛 `SdkConfigError`

#### Scenario: 注记结构化、锁与默认回归

- **GIVEN** 配置 responseFormat 且发生 keep_external/superseded、html craftNotes `[note]` 行;或配 responseFormat 但子超时/abort;或未配置 responseFormat 的普通子代理
- **WHEN** 委派收口/释放锁
- **THEN** `[note]` 先提取并移出解析面,`notes` 进 JSON 顶层字段;keep_external/superseded 进 `warnings:[{code,message}]` 不破坏 JSON;组件锁在重试/收口完成后才释放;超时/abort 沿用抛错与工具层 toolError;未配置 responseFormat 的文本/注记/锁/预算与 5.0 逐字一致
