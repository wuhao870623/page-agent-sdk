# Tasks

> 约定:每任务完成即勾选;实施注记直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5 → 6(1–3 互不依赖,可并行;4/5 独立)。本 change 仅规划,待用户说「开始」再实施。

## 1 · 摘要缓存边界

- [x] 1.1 修 `useContextManager.cacheCovers`:`coveredCount > older.length` 或 `keys.length < coveredCount` 时丢弃缓存;循环上界改为 `coveredCount`(D1)。验证:探针 `local/probe-memory-arch.ts` 的 A 组输出「截断后不再命中 covered=7」。
- [x] 1.2 selftest(sec-146 扩展或新模块):① 缓存覆盖 7 轮 → 历史截断到 5 轮 → 下次压缩 strategy 为 `index_summary(llm_background)` 且摘要不含旧覆盖轮;② 前缀扩展(k→n)仍复用 `llm_summary(prefix)+index_tail`;③ 覆盖轮签名变化丢弃缓存;④ 既有 trim/notifyHistoryTrimmed 用例不破。验证:`npm test` 全绿且新增断言。
  - 实施注记:落在新模块 `sec-151` A1–A3;既有 `sec-146` 2.2 五组与 sec-32 全绿。
- [x] 1.3 注记:`editAndResend` 删轮后是否需额外失效?(设计 D1:不新增控制面,签名校验兜底;确认测试覆盖直接改 `sdk.messages` 缩短的路径)。

## 2 · workingMemory 捕获与失效

- [x] 2.1 修 `harness/workingMemory.ts` 捕获:
  - `query_data`/`search_data` 解析 JSON 结果 `results[].path`(批量 queries 展开 ok 项);
  - 多路径 `read({jsonPaths})` 逐路径 `capturePath` + hash 记各路径;
  - hash 用尾部/最后匹配(read `hash=…`,write `新 hash=…`),避免载荷伪值(探针 `probe-wm.ts` 的 decoy 场景转绿);
  - `restore` 的 `lastHashes` 走 LRU 上限 ≤10。
  验证:`local/probe-wm.ts` 五个用例输出预期(query/search 不再 undefined,read decoy→real456,write decoy→realabc)。
  - 实施注记:`extractLastHash` 取最后一个正则匹配;`extractResultPaths` 解析 JSON(单条/批量/搜索);旧 `@ path` 文本分支移除,`sec-38` 用例改为真实 JSON 形态。
- [x] 2.2 失效接线:`sdk.setData` 清 workingMemory(reset);checkpoint restore 清 `lastHashes`(D2;`CheckpointDeps.onRestore?` 内部钩子 + createChatSdk 传 `() => workingMemoryMw.clearHashes?.()`;核对 `types/index.d.ts` 未导出内部类型)。验证:selftest/e2e 各一条(setData 后 inspect/内部 getWorkingMemory 为空;restore 后 lastHashes 空、locatedPaths 保留)。
  - 实施注记:`importData` 同清;公开层经 `core.workingMemoryMw.reset()`(buildCore 外 `_createChatSdk` 作用域拿不到 buildCore 局部);`CheckpointDeps` 在 d.ts 为 `{ [k: string]: any }` 未改动公共类型。e2e `memory-architecture` 覆盖 setData/importData/checkpoint restore。
- [x] 2.3 selftest:workingMemory 捕获全组(query 单条/批量、search、多路径 read、伪 hash、restore 超限、clearHashes);`sec-100` 既有用例不破。

## 3 · memory 持久化闭环

- [x] 3.1 `persistRuntime` / `switchSession` 补 `memory` kind 写入(capabilities.memory 开启时;`options.memory` 不限制写入);`setMemory`/`refreshMemory` 更新后落盘(含异步求值完成后)。验证:`local/probe-memory-arch.ts` B 组:setMemory → 切走切回仍为 `LTM_RUNTIME_SET`,backend 出现 `memory` kind 键,新实例恢复。
- [x] 3.2 `applySnapshot` 恢复语义校准(`!options.memory` 时按 `snap.memory` 恢复,含空串;`options.memory` 优先不变);`resetSession`/`switchSession` 重置口径核对。
  - 实施注记:核对后无需改条件——`switchSession/resetSession` 先 `reset('')` 再 `applySnapshot`(后者仅在 `snap.memory && !options.memory` 覆盖),空串清空已成立;初始化末尾落盘条件扩为 `useMemory && (options.memory || memoryMw.get())`(预挂载 setMemory 也可落盘)。
- [x] 3.3 e2e(storage / session-integrity):① 无 options.memory `setMemory('X')` → switchSession → 切回 → 'X';② 刷新新实例恢复 'X';③ `setMemory('')` 切回仍空;④ options.memory 优先不破;⑤ 有 options.memory 时运行期 setMemory 生效、刷新回选项值(文档口径)。验证:`npm run test:e2e` 全绿。
- [x] 3.4 文档:`doc/persistence-schema.md` §4.4 与字段表写入时机;`doc/context-persistence.md`「存什么」/写入时机表;`doc/usage-guide.md` 与 `.en.md` memory 段一句话(setMemory 持久化 + options.memory 优先);核对中英同步。

## 4 · 中文关键词召回

- [x] 4.1 重写 `contextIndex.tokenize`:拉丁/数字按词、汉字连续串 bigram(≤2 保留整串)、去重、停用词过滤(D4)。验证:`local/probe-recall.ts`:无标点中文召回 1 条、拉丁行为不变。
  - 实施注记:输出用 Set 去重;正则 `/[a-z0-9]+|[一-龥]+/g` 分 run;既有 `sec-32` tokenize 断言保持通过。
- [x] 4.2 selftest:tokenize 用例(纯中文无标点/中英混合/停用词/单字/去重);recallRounds 命中与不命中精度用例;既有 recall/summarization 用例适配并全绿。

## 5 · 长期指令段 pin + 文档默认值

- [x] 5.1 `createAgent.ts` `PIN_SEGMENT_NAMES` 增 `'memory'`(D5)。验证:selftest(或 e2e inspect)构造超预算系统段,`lastSystemSegments` 中 memory.dropped=false 且 system prompt 含 memory 文本;非 pin 段照常 drop。
- [x] 5.2 `doc/context-management.md`(两处)与 `.en.md`(对应两处)`maxMemoryRounds` 默认 50 → 30;workingMemory 能力描述与实现一致;`doc/context-management.en.md` 同步 D4 相关说明(如有)。

## 6 · 收尾

- [x] 6.1 全量门禁:`npm test`、`npm run build && npm run test:e2e`、`npm run test:types`、`npm run test:types-alignment`、`npm run test:exports`;计数同步(CLAUDE.md / README 中英 / CHANGELOG 计数行;`node scripts/check-test-counts.mjs`);`openspec validate memory-architecture-fixes --strict`。
  - 实施注记:selftest **4664 / 0**、e2e **1473 / 0**(新 `memory-architecture` 24 条 + `sec-151` 33 条,sec-38 减 1 条旧形态断言)、browser **204 passed + 1 skipped**、exports 25 / types / alignment / novue / size 25 / counts 一致;文档体积数字已 `size-check --write-docs` 写回(headless 920→930KB)。
- [x] 6.2 归档时把探针结论与实施注记写入 tasks;`openspec/changes/README.md` 索引更新;确认 deferred 里「PIN 缺 focus/resourcesPin」仍留(未夹带)。
