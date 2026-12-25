# Spec Delta

## Purpose

会话恢复的失败安全:恢复已有会话时如果读取失败,绝不能让之后的落盘覆盖原有会话的内容。

## ADDED Requirements

### Requirement: 恢复失败不得覆盖已存会话

初始化时恢复会话(显式 `session.id`,或 `autoResume` 命中历史会话)若快照读取抛错,系统 SHALL NOT 以该会话 id 继续运行和落盘:SHALL 改用新的会话 id 建立降级会话,并在 `SESSION_RESTORE_FAILED` 事件里携带请求的会话 id 与实际使用的会话 id。原会话已存内容 SHALL 保持不变。快照读取正常返回「无快照」时,维持现有行为。

#### Scenario: 显式 session.id 读失败

- **GIVEN** 存储里会话 S1 已有对话,本次以 `session: { id: 'S1' }` 初始化,快照读取抛错
- **WHEN** 初始化完成,用户再发一条消息
- **THEN** 实际会话 id 不等于 S1;存储里 S1 的对话原样保留;新消息落在新的会话 id 下;发出 `SESSION_RESTORE_FAILED`,context 含 S1 与新 id

#### Scenario: autoResume 读失败

- **GIVEN** 历史会话列表非空,第一条会话的快照读取抛错
- **WHEN** 初始化完成
- **THEN** 不采纳该会话 id,降级到新会话;原会话内容不变

#### Scenario: 读正常但无快照

- **GIVEN** 快照读取返回「无快照」(会话 meta 存在、内容为空)
- **WHEN** 初始化完成
- **THEN** 行为与现状一致,显式 id 沿用该 id

#### Scenario: 故障恢复后可切回

- **GIVEN** 上面的降级会话运行期间存储恢复
- **WHEN** 调 `switchSession('S1')`
- **THEN** 正常加载 S1 的原对话
