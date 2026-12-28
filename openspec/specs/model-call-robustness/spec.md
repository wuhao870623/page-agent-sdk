# model-call-robustness Specification

## Purpose

模型调用链路的健壮性:异常的输入(非法 JSON 的工具参数、相对路径的模型地址、图片消息)与异常的时序(轮次中途回退)都按可预期的方式处理,不出现空气泡、不静默失效、不丢回复。

## Requirements

### Requirement: 工具调用参数非法时回灌自纠

模型返回的工具调用参数不是合法 JSON 时,系统 SHALL 把它当作一次可恢复的格式错误回灌给模型(指明是哪个调用、错在哪),SHALL NOT 当成没有工具调用的空回复静默收口。回灌次数 SHALL 有上限,超过后如实报告失败。

#### Scenario: 参数里有未加引号的键

- **GIVEN** 模型走标准工具调用通道,参数是 `{jsonPath: "title", hash: "abc"}`(键没有双引号)
- **WHEN** 聚合模型输出
- **THEN** 模型收到一次格式错误的回灌,工具没有被执行,对话继续;不是空气泡

#### Scenario: 回灌耗尽

- **GIVEN** 模型连续多次给出非法参数
- **WHEN** 回灌次数用尽
- **THEN** 以明确的错误收口并留痕,不无限重试

### Requirement: Anthropic 实例路径的消息整形生效

集成方传入 Anthropic 的模型实例时,消息整形 SHALL 与配置构造路径一样生效:注入在中部的 system 消息会被整形,不直达 provider。

#### Scenario: 实例路径与配置路径同构

- **GIVEN** 分别以实例和配置两种方式接入 Anthropic 模型
- **WHEN** 压缩或收口在中部注入一条 system 消息
- **THEN** 两条路径发送给 provider 的消息角色序列相同

### Requirement: 图片消息按视觉成本估 token

上下文占用估算与裁剪 SHALL 对图片内容按每张图的固定视觉成本计,SHALL NOT 把图片的 base64 数据当作文本计入。

#### Scenario: 带图的历史不再截掉工具结果

- **GIVEN** 视觉模型,窗口约 128K,历史里有一张约 500KB 的图和若干较长的工具结果
- **WHEN** 下一轮拼装上下文
- **THEN** 工具结果不被截成预览;图片消息的估算占用在几千 token 的量级

#### Scenario: 纯文本的估算不变

- **GIVEN** 历史里没有图片
- **WHEN** 估算占用
- **THEN** 与此前一致

### Requirement: 轮次中途回退不丢本轮回复

模型在一轮进行中调用回退检查点时,数据 SHALL 回退到检查点状态,本轮的提问与随后的回复 SHALL 仍留在对话里并照常持久化。

#### Scenario: 流式生成中回退

- **GIVEN** 开启检查点,界面正在流式接收,模型调用了 `restore_last_checkpoint`
- **WHEN** 本轮结束
- **THEN** 对话里本轮有回复,持久化的历史里也有;数据已是回退后的状态
