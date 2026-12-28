# subagent-and-focus-guards Specification

## Purpose

子 agent 的写范围与主 agent 的聚焦、代码字段守卫:三类守卫共用同一份工具效果描述,覆盖所有写通道,不再因通道不同而有漏网。

## Requirements

### Requirement: 自授剥离不漏任何写工具

`spawn_agent` 自授的工具清单里,凡能写数据的工具 SHALL 被剥离,除非调用方同时给了写授权范围。判定以工具定义处的写标注为准,vfs 的写工具与数据写工具同等对待。

#### Scenario: 无写授权时自授 vfs 写工具

- **GIVEN** 模型调用 `spawn_agent({ tools: ['vfs_ls', 'vfs_write', 'vfs_edit'] })`,没有 `writablePaths`
- **WHEN** 子 agent 装配
- **THEN** `vfs_write` 与 `vfs_edit` 被剥离,子 agent 只拿到 `vfs_ls`

### Requirement: 写范围校验覆盖 move 的目标与 vfs 工作副本

带 `writablePaths` 的子 agent,其写范围校验 SHALL 同时检查 move 的目标路径;其对 vfs 的写入 SHALL 只落在写授权范围内组件的工作副本上。

#### Scenario: move 到范围之外

- **GIVEN** `writablePaths: ['components']`,子 agent 调用 `write({ patches: [{ op: 'move', jsonPath: 'components.0', value: 'secret.0' }] })`
- **WHEN** 执行
- **THEN** 调用被 `PATH_OUT_OF_SCOPE` 拒绝,数据不变

#### Scenario: 改写范围之外组件的工作副本

- **GIVEN** `writablePaths: ['components']`,但 `components.3` 不在本次委派的组件范围内,子 agent 调用 `vfs_write` 写 `components.3` 对应的工作副本
- **WHEN** 执行
- **THEN** 调用被拒

### Requirement: 聚焦 strict 覆盖所有写通道

任一焦点生效时,所有写通道 SHALL 受焦点范围约束,包括 `write`、`draft_commit`、`restore_data`、`resource_update` 与 `eval_script` 的 transform:触及焦点之外路径的调用 SHALL 以 `PATH_DENIED` 拒绝。

#### Scenario: 整体回退

- **GIVEN** 焦点为 `components.0`,模型调用 `restore_data({})`
- **WHEN** 执行
- **THEN** 调用被 `PATH_DENIED` 拒绝

#### Scenario: 焦点内的带路径回退

- **GIVEN** 焦点为 `components.0`,模型调用 `restore_data({ path: 'components.0' })`
- **WHEN** 执行
- **THEN** 照常通过

#### Scenario: 焦点外的资源更新

- **GIVEN** 焦点为 `components.0`,模型调用 `resource_update` 写另一个路径
- **WHEN** 执行
- **THEN** 调用被 `PATH_DENIED` 拒绝

### Requirement: 代码字段守卫按触及判定

主 agent 的写调用凡触及已存在代码组件的 code 路径 —— 写的就是它、写它的子路径、或写包含它的祖先元素 —— SHALL 以 `CUSTOM_CODE_DELEGATION` 拒绝并引导委派,覆盖整元素 set、del、带路径的 `restore_data`、eval transform。新建元素 SHALL NOT 被拦。

#### Scenario: 整元素覆盖

- **GIVEN** `components.1` 是已存在的代码组件,主 agent 调用 `write({ jsonPath: 'components.1', value: { name: 'y', code: '<p>x</p>' } })`
- **WHEN** 执行
- **THEN** 调用被拒,引导改用委派

#### Scenario: 删除与回退代码组件

- **GIVEN** 同上,主 agent 调用 `write` 的 del 或 `restore_data({ path: 'components.1' })`
- **WHEN** 执行
- **THEN** 调用被拒

#### Scenario: 新建元素不拦

- **GIVEN** `components` 长度为 3,主 agent 调用 `write({ patch: { jsonPath: 'components.3', op: 'set', value: { type: 'card', title: 'n' } } })`
- **WHEN** 执行
- **THEN** 照常通过
