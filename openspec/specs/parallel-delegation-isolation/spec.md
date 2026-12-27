# parallel-delegation-isolation Specification

## Purpose

并行委派多个子 agent 时各委派互不干扰:每个委派只检查和提交自己触达的文件,新建互不替换,被跳过的提交对主 agent 可见。

## Requirements

### Requirement: 结构校验只覆盖本委派触达的文件

html 子 agent 收口前的 HTML 结构校验 SHALL 只检查本次委派触达的工作副本文件,SHALL NOT 检查共享 vfs 里其他委派的文件。本次委派未触达任何文件时,SHALL NOT 回退到按前缀扫描全部文件。

#### Scenario: 并行修改互不误报

- **GIVEN** 委派 A、B 并行修改不同组件,B 的工作副本在 A 收口时尚未闭合
- **WHEN** A 做结构校验
- **THEN** A 的校验通过,反馈里不出现 B 的文件;B 的最终稿随后正常提交

#### Scenario: 零触达的委派不检查兄弟文件

- **GIVEN** 委派 A 只新建组件、未触达任何工作副本;委派 B 并行修改既有组件,B 的工作副本此刻尚未闭合
- **WHEN** A 做结构校验
- **THEN** A 的校验通过,反馈里不出现 B 的文件

### Requirement: 新建组件追加互不替换

子 agent 新建组件 SHALL 用数组追加语义写入,不依赖读到的数组长度;同批并行新建的组件 SHALL 全部保留。追加对象到数组时,write 的回执 SHALL 给出新元素的实际索引;同批多次追加、或追加之后批内又有 remove / move 时,回执里每个新元素 SHALL 各有一个索引,且是该元素此刻在数组中的位置。

#### Scenario: 并行新建两个组件

- **GIVEN** 组件数组长度为 N,委派 A、B 并行,各自新建一个组件
- **WHEN** 两个委派都完成写入
- **THEN** 数组长度为 N + 2,A、B 的组件都在

#### Scenario: 追加回执给出索引

- **GIVEN** 对 `components` 追加一个对象
- **WHEN** write 返回
- **THEN** 回执包含新元素的索引与 `__pgId`

#### Scenario: 同批多次追加后的回执索引

- **GIVEN** 组件数组长度为 2,同批 patches 为两次各追加一个对象到 `components`,随后「remove `components.0`」
- **WHEN** write 返回
- **THEN** 回执为两个新元素各给出一个索引,互不重复,分别是它们此刻在数组中的位置

### Requirement: 被跳过的提交可见

子 agent 的提交被跳过时 —— 因世代号过期被更新的委派接管,或因内容未通过结构校验(可能是中止或超时留下的半成品)—— 系统 SHALL 在 debugLogs 里各留一条带原因与组件标识的记录,SHALL NOT 只写 console.warn。世代号过期的跳过 SHALL 同时把组件名随委派结果回流给主 agent。

#### Scenario: 旧代提交被跳过

- **GIVEN** 组件 X 已被更新的委派接管,旧委派收口时尝试提交
- **WHEN** 旧委派的提交被跳过
- **THEN** 委派结果文本含「组件 X 的本次成果未提交(已被更新的委派接管)」;debugLogs 里有一条记录组件 X 与跳过原因的条目

#### Scenario: 半成品提交被跳过

- **GIVEN** 子 agent 的委派因超时中止,其工作副本未通过结构校验
- **WHEN** 框架收口时提交
- **THEN** 该组件的代码不写入 data;debugLogs 里有一条标明该组件与原因的条目

### Requirement: 渲染检查只覆盖本委派的文件与新建组件

子 agent 收口前的渲染检查 SHALL 只渲染本次委派触达的工作副本与本次委派自己新建的组件。未新建组件的委派 SHALL NOT 把数据里由其他委派新建、尚未检出工作副本的组件纳入检查。

#### Scenario: 修改既有组件的委派不渲染兄弟的新组件

- **GIVEN** 委派 A 只经 vfs_edit 修改既有组件;委派 B 并行新建组件,已写入 data、尚未检出工作副本,内容尚未完成
- **WHEN** A 做渲染检查
- **THEN** A 的检查面不含 B 的组件,A 的反馈里不出现 B 的组件

#### Scenario: 新建组件的委派渲染自己的新组件

- **GIVEN** 委派 A 经 write 新建组件,尚未检出工作副本
- **WHEN** A 做渲染检查
- **THEN** A 的新组件进入检查面

### Requirement: 子栈中间件按委派实例化

预声明子 agent 配置的中间件数组 SHALL 允许包含工厂条目(返回中间件的函数)。每次委派 SHALL 调用工厂得到属于自己的实例;同一次配置的先后或并发委派 SHALL NOT 共享工厂条目的实例状态。非工厂条目的行为不变。

#### Scenario: 先后两次委派清单互不继承

- **GIVEN** html 子 agent 的上一次委派留有未完成的任务清单
- **WHEN** 下一次委派开始
- **THEN** 这一次委派的初始任务清单为空,提示词里不出现上一次的清单

#### Scenario: 并行委派互不干扰

- **GIVEN** 同一预声明子 agent 的两次委派并行,各自在本轮调用一次 `write_todos` 之后又调用一次
- **WHEN** 两次委派都结束
- **THEN** 每次委派里的第二次 `write_todos` 都按「同轮不应多次调用」被拒;一方的任务清单不出现在另一方的提示词里

### Requirement: 新建组件写法全文一致

SDK 内所有引导子 agent 新建组件的文本 —— 内置提示词、分块写说明、注入的追加提示、随包分发的 skill 文档与使用指南 —— SHALL 一致使用数组追加语义,SHALL NOT 出现「按数组长度或下标 set 新建」的写法。

#### Scenario: 文档一致性检查

- **GIVEN** 内置 html 子 agent 的 system prompt 与 skill 文档、`skills/` 目录下的 SKILL.md、`doc/` 下的使用指南
- **WHEN** 对它们做文本检索
- **THEN** 「新建组件」的写法均为 `op:'append'`;检索不到形如 `jsonPath:'components.N'` 的下标新建写法,也检索不到「N = 数组长度」的表述
