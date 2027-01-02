# Spec Delta

## Purpose

自建界面协议:通过 `ui.mount` 挂载自定义界面,界面只经 `UiBridge`(只读状态、命令、订阅)驱动 SDK,并可订阅状态变更;内置对话框是它的第一个消费者。

## ADDED Requirements

### Requirement: 自定义界面挂载

`ui` SHALL 接受带 `mount` 函数的对象作为第三形态;`sdk.mount()` SHALL 解析挂载点后以 `UiMountContext { el, bridge, config, i18n?, streaming, debug }` 调用 `mount`,并把 `show / hide / unmount` 委托给返回的控制器;主包与 headless 入口 SHALL 同样支持;`mount` 不是函数 SHALL 在构造期报错。

#### Scenario: 在 headless 入口挂载自定义界面

- **GIVEN** headless 入口,`ui:{ mount: (ctx) => { ctx.el.textContent = 'panel'; return { unmount: () => { ctx.el.textContent = '' } } } }`
- **WHEN** `await sdk.mount('#panel')`,随后 `await sdk.unmount()`,再次 `mount`
- **THEN** `mount` 回调被调用两次,`ctx.el` 是该元素,`ctx.bridge` 可用;第一次 `unmount` 后控制器的 `unmount` 被调用

#### Scenario: 挂载点不存在与非法配置

- **GIVEN** `mount('#missing')`;或 `ui:{ mount: 'x' }`
- **WHEN** 调用 `mount()`;或构造
- **THEN** 前者 reject 并提示挂载点未找到(与内置界面一致);后者抛 `SdkConfigError`

### Requirement: UiBridge 是界面的唯一入口

SDK SHALL 提供 `UiBridge`(只读状态、命令、`on` 与 `subscribe`),SHALL NOT 暴露内部核心对象;内置对话框 SHALL 只经 `UiBridge` 工作;经 `UiBridge` SHALL 能完成内置对话框的全部交互。

#### Scenario: 内置界面行为不变

- **GIVEN** 5.2 的内置对话框
- **WHEN** 运行 5.1 的全部浏览器用例
- **THEN** 逐条通过,行为不变

#### Scenario: 命令与状态可用

- **GIVEN** 一个自定义界面
- **WHEN** 调 `bridge.send('你好')`、读 `bridge.messages.value` 与 `bridge.getSessionId()`、调 `bridge.switchSession()`
- **THEN** 结果与同名 `sdk.*` 一致

#### Scenario: 不暴露内部对象

- **WHEN** 检查 `UiMountContext` 与 `UiBridge` 的全部键
- **THEN** 不含 `core`、`agent`、`store` 等内部对象

### Requirement: 状态变更订阅

`sdk.subscribe(listener)` 与 `bridge.subscribe(listener)` SHALL 在被跟踪状态变化时调用回调(不带载荷),同一动画帧内的多次变化 SHALL 合并为一次通知;SHALL 返回取消函数;`unmount()` 后 SHALL NOT 再通知。

#### Scenario: 流式期间合并通知

- **GIVEN** 订阅后发送一条消息,回复分多个片段到达
- **WHEN** 等待回复结束
- **THEN** 回调至少被调用一次且次数不多于期间的动画帧数;回调里读 `bridge.messages.value` 能看到最新内容

#### Scenario: 取消与卸载

- **WHEN** 调用取消函数,或 `unmount()`,之后状态再变化
- **THEN** 回调不再被调用
