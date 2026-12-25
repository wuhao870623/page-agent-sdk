# stream-stall-watchdog Specification

## Purpose

模型流(LLM 流式响应迭代)的两道超时防线 —— chunk 间隔看门狗与单次调用总时长上限 —— 以及两种超时的分类契约:保证挂死有界收口,且失败归因稳定、可诊断。

## Requirements

### Requirement: chunk 间隔停滞看门狗

系统 SHALL 在模型流迭代期间监视相邻 chunk 的间隔(含等待首个 chunk):间隔超过 `streamStallMs` 时中断该次模型调用并清理底层流,以「流停滞」超时错误(错误名 `StreamStalledError`)失败;`streamStallMs <= 0` 时关闭该看门狗。该错误 SHALL NOT 触发自动重试(408 语义),SHALL 留痕 debugLogs(`stage: 'stream_stalled'`)。

#### Scenario: 流中途停止吐 chunk

- **GIVEN** 间隔阈值 60ms,模型流吐出一个 chunk 后不再有数据
- **WHEN** 距上一个 chunk 超过 60ms
- **THEN** 该次调用以「流停滞」错误失败,已到达的 chunk 已被正常消费,`waitedMs` 等于间隔阈值

#### Scenario: 等首个 chunk 时挂死

- **GIVEN** 间隔阈值 50ms,模型流启动后首个 chunk 一直不到达
- **WHEN** 等待超过 50ms
- **THEN** 同样以「流停滞」错误失败

#### Scenario: 慢而连续的流不误报

- **GIVEN** 间隔阈值 50ms,模型流每 15ms 吐一个 chunk、共 4 个后正常结束(总时长 60ms 超过阈值)
- **WHEN** 流完整结束
- **THEN** 4 个 chunk 全部正常产出,不报超时

#### Scenario: 关闭看门狗

- **GIVEN** `streamStallMs <= 0` 且未设总时长上限
- **WHEN** 流迭代
- **THEN** 原样透传,不计时

### Requirement: 单次模型调用总时长上限

系统 SHALL 自模型流开始起计绝对时长(**含首个 chunk 之前的启动阶段**):不论 chunk 到得多勤,总时长超过 `streamMaxDurationMs` 时中断该次调用,以「流总时长超限」错误(错误名 `StreamMaxDurationError`,沿用「流停滞」的 408 不重试语义)失败;默认 1800s,`<= 0` 关闭;SHALL 留痕 debugLogs(`stage: 'stream_max_duration'`)。它针对的是间隔看门狗的盲区:空转帧不断重置间隔计时、流永不结束。

#### Scenario: 空转帧流被绝对截止兜底

- **GIVEN** 间隔阈值 5000ms、总时长上限 120ms,模型流每 20ms 吐一个空转 chunk 且永不结束
- **WHEN** 总时长到达 120ms
- **THEN** 以「流总时长超限」错误失败,此前的空转 chunk 均已被消费(间隔看门狗始终未触发),`waitedMs` 等于总时长上限

#### Scenario: 上限内的连续流完整透传

- **GIVEN** 间隔阈值 5000ms、总时长上限 5000ms,模型流每 10ms 吐一个 chunk、共 4 个后正常结束
- **WHEN** 流结束
- **THEN** 4 个 chunk 全部产出,不报超时

#### Scenario: 间隔看门狗关闭时启动阶段的黑洞也被切断

- **GIVEN** `streamStallMs <= 0`、`streamMaxDurationMs` 为 60ms,模型流启动后首个 chunk 一直不到达
- **WHEN** 总时长到达 60ms
- **THEN** 该次调用以「流总时长超限」错误失败,留痕 `stage: 'stream_max_duration'`

#### Scenario: 总时长上限先于间隔阈值到期

- **GIVEN** 间隔阈值 400ms、总时长上限 60ms,首个 chunk 一直不到达
- **WHEN** 启动阶段到达 60ms
- **THEN** 归因为「流总时长超限」,不是「流停滞」

#### Scenario: 两道超时全关

- **GIVEN** `streamStallMs <= 0` 且 `streamMaxDurationMs <= 0`
- **WHEN** 流迭代
- **THEN** 原样透传,不计时

### Requirement: 超时分类由收口约束决定

每次等待下一个 chunk 时,系统 SHALL 按「本次等待受哪个约束收口」确定超时类型:间隔看门狗关闭、或距总时长截止的剩余时间不大于间隔阈值时,等待到点即「流总时长超限」;否则为「流停滞」。分类 SHALL NOT 依赖定时器点火时刻的时钟读数 —— 同样的输入每次运行 MUST 得到同样的超时类型。

#### Scenario: 仅总时长生效

- **GIVEN** 间隔看门狗关闭、总时长上限 60ms,空转帧流(chunk 不断、永不结束)
- **WHEN** 等待到点
- **THEN** 以「流总时长超限」错误失败;重复任意多次结果相同

#### Scenario: 点火时时钟读数尚未到达截止时刻

- **GIVEN** 间隔看门狗关闭、总时长上限 60ms,且等待到点时墙钟读数仍早于截止时刻(时钟粒度舍入或时钟回拨)
- **WHEN** 等待到点
- **THEN** 仍判定为「流总时长超限」,不是「流停滞」

#### Scenario: 间隔阈值远大于剩余时间

- **GIVEN** 间隔阈值 5000ms、总时长上限 60ms,流吐出一个 chunk 后不再有数据,且等待到点时墙钟读数早于截止时刻
- **WHEN** 本次等待(受总时长截止约束)到点
- **THEN** 判定为「流总时长超限」

#### Scenario: 真停滞不被误判为总时长超限

- **GIVEN** 间隔阈值 60ms、总时长上限 5000ms,流吐出一个 chunk 后不再有数据
- **WHEN** 间隔等待到点
- **THEN** 判定为「流停滞」,不是「流总时长超限」
