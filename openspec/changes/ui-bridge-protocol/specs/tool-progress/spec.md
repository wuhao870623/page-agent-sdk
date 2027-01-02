# Spec Delta

## Purpose

集成方工具可以把执行进度送给界面显示,进度不进入对话历史、不发给模型。

## ADDED Requirements

### Requirement: 集成方工具进度通道

`defineTool` 的 handler SHALL 可接收第二参 `{ signal, onProgress }`;`onProgress(delta)` SHALL 外发 `tool_progress { id, name, delta }` 事件到流式回调与 `sdk.on`,SHALL NOT 写入对话历史或发给模型;不调用 `onProgress` 的工具 SHALL 零变化。

#### Scenario: 进度只到界面

- **GIVEN** 一个分三步调用 `onProgress` 的自定义工具
- **WHEN** 模型调用它
- **THEN** 界面收到三条 `tool_progress`;模型下一轮请求的消息里没有这些进度文本

#### Scenario: 中止

- **WHEN** 工具执行中调用停止
- **THEN** 第二参的 `signal.aborted` 为 true,其后的 `onProgress` 不再外发
