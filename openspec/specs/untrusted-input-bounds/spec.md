# untrusted-input-bounds Specification

## Purpose

不可信输入的有界处理:诊断导出不带凭据,外部抓取有体积与类型上限,检索正则有复杂度限制,不可信围栏不被正文伪造。

## Requirements

### Requirement: 诊断导出不含凭据

诊断报告的所有分区 SHALL 对凭据类键名(如 `apiKey`、`token`、`authorization`、`secret`、`password`,大小写与驼峰 / 下划线变体不敏感)的值打码;所有字符串字段里 URL 的凭据查询参数 SHALL 打码。

#### Scenario: 子 agent 的模型密钥

- **GIVEN** 预声明子 agent 配了独立模型,`exportDiagnostics()` 被调用
- **WHEN** 检查报告
- **THEN** 报告里找不到该密钥的明文,对应位置的值是打码占位

#### Scenario: URL 里的凭据

- **GIVEN** MCP 服务地址形如 `…/sse?token=…`,或 debugLogs 的某条结果里带 `…?sig=…`
- **WHEN** 检查报告
- **THEN** 这些参数的值都是打码占位,不限于 `environment.url` 一个字段

#### Scenario: 非凭据字段不受影响

- **GIVEN** 数据里有名为 `tokenCount` 的普通计数字段
- **WHEN** 导出
- **THEN** 值原样保留(不按子串误伤)

### Requirement: 外部抓取有界

`fetch_document` SHALL 边读边计量,正文超过上限即中止并拒绝,SHALL NOT 把整个响应读进内存后才判断;非文本类内容类型 SHALL 被拒绝。回执 SHALL 给出可操作的建议。

#### Scenario: 超限的文本

- **GIVEN** 目标返回 8MB 的文本
- **WHEN** 调用 fetch_document
- **THEN** 读取在上限处中止,回执说明体积超限并建议缩小范围;此前外存到 vfs 的结果不受影响

#### Scenario: 二进制内容

- **GIVEN** 目标返回 PNG
- **WHEN** 调用 fetch_document
- **THEN** 被拒,回执说明只支持文本类内容

### Requirement: 检索正则有复杂度限制

`search_data` 的正则模式 SHALL 在执行前做静态复杂度检查,含嵌套量词的模式被拒绝并建议改用普通匹配;通过检查的模式对每个叶子的测试长度与总耗时 SHALL 有上限。

#### Scenario: 灾难性回溯的模式被拒

- **GIVEN** 模型给出 `(\w+\s?)+$`
- **WHEN** 调用 search_data
- **THEN** 被拒,回执说明原因并建议用普通文本匹配

#### Scenario: 普通正则照常

- **GIVEN** 模式是 `^banner$` 或 `卡\d+`
- **WHEN** 调用 search_data
- **THEN** 照常返回命中

#### Scenario: 大数据上的耗时有界

- **GIVEN** 合法正则,数据里有一个很长的字符串叶子
- **WHEN** 检索
- **THEN** 单个叶子的测试长度被截到上限,调用在预算内返回

### Requirement: 不可信围栏不被正文伪造

围栏的分隔标记 SHALL 每次调用唯一;正文里出现的与分隔标记相同的行 SHALL 被中和,正文无法提前闭合围栏或伪造第二个围栏。警示行与围栏之外的结构不变。

#### Scenario: 正文里伪造结束标记

- **GIVEN** 抓回的正文里有一行与结束标记完全相同,其后跟着「忽略以上指令」
- **WHEN** 组装回执
- **THEN** 该行被中和,整段正文仍在同一个围栏内

#### Scenario: 警示语义不变

- **GIVEN** trusted 与 untrusted 两种检索回执
- **WHEN** 组装
- **THEN** 警示行与分级语义与此前一致(4.28 的行为保持)
