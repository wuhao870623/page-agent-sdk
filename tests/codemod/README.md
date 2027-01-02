# v4 → v5 配置 codemod(migrate-v5)

把 `createChatSdk({...})` 的 4.x 配置改写成 5.0 的形状。规则只有一份来源:`src/core/sdk/migrationMap.ts`(映射表)+ `design.md` D1 的组合优先级;本工具只负责「怎么改」。

## 怎么跑

```bash
npm run migrate:v5                      # dry-run(默认):逐文件逐处改动 + 人工清单 + 汇总,不改任何文件
npm run migrate:v5 -- --write           # 落盘
npm run migrate:v5 -- --paths examples "demo/*.html"    # 只扫指定目录 / 文件 / glob
npm run migrate:v5 -- --report json     # 机器可读报告(结构稳定、键有序,两次运行逐字节相同)
npm run test:codemod                    # 夹具回归(269 项断言)
```

- 默认扫描:`examples demo tests/e2e tests/runtime tests/browser doc README.md README.zh-CN.md skills`。
- **永不触碰**(即使被 `--paths` 命中):`openspec/`、`local/`、`node_modules/`、`dist/`、`doc/archive/`、`CHANGELOG.md`。
- 退出码恒为 0:认不出的形态进人工清单,不崩溃、不写坏文件。集成方用这个工具时,请把 dry-run 的「人工清单」清空当作迁移完成的标志。

## 安全保证

- **只动两类位置**:`createChatSdk(` 第一个实参里的对象字面量(含 `as any` 包装、`.vue` 的 script 块、`.md` 的围栏代码块);明确接收者上的 7 个接口方法调用。
- **切片式改写**:按语法树节点范围改文本,没动的代码(注释、空行、引号风格)逐字节保持。每个代码段改完重新解析校验,失败就整段回退并进人工清单。
- **注释跟着属性走**:前导注释随属性搬进新分组;分组是多行时,原属性行尾的注释挪到分组上方。
- **幂等**:对已迁移的代码再跑一遍零改动(5.0 的新键不在旧键表里)。

## 自动处理什么

| 类型 | 例子 |
|---|---|
| 改名、搬家 | `llm` → `model`;`systemPrompt` → `prompt.system`;多个旧键并进一个新对象(`advanced.limits`、`data.conflict`、`features.dom`);并入实参里已有的目标对象 |
| 简写属性 | `{ llm }` → `{ model: llm }` |
| `ui` | `true` / `'default'` 去掉;`dialog` 整体并入;`streaming` → `ui.streaming` |
| `storage.enabled` | `false` → `storage: false`;`true` 去掉 |
| `subagent` | → `advanced.subagent`,`enabled` 改 `spawn`,`llm` 改 `model` |
| `verify` | 去掉 `enabled`;`capabilities.verify:false` 恒赢 → `features.verify: false` |
| `approval` | `tools` → `rules`(每个工具名对应 `'ask'`);与 `confirm` 并存时只留 `confirm`;只写 `remember: true` 时补 `rules: { '*': 'ask' }`;`humanConfirmTool` 与 `humanConfirm` 取 AND |
| `capabilities` | 布尔字面量对象逐键拆分到 `features` / `skills` / `memory` / `subagents`;`contextInspector:true` 去掉 |
| `contextOptions` | → `context.tuning`,去掉 4 个无效子键 |
| 顶层 `contextWindow` / `maxOutputTokens` | 并入同为对象字面量的 `llm` |
| 预设 | `createChatSdk({ ...presets.x, … })` → `createChatSdk(presets.x({ … }))` |
| 接口方法 | `afterRound` / `flushStorage` → `flush`,`hook` → `on`,`setLlm` → `setModel`,`inspectContext()` → `inspect().context`,`getFocus` → `getFocuses` |

**删除类的键不删**(`summaryTemperature`、`decisionMaxTokens` 等):原样保留并进人工清单,由人按迁移文档决定。

## 人工清单的原因

| 原因 | 含义 | 怎么处理 |
|---|---|---|
| `capabilities-non-literal` | `capabilities` 的值是常量或含非布尔项(测试里的 `MIN_CAPS` 这类) | 在常量定义处手工拆成 `features` / `skills:false` / `memory:false` / `subagents:false` |
| `non-literal-arg` | 第一个实参不是对象字面量(变量、函数返回值、三元) | 到它的来源处改旧键 |
| `unrecognized-receiver` | 方法调用的接收者不是 `sdk` / `agent` / `chat` / `instance` / `pg` 结尾的标识符,也不是 `.__sdk` | 确认该对象确实是 SDK 实例后手工改名 |
| `unparseable` | 代码段不是合法 JS / TS(文档里 `llm: { ... }` 这种占位写法) | 手工改写文档片段 |
| `api-needs-rewrite` | `listSessions()` 被删除,或 `inspectContext` 带实参 | 改用 `await refreshSessions()` 后读 `sessions.value` |
| `api-semantic-change` | `getFocus` → `getFocuses` 返回值从单个变成数组 | 调用处取 `[0]` 或改写判断 |
| `budget-without-automation` | 预算三键开了却没开 `automation`(4.x 本就无效) | 确认意图后删除,或一并打开 `features.automation` |
| `foreign-spread` | 实参里展开了来源不明的对象(`...extra`、三元表达式) | 展开来源确认没有旧键,或改写成预设函数形态 |
| `target-not-object` | 目标位置(如 `session`)不是对象字面量,无法并入 | 手工并入 |
| `context-inspector-removed` | `capabilities.contextInspector:false` 在 5.0 没有等价写法 | 删除该键(中间件恒装) |
| `model-caps-no-llm-object` | 顶层 `contextWindow` 要并入,但 `llm` 是实例 | 改用 `defineModel(instance, { contextWindow })` |
| `preset-spread-not-first` | `...presets.x` 不在实参开头,改写会改变覆盖顺序 | 确认顺序语义后手工调整 |
| `target-conflict` | 目标对象里已有同名子键 | 手工合并 |
| `computed-key` / `ui-non-literal-merge` / `*-non-literal` | 计算键,或需要改写的值不是字面量 | 手工处理 |
| `approval-intercepts-nothing` / `verify-disabled-drops-keys` | 改写后这份审批配置不再拦任何工具,或因显式关闭而丢弃了同对象的其余键 | 确认这是你要的结果 |
| `capabilities-unknown-key` | `capabilities` 里出现 20 个已知子键之外的名字(如早已移除的 `tracing`) | 删除 |

## 真实仓库 dry-run 汇总

基线:4.35.0 + 5.0 阶段 0,2026-12-31。两次运行报告逐字节相同。

| 项 | 数 |
|---|---|
| 扫描文件 | 302(含调用点 89,会改动 92) |
| `createChatSdk` 调用点 | 560:自动 146 / 部分改写 368 / 仅人工 23 / 无需改 23 |
| 人工清单 | 475 条 |
| 接口方法 | `hook` 39(自动 36)、`flushStorage` 17(自动 11)、`getFocus` 17(自动 8)、`setLlm` 15(自动 13)、`listSessions` 14(全部人工)、`afterRound` 3、`inspectContext` 2 |

人工清单按原因:`capabilities-non-literal` 357(e2e 里 `capabilities: MIN_CAPS` 一类)、`non-literal-arg` 23、`unrecognized-receiver` 23、`unparseable` 22、`api-needs-rewrite` 12、`budget-without-automation` 8、`api-semantic-change` 8、`foreign-spread` 7,其余各 1–4 条。

按来源(只数 `createChatSdk` 调用点):e2e 461 个(自动 73 / 部分改写 365 / 仅人工 23 —— 大量用共享常量,可自动的少);examples 31 个(自动 30);文档 65 个(自动 42,23 个已是新写法或无需改);其它 3 个。

全量验证(把 302 个文件拷到临时目录落盘):再跑一遍零改动;改写后的 ts / js 文件全部能重新解析;逐文件比对改写前后的注释数量,零变化。

## 已知限制

- **不改缩进**:被搬动的多行对象内部保留原缩进,嵌套层级变深后会浅两格。迁移后跑一次格式化工具即可。
- **不追变量**:第一个实参是变量时不去找它的定义。e2e 的 `createChatSdk(baseOpts(stub))` 形态要手工迁。
- **文档片段**:含 `{ ... }` 占位的示意代码无法解析,只能手工改。本仓库有 22 处(1 处在 `doc/persistence-schema.md`,其余在集成 skill 的参考文档)。
- **接收者白名单很窄**:只认名字以 `sdk` / `agent` / `chat` / `instance` / `pg` 结尾的标识符,或 `.__sdk`;别的变量名故意不动,宁可多一条人工项。

## 夹具

`fixtures/in`(输入)、`fixtures/out`(期望输出,逐字节比较)、`fixtures/expect`(dry-run 报告断言),共 11 组:

| 夹具 | 覆盖 |
|---|---|
| 01 basic | 字面量键、简写属性、前导注释、行尾注释、`as any` 实参 |
| 02 merge | 并入实参里已有的目标对象、方法简写 |
| 03 rewrite | 全部改写规则(第「自动处理什么」表) |
| 04 manual | 每一种人工清单原因各至少一例 |
| 05 presets | `...presets.x` 改写成函数形态 |
| 06 api | 接口方法改名的各种接收者 |
| 07 component | `.vue` 的 script 块;模板里的同名文字不动 |
| 08 docs | `.md` 围栏代码块;无法解析的片段进人工清单 |
| 09 combination | 组合优先级(`capabilities.X:false` 恒赢、预算键、`dom` 合并、已是新写法零改动) |
| 10 comments-rewrite | 改写路径上前导注释跟着属性走,且不被复制 |
| 11 no-prototype-keys | `toString` 等原型方法不被误认成待改名的接口 |
