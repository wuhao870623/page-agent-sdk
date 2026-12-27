# session-restore-safety Specification

## Purpose

会话恢复的失败安全:恢复已有会话时如果读取失败(快照读取抛错、存储尚未就绪、已存记录损坏),绝不能让之后的落盘覆盖原有会话的内容;这时改用新的会话 id 建降级会话并留痕,原会话数据保持不动,存储恢复后可以切回。

## Requirements

### Requirement: 恢复失败不得覆盖已存会话

初始化时恢复会话(显式 `session.id`,或 `autoResume` 命中历史会话)若无法确认已存内容 —— 快照读取抛错、存储就绪状态尚未落定、或已存记录损坏无法解析 —— 系统 SHALL NOT 以该会话 id 继续运行和落盘:SHALL 改用新的会话 id 建立降级会话,并在 `SESSION_RESTORE_FAILED` 事件里携带请求的会话 id(可得时)与实际使用的会话 id。原会话已存内容 SHALL 保持不变。快照读取正常返回「无快照」时,维持现有行为。每次降级 SHALL 在 debugLogs 里留一条可检索的记录。

#### Scenario: 显式 session.id 读失败

- **GIVEN** 存储里会话 S1 已有对话,本次以 `session: { id: 'S1' }` 初始化,快照读取抛错
- **WHEN** 初始化完成,用户再发一条消息
- **THEN** 实际会话 id 不等于 S1;存储里 S1 的对话原样保留;新消息落在新的会话 id 下;发出 `SESSION_RESTORE_FAILED`,context 含 S1 与新 id

#### Scenario: autoResume 读失败

- **GIVEN** 历史会话列表非空,第一条会话的快照读取抛错
- **WHEN** 初始化完成
- **THEN** 不采纳该会话 id,降级到新会话;原会话内容不变

#### Scenario: 存储未就绪时以显式 id 启动

- **GIVEN** 存储里会话 S1 已有对话,本次以 `session: { id: 'S1' }` 初始化;存储在就绪时限内未就绪,初始化按既有约定放行
- **WHEN** 存储随后就绪,用户再发一条消息
- **THEN** 实际会话 id 不等于 S1;存储里 S1 的对话原样保留;新消息落在新的会话 id 下;发出 `SESSION_RESTORE_FAILED`,context 含 S1 与新 id

#### Scenario: 已存记录损坏

- **GIVEN** 存储里会话 S1 的会话 meta 记录无法解析,对话记录完好;本次以 `session: { id: 'S1' }` 初始化
- **WHEN** 初始化完成,用户再发一条消息
- **THEN** 实际会话 id 不等于 S1;S1 的对话记录原样保留

#### Scenario: 读正常但无快照

- **GIVEN** 快照读取返回「无快照」(会话 meta 存在、内容为空)
- **WHEN** 初始化完成
- **THEN** 行为与现状一致,显式 id 沿用该 id

#### Scenario: 故障恢复后可切回

- **GIVEN** 上面的降级会话运行期间存储恢复
- **WHEN** 调 `switchSession('S1')`
- **THEN** 正常加载 S1 的原对话

#### Scenario: 降级留痕

- **GIVEN** 发生上述任一降级
- **WHEN** 初始化完成
- **THEN** debugLogs 里存在一条 `SESSION_RESTORE_FAILED` 记录,含实际使用的会话 id

### Requirement: 切换会话时读失败不得建立空会话

切换到指定会话时,若存储无法确认该会话的已存内容(存储就绪状态尚未落定,或记录损坏无法解析),系统 SHALL 拒绝本次切换并保持当前会话不变,SHALL NOT 以该会话 id 建立空会话继续运行。

#### Scenario: 存储未就绪期间切换

- **GIVEN** 存储就绪状态尚未落定,当前会话为 S0
- **WHEN** 调 `switchSession('S1')`
- **THEN** 调用以失败结束,当前会话仍是 S0;存储就绪后再调一次可正常加载 S1

#### Scenario: 记录损坏时切换

- **GIVEN** 会话 S1 的 meta 记录无法解析
- **WHEN** 调 `switchSession('S1')`
- **THEN** 调用以失败结束,当前会话不变,S1 的对话记录原样保留
