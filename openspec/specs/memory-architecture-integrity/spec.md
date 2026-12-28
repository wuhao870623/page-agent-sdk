# memory-architecture-integrity Specification

## Purpose

agent 长短期记忆链路的数据完整性:跨轮摘要缓存只复用仍与当前历史匹配的覆盖前缀;工作记忆捕获真实定位与准确 hash 并在数据替换/回退后失效;会话级 memory 运行时可持久化;中文关键词召回有效;长期指令段不被系统预算裁剪。

## Requirements

### Requirement: 跨轮摘要缓存只复用与当前历史匹配的覆盖前缀

LLM 摘要缓存 SHALL 仅在覆盖范围完全落在当前历史轮次内(`coveredCount <= older.length`)且全部被覆盖轮的签名逐位匹配时复用;否则 SHALL 丢弃缓存并按首次触发重建(索引模板 + 后台刷新)。历史被截断(如编辑重发删轮)后,摘要 SHALL NOT 包含已不存在的轮次内容。

#### Scenario: 历史截断到缓存覆盖范围以下

- **GIVEN** LLM 摘要缓存覆盖前 7 轮,历史随后被截断为 5 轮
- **WHEN** 下次压缩触发
- **THEN** 不复用旧缓存;摘要基于当前存在的轮次生成(索引模板),后台重新生成 LLM 摘要

#### Scenario: 前缀扩展仍复用缓存

- **GIVEN** LLM 摘要缓存覆盖前 k 轮,历史新增若干轮使 older 变为前 n 轮(k < n)
- **WHEN** 压缩触发
- **THEN** 摘要 = 缓存 LLM 文本 + 新增尾部轮次的索引摘要(既有前缀复用行为不变)

#### Scenario: 覆盖轮内容变化

- **GIVEN** 缓存覆盖的某一轮用户或回复内容发生变化
- **WHEN** 压缩触发
- **THEN** 缓存丢弃并按首次触发重建

### Requirement: 工作记忆捕获真实定位与准确 hash

workingMemory SHALL 从各工具的真实结果形态捕获定位路径:`read` 单路径与多路径逐路径、`query_data`(单条与批量)、`search_data` 均记录命中路径;hash SHALL 取自结果末尾的 hash 标记(`(hash=…)` / `(新 hash=…)`),SHALL NOT 被数据载荷中的同形文本抢先匹配。恢复的 `lastHashes` SHALL 受 LRU 上限约束。

#### Scenario: query_data / search_data 命中路径入工作记忆

- **GIVEN** 模型成功调用 `query_data` 或 `search_data`,结果为 JSON 含 `results[].path`
- **WHEN** 后续轮次读取工作记忆
- **THEN** 命中路径出现在 locatedPaths(批量 queries 逐条展开)

#### Scenario: 多路径 read

- **GIVEN** 模型调用 `read({ jsonPaths: ['a','b'] })`
- **WHEN** 捕获工作记忆
- **THEN** locatedPaths 含 `a` 与 `b`,不以 `(root)` 代替

#### Scenario: 数据载荷含伪 hash

- **GIVEN** `read` 结果的数据内容里出现 `hash=decoy123`,结果尾部为 `(hash=real456)`
- **WHEN** 捕获 lastHashes
- **THEN** 记录 `real456`,不记录 `decoy123`(写结果「新 hash=」同口径)

#### Scenario: 恢复的 hash 超限

- **GIVEN** 快照里的 `workingMemory.lastHashes` 有超过上限的条目
- **WHEN** 恢复工作记忆
- **THEN** 最多保留上限条(与运行期 LRU 同口径)

### Requirement: 工作记忆在数据整体替换或回退后失效

主数据经 `setData` 整体替换或经 checkpoint 回退后,workingMemory SHALL 清除不再保证有效的 hash(整体替换同时清空定位路径),避免向模型提供过期的路径/hash 指令。

#### Scenario: setData 替换主数据

- **GIVEN** 工作记忆中有定位路径与 hash
- **WHEN** 调用 `sdk.setData(...)`
- **THEN** locatedPaths 与 lastHashes 清空

#### Scenario: checkpoint 回退

- **GIVEN** 工作记忆中有 lastHashes
- **WHEN** 执行会话 checkpoint 回退
- **THEN** lastHashes 清空(locatedPaths 可保留)

### Requirement: 会话级 memory 运行时可持久化并往返

会话级 `memory` 文本 SHALL 在每轮结束、切会话前、以及 `setMemory`/`refreshMemory` 更新后写入会话快照;切回该会话或刷新恢复时,在未提供 `options.memory` 的情况下 SHALL 恢复该值(含空串清空)。提供了 `options.memory` 时 SHALL 以选项为准。

#### Scenario: setMemory 后切会话再切回

- **GIVEN** 未提供 `options.memory`,会话 A 中调用 `sdk.setMemory('X')`
- **WHEN** 切换到新会话(为空)后再切回 A
- **THEN** 会话 A 的 memory 为 `X`

#### Scenario: setMemory 后刷新恢复

- **GIVEN** 未提供 `options.memory`,会话 A 中调用 `sdk.setMemory('X')`,存储开启
- **WHEN** 新实例挂载并恢复会话 A
- **THEN** memory 为 `X`

#### Scenario: 清空后台保留空

- **GIVEN** 会话 A 中调用 `sdk.setMemory('')`
- **WHEN** 切走再切回 / 刷新恢复
- **THEN** memory 为空串

#### Scenario: options.memory 优先

- **GIVEN** 快照中存有 memory `X`,新实例传 `options.memory = 'Y'`
- **WHEN** 恢复会话
- **THEN** memory 为 `Y`

### Requirement: 中文关键词召回有效

`tokenize` SHALL 对连续汉字串生成字二元组(长度 ≤2 保留整串),拉丁/数字按既有规则切分,并对全部 token 应用停用词过滤与去重。无标点中文查询 SHALL 能按共有片段召回相关旧轮。

#### Scenario: 无标点中文查询命中

- **GIVEN** 旧轮包含「把导航栏的颜色改成蓝色,并调整字体大小」
- **WHEN** 当前查询为「导航栏颜色是什么」并执行召回
- **THEN** 命中该旧轮(topK 内)

#### Scenario: 不相关查询不命中

- **GIVEN** 旧轮只谈导航栏样式
- **WHEN** 当前查询为完全无关的拉丁词或无关中文片段
- **THEN** 不召回该旧轮

### Requirement: 长期指令段不被系统段预算裁剪

`memory` 中间件注入的长期指令段 SHALL 属于系统段预算保护的 pin 集合;系统段超过窗口 25% 预算时,非 pin 段被裁剪,长期指令段 SHALL 保留。

#### Scenario: 系统段超预算

- **GIVEN** `capabilities.memory` 开启且 memory 文本非空,系统段总量超预算
- **WHEN** 构建系统提示
- **THEN** `inspect().systemSegments` 中 memory 段 `dropped` 为 false,系统提示仍含 memory 文本

### Requirement: 文档默认值与写入时机与实现一致

上下文与持久化文档 SHALL 与实现一致:`maxMemoryRounds` 默认值为 30;`memory` 快照写入时机为每轮结束、切会话前、`setMemory/refreshMemory`;恢复时 `options.memory` 优先。

#### Scenario: 默认值核对

- **GIVEN** 上下文管理文档(中/英)
- **WHEN** 查阅 `maxMemoryRounds` 默认值
- **THEN** 写作 30,与 `context-persistence.md` 及代码默认值一致
