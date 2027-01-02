# Spec Delta

## Purpose

5.1 收口门禁注册槽位:为收口链提供一个可注册的扩展位,内置六层逐字节不变;`responseFormat` 作为第一个注册门禁;注册表不导出。

## ADDED Requirements

### Requirement: 收口门禁注册槽位

收口门禁链 SHALL 提供内部注册槽位:注册门禁在内置收口层放行、`beforeReturn` 放行之后,最终返回之前按注册序执行,各有独立预算;未注册任何门禁时行为 SHALL 与 5.0 逐字节一致;注册表 SHALL NOT 对外导出。

#### Scenario: 无注册门禁时零变化

- **GIVEN** 5.0 的全部既有用例
- **WHEN** 升级到 5.1 且不使用任何新配置
- **THEN** 收口判定、预算、文案与 `inspect().gates` 的键集与 5.0 逐项一致

#### Scenario: responseFormat 作为第一个注册门禁

- **GIVEN** 配置了 `responseFormat` 的预声明子 agent,首次返回不合法、第二次合法
- **WHEN** 子 agent 收口
- **THEN** 校验在 verify 放行后执行,回灌一次后放行;debugLogs 有一条 `response_format_retry`(含 attempt);未配置 `responseFormat` 的子 agent 不执行该门禁
