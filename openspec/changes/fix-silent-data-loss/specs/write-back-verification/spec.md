# Spec Delta

## Purpose

写后读回验证(`capabilities.verify` 的默认 check):模型声称写入之后,机械核对是否真的生效。它必须对数组元素位移免疫,不能把成功的操作误报成失败并诱导模型重做。

## ADDED Requirements

### Requirement: 读回判定对数组位移免疫

写后读回验证 SHALL 只在本轮没有任何使数组位移的写入时,才对位于数组下标之下的路径做逐路径判定(删除后读回仍有值、写入后读回为空)。本轮出现过数组元素删除或 move 时,这些路径的逐路径判定 SHALL 被跳过;整体 schema 校验 SHALL 照常执行。

#### Scenario: 删除非末位元素不误报

- **GIVEN** 组件数组为 `[A, B, C]`,本轮 write 删除 `components.0`,工具回执成功
- **WHEN** verify 执行
- **THEN** 判定通过,不产生「删除后读回仍有值」的回灌;数据为 `[B, C]`

#### Scenario: 先写后删不误报

- **GIVEN** 本轮先写 `components.2.title`、再删除 `components.0`
- **WHEN** verify 执行
- **THEN** 不因原下标读回为空而回灌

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
