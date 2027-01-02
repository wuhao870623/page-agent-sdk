# Spec Delta

## Purpose

审批通道对自建界面开放:审批请求可经 `sdk.on('approval_request', handler)` 显式订阅(只读载荷),由 `sdk.resolveApproval` 收口;待确认请求可读取。

## ADDED Requirements

### Requirement: 审批请求显式订阅

`approval_request` SHALL 投递给显式按该类型注册的监听器,载荷 SHALL 为 `{ requestId, toolName, args, preview?, remember?, source?, hold? }` 且 SHALL NOT 含 `resolve`;流式与 `send()` 两条路径 SHALL 一致;`hold` SHALL 只取消无响应自动拒计时;无应答时既有的超时自动拒行为不变。

#### Scenario: send 路径由宿主应答

- **GIVEN** `features.approval.rules` 要求 `write` 确认;`sdk.on('approval_request', (e) => { e.hold?.(); setTimeout(() => sdk.resolveApproval(e.requestId, true), 10) })`
- **WHEN** `await sdk.send('把标题改成你好')`
- **THEN** 工具执行、回复正常;收到 `approval_resolved` 且 `approved` 为 true

#### Scenario: 无应答

- **GIVEN** 未注册该类型的监听,`features.approval.timeoutMs:100`
- **WHEN** `send()` 触发确认
- **THEN** 约 100ms 后自动拒并外发 `approval_resolved`,`via` 为 `timeout`

#### Scenario: 既有监听集合不变

- **GIVEN** 不带类型的 `sdk.on(handler)` 与构造期 `onEvent`
- **WHEN** 审批请求产生
- **THEN** 两者都收不到 `approval_request`,其余事件与 5.1 一致

### Requirement: resolveApproval 与待确认列表

`ChatSdk` SHALL 提供 `resolveApproval(requestId, approved)`:生效返回 true,未知或已收口的请求返回 false 且不抛;并 SHALL 提供只读 `pendingApprovals`(全部待确认请求);请求收口或被中止后 SHALL 从列表移除。

#### Scenario: 幂等与并存

- **GIVEN** 一个待确认请求,内置对话框与外部监听同时存在
- **WHEN** 外部调 `resolveApproval` 两次;另一场景由对话框先裁决、外部后调
- **THEN** 第一种第一次 true、第二次 false;第二种外部返回 false;两种情况下工具都只执行一次

#### Scenario: 列表随生命周期变化

- **WHEN** 请求挂起、收口,或切换会话、`unmount()`
- **THEN** `pendingApprovals.value` 相应地出现、移除该请求;切换与卸载后在途请求被中止并清空
