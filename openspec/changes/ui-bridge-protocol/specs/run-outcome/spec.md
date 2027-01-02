# Spec Delta

## Purpose

`done` 事件带结束原因与轮数,自建界面不必再拼多路信号判断「为什么停了」。

## ADDED Requirements

### Requirement: done 事件带结束原因

`done` 事件 SHALL 增可选 `reason`(`completed` / `max_rounds` / `aborted` / `budget`)与 `rounds`(本轮模型调用次数);`content` 语义不变;模型请求字节不受影响。

#### Scenario: 四种结束原因

- **GIVEN** 正常收口;轮次耗尽(含收尾文案);用户中止;预算闸触发
- **WHEN** 收到 `done` 事件
- **THEN** `reason` 依次为 `completed` / `max_rounds` / `aborted` / `budget`,`rounds` 为非负整数

#### Scenario: 既有消费者不受影响

- **GIVEN** 只读 `done.content` 的既有消费者
- **WHEN** 升级到 5.2
- **THEN** 行为不变
