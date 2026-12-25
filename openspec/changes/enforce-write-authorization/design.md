# Design

## Context

动机见 proposal.md「Why」。塑造方案的事实(2026-12-24 核对):

- **三份路径提取**:`permissions.ts:73-85` 与 `focus.ts:48-60` 各有一个 `extractScopes`,只看 `jsonPath` / `path` / `patch.jsonPath` / `patches[].jsonPath`;`componentLock.ts` 里另有一个 `extractWriteScopes`;`subagent.ts` 的路径守卫用第四个 `extractWritePaths`。四份都不看 move 的 `value`(目标路径)。
- **写标注的重读**:`isWriteCapableTool`(`subagent.ts:261-270`)是单一入口,但 `componentLock.ts:218-221` 与 `writeGate.ts:32` 各自用 `as any` 重取了一遍;读工具没有标注,只有 `permissions.ts:20-29` 的两张手工名单。
- **permissions 的求值**:`decideAccess` 是 first-match-wins 的 glob 匹配,单星隔段、双星跨段;无路径的整体写被归一成根 scope `''`。
- **读侧没有任何过滤**:`read` / `query_data` / `search_data` / `history_data` / `diff_data` 都是 dataOps 里的纯函数组装回执,permissions 中间件只能在调用前放行或拒绝。
- **聚焦守卫**(`focus.ts:320-339`)只处理 `write`、`draft_commit` 和 `eval_script`;`restore_data` 在 `dataOps.ts:1384` 标了写,但守卫不看。
- **代码字段守卫**(`componentLock.ts:243-262`)用「等于或 `codePath.` 后缀」判命中;它上面有一个 `EXCLUDED_WRITE_TOOLS` 集合把 `resource_*` 与 `dom_*` 排除在外。
- **vfs 与组件的对应**:工作副本路径是 `html/<pgId>.<ext>`,组件通过 `__pgId` 对应;`codeAssetMiddleware.ts` 已持有 bind 与 `codeVfsPrefix`,并有 `pgIdFromVfsPath`。
- **数据里已有的占位符机制**:受保护字段在读取时渲染为 `⟦frozen:路径⟧`(`tools/resources.ts`),写入边界再做替换。读侧过滤可以复用同一形态。

## Goals / Non-Goals

**Goals:**

- 路径提取与读写标注各自只剩一处;守卫只做「拿到效果后怎么判」。
- 五条发现各自有从评审复现移植来的回归用例,先红后绿。
- permissions 的读侧过滤不需要改规则语法。

**Non-Goals:**

- **不改 glob 语法与规则求值顺序。** first-match-wins 与 `*` / `**` 的含义保持不变。
- **不把范围匹配换成元素身份。** `writablePaths` 仍按 JSONPath 前缀匹配;按 `__pgId` 跟随元素是另一个题目。
- **不为 vfs 单设范围配置。** vfs 的范围直接由数据侧的 `writablePaths` 推出。

## Decisions

### D1 · 效果描述放在工具定义点,读写都标注

```ts
interface ToolEffect { kind: 'write' | 'read' | 'none'; scopes: string[]; whole: boolean }
describeToolEffect(tool, args): ToolEffect
```

- **声明方式**:工具对象上带一个效果标注(值或 `args => ToolEffect` 函数,条件写沿用现有 `writeCapable` 函数形态的约定)。现有 `writeCapable` 保留为兼容入口,内部折算成 `kind`。
- **缺省提取器**:没有自带提取器的写工具或读工具,用模块里的通用提取器(就是今天四份提取的并集:四种 jsonPath 形态 + move 目标 + restore / draft 路径)。通用提取器只有这一份。
- **读工具也要标注**:`read` / `query_data` / `search_data` / `history_data` / `diff_data` 与 vfs 的读工具各在定义点标 `read`,取代 `permissions.ts` 的两张手工名单。
- **`isWriteCapableTool` 改为建在效果描述之上**:`writeGate`、`componentLock`、`delegateNudge`、`actionGate` 这些既有调用方签名不变,内部不再各自 `as any`。
- **备选(否决)**:在 args 层面做「工具名 → 提取器」的中央注册表。工具名会变(改版重命名)、注册表离工具定义点远,新增工具时照样要记得去登记 —— 与其修四份提取,不如让标注跟着工具走。

### D2 · 守卫迁移对照

| 守卫 | 现状 | 改后 |
|---|---|---|
| permissions 写判定 | 两张手工名单 + 自带提取;整体写归一成根 scope | 效果的 `kind` 与 `scopes` / `whole` |
| 聚焦 strict | 只认 `write` / `draft_commit`,`eval_script` 特判 | 效果的 `scopes`;`whole` 即越界 |
| `writablePaths` 路径守卫 | 自带提取,不看 move 目标 | 效果的 `scopes`;`whole` 即越界 |
| 组件锁写守卫 | `as any` 读标注;`restore_data` 特判;`EXCLUDED_WRITE_TOOLS` 手工名单 | 效果的 `kind`;路径不属于数据 jsonPath 的写工具(vfs、dom、资源)效果里 `scopes` 为空且标明域,不再靠名单排除 |

- **「域」的引入**:vfs 文件路径、宿主 DOM、资源池路径与数据 jsonPath 不是同一个命名空间。效果里给 `scopes` 配一个 `domain`(`'data' | 'vfs' | 'resource' | 'dom' | 'other'`),各守卫只处理自己关心的域。这样 `EXCLUDED_WRITE_TOOLS` 名单可以删掉。
- **迁移纪律**:逐个守卫迁,每迁一个跑一次全量 selftest,行为不变的守卫用表驱动断言锁「新旧判定在既有用例上相同」。

### D3 · permissions 的读侧过滤下沉到 dataOps

- **做法**:dataOps 工厂接受可选的路径策略 `{ canRead(path): boolean }`,由装配层在存在读 deny 规则时注入;读投影、检索、历史、差异在组装回执时按它过滤。
- **为什么不在中间件里做**:中间件拿不到工具内部要返回哪些路径,只能在调用前二选一(放行或整体拒绝)。整体拒绝会让「只 deny 一个子树」的集成方失去整体读,代价过大。
- **过滤的呈现**:整体读里被 deny 的子树渲染成 `⟦denied:路径⟧`,与 `⟦frozen:路径⟧` 同族,模型一眼看出不是真实值;检索与差异直接去掉该路径下的条目;显式点名被 deny 路径的调用(`read({ jsonPath })`、`history_data({ jsonPath })`)在中间件层拒绝,给出「该路径被 permissions 规则禁止」。
- **子 agent 栈**:子 agent 用的是同一批 dataOps 工具实例,策略自然生效;中间件层的显式拒绝由子栈继承 permissions 中间件保证。

### D4 · 整体写怎么判「触及」

- **候选路径**:对 `write({ value })` 与 `merge` patch 的值做一次键路径枚举(深度上限 8、数量上限 4000),每个候选路径连同它的全部祖先逐一对写 deny 规则求值。规则 `secrets.**` 命中候选 `secrets` 与 `secrets.a.b`;规则 `secrets.a` 命中候选 `secrets.a`。
- **超限的保守处理**:枚举超出上限时,如果存在任何具体的写 deny 规则,直接拒绝并引导改用增量 patch。宁可让模型多走一步,也不放过一次无法完整检查的整体写。
- **为什么不是「有 deny 规则就拒绝所有整体写」**:整体 set 是 merge 语义,不触及的键不会被改动;一律拒绝会把最常见的「改个标题」挡掉。

### D5 · vfs 写范围由数据侧的 `writablePaths` 推出

- 子 agent 的 vfs 写(含 `vfs_write` / `vfs_edit` / `vfs_json_patch` / `vfs_rm`)取出文件路径里的 pgId,经 code-asset 中间件映射成组件路径,再按 `writablePaths` 前缀判定。映射不到组件的文件(例如尚未检出的新建)不拦:它不会被提交进任何组件。
- 这个映射只在子 agent 栈里生效;主 agent 本来不持有 vfs 写授权。

### D6 · 代码字段守卫按「触及」判定

- 命中条件从「scope 等于 code 路径或在其之下」扩成三向:scope 在 code 路径之下(改 code 字段本身)、scope 等于 code 路径、code 路径在 scope 之下(写包含它的元素)。
- `whole` 为真的写在存在代码组件时一律拒绝。
- **新建不拦的约定怎么保**:写入目标是数组里等于当前长度的下标(`components.<len>`)或 append,视为新建,放行。判定所需的数组长度从 bind 实时取。

## Risks / Trade-offs

- [收紧会打到依赖过去不严格行为的集成方] → CHANGELOG 的 Changed 段逐条列出「过去能通过、现在被拒」的形态;permissions 默认不启用,未配置的集成方零变化。
- [整体写的键路径枚举有成本] → 上限 8 层 / 4000 条,超限走保守拒绝;常见写只触及个位数的键。
- [读侧占位符可能让模型误以为是值] → 占位符带固定前缀与路径,并在 usage-guide 里说明;与冻结占位符同一形态,模型已见过。
- [效果的 `domain` 是新概念] → 只在守卫内部使用,不进公共类型;不配置 permissions、不用子 agent 的集成方感知不到。

## Migration Plan

无配置迁移。发 minor。建议在 `fix-silent-data-loss` 与 `structure-tool-outcomes` 之后实施,三者改到同一批文件。实施顺序:效果描述模块与标注 → 守卫逐个迁移(机械等价优先)→ 五条纠偏(各自先红后绿)→ 读侧过滤 → 文档。
