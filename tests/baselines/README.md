# 模块级通过数基线(tests/baselines)

> v5-api-config-redesign 任务 0.5(design D9「功能不减的证明」第 ② 项)。

## 为什么要按模块记

迁移全部测试(selftest 150 模块 / e2e 47 模块)时,「断言总数不低于基线」证明不了功能不减:模块内删掉 20 条、别处补回 20 条,总数不变。
所以把**每个模块的通过数**存成下限,迁移后逐模块比较。

## 文件

| 文件 | 内容 | 采集方式 |
|---|---|---|
| `selftest-modules.json` | `{ "sec-01": 32, … }` 150 个模块的通过数(自然序 sec-02 < sec-10 < sec-100) | `SELFTEST_MODULE_BASELINE=tests/baselines/selftest-modules.json npm test` |
| `e2e-modules.json` | `{ "systemprompt": 39, … }` 47 个模块的通过数(字典序) | `E2E_MODULE_BASELINE=tests/baselines/e2e-modules.json npm run test:e2e`(先 `npm run build`) |
| `module-deltas.json` | 语义翻转的模块登记的差异;初始 `{}` | 手工维护 |

两个 runner 在没设环境变量时只打印模块行(`[selftest:sec-01] 32 passed, 0 failed` / `[e2e:systemprompt] 39 passed, 0 failed`),设了才落盘。
落盘的 JSON 键有序、无重复;有失败断言时仍会写,但 stderr 提醒别拿它当迁移下限。

当前基线取自 4.35.0 + sec-154 / sec-155(2027-01-02):selftest **5285 条 / 150 模块**(148 个旧模块合计 4883 + sec-154 的 29 条 + sec-155 的 373 条);e2e **1567 条 / 47 模块**。4.36.0 发布时刷新(`contextOptions:false` 缺陷修复:sec-155 +4、agent-compression +8)。

## 怎么比

```bash
node scripts/check-test-counts.mjs --floors   # 只做下限:实跑 npm test + test:e2e(约 15 分钟,不跑 browser)
node scripts/check-test-counts.mjs --run      # 发布门禁:静态对账 + 三套实跑 + 下限
```

规则(`scripts/check-test-counts.mjs` 头部注释同款):

- 某模块通过数**低于**基线,且没在 `module-deltas.json` 登记 → 判红,打印差了多少
- 基线里有、本次没有的模块(被删 / 改名)→ 判红,除非登记了差异
- 登记过的模块:通过数低于登记的 `to` 仍判红(登记说降到 38 就不能是 37);`from` 必须等于基线值,`to: 0` 表示模块已删除
- 本次多出来的模块(新加的)只提示不判红;刷新基线后收进来
- 模块通过数之和 ≠ 汇总行 → 解析警告(模块行有漏解析时先在这里暴露)

### module-deltas.json 结构

```json
{
  "selftest:sec-15": { "from": 40, "to": 38, "reason": "两条 getFocus 断言合并为 getFocuses 一条" },
  "e2e:old-module": { "from": 12, "to": 0, "reason": "拆进 a.mjs 与 b.mjs,基线刷新后移除本条" }
}
```

迁移完成后统一刷一次基线(两条采集命令)并把 `module-deltas.json` 清空。

## browser 套件为什么没有模块级基线

- Playwright 的 line / list reporter 输出不是「每个 spec 文件通过了几条」的形式(按 test 逐条打印,`--reporter=line` 末尾只有总数);
  要做需要 `--reporter=json` 再按 `file` 归并,而 spec 里存在**动态生成的用例**(CLAUDE.md:「总数以实测为准,勿手工维护逐 spec 计数」),
  每 spec 的条数随夹具变化,拿来当下限会误报。
- 该套件须独占运行且耗时(并行 4 分片约 1.5 分钟,但与 selftest / e2e 并发会互相干扰),不适合放进 `--floors` 的常规循环。
- 总数下限仍由 `--run` 的 browser 维度守着(`(\d+) passed`);5.0 迁移的 browser 验收走功能矩阵(任务 0.3)+ 真机点验。

若将来需要,可在 `scripts/check-test-counts.mjs` 的 `SUITE_CMDS.browser` 上补 `--reporter=json` 的按文件归并,复用同一套 `checkFloors`。
