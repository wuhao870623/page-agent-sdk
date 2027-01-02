# Spec Delta

## Purpose

简化 5.0 审批配置:单枚举 `rules`、存在即安装、唯一判定序列、`humanConfirmation` 独立、配置与中间件类型分离;保留 `remember/timeoutMs/preview/previewWrite` 与全部审批、主动征询能力。

## ADDED Requirements

### Requirement: 简化 ApprovalConfig 与唯一判定序列

`features.approval` SHALL 使用 `ApprovalConfig`:`rules` 值仅 `'ask'|'allow'|'deny'`;存在即安装,没有 `rules` 也没有 `confirm` 时全放行;每次工具调用 SHALL 按唯一判定序列处理;`remember` 只对走到 ask 的调用生效,拒绝/超时/abort 永不授权。

#### Scenario: rules 真值表

- **GIVEN** `rules:{write:'ask', delete_component:'deny', '*':'allow'}`
- **WHEN** 各工具被调用
- **THEN** `write` 挂起;`delete_component` 不挂起,直接返回结构化拒绝,文案说明是被策略拒绝,debugLogs 有 `approval_denied`;其他工具放行

#### Scenario: confirm 与空配置

- **GIVEN** `approval:{}`;`approval:{confirm:n=>n==='write'}`;`approval:{rules:{},confirm:n=>n==='write'}`
- **WHEN** `write` 与其他工具被调用
- **THEN** 第一种全放行;后两种只有 `write` 挂起

#### Scenario: 唯一判定序列

- **GIVEN** `approval:{rules:{write:'ask'},remember:true,confirm:()=>false}`
- **WHEN** 授权集已有 `write` 时调用 `write`,然后清空授权集再调用
- **THEN** 第一次直接放行,`confirm` 不被调用,有 `approval_auto_allowed` 留痕;第二次 `confirm` 返回 false 后放行,不发 `approval_request`

#### Scenario: remember、timeout 与 preview 保留

- **GIVEN** `approval:{rules:{write:'ask'},remember:true,timeoutMs:100,preview:true}`
- **WHEN** 分别经历批准并记住、拒绝、超时、abort
- **THEN** 记住后授权集含 `write`,再次调用直通;拒绝、超时、abort 后授权集不变;超时自动拒并外发 `via:'timeout'`;预览只在挂起路径计算

#### Scenario: timeoutMs 为零

- **GIVEN** `features.approval.timeoutMs:0`
- **WHEN** 挂起的调用一直无人响应
- **THEN** 不自动拒绝(SDK 层与中间件层一致)

#### Scenario: 非法规则值

- **GIVEN** `rules` 是数组,或值为 `'ASK'`、`true`,或键为空串
- **WHEN** 构造
- **THEN** 抛 `SdkConfigError`,`path` 指向该键

### Requirement: humanConfirmation 独立与中间件类型分离

`humanConfirmation` SHALL 独立为 `features.humanConfirmation?: boolean`(默认 true),由 4.x `humanConfirm` 与 `approval.humanConfirmTool` 取 AND 合成;`createApprovalMiddleware` SHALL 使用独立的中间件类型,其缺省行为(没有 `rules` 与 `confirm` 时全部确认)SHALL 不变;主动征询的超时 SHALL 复用 `approval.timeoutMs`。

#### Scenario: 关闭与迁移

- **GIVEN** `features:{ humanConfirmation:false }`
- **WHEN** 构造
- **THEN** 没有 `request_human_confirmation` 工具,提示段关闭,被动审批不受影响;缺省或 `true` 时行为同 4.35

#### Scenario: 中间件缺省不变

- **GIVEN** 直接调用 `createApprovalMiddleware()`,以及 `createChatSdk({ features:{ approval:{} } })`
- **WHEN** 任意工具被调用
- **THEN** 前者全部需要确认(与 4.x 相同);后者全放行,并有一条「不会拦任何工具」的警告

#### Scenario: 主动征询的超时与子 agent 继承

- **GIVEN** `features:{ humanConfirmation:true, approval:{ rules:{'*':'ask'}, timeoutMs:100 } }`
- **WHEN** 子 agent 里调用写工具与主动征询,100ms 内无人响应
- **THEN** 两者都自动拒,`approval_resolved.via` 为 `timeout`

#### Scenario: 授权集类型

- **GIVEN** `createApprovalMiddleware({ grants:new Set(['write']), remember:true })`
- **WHEN** `write` 被调用
- **THEN** 直接放行;`grants` 传数组时类型检查不通过

#### Scenario: 方案点选留痕

- **GIVEN** 主动征询返回带选项的方案且用户点选其一
- **WHEN** 本轮结束并刷新页面
- **THEN** `inspect().planConfirmation` 反映该记录
