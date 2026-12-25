# Spec Delta

## Purpose

同批 patches(一次 write 调用里的多条 set / merge / remove / move / append)的校验、写回与回显一致性:批内元素发生位移之后,被写的仍然必须是调用方指定的那个元素。

## ADDED Requirements

### Requirement: 位移后的校验与写回针对目标元素

同批 patches 中,set 或 merge 的目标路径被其后的 remove 或 move 位移时,系统 SHALL 按目标元素的最终位置取值来做 schema 校验和写回,SHALL NOT 按原路径从终态上取值。目标元素在批内随后被删除时,该条 set / merge SHALL 被跳过。校验、dryRun 预览、工具回显与实际落盘结果 SHALL 一致。

#### Scenario: 先改后删

- **GIVEN** 组件数组为 `[a, b, c]`,同批 patches 为「set `components.1.title` 为 X」和「remove `components.0`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[{b, title: X}, c]`:a 已删除,b 的 title 为 X,c 的任何字段未被改动

#### Scenario: 先合并后删

- **GIVEN** 组件数组为 `[a, b, c]`,同批 patches 为「merge `components.1.props` 为 `{k: 1}`」和「remove `components.0`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[{b, props: {k: 1}}, c]`;其余元素不变

#### Scenario: 先改后移

- **GIVEN** 组件数组为 `[a, b, c, d, e]`,同批 patches 为「set `components.2.title` 为 X」和「move `components.0` 到 `components.4`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[b, {c, title: X}, d, e, a]`

#### Scenario: 非法值仍然被拒

- **GIVEN** `components.1.title` 的 schema 为字符串,同批 patches 为「set `components.1.title` 为 123」和「remove `components.0`」
- **WHEN** 执行 write
- **THEN** 返回 `SCHEMA_INVALID`,数据不变

#### Scenario: 预览与落盘一致

- **GIVEN** 上述任一批次
- **WHEN** 先以 dryRun 执行,再实际执行
- **THEN** dryRun 返回的终态与实际执行后的数据相等
