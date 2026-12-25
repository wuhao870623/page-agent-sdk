# Proposal

## Why

2026-12-23 项目巡检(4.29.1 发布后的空窗期)暴露两个同根问题 —— **靠人记得去维护的判定和数字都会悄悄失真**,而且失真后没有任何机制报警:

1. **流超时归因靠「回调里重读时钟」,判定不确定**。`withStallTimeout`(`src/core/utils/stallTimeout.ts:81`)的定时器回调用 `Date.now() >= deadline` 决定抛 `StreamMaxDurationError` 还是 `StreamStalledError`。定时器时钟与 `Date.now()` 是两个时钟源、毫秒粒度各有舍入,定时器可以早于 deadline 所指的墙钟整毫秒点火(实测点火于第 99ms,deadline 为第 100ms),此时总时长超限被误报成普通停滞。后果:
   - selftest sec-69 断言「间隔看门狗关闭时总时长上限独立生效」**间歇失败**(2026-11-26 发布 4.29.1 跑门禁首跑 1 失败、重跑两次全绿才定位;本次同参数复测 200 次误判 4 次,当时实测 9 次)。门禁偶发红会训练出「重跑就好」的习惯,真回归会被同样对待。
   - 运行时两种错误都是 408 不重试、处理路径一致,**真实代价是排障归因**:debugLogs 落 `stream_stalled` 而非 `stream_max_duration`,错误文案指向 `streamStallMs`,而该调的其实是 `streamMaxDurationMs`。文案本身还自相矛盾:间隔看门狗关闭时误判产出的是「LLM 流停滞:0ms 无数据…(可调 streamStallMs 放宽或设 0 关闭)」,而阈值明明已经是 0。

2. **体积数字与阈值散落多处,已大面积过期**。
   - **文档**:巡检初看只有 3 处,细查是 **7 个文件 23 行 34 个数字**,并存三个时代的值(2.36 的 333/789KB、4.7 前的 446/963KB、现状 799.7/1341.7KB)—— README 双语产物表与对比表 14 行、`CLAUDE.md` 1 行、usage-guide 双语 4 行(含 gzip)、随 npm 包分发的 `skills/page-agent-sdk-integrate/SKILL.md` 2 行、主 spec `page-agent-core.md` 2 行(含「体积 ≤ 600KB」这条已失实的硬约束)。公开发布的 README 把 headless 写小 44%、主包写小 28%。
   - **阈值**:`tests/size-check.mjs` 注释写「当前基线 + ~10% 余量」,实际余量已被逐版增长吃光 —— headless 799.7KB / 800KB(余 **334 字节**)、CSS 余 0.8%、ESM 余 0.7%、UMD 余 1.0%。阈值还在**三处重复**:size-check、e2e `headless-subpath`(800KB)、e2e `legacy-subpath`(3350KB,实测 3347.4KB,余 2.6KB)。本变更的修 bug 本身就会给各产物加几十字节 —— 不先重校,修完门禁就可能红。
   - **同族**:`.claude/commands/test-all.md` 预期表仍写 `npm test 631 passed` / `test:size 4 passed`(实际 3946 / 6)。

现在做,是因为两处修法都已验证、成本很低,且下一次任何触及产物体积的改动都会先撞上阈值。

## What Changes

- **修 `withStallTimeout` 超时归因**:错误类型在**安排本轮 race 定时器时**按「本轮受哪个约束收口」定死(间隔关闭、或距截止剩余时间不大于间隔阈值 → 总时长超限;否则 → 停滞),回调里不再重读时钟。判定与点火时刻、时钟读数无关;间隔阈值、总时长、透传条件、408 不重试、`waitedMs` 语义零变化。
- **回归用例机制化**:sec-69 新增慢时钟(`Date.now` 以 1/10 速推进)三用例 —— 现状代码下确定性红(实测 R1/R2 误报 Stalled),修后绿;同时钉住反向不误判(间隔约束收口仍是 Stalled)。
- **体积预算单一真相源**:新增 `tests/size-budget.mjs`(阈值表 `PRODUCTS` + 文档注册表 `DOC_SITES` + 纯函数);`tests/size-check.mjs` 与 e2e 两处体积断言全部改从该模块取阈值;阈值按「实测 × 约 10%」统一重校;运行时打印余量百分比,余量低于 3% 给非致命预警;标签里手写的「实测」数值全部去掉(实测由脚本运行时打印)。
- **文档体积数字对账**:`npm run test:size` 把注册表里的 21 行 30 个数字与 dist 实测对账,数值漂移或注册位失配(正则未唯一命中)即红并指出修法;`node tests/size-check.mjs --write-docs` 按同一格式化规则一键写回,保留各文档原有的分隔与加粗风格。
- **主 spec 失实体积句修正**:`openspec/specs/page-agent-core.md`「headless 子路径」requirement 的「体积 ≤ 600KB」与「ESM ~333KB / gzip ~106KB,主包 ~789KB」改为引用预算门禁阈值与 README 产物表,不再内嵌字面数字(该文件是 legacy 单文件布局,只能手工同步,见 Capabilities 说明)。
- **门禁文档同步**:`CLAUDE.md`(发布顺序 + 体积知识点)、`.claude/commands/test-all.md`(预期表去掉硬编码计数)、`page-agent-sdk-release` skill(步骤 4 补 `test:size`)、CHANGELOG、测试计数同步。
- 定级 **patch**(4.29.2):内部修复 + 文档/工具;`withStallTimeout` 与两个错误类不经任何入口导出,公共面零变化。

## Capabilities

### New Capabilities

- `stream-stall-watchdog`: 模型流 chunk 间隔看门狗与总时长上限的超时分类契约 —— 两种超时错误由哪个约束收口决定,与定时器点火时刻无关。
- `bundle-size-budget`: 构建产物体积预算门禁 —— 阈值单一真相源、余量策略与贴线预警、文档体积数字对账。

### Modified Capabilities

(无 CLI 可合入的修改。说明:`openspec/specs/page-agent-core.md` 是 legacy 单文件布局,CLI 不识别 —— 对它写 MODIFIED 增量,`openspec validate` 直接提示归档会拒绝「target spec does not exist; only ADDED requirements are allowed for new specs」。因此「headless 子路径」requirement 里失实的体积句分两处落地:规格层面由上方 `bundle-size-budget` 的 requirement「headless 产物体积以预算阈值为准」承接;legacy 文件里的字面值在实施期手工同步(tasks 显式列出),不再内嵌数字。)

## Impact

- **代码**(1 个源文件):`src/core/utils/stallTimeout.ts`(3 行逻辑 + 注释);消费方 `createAgent.ts:715-719` 的 catch / 留痕不动。
- **测试**:selftest sec-69 增断言;e2e 新模块 `size-budget`(纯函数与注册表);e2e `headless-subpath` / `legacy-subpath` 阈值改引用(断言数不变)。
- **工具**:`tests/size-budget.mjs`(新)、`tests/size-check.mjs`(改)、`tests/e2e-integration.mjs`(注册新模块)。
- **文档**:README 双语、`CLAUDE.md`、usage-guide 双语、`skills/page-agent-sdk-integrate/SKILL.md`、CHANGELOG、OpenSpec 索引与 deferred。
- **不做**(带理由,见 design「Non-Goals」):bundle 瘦身(4.7 已拍板全量 vendor)、单调时钟 deadline、主 spec 全量迁入 CLI 布局(`page-agent-core.md` 自 2.37.0 起未再更新,是独立的文档债)。
