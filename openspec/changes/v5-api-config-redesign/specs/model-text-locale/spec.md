# Spec Delta

## Purpose

随 5.0 接口简化更新模型文本语言主 spec:运行时重配置入口 `setLlm` 改名 `setModel`,「语言在装配期决定、运行时重配置不改语言」的约束不变。

## MODIFIED Requirements

### Requirement: locale 传递到取值点

locale SHALL 从装配配置传到全部取值点(工具工厂、usageHints、门禁),运行时经 `setModel` 等重配置不改语言(语言是装配期决定)。

#### Scenario: 子 agent 栈一致

- **GIVEN** `i18n.locale: 'en-US'`,主 agent 派出子 agent
- **WHEN** 子 agent 的工具与门禁文案产生
- **THEN** 同为英文
