# bundle-size-budget Specification

## Purpose

npm 包各构建产物(主包 ESM / UMD / IIFE、headless、legacy、CSS)的体积预算门禁:阈值单一真相源、余量策略,以及面向使用者的体积数字与 dist 实测对账 —— 防止产物无意膨胀,也防止文档数字失实。

## Requirements

### Requirement: 体积阈值单一真相源

每个构建产物的体积阈值 SHALL 只定义在一处(体积预算模块);体积监控脚本与 e2e 中的体积断言都从该处取值,SHALL NOT 各自硬编码。任一产物实测字节数超过阈值时,`npm run test:size` SHALL 失败(非零退出码)并指出超限的产物。

#### Scenario: 多处断言共用同一阈值

- **GIVEN** headless 产物的阈值在体积预算模块中为 L
- **WHEN** 分别运行 `npm run test:size` 与 headless 子路径 e2e 的体积断言
- **THEN** 两处都以 L 判定;调整阈值只需改一处

#### Scenario: 超限即红

- **GIVEN** 某产物实测字节数大于其阈值
- **WHEN** 运行 `npm run test:size`
- **THEN** 该项失败、脚本以非零码退出,输出含产物名、实测值与阈值

### Requirement: 阈值余量策略与贴线预警

体积阈值 SHALL 按「最近一次重校的实测 × 约 10% 余量」设定。运行体积监控时 SHALL 为每个产物打印实测值与余量百分比;余量低于 3% 时 SHALL 输出预警,但只要未超限就 SHALL NOT 改变该项判定与退出码。产物说明文字 SHALL NOT 内嵌手写的实测数值。

#### Scenario: 贴线预警不拦发布

- **GIVEN** headless 阈值 880KB、实测 860KB(余量约 2.3%)
- **WHEN** 运行 `npm run test:size`
- **THEN** 该项显示通过并附「余量不足 3%」预警(提示按策略重校),脚本退出码为 0

#### Scenario: 余量充足时无预警

- **GIVEN** 某产物余量 9%
- **WHEN** 运行体积监控
- **THEN** 只打印实测值与余量,无预警

### Requirement: 文档体积数字对账

`npm run test:size` SHALL 把注册表中每一处文档里的产物体积数字(README 双语、使用指南双语、集成 skill、`CLAUDE.md`)与 dist 实测对账。格式化规则:达到 1MB 取一位小数的 MB,否则取整到 10KB;gzip 为对产物做 gzip 压缩后的实测字节数。数字与实测不一致,或注册位在文档中未唯一命中时,SHALL 判失败并指出文件与修正命令。

#### Scenario: 文档数字过期即红

- **GIVEN** README 写 headless 约 446 KB,而 dist 实测格式化后为 800 KB
- **WHEN** 运行 `npm run test:size`
- **THEN** 失败,提示 README.md 该处数字与实测不一致,并给出 `--write-docs` 修正命令

#### Scenario: 注册位被改写后不静默放过

- **GIVEN** 某注册位的定位规则在文档中命中 0 次(文案已被改写)
- **WHEN** 运行 `npm run test:size`
- **THEN** 失败并提示更新注册表

#### Scenario: 数字一致时通过

- **GIVEN** 全部注册位数字与实测一致
- **WHEN** 运行 `npm run test:size`
- **THEN** 文档对账全部通过

### Requirement: 文档体积数字一键写回

`node tests/size-check.mjs --write-docs` SHALL 按对账所用的同一格式化规则,把实测值写回全部注册位,并保留各文档原有的数字与单位间分隔、加粗等排版。写回 SHALL 是原子的:任一注册位失配时不写任何文件并以非零码退出。

#### Scenario: 一键写回

- **GIVEN** README 双语产物表的数字停留在旧版本
- **WHEN** 运行 `--write-docs`
- **THEN** 产物表各数字更新为当前实测(分隔与加粗不变),随后 `npm run test:size` 通过

#### Scenario: 写回时注册位失配

- **GIVEN** 某注册位的定位规则在文档中未唯一命中
- **WHEN** 运行 `--write-docs`
- **THEN** 不写任何文件,非零退出并指出失配的注册位

### Requirement: headless 产物体积以预算阈值为准

headless 精简产物的体积上限 SHALL 等于体积预算门禁为它设定的阈值,取代历史上的固定字面上限(600KB,自 4.7 内置 design-skill 起已失实)。该约束 SHALL 与文档对账一并通过 `npm run test:size` 判定。

#### Scenario: headless 体积约束与文档同时成立

- **GIVEN** headless 产物实测字节数不超过预算门禁为它设定的阈值,且 README 产物表中的体积数字与 dist 实测一致
- **WHEN** 运行 `npm run test:size`
- **THEN** headless 的体积断言与文档对账均通过
