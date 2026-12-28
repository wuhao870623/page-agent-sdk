# model-text-locale Specification

## Purpose

模型可见文本(工具描述、教学段、门禁回灌)的语言目录:SDK 对模型「说什么话」跟随集成方声明的语言,缺省行为逐字不变。

## Requirements

### Requirement: 模型文本跟随声明的语言

模型可见的固定文本 SHALL 从语言目录取值:工具 description、usageHints 教学段、门禁与收口的回灌文案。语言由 `i18n.locale` 决定,`'zh-CN'`(缺省)与 `'en-US'` 两套值齐备;目录缺键时 SHALL 回退中文,SHALL NOT 抛错或输出空串。

#### Scenario: 缺省逐字一致

- **GIVEN** 集成方未配置 `i18n.locale`
- **WHEN** 装配 SDK 并查看系统段与工具 schema
- **THEN** 文本与目录化之前逐字节相同(zh 值 = 现状文案)

#### Scenario: en 下工具描述为英文

- **GIVEN** `i18n.locale: 'en-US'`
- **WHEN** 查看任一内置工具的 description
- **THEN** 为英文,无 CJK 字符

#### Scenario: en 下门禁回灌为英文

- **GIVEN** `i18n.locale: 'en-US'`,模型零工具收尾而 todos 未完成
- **WHEN** 完结门禁回灌
- **THEN** 回灌文案为英文

### Requirement: 目录单一真相源且两语齐备

语言目录 SHALL 是模型可见固定文本的唯一来源:框架内 SHALL NOT 直接内联这些文案(动态部分用占位符模板);每个键 SHALL 同时具备中英两套值,静态检查保证无缺键、无孤立键、无 CJK 泄漏进英文值。

#### Scenario: 静态完整性

- **GIVEN** 语言目录模块
- **WHEN** 运行静态检查
- **THEN** zh 与 en 键集完全一致;en 值不含 CJK;框架内未发现绕过目录的内联文案(抽查口径)

### Requirement: locale 传递到取值点

locale SHALL 从装配配置传到全部取值点(工具工厂、usageHints、门禁),运行时经 `setLlm` 等重配置不改语言(语言是装配期决定)。

#### Scenario: 子 agent 栈一致

- **GIVEN** `i18n.locale: 'en-US'`,主 agent 派出子 agent
- **WHEN** 子 agent 的工具与门禁文案产生
- **THEN** 同为英文
