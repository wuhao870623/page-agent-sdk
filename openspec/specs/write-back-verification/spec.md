# write-back-verification Specification

## Purpose

写后读回验证(`capabilities.verify` 的默认 check):模型声称写入之后,机械核对是否真的生效。它必须对数组元素位移免疫,不能把成功的操作误报成失败并诱导模型重做。

## Requirements

### Requirement: 读回判定对数组位移免疫

写后读回验证 SHALL 对每条写入分别判定:一条写入之后(同轮或更晚)存在成功的、会使数组位移的写入 —— 删除数组元素(del,或 patch / patches 里的 remove)、move —— 时,若该条写入的路径含数组下标,其逐路径判定(删除后读回仍有值、写入后读回为空)SHALL 被跳过;路径不含数组下标的写入 SHALL 照常判定。被拒绝的写入 SHALL NOT 计为位移。整体 schema 校验 SHALL 照常执行。

#### Scenario: 删除非末位元素不误报

- **GIVEN** 组件数组为 `[A, B, C]`,本轮 write 删除 `components.0`,工具回执成功
- **WHEN** verify 执行
- **THEN** 判定通过,不产生「删除后读回仍有值」的回灌;数据为 `[B, C]`

#### Scenario: 先写后删不误报

- **GIVEN** 本轮先写 `components.2.title`、再删除 `components.0`
- **WHEN** verify 执行
- **THEN** 不因原下标读回为空而回灌

#### Scenario: 同一批次里的删除不误报

- **GIVEN** 本轮一次 write 的 patches 为「set `components.1.title` 为 X」「remove `components.0`」,工具回执成功
- **WHEN** verify 执行
- **THEN** 判定通过,不产生关于 `components.0` 的回灌

#### Scenario: 位移之后的写入照常判定

- **GIVEN** 会话早先一轮删除过数组元素;本轮只有一次对 `config.name` 的写入,且读回为空
- **WHEN** verify 执行
- **THEN** 报出 `config.name` 读回与预期不符

#### Scenario: 位移轮里不含下标的路径照常判定

- **GIVEN** 本轮删除了数组元素,并且对根字段 `title` 的写入读回为空
- **WHEN** verify 执行
- **THEN** 回灌里包含 `title` 的读回判定

#### Scenario: 被拒绝的位移不计入

- **GIVEN** 本轮有一次 move 被写工具拒绝(回执为 ERROR),另有一次对 `config.name` 的写入读回为空
- **WHEN** verify 执行
- **THEN** 报出 `config.name` 读回与预期不符

#### Scenario: 对象键的删除不计入位移

- **GIVEN** 本轮删除了对象 `counts` 的键 `0`(对象而非数组),另有一次对 `config.name` 的写入读回为空
- **WHEN** verify 执行
- **THEN** 报出 `config.name` 读回与预期不符

#### Scenario: 无位移时维持原判定

- **GIVEN** 本轮只有对象字段的写入与删除,不涉及数组元素
- **WHEN** verify 执行
- **THEN** 逐路径判定照常:写入后读回为空、删除后读回仍有值都会报出

### Requirement: 读回不符的反馈是中性的

读回判定不通过时,回灌文案 SHALL 陈述「读回与预期不符」并要求模型先 read 核实,SHALL NOT 直接指示模型重做该写入。

#### Scenario: 文案

- **GIVEN** 某条写入读回为空
- **WHEN** 回灌给模型
- **THEN** 文案包含「可能因数组位移或写入被拒」与「请先 read 核实」,不包含「请重新写入」之类的直接指令
