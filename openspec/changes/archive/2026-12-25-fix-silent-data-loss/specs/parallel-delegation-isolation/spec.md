# Spec Delta

## Purpose

并行委派多个子 agent 时各委派互不干扰:每个委派只检查和提交自己触达的文件,新建互不替换,被跳过的提交对主 agent 可见。

## ADDED Requirements

### Requirement: 结构校验只覆盖本委派触达的文件

html 子 agent 收口前的 HTML 结构校验 SHALL 只检查本次委派触达的工作副本文件,SHALL NOT 检查共享 vfs 里其他委派的文件。

#### Scenario: 并行修改互不误报

- **GIVEN** 委派 A、B 并行修改不同组件,B 的工作副本在 A 收口时尚未闭合
- **WHEN** A 做结构校验
- **THEN** A 的校验通过,反馈里不出现 B 的文件;B 的最终稿随后正常提交

### Requirement: 新建组件追加互不替换

子 agent 新建组件 SHALL 用数组追加语义写入,不依赖读到的数组长度;同批并行新建的组件 SHALL 全部保留。追加对象到数组时,write 的回执 SHALL 给出新元素的实际索引。

#### Scenario: 并行新建两个组件

- **GIVEN** 组件数组长度为 N,委派 A、B 并行,各自新建一个组件
- **WHEN** 两个委派都完成写入
- **THEN** 数组长度为 N + 2,A、B 的组件都在

#### Scenario: 追加回执给出索引

- **GIVEN** 对 `components` 追加一个对象
- **WHEN** write 返回
- **THEN** 回执包含新元素的索引与 `__pgId`

### Requirement: 被跳过的提交可见

子 agent 的提交因世代号过期被跳过时,系统 SHALL 把被跳过的组件记录下来并随委派结果回流给主 agent,SHALL NOT 只写 console.warn。

#### Scenario: 旧代提交被跳过

- **GIVEN** 组件 X 已被更新的委派接管,旧委派收口时尝试提交
- **WHEN** 旧委派的提交被跳过
- **THEN** 委派结果文本含「组件 X 的本次成果未提交(已被更新的委派接管)」,debugLogs 有对应留痕
