# Design

## Context

动机见 proposal.md「Why」。本节只列塑造方案的事实(2026-12-23 勘察,均已对源码或实测核实):

- **归因缺陷的形状**:`withStallTimeout`(`src/core/utils/stallTimeout.ts:67-94`)在排定时器时已经算出 `raceMs = min(间隔阈值, 距截止剩余)`,却在回调里用 `Date.now() >= deadline`(`:81`)重新决定抛哪种错误。定时器时钟与 `Date.now()` 是两个时钟源、毫秒粒度各有舍入,定时器可以早于 deadline 所指的墙钟整毫秒点火。
- **调用面很小**:唯一调用方是 `createAgent.ts:702`;`withStallTimeout` / `StreamStalledError` / `StreamMaxDurationError` 都不经任何入口导出,`types/*.d.ts` 只在 `streamMaxDurationMs` 的 JSDoc 里提到错误名。消费方 catch(`createAgent.ts:715-719`:abort 底层流、`llmCallFailures` 计数、按类型留痕、上抛)不需要动。
- **实测**(Node v24.21.0,临时脚本直接 import 源码,不入库):
  - 现状,同 sec-69 参数 `drip(10), ms=0, maxMs=100` 跑 200 次,误判 4 次(点火于第 99 / 100ms);修法原型 200/200。
  - 慢时钟(`Date.now` 以 1/10 速推进)下,现状三例全部确定性误判或保持:R1(首 chunk 永不到达,`ms=0, maxMs=60`)→ Stalled;R2(吐一个 chunk 后永挂,`ms=5000, maxMs=60`)→ Stalled;R3(同流,`ms=60, maxMs=5000`)→ Stalled。修法原型:R1 / R2 → MaxDuration,R3 → Stalled。
- **体积阈值三处重复**:size-check 的 `limits` 表、`tests/e2e/headless-subpath.mjs:112`(写死 800)、`tests/e2e/legacy-subpath.mjs:77`(写死 3350)。实测余量:headless 334 字节、CSS 0.7KB、ESM 10KB、UMD 11KB、legacy 的 e2e 阈值 2.6KB。`tests/size-check.mjs:8` 的注释写的是「当前基线 + ~10% 余量」。
- **文档体积数字**:7 个文件 23 行 34 个数字,三个时代的值并存(清单见 D3)。另有 `.claude/commands/test-all.md` 预期表停在远古计数(`npm test 631 passed`、`test:size 4 passed`),`page-agent-sdk-release` skill 的步骤 4 不含 `test:size`。
- **OpenSpec CLI 2.2.0 不认 legacy 单文件主 spec**:`openspec show page-agent-core --type spec` 报 not found;对它写 MODIFIED 增量,`openspec validate` 提示归档会拒绝(target spec does not exist)。该文件 65 条 requirement、0 个 scenario,自 2.37.0 起未再更新。
- **先例**:同仓库 `scripts/check-test-counts.mjs` 在 2026-09-09 把「计数同步」从人工约定变成机械检查,思路可直接平移到体积数字。

## Goals / Non-Goals

**Goals:**

- 超时类型成为输入的纯函数:同样的流、阈值、上限,每次运行抛同一种错误。
- 用会在旧代码上确定性变红的用例锁住这个修复,取代「重跑两次全绿」。
- 体积阈值只剩一处定义,并恢复到注释里写的余量策略。
- 文档里的体积数字不再靠人记:漂移在发布门禁可见,修正是一条命令。
- 公共面零变化(patch)。

**Non-Goals:**

- **bundle 瘦身**。4.7 已拍板「全量 vendor 优先于精选降级」;本设计只把余量恢复到策略水平,不重开那个决定。
- **单调时钟 deadline**。循环头的墙钟检查(`remain <= 0`)保留。系统时钟回拨会延长单次流的总时长,前跳会提前截止 —— 真实环境未见报告,登记 deferred。
- **启动闸并入总时长**。`createAgent.ts:645-667` 里 `stream()` 等响应头阶段的 race 只受间隔阈值约束,与总时长是两段计时,现状语义清晰。
- **主 spec 全量迁入 CLI 布局**。65 条无 scenario 的 requirement 迁入后 `validate --all --strict` 会大面积报红,需要单独补 scenario,是独立的文档债;本 change 只手工修正它那两句体积数字(见 D4)。
- **维护者文档的全面普查**。只修本 change 直接触及的两处门禁文档。

## Decisions

### D1 · 归因前移到「排定时器时」:本轮 race 受谁约束,到点就是谁

```ts
const remain = deadline - Date.now()
if (remain <= 0) throw new StreamMaxDurationError(maxMs!)
// 本轮 race 受哪个约束收口,排定时器时就定死;勿在回调里重读时钟比对 deadline
const byDeadline = !(ms > 0) || remain <= ms
const raceMs = byDeadline ? remain : ms
const timeout = new Promise<never>((_, rej) => {
  timer = setTimeout(() => rej(byDeadline ? new StreamMaxDurationError(maxMs!) : new StreamStalledError(ms)), raceMs)
})
```

- **为什么不在回调里「更小心地读时钟」**:误判的根源是两个时钟源的粒度不一致。任何到点之后的读数判定,都要在「差不到 1ms」的窗口里做选择,这个窗口本身不可靠。而「本轮 race 由谁约束」在排定时器那一刻是确定的:间隔阈值不小于剩余时间,race 时长就等于剩余时间,到点即截止;否则 race 时长等于间隔阈值,到点即停滞。
- **被否决的备选**:到点时若墙钟已越过截止就报 MaxDuration、否则看约束。它只对「间隔约束的 race 期间时钟大幅前跳」这一种病态场景给出不同结果,且给的是错的 —— 流实际只过了 60ms,文案却称「总时长超限 5000ms」。
- **接受的行为边界**(仅限时钟被扰动的场景):① 截止约束的 race 改按真实经过时间触发,时钟回拨不再让单次流多跑;② 间隔约束的 race 期间时钟前跳越过截止,由 MaxDuration 变为 Stalled。两种错误都是 408 不重试、abort 底层流、上抛,处理路径不变。
- **不动的部分**:循环头的截止检查、`waitedMs` 语义(记录的是阈值或上限值,不是实测)、透传条件、消费方 catch 与留痕。修后 debugLogs 的 `stage: 'stream_max_duration'` 成为确定性归因。
- **不补 `Math.ceil`**:截止约束的 race 可能早于 deadline 不足 1ms 触发,在 30 分钟上限下可忽略;补了会把到点判定重新耦合到时钟读数。

### D2 · 回归用例用慢时钟制造确定性红

原断言只有约 2% 概率失败,锁不住修复。新用例把 `Date.now` 换成以 1/10 速推进的桩(sec-69 里 `globalThis.fetch` 已有同款桩法),让「到点时时钟读数远未到截止」必然发生:

| 用例 | 流与参数 | 现状 | 修后 |
|---|---|---|---|
| R1 | 首 chunk 永不到达,`ms=0, maxMs=60` | Stalled,红 | MaxDuration |
| R2 | 吐一个 chunk 后永挂,`ms=5000, maxMs=60` | Stalled,红 | MaxDuration |
| R3 | 吐一个 chunk 后永挂,`ms=60, maxMs=5000` | Stalled | Stalled(反向不误判) |

- 桩窗不超过 60ms,`finally` 还原。R1 / R2 各两条断言(是 MaxDuration、`waitedMs` 等于上限),R3 一条(是 Stalled 且不是 MaxDuration)。
- **为什么用慢时钟而不是冻结时钟**:慢时钟下时间仍单调前进,同进程里其他读 `Date.now` 的代码只是看到变短的时间差;10 倍裕量下,定时器晚点火 10 倍才会让判定翻转。
- 原有的 `dripForever(10), 0, 100` 断言保留不动:修后它自身就是确定性的。

### D3 · 体积真相源:一张阈值表 + 一个注册表 + 一个薄脚本

| 模块 | 角色 |
|---|---|
| `tests/size-budget.mjs`(新) | 数据与纯函数,无副作用:`PRODUCTS`(id / 文件 / 阈值 / 说明)、`DOC_SITES`(文件 / 定位正则 / 目标)、`limitBytes(id)`、`measure(file, metric)`(raw 或 gzip)、`formatSize(bytes)`、`checkDocSite`、`applyDocSite`、`assessHeadroom(size, max)` |
| `tests/size-check.mjs`(改) | 薄 CLI:逐产物断言 + 余量 + 预警;文档对账;`--write-docs` 原子写回 |
| `tests/e2e/size-budget.mjs`(新) | 纯函数与注册表的行为测试 |
| e2e `headless-subpath` / `legacy-subpath` | 阈值改为 `limitBytes('headless' / 'legacy')`,过期日志文案同步 |

**阈值重校**(策略:实测 × 约 10%,向上取整到整数单位):

| 产物 | 实测(4.29.1 构建) | 现阈值(余量) | 新阈值(目标) |
|---|---|---|---|
| headless | 799.7KB | 800KB(0.3KB) | 880KB |
| ESM | 1341.7KB | 1.32MB(10KB) | 1.45MB |
| UMD | 1094.8KB | 1.08MB(11KB) | 1.20MB |
| IIFE | 2274.2KB | 2.45MB(235KB) | 2.45MB,不变 |
| legacy | 3347.4KB | 3.55MB(288KB);e2e 另有 3350KB | 3.60MB,单一阈值 |
| CSS | 88.3KB | 89KB(0.7KB) | 98KB |

表中是新阈值的目标值。实施时在修完 bug、`npm run build` 之后,以当次实测按同一策略定稿(修复本身会给各产物加几十字节)。legacy 的 e2e 断言从 3350KB 放宽到单一阈值,断言意图(「意外依赖被拉入」)不变,10% 余量仍能拦住任何量级可观的依赖。

**贴线预警**:余量低于 3% 输出预警,不改退出码。重校之后这条线离上限还有约 7% 缓冲,预警出现时离红尚有距离,但足以提醒下一次发布前重校。

**文档注册表**(21 行 30 个数字;主 spec 不在内,见 D4):

| 文件 | 行(快照) | 目标产物 |
|---|---|---|
| README.md | 112 | esm, iife |
| README.md | 575–579 | esm / umd / iife / headless / legacy |
| README.md | 601 | headless, esm |
| README.zh-CN.md | 107 | esm, iife |
| README.zh-CN.md | 584–588 | esm / umd / iife / headless / legacy |
| README.zh-CN.md | 610 | headless, esm |
| CLAUDE.md | 213 | headless, esm |
| doc/usage-guide.md | 111 | headless, headless(gzip), esm |
| doc/usage-guide.md | 123 | legacy |
| doc/usage-guide.en.md | 89 | headless, headless(gzip), esm |
| doc/usage-guide.en.md | 101 | legacy |
| skills/page-agent-sdk-integrate/SKILL.md | 23 | iife |
| skills/page-agent-sdk-integrate/SKILL.md | 28 | legacy |

规则:

- **定位靠文案不靠行号**:每个注册位是一条正则,里面按序出现的「数字、分隔、单位」三元组与 `targets` 一一对应。
- **对账是严格相等**:文档里的数字与单位(忽略分隔)必须等于 `formatSize(实测)`。规则是达到 1MB 取一位小数的 MB,否则取整到 10KB;gzip 同规则。粗粒度取整让小改动不触发失败,数字跨过取整边界才需要写回。
- **失配即红**:正则必须在文件中恰好命中一次。命中零次(文案被改写)会让守卫静默失效,这是最需要防的失败形态。
- **写回只动三元组**:分隔的有无、加粗等排版由原文保留;任一注册位失配则一个文件都不写。
- **gzip 取实测**:`zlib.gzipSync`,随 Node / zlib 版本有小幅波动,取整到 10KB 后通常不变。
- **为什么不手改一遍了事**:手改只能修这一次。数字已经历 2.36 → 4.7 → 4.29 三个时代而没人发现,阈值注释里的策略也被逐版「抬一点」吃光。失败信息直接给出 `--write-docs` 命令,修正成本是一条命令。

### D4 · legacy 主 spec 的体积句分两处落地

MODIFIED 增量无法归档(见 Context),所以:规格层面在 `bundle-size-budget` 新增 requirement「headless 产物体积以预算阈值为准」承接;`openspec/specs/page-agent-core.md` 里「headless 子路径」requirement 的两句用 tasks 里的手工同步任务改掉。改法是引用式表述(指向预算门禁阈值与 README 产物表),不再内嵌字面数字,之后不会再过期。

### D5 · 门禁文档同步的最小集

- `CLAUDE.md`:发布顺序里 `npm run test:size` 一项补「含文档体积对账,漂移先 `--write-docs`」;体积知识点改为指向 `tests/size-budget.mjs` 与重校策略;`:213` 那行由写回自动更新。
- `.claude/commands/test-all.md`:预期表去掉硬编码计数(指向 CLAUDE.md 与 `check-test-counts.mjs`),并补齐现有门禁项。
- `page-agent-sdk-release` skill 步骤 4:补 `npm run test:size`。不发这一步,文档对账就不会在发布时被跑到,机制等于没上。

## Risks / Trade-offs

- [文档对账给 `npm run test:size` 增加一个失败面] → 失败信息指明文件、文档值、实测值和修正命令;严格相等配粗粒度取整,只有跨取整边界才需要写回。
- [`--write-docs` 会改动公开发布的 README] → 只替换三元组;e2e 钉住「分隔与加粗保留」;实施时 `git diff` 人工过目数字之外零改动。
- [阈值放宽后拦截力下降] → 仍是约 10%,任何达到这个量级的膨胀照红;3% 预警提前提示。
- [legacy 主 spec 的手工同步被遗忘] → tasks 显式列任务,并在门禁段加一条归档前检查。
- [慢时钟桩影响同进程其他代码] → 桩窗不超过 60ms,`finally` 还原,时间单调前进。
- [修复带来的行为边界] → 只出现在时钟被扰动或毫秒截断的窗口,两种错误的处理路径一致;已在 D1 列明。

## Migration Plan

无配置迁移、无数据迁移、公共面零变化,发 patch(4.29.2)。实施顺序有依赖,不能调换:

1. 修 `stallTimeout.ts` + sec-69 回归用例。
2. 建 `tests/size-budget.mjs` 与新 e2e;`size-check.mjs` 和两处 e2e 改为引用。
3. `npm run build`(含修复的产物)→ 按当次实测定稿阈值表。
4. `node tests/size-check.mjs --write-docs` 写回文档;`npm run test:size` 转绿。
5. 计数同步与 CHANGELOG、CLAUDE.md、门禁文档;全量门禁。

回滚:单个 commit 整体 revert,没有需要回退的持久化状态。
