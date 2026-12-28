# path-permission-enforcement Specification

## Purpose

permissions 的路径级规则对任何读写通道都按实际触达的数据路径生效:声明了 deny 的路径,无论模型走哪条通道,写不进去、读不出值。

## Requirements

### Requirement: 写按实际触达面判定

permissions 的写规则 SHALL 按这次调用实际触及的数据路径判定。整体 set 与 merge SHALL 按实际写入的键路径(含其祖先)判定,任一路径命中 deny 规则即拒绝;带路径的 `restore_data` 按该路径判定;整体 `restore_data` 在存在任何写 deny 规则时 SHALL 拒绝;`resource_update` 纳入写规则。

#### Scenario: 整体写覆盖到被 deny 的路径

- **GIVEN** 规则 `deny write secrets.*`,模型调用 `write({ value: { title: 'x', secrets: { apiKey: 'new' } } })`
- **WHEN** 执行
- **THEN** 调用被拒,回执指明命中的路径,数据不变

#### Scenario: 整体写不触及被 deny 的路径

- **GIVEN** 同上规则,模型调用 `write({ value: { title: 'x' } })`
- **WHEN** 执行
- **THEN** 照常通过

#### Scenario: 整体回退

- **GIVEN** 存在任何写 deny 规则,模型调用 `restore_data({})`
- **WHEN** 执行
- **THEN** 调用被拒,回执引导用带路径的回退

#### Scenario: 资源更新

- **GIVEN** 规则 `deny write secrets.*`,模型调用 `resource_update` 更新 `secrets.token`
- **WHEN** 执行
- **THEN** 调用被拒

### Requirement: 读结果不含被 deny 路径的值

存在读 deny 规则时,`read` / `query_data` / `search_data` / `history_data` / `diff_data` 的结果 SHALL NOT 包含 deny 路径下的值:整体读里该路径以明确的占位符出现,检索与差异对比的结果里该路径下的条目被排除;显式读取被 deny 的路径 SHALL 被拒。

#### Scenario: 整体读

- **GIVEN** 规则 `deny read secrets.*`,模型调用 `read()` 读整棵数据
- **WHEN** 回执组装
- **THEN** `secrets` 下的值被占位符替代,其余字段原样;占位符不会与真实值混淆

#### Scenario: 检索

- **GIVEN** 同上规则,模型调用 `search_data({ query: 'SECRET' })`,命中项里有 `secrets.apiKey`
- **WHEN** 回执组装
- **THEN** `secrets.*` 下的命中不出现在结果里

#### Scenario: 历史与差异

- **GIVEN** 同上规则,模型调用 `history_data` 与 `diff_data`
- **WHEN** 回执组装
- **THEN** 两者都不含 `secrets` 路径下的值

#### Scenario: 显式读被 deny 的路径

- **GIVEN** 同上规则,模型调用 `read({ jsonPath: 'secrets.apiKey' })`
- **WHEN** 执行
- **THEN** 调用被拒

### Requirement: 子 agent 栈同样受约束

permissions 规则 SHALL 对子 agent 栈的读写同样生效。

#### Scenario: 子 agent 越权写

- **GIVEN** 规则 `deny write secrets.*`,主 agent 派出的子 agent 尝试写 `secrets.token`
- **WHEN** 执行
- **THEN** 调用被拒
