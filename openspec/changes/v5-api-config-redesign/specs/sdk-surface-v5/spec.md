# Spec Delta

## Purpose

5.0.0 配置与公共接口简化:18 个顶层键、`features` 能力开关面板与统一依赖规则、`ModelInput` 两形态 + `defineModel`、`normalizeOptions` 单一归一、轻量 `SdkConfigError`、`ChatSdk` 最小接口调整、导出处置、`automation` 接线,以及功能不减的验证方式。

## ADDED Requirements

### Requirement: 18 顶层键配置与 features 能力开关面板

`ChatSdkOptions` SHALL 仅保留 18 个顶层键(`container/ui/id/model/storage/session/prompt/data/tools/skills/subagents/memory/debug/onEvent/i18n/context/features/advanced`);能力开关 SHALL 只来自 `features` 与声明即开的 `skills`/`memory`/`subagents`(`false` 关闭);SHALL NOT 保留顶层 `capabilities`;缺省能力集合 SHALL 与 4.35 逐项一致。

#### Scenario: 旧顶层键与旧嵌套键报错并给提示

- **GIVEN** 传入 4.x 顶层键(`llm`/`systemPrompt`/`contextOptions`/`capabilities`/`maxMemoryRounds`),或把旧名写进新组(`features.subagent`、`advanced.limits.streamStallMs`)
- **WHEN** 构造 `createChatSdk`
- **THEN** 抛 `SdkConfigError`,`path` 指向该键,`hint` 给出 v5 路径;66 个旧顶层键每个都有一条提示用例

#### Scenario: 缺省集合与 4.35 一致

- **GIVEN** 不传 `features`
- **WHEN** 归一化并与对拍基线比较
- **THEN** 默认开的能力集合与 `humanConfirmation:true` 相同,opt-in 能力全关

#### Scenario: 高频键在顶层

- **GIVEN** `debug:true`、`onEvent` 回调、`subagents:[{id:'a',...}]`
- **WHEN** 构造
- **THEN** 三者按顶层键生效;写成 `advanced.observe.debug` 或 `features.subagents` 时报错并提示正确位置

#### Scenario: 已裁剪的键

- **GIVEN** `summaryTemperature`、`decisionMaxTokens`、`capabilities.contextInspector:false`
- **WHEN** 构造
- **THEN** 前两个报错并提示「用模型自己的 `ModelConfig` 字段」;第三个报错并说明上下文检查中间件恒装、`inspect().context` 恒可用

#### Scenario: 更多语言

- **GIVEN** `i18n:{ locale:'ja-JP', messages:{ statusDone:'完了' } }`
- **WHEN** 构造并渲染
- **THEN** 不报错;`statusDone` 取覆盖值,未覆盖的键回退内置包

### Requirement: 统一依赖规则

能力 B 依赖 A 时:A 未显式配置且默认关闭,SHALL 在开启 B 时自动开启 A 并留痕;A 显式为 `false`,SHALL 保持 B 关闭并警告,SHALL NOT 打开 A;能力之间的装配门 SHALL 沿用 4.x 的降级,不自动补齐。

#### Scenario: 未传的依赖自动补齐

- **GIVEN** `features:{ dom:{ edit:true } }`
- **WHEN** 归一化
- **THEN** `dom.inspect` 被开启,debugLogs 有一条 `stage:'capability_dependency'`,装配出 DOM 读与写工具

#### Scenario: 显式关闭的依赖不被推翻

- **GIVEN** `features:{ dataOps:false, draftWrite:true }`,或 `features:{ dom:{ inspect:false, edit:true } }`
- **WHEN** 归一化
- **THEN** `dataOps` 与 `dom.inspect` 仍为关闭,`draftWrite` 与 `dom.edit` 不装,各有一条警告

#### Scenario: 装配门沿用 4.x

- **GIVEN** `features:{ dataOps:false }`(聚焦能力缺省开)
- **WHEN** 归一化并与对拍基线比较
- **THEN** 聚焦中间件保留,四个焦点工具不装,结果与 4.35 相同

### Requirement: 子 agent 的两种关闭语义

`subagents:false` SHALL 关闭自由 spawn、预声明子 agent 与自动 HTML 子 agent;`advanced.subagent.spawn:false` SHALL 只关闭自由 spawn,预声明与自动 HTML 子 agent、组件锁、委派提示照常(等价 4.x `subagent:{enabled:false}`)。

#### Scenario: 只关自由 spawn

- **GIVEN** `subagents:[{id:'a',...}]` 且 `advanced:{ subagent:{ spawn:false } }`
- **WHEN** 构造并读取 `inspect().tools`
- **THEN** 工具集里没有 `spawn_agent`/`spawn_agents`,有 `use_a`;把 `subagents` 改为 `false` 后两者都没有

### Requirement: ModelInput 两形态与 defineModel

`LLMConfig` SHALL 更名为 `ModelConfig`,`SubagentLlmConfig` 并入;`ModelInput` SHALL 仅为 `ModelConfig | BaseChatModel`;`defineModel(instance,caps?)` SHALL 把 caps 记在实例的全局 Symbol 属性上并原样返回;ChatSdk 层全部 `llm` 入口 SHALL 改名 `model`;`inspect().model` SHALL 返回 `ModelInfo`。

#### Scenario: caps 跨构建产物可读

- **GIVEN** 用主包的 `defineModel` 给一个未知模型名的实例声明 `contextWindow:1000000`,交给 headless 入口的 `createChatSdk`
- **WHEN** 构造,随后 `setModel` 传入同一实例
- **THEN** 两次解析到的窗口都是 1000000,不触发最小窗口闸

#### Scenario: caps 来源链

- **GIVEN** 实例自带 `.contextWindow` 属性且未经 `defineModel`
- **WHEN** 构造
- **THEN** 按实例属性解析(4.x 既有行为);另有 `defineModel` 声明时以声明为准;配置形态按 `ModelConfig` 字段、查表、默认值的顺序

#### Scenario: 子 agent 的 caps 来源

- **GIVEN** 主模型经 `defineModel` 声明大窗口,子 agent 继承主模型
- **WHEN** 发起委派
- **THEN** 子 agent 按主模型的 caps 解析,不触发最小窗口闸;子 agent 自带 `model` 时按自己的来源链

### Requirement: normalizeOptions 单一归一与能力推导

SDK SHALL 由内部 `normalizeOptions(raw)` 的归一结果驱动全部下游(静态 grep 门禁);归一化 SHALL 先以 4.x 键落地并保持零行为变化,再切换到 v5 形状;`DataOptions` 的策略字段 SHALL NOT 进入读视图;`resolveCapabilities` SHALL 保持 4.x 签名。

#### Scenario: 归一化先行零行为变化

- **GIVEN** 阶段 1 完成后的代码与原有 4.x 配置
- **WHEN** 运行全量门禁并与对拍基线比较
- **THEN** 全部通过,对拍逐项相等

#### Scenario: 读视图只含 DataConfig

- **GIVEN** `data:{schema,bind,resources,schemaHint,maxSnapshots:20,conflict:{policy:'ask',watchFields:['x']},onAudit}`
- **WHEN** 构造并读取 `getData()`、`liveData()`、`inspect().data`,再 `setData` 传入新的 `resources`
- **THEN** 三处只返回 `schema/bind/description/resources`;受保护资源工具按新清单装配;乐观锁与快照行为不变

#### Scenario: 公共函数签名不变

- **GIVEN** `resolveCapabilities({draftWrite:true, dataOps:false})`,以及不传参的 `selectBuiltinTools()`
- **WHEN** 调用
- **THEN** 前者返回 `draftWrite:false`(4.x 语义),后者返回默认工具集

### Requirement: 轻量配置校验 SdkConfigError

SDK SHALL 导出 `SdkConfigError` 并在构造最前同步校验:顶层键封闭且旧键给提示;每个配置组对象的直接子键封闭;数组项内部与透传字段不校验;语义规则报错;缺前置条件的配置 SHALL 在构造期警告而不抛。

#### Scenario: 配置组第一层封闭

- **GIVEN** `features:{ verify:{}, subagent:{} }`,或 `context:{ tunig:{} }`
- **WHEN** 构造
- **THEN** 抛 `SdkConfigError`,`path` 指向未知子键,`hint` 给出正确位置

#### Scenario: 透传字段不误杀

- **GIVEN** `model.extraBody`、`mcp` 数组项、`data.bind`、`vfs.initialFiles` 里带任意自定义键
- **WHEN** 构造
- **THEN** 不因这些键报错,构造成功

#### Scenario: 语义错误

- **GIVEN** 主模型缺 `apiKey`、重复 subagent id、`rules` 值为 `'ASK'`、`verify.maxAttempts:0`
- **WHEN** 构造
- **THEN** 各抛 `SdkConfigError`;辅助模型(摘要、标题)缺 `apiKey` 时不抛,保持警告与降级

#### Scenario: 缺前置条件时警告

- **GIVEN** `data` 带 `conflict:{policy:'overwrite'}` 但没有 `watchFields`,或 `session:{shareContext:true}` 且没有 `id`
- **WHEN** 构造
- **THEN** 构造成功,各有一条 `console.warn` 与 debugLogs

#### Scenario: 所选存储在当前环境不可用

- **GIVEN** 没有 IndexedDB 的环境,`storage:'indexed'`
- **WHEN** 构造
- **THEN** 抛 `SdkConfigError`,`hint` 提示改用 `storage:false` 或 `storage:'memory'`

### Requirement: ChatSdk 接口调整

`ChatSdk` SHALL 以 `flush(opts?): Promise<FlushResult>` 取代 `afterRound`/`flushStorage`(不 reject);`hook` SHALL 改 `on` 并支持按类型过滤;SHALL 删除 `listSessions`、`inspectContext`、`getFocus`、`AgentInfo.focus`,保留 `sessions` Ref 并新增 `refreshSessions()`;`setLlm` SHALL 改 `setModel`;其余根方法与护栏不变。

#### Scenario: flush 结果矩阵

- **GIVEN** 本地后端挂起;请求 `sync:true` 而后端没有可等的远端;`storage:false`
- **WHEN** 分别 `await sdk.flush(...)`
- **THEN** 都不 reject,依次返回 `local:'timeout'`、`sync:'skipped'`、`local:'skipped'`;`status` 是 flush 之后的快照;server-sync 的 `sync:true` 顺序与预算同 4.35

#### Scenario: on 过滤与取消

- **GIVEN** `on('done',h)`、`on('*',h2)`、`on(h3)`、`on('nope',h4)`
- **WHEN** 产生 `done` 事件
- **THEN** 只有匹配类型的处理器收到事件,入参按类型收窄;取消函数生效;第四个在注册时抛 `TypeError`

#### Scenario: refreshSessions 与删除项

- **GIVEN** 存储读取失败,或读取成功
- **WHEN** `await sdk.refreshSessions()`
- **THEN** 失败时 reject;成功时只更新 `sessions` Ref 并返回 `undefined`;`inspectContext`/`getFocus`/`listSessions`/`hook`/`afterRound`/`flushStorage`/`setLlm` 均不存在

### Requirement: 公共导出处置

根入口 SHALL 按 `exports-disposition.md` 处置:被 doc、README、skills、examples 引用的导出 SHALL 保留;零引用的内部件(例外清单除外)SHALL 移出根出口;`/query`、`/llm`、`/storage` SHALL 可用;配置类型主与 headless SHALL 同有;`CAPABILITIES` 一族与 `resolveCapabilities` SHALL 保留。

#### Scenario: 三条断言

- **GIVEN** 5.0 构建产物
- **WHEN** 运行导出一致性检查与 e2e 导出用例
- **THEN** 根白名单存在;内部件不在根;`page-agent-sdk/query` 等三个子路径能取到各自的导出

#### Scenario: 配置类型两侧一致

- **GIVEN** `ChatSdkOptions` 引用到的全部配置类型
- **WHEN** 检查主与 headless 的类型声明
- **THEN** 每个配置类型两侧都有,UI 组件仅主包

### Requirement: automation 与存档接线

`features.automation.maxAutoRetries` SHALL 作为 `send()` 与 `batch()` 的缺省重试次数生效;未开启 `features.checkpoint` 时,重试与批量任务存档 SHALL 使用内部懒建的内存存档,SHALL NOT 暴露回滚工具或改变 `listCheckpoints()` 的既有约定。

#### Scenario: 重试次数生效

- **GIVEN** `features:{ automation:{ maxAutoRetries:2 } }`,未配 `checkpoint`,模型首轮抛出可回退的致命错误
- **WHEN** 调用 `send()`
- **THEN** 实际重试 2 次;`maxAutoRetries:0` 时不重试

#### Scenario: 存档约定不变

- **GIVEN** 同上
- **WHEN** 调用 `listCheckpoints()` 与 `restoreLastCheckpoint()`
- **THEN** 仍返回空数组与 `false`

### Requirement: 预设合并

`presets.X(overrides)` SHALL 对分组对象(`features`/`advanced`/`context`/`session`/`data`/`ui`)按叶子键深合并,数组与函数整体替换。

#### Scenario: 覆盖预设里的单项

- **GIVEN** `presets.minimal({ features:{ verify:{} } })`
- **WHEN** 归一化
- **THEN** 预设里关闭的能力仍然关闭,verify 开启

### Requirement: 迁移、验证与发布同步

5.0 SHALL 交付迁移文档(完整映射与修正性 breaking 清单)、codemod(默认 dry-run)与分阶段实施(归一化先行);功能不减 SHALL 由对拍基线、模块级通过数下限、旧键覆盖矩阵与断言总数下限共同证明;归档时 SHALL 同步 4 份主 spec 与 5.1 文档。

#### Scenario: codemod 安全

- **GIVEN** 覆盖多键归并、shorthand、常量取值、包装函数、spread 预设的夹具
- **WHEN** 运行 dry-run,再运行 `--write`,再运行第二次 `--write`
- **THEN** dry-run 不改文件并输出逐条差异与未识别清单;`--write` 只改可识别项;第二次运行零变更

#### Scenario: 四项证明

- **GIVEN** 迁移后的代码
- **WHEN** 运行对拍脚本、模块级下限、覆盖矩阵、计数下限
- **THEN** 对拍逐项相等;每模块通过数不低于基线;66 个旧顶层键全部有归宿;总数不低于 4883 / 1557 / 208

#### Scenario: 主 spec 与 5.1 文档同步

- **GIVEN** 归档后的 `openspec/specs` 与 `v51-harness-extensions`
- **WHEN** 检索 `flushStorage`、`setLlm`、`afterRound`、`capabilities`、`ApprovalRule`
- **THEN** 主 spec 里只在历史说明中出现;5.1 文档对旧名零命中且 strict 校验通过
