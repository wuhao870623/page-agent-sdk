# Proposal

## Why

2026-12 评审核实出五条授权与守卫类缺陷,分属四个功能域,但根因是同一个:**「这次工具调用触及哪些数据路径」没有单一真相源**。逐条点修会出第六个漏网切口。

- **permissions 的路径级 deny 基本不生效**(报告 #2,`harness/permissions.ts:73-102`)。规则只按 args 里的 `jsonPath` 匹配;整体 set 与根 merge 被当作根 scope,只有 `**` 规则拦得住;读写工具名单是手工维护的,漏了 `restore_data`、`resource_update`、`history_data`、`diff_data`。实测:声明 `deny secrets.*` 的集成方,模型一次整体写就覆盖了 secrets,`search_data` / `diff_data` / `history_data` 读侧原样吐出 secrets。
- **`spawn_agent` 自授的 vfs 写工具不被剥离**(报告 #37,`harness/subagent.ts:279-285`)。剥离只认工具上的写标注,`vfs_write` / `vfs_edit` / `vfs_json_patch` / `vfs_rm` 没有。实测:无写授权的子 agent 改写共享工作副本 `html/<pgId>.html`,下一次 `use_html` 委派把它提交进了 `data.code`,绕过代码字段守卫与渲染自检。
- **`writablePaths` 守卫不校验 move 的目标**(报告 #38,`harness/subagent.ts:288-295`)。受限写的子 agent 把元素 move 到授权范围之外的数组,一路放行。
- **聚焦 strict 守卫漏 `restore_data` / `resource_update`**(报告 #47,`harness/focus.ts:38-41,320-339`)。任一焦点生效时,整体回退照常落地,焦点外的组件被洗回旧值且无提示。
- **代码字段恒守卫只匹配 code 路径本身**(报告 #54,`sdk/componentLock.ts:243-262`)。整元素 set、del、`restore_data({ path })`、eval transform 都能绕过「改代码必经委派」。

结构病灶(架构调研核实):

- 路径提取有三份各自独立的实现 —— `permissions.ts:73`、`focus.ts:48`、`componentLock.ts` 里各一个,逻辑相近但不完全相同;
- 写标注在三处靠 `as any` 重新读取(`subagent.ts:263`、`componentLock.ts:218-221`、`writeGate.ts:32`);
- 新增一种带路径的写形态(比如 move)或一个新的写工具时,每个守卫都要单独记得同步。

## What Changes

- **新增统一的「工具效果描述」**:一个函数回答「这次调用是读还是写、触及哪些路径、是否整体操作」。效果由工具定义点声明(带路径的新形态在定义处加一条),四个守卫(permissions、聚焦 strict、`writablePaths`、组件锁与代码字段守卫)全部改为消费它,不再各自从 args 里提取路径或重新读标注。
- **permissions 按实际触达面生效**:整体 set 与 merge 按实际写入的键路径判定;整体回退在存在任何写 deny 规则时拒绝;`resource_update` 纳入;读侧(read / query / search / history / diff)的结果不再包含 deny 路径下的值。
- **子 agent 的写范围补齐**:vfs 写工具补写标注,自授剥离随之生效;带 `writablePaths` 的子 agent 对 vfs 的写入只能落在授权范围内组件的工作副本;move 的目标路径纳入范围校验。
- **守卫口径按「触及」判定**:聚焦 strict 覆盖所有写通道;代码字段守卫把 code 路径的祖先也视为触及(新建元素不拦的既有约定保留)。
- 不新增配置项。定级 **minor**:这些是把既有文档承诺收紧到位,集成方若依赖过去的不严格行为需要知情。

## Capabilities

### New Capabilities

- `tool-effect-descriptor`: 「本次工具调用是读还是写、触及哪些数据路径、是否整体操作」的单一真相源。
- `path-permission-enforcement`: permissions 的路径级规则对任何读写通道都按实际触达的数据路径生效。
- `subagent-and-focus-guards`: 子 agent 写范围与主 agent 的聚焦、代码字段守卫,共用同一份效果描述。

### Modified Capabilities

(无。)

## Impact

- **代码**:新模块 `harness/toolEffect.ts`;`harness/permissions.ts`、`harness/focus.ts`、`harness/subagent.ts`(自授剥离、路径守卫)、`sdk/componentLock.ts`、`harness/writeGate.ts` 改为消费效果描述;`tools/dataOps.ts` 与 `backends/vfs.ts` 在工具定义点声明效果;dataOps 增可选的路径策略钩子(读侧过滤);`sdk/codeAssetMiddleware.ts` 提供 pgId 到组件路径的映射。
- **行为变化(均为收紧)**:过去能通过的越界写现在被拒;permissions 开启时整体读的结果里不含 deny 路径的值。回执文案沿用各守卫现有的 `PATH_DENIED` / `PATH_OUT_OF_SCOPE` / `权限拒绝` / `CUSTOM_CODE_DELEGATION`。
- **测试**:每条发现把评审复现(`local/review-2026-12-23/repro/repro-auth.mts`、`repro-parallel.mts` 等)移植为回归用例,先红后绿;效果描述的表驱动断言。
- **顺序**:建议排在 `fix-silent-data-loss` 与 `structure-tool-outcomes` 之后(三者都动 `dataOps.ts` / `createAgent.ts` / `subagent.ts`,串行避免冲突)。与前两者没有逻辑依赖。
- **不做**:不改 permissions 规则的 glob 语法与 first-match-wins 求值顺序;不把 `writablePaths` 的匹配从 JSONPath 换成元素身份;不为 vfs 路径新增独立的范围配置。
