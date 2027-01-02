# Spec Delta

## Purpose

5.1 `PermissionRule.mode:'ask'`:写与显式带 scope 读可挂起确认;整体读/query/search 对 ask 路径同级遮蔽(绝不静默放行);复用审批事件/超时/abort 通道、无二次挂起、永不 remember 旁路、无 approval 自动装配、readPolicy 三态与事件 source。

## ADDED Requirements

### Requirement: PermissionRule ask 的读写求值边界

`PermissionRule.mode` SHALL 支持 `'allow'|'deny'|'ask'`,求值保持 first-match-wins;写操作 SHALL 按显式 scopes 与整体写候选键路径枚举(与 deny 同上限/越限保守走确认)判定,任一 deny 命中即拒、否则任一 ask 命中挂起;显式带 scope 读 SHALL 在请求路径自身/祖先命中 deny 时拒、自身/祖先/后代命中 ask 时挂起;整体读/query_data/search_data SHALL NOT 静默放行 ask 路径——经三态 `ReadPathPolicy` 与 deny 同级遮蔽并提示需显式 jsonPath 读取确认;无 deny/ask 规则时行为零变化。

#### Scenario: 写与显式读

- **GIVEN** `permissions:[{operations:['write'],scopes:['secrets.*'],mode:'ask'},{operations:['read'],scopes:['secrets.*'],mode:'ask'}]`
- **WHEN** 写 `secrets.token`、整体 `write({value:{secrets:{token}}})`、显式 `read({jsonPath:'secrets.token'})`、显式 `read({jsonPath:'secrets'})`、整体 `read()`、`query_data`、`search_data`
- **THEN** 写与显式读自身/祖先/后代均挂起;整体写枚举命中 `secrets.token` 候选挂起,越限保守挂起;整体 read/query/search 不挂起但 `secrets` 内容被遮蔽为 ask 占位并提示显式读取确认(不得原样返回模型);无 deny/ask 配置时输出与 5.0 逐字节一致

#### Scenario: deny 优先

- **GIVEN** 规则先 allow/ask 后出现 deny 命中(同路径)或显式 deny 与 ask 并存,及任意违规配置
- **WHEN** 写/显式读该路径
- **THEN** deny 命中始终拒绝(不被 ask 审批放行);非法 mode 构造期抛 `SdkConfigError`

### Requirement: 审批链复用、无二次挂起与 grants

命中 ask SHALL 复用 `approval_request/approval_resolved` 事件、hold/timeout(无响应 30s 自动拒,`approval.timeoutMs` 可覆盖)/abort/choice 通道,payload 带 `source:'permission'`;允许后 SHALL 执行并在当前调用 `callConfig` 打标使内层 approval 跳过(同一工具命中 `approval.rules` 时不二次挂起);拒绝/超时/abort SHALL NOT 执行且留痕;未配置 `approval` 但含 ask 规则 SHALL 自动装配审批中间件;`approval.remember` grants SHALL NOT 豁免 permission ask(始终按规则确认)。

#### Scenario: 允许、拒绝与并发

- **GIVEN** `permissions` 含 ask 且 `approval:{rules:{write:'ask'},remember:true}`,`maxParallelTools>1` 并发两写;或 headless 无响应方
- **WHEN** 两写同时命中 ask;用户允许/拒绝/超时/abort
- **THEN** 仅挂起一次(内层 approval 凭 callConfig 跳过);允许的执行、拒绝/超时/abort 不执行且留痕;即使曾允许且 remember 开启,permission ask 下次仍确认;headless 30s 自动拒并留 observable;并发调用标记互不串扰;`approval_resolved` 载荷保留 `{toolName,approved,granted?,choice?,via}` 并带可选 `source`
