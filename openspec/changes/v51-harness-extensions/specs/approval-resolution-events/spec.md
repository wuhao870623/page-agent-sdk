# Spec Delta

## Purpose

随 5.1 permission ask 更新既有主 spec:收口事件 `approval_resolved` 的载荷增可选 `source`(仅 permission ask 的收口携带);挂起请求事件 `approval_request` 仍不外发。

## MODIFIED Requirements

### Requirement: 裁决收口统一外发只读事件

系统 SHALL 在每次确认收口(approval 工具确认与 `request_human_confirmation` 两个通道)外发 `approval_resolved` 事件,载荷 SHALL 为只读数据:`{ type: 'approval_resolved', toolName, approved, granted?, choice?, via: 'user' | 'timeout' | 'abort', source? }`,且 SHALL NOT 含 `resolve` / `hold` 等任何可变更挂起态的引用。`approved=false` SHALL 覆盖用户拒绝、超时自动拒与 abort 自动拒三种形态并以 `via` 区分;`granted=true` SHALL 仅在用户经「允许并不再询问(本会话)」入口授权时出现;`choice` SHALL 为字符串形裁决截断至 60 字符;`source` SHALL 仅在 permission ask 的收口为 `'permission'`。

#### Scenario: 用户允许并授权(remember)

- **GIVEN** `features.approval: { rules: { write: 'ask' }, remember: true }`,模型调用 `write` 触发确认条
- **WHEN** 用户点「允许并不再询问(本会话)」
- **THEN** onEvent 收到 `{ type: 'approval_resolved', toolName: 'write', approved: true, granted: true, via: 'user' }`,工具继续执行

#### Scenario: 用户拒绝

- **GIVEN** 确认条挂起中
- **WHEN** 用户点「拒绝」
- **THEN** 收到 `{ type: 'approval_resolved', toolName: ..., approved: false, via: 'user' }`,模型收到结构化拒绝回执

#### Scenario: 无响应超时自动拒

- **GIVEN** 无 UI 响应方路径(headless send),确认条挂起进入 30s 计时
- **WHEN** 计时到期自动拒
- **THEN** 收到 `{ type: 'approval_resolved', approved: false, via: 'timeout' }`

#### Scenario: abort 自动拒

- **GIVEN** 确认条挂起中
- **WHEN** 用户点停止生成(signal abort)
- **THEN** 收到 `{ type: 'approval_resolved', approved: false, via: 'abort' }`

#### Scenario: RHC 选项点选

- **GIVEN** 模型调 `request_human_confirmation`(带 options)挂起
- **WHEN** 用户点选方案 B
- **THEN** 收到 `{ type: 'approval_resolved', toolName: 'request_human_confirmation', approved: true, choice: '方案B…(截 60 字符)', via: 'user' }`

#### Scenario: permission ask 的收口带 source

- **GIVEN** `permissions` 含 `mode:'ask'` 规则,写操作命中并挂起
- **WHEN** 用户允许
- **THEN** 收到 `{ type: 'approval_resolved', approved: true, via: 'user', source: 'permission' }`;普通审批与主动征询的收口事件不带 `source`

#### Scenario: approval_request 维持不外发

- **GIVEN** 任一确认条挂起
- **WHEN** 挂起事件产生
- **THEN** onEvent 不收到 `approval_request`(既有过滤不变;仅收口事件外发)
