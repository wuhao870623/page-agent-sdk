# Spec Delta

## Purpose

5.1 中间件相对锚点:用户中间件可按内置中间件名声明「紧跟其后」或「紧挨其前」,从而排进内置层之间;不带声明的行为不变;内置优先级数字不公开;`sdk-events` 恒为栈尾。

## ADDED Requirements

### Requirement: 中间件相对锚点

`Middleware` SHALL 增可选 `order?: { after: string } | { before: string }`,相对内置中间件名定位,同位置按声明序;不带 `order` 的用户中间件 SHALL 保持 5.0 行为;内置优先级数字 SHALL NOT 成为公共面;SHALL 只影响主栈,子 agent 栈顺序不变。

#### Scenario: 排进内置层之间

- **GIVEN** `advanced.middleware` 里一个带 `order:{ after:'permissions' }` 的中间件和一个不带 `order` 的中间件,permissions 已装配
- **WHEN** 构造并读取 `inspect().middleware`
- **THEN** 第一个紧跟在 `permissions` 之后,第二个仍在全部内置层之后;去掉两个中间件后顺序与 5.0 对拍一致

#### Scenario: 非法锚点

- **GIVEN** `order:{ after:'permisions' }`(拼错),或运行时传入 `order:{}`
- **WHEN** 构造
- **THEN** 抛 `SdkConfigError`,`path` 指向该中间件的 `order`,`hint` 列出可用锚点名

#### Scenario: sdk-events 恒为栈尾

- **GIVEN** 多个用户中间件用 `before` / `after` 指向最靠后的内置锚点
- **WHEN** 组装主栈
- **THEN** 名为 `sdk-events` 的内部中间件仍是最后一个
