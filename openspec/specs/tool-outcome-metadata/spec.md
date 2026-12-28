# tool-outcome-metadata Specification

## Purpose

工具结果的结构化成败元数据:让「这次工具调用做成了没有、有没有真的改了数据」成为结果上的一个字段,而不是靠解析回执文本猜测。框架内所有成败判定都读它,不再对字符串做前缀或子串匹配。

## Requirements

### Requirement: 工具结果携带结构化成败

每次工具调用的结果 SHALL 携带 `outcome`:`{ ok: boolean; code?: string; written?: boolean }`。结果回到执行器时统一补全,中间件短路返回的结果同样经过:工具显式上报的以上报为准;没有上报时,回执以 `ERROR:` 开头的派生为失败并带其错误码,其余为成功;抛错、超时、工具不存在派生为失败。`status` 与 `content` 的既有语义 SHALL NOT 因此改变。

#### Scenario: ERROR 协议派生为失败

- **GIVEN** 工具返回 `ERROR: {"error":"SCHEMA_INVALID","message":"…"}`
- **WHEN** 结果回到执行器
- **THEN** `outcome` 为 `{ ok: false, code: 'SCHEMA_INVALID' }`,`status` 仍为 `done`,`content` 原样

#### Scenario: 普通回执派生为成功

- **GIVEN** 工具返回一段不含 `ERROR:` 前缀的文本
- **WHEN** 结果回到执行器
- **THEN** `outcome` 为 `{ ok: true }`

#### Scenario: 中间件短路返回同样带 outcome

- **GIVEN** 某个 `wrapToolCall` 中间件直接返回 `{ content: '权限拒绝:…', status: 'error' }`,没有调用下游工具
- **WHEN** 结果回到执行器
- **THEN** `outcome` 为 `{ ok: false }`

#### Scenario: 抛错与超时

- **GIVEN** 工具执行时抛错,或被看门狗判定超时
- **WHEN** 结果产生
- **THEN** `outcome.ok` 为假,`code` 分别标明是工具出错还是超时

### Requirement: 框架内的成败判定只读结构化字段

框架内部所有依赖「工具调用成败」的判定 SHALL 只读 `outcome`,SHALL NOT 对 `content` 做前缀匹配、子串匹配或关键词正则。覆盖:写是否生效(`writeGate`)、连续写失败计数、被拒委派计数、写后读回验证对「写被合法拒绝」的识别、零工具门禁的事实清单、子树写守卫、批量查询的逐条判定、重配置后的失败留痕。

#### Scenario: 数据里含「未写入」不再误判

- **GIVEN** 主数据的某个字符串字段含有「未写入」三个字
- **WHEN** 模型对另一路径执行一次成功的写
- **THEN** 该写被计为生效:写后读失效照常触发,零工具门禁的事实清单计入这次成功写

#### Scenario: 业务失败计入连续写失败

- **GIVEN** 同一路径连续三次写被 schema 校验拒绝(回执是 `ERROR:` 字符串、`status` 为 `done`)
- **WHEN** 第三次之后拼装下一次模型请求
- **THEN** system 里出现「以下路径已连续写失败」的提醒

#### Scenario: 全部失败的并行委派不计为等效写

- **GIVEN** `spawn_agents` 的两个子任务全部失败,模型随后零成功写入就声称完成
- **WHEN** 零工具门禁判定
- **THEN** 这次委派不计为等效写,门禁照常回灌事实清单

#### Scenario: 被拒的写仍跳过读回

- **GIVEN** 本轮一次写被路径守卫拒绝
- **WHEN** 写后读回验证执行
- **THEN** 这次写被跳过,不因读回为空而误报

### Requirement: 错误产出统一入口

内置工具的业务失败 SHALL 经共享的错误助手产出(带机器可读错误码的 `ERROR:` 结构),SHALL NOT 手工拼接前缀或返回不带结构的裸消息。迁移时既有 `ERROR:` 回执的文本 SHALL 逐字不变。

#### Scenario: 既有结构化回执文本不变

- **GIVEN** 迁移前某个手拼前缀的回执是 `ERROR: <文案>`
- **WHEN** 改走共享助手
- **THEN** 模型看到的文本与迁移前逐字相同

#### Scenario: 原先的裸串带上了错误码

- **GIVEN** `fetch_document` 抓取返回 HTTP 404
- **WHEN** 工具回执
- **THEN** 回执以 `ERROR:` 开头并含错误码与修正提示,不再是裸中文串

### Requirement: 写工具的 written 口径

写工具 SHALL 上报 `written`:只有数据真的被改动时为真;dryRun、冲突时保留外部修改、被拒绝时为假。没有上报 `written` 的写工具 SHALL 按 `ok` 推定(成功即视为已写)。`writeGate` SHALL 以 `written` 判定写是否生效。

#### Scenario: dryRun 不算写

- **GIVEN** 模型调用 `write({ dryRun: true, … })` 并通过
- **WHEN** 判定写是否生效
- **THEN** 不算写

#### Scenario: 保留外部修改不算写

- **GIVEN** 写入时检测到外部修改,裁决为保留外部值
- **WHEN** 判定写是否生效
- **THEN** 不算写,回执文本不变

#### Scenario: 集成方工具按 ok 推定

- **GIVEN** 集成方用 `defineTool` 定义并标注为写工具,返回普通文本
- **WHEN** 判定写是否生效
- **THEN** 视为已写
