# tool-effect-descriptor Specification

## Purpose

「本次工具调用是读还是写、触及哪些数据路径、是否整体操作」的单一真相源:每个内置工具在自己的定义处声明效果,框架内所有守卫经同一个函数取得。新增一种带路径的写形态或一个新的写工具时,只需声明一次。

## Requirements

### Requirement: 工具效果由定义点声明并经统一函数取得

框架 SHALL 提供唯一的函数,对任意「工具 + 本次参数」返回效果:`{ kind: 'write' | 'read' | 'none'; scopes: string[]; whole: boolean }`。读写类别取自工具定义处的标注;`scopes` SHALL 包含这次调用可能触及的全部数据路径(含 patch 与 patches 的 `jsonPath`、move 的目标路径、restore 与 draft 的路径、eval 的子树、vfs 文件路径、资源路径);能触达数据却没有带任何路径的调用 SHALL 记为整体操作(`whole` 为真)。

#### Scenario: move 的目标路径计入

- **GIVEN** `write({ patches: [{ op: 'move', jsonPath: 'components.0', value: 'archive.3' }] })`
- **WHEN** 取效果
- **THEN** `scopes` 同时含 `components.0` 与 `archive.3`,`kind` 为 `write`

#### Scenario: 整体写记为整体操作

- **GIVEN** `write({ value: { title: 'x' } })` 或 `restore_data({})`
- **WHEN** 取效果
- **THEN** `whole` 为真,`kind` 为 `write`

#### Scenario: 带路径的回退

- **GIVEN** `restore_data({ path: 'components.1' })`
- **WHEN** 取效果
- **THEN** `scopes` 为 `['components.1']`

#### Scenario: 只读与不触数据的工具

- **GIVEN** `read({ jsonPath: 'title' })`、`take_screenshot({})`
- **WHEN** 取效果
- **THEN** 前者 `kind` 为 `read` 且 `scopes` 为 `['title']`;后者 `kind` 为 `none`

### Requirement: 守卫只经统一函数取得效果

框架内依赖「这次调用触及哪些路径」或「这个工具是不是写工具」的守卫与判定 SHALL 只调用上述统一函数,SHALL NOT 自行从参数里提取路径,SHALL NOT 在别处重新读取写标注。覆盖:permissions、聚焦 strict、`writablePaths` 路径守卫、组件锁的写守卫与代码字段守卫、写是否生效的判定、零工具门禁与委派计量的写判定。

#### Scenario: 一处声明,各守卫同时生效

- **GIVEN** 某个写工具新增了一种带路径的参数形态,并在定义处声明进效果
- **WHEN** permissions、聚焦 strict、`writablePaths` 三个守卫各自判定这次调用
- **THEN** 三者都看到了这个路径;守卫本身没有改动

#### Scenario: 不存在第二份路径提取

- **GIVEN** 代码仓库
- **WHEN** 检索框架内对 `jsonPath` / `patches` 的提取逻辑
- **THEN** 只有效果描述模块里有;守卫模块里没有
