---
description: 全量自测(selftest + e2e + browser + types + exports + size),发布前必跑。
---

# 全量自测

发布前一键跑全部测试门禁。按 CLAUDE.md「发布前必跑顺序」执行。

## 执行

```bash
! npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size && node scripts/check-test-counts.mjs
```

## 预期结果

预期计数以 `CLAUDE.md`「常用命令」与「计数同步」两行为准(随版本演进,勿在此硬编码 —— 曾腐化为远古计数数月无人发现);发布前用 `node scripts/check-test-counts.mjs --run` 实跑取真值对账。

| 测试 | 预期 |
|---|---|
| `npm run build` | dist 四产物 + CSS 构建成功 |
| `npm test` | 全部断言通过,汇总 `==== N, 0 failed ====` |
| `npm run test:e2e` | 全部通过,汇总 `==== e2e: N passed, 0 failed ====` |
| `npm run test:browser` | 全部通过(mock LLM,双协议) |
| `npm run test:exports` / `test:types` / `test:types-alignment` / `test:types-novue` | 退出码 0 |
| `npm run test:size` | 产物断言 + 文档体积数字对账全过(漂移先 `node tests/size-check.mjs --write-docs`) |
| `node scripts/check-test-counts.mjs` | `✓ 计数一致` |

## 失败排查

- **selftest 失败**:看 `src/core/__tests__/modules/sec-NN.ts` 哪个模块的断言挂了
- **e2e 失败**:看 `tests/e2e/<module>.mjs` 哪个模块;通常是 createChatSdk 顶层 API 变动未同步
- **browser 失败**:看 `tests/browser/<demo>.spec.ts`;通常是 mock LLM 脚本不匹配 ReAct 轮次,或 DOM 选择器失效
- **types 失败**:`types/index.d.ts` 与 `src/core/index.ts` 导出不一致
- **size 失败**:产物超阈值(检查是否引入了大依赖)或文档体积数字漂移(先 `node tests/size-check.mjs --write-docs`;注册位失配则更新 `tests/size-budget.mjs` 的 DOC_SITES)

## 全绿后

继续发布流程:`npm pack --dry-run` → 版本号递增 → `npm publish`。
