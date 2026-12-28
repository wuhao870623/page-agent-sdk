# Proposal

## Why

2026-12-28 对 agent 长短期记忆架构做检查(短期 = 会话内上下文/压缩/工作记忆,长期 = 会话快照持久化与恢复),三处**已用探针复现**的缺陷 + 两处影响有效性的设计缺口:

1. **跨轮摘要的 LLM 前缀缓存在历史被截断后越界复用**(`composables/useContextManager.ts:118-127, 263-278`):`cacheCovers` 只比对 `min(coveredCount, keys.length, older.length)` 轮;`llmCache.coveredCount > older.length` 时(cutoff 后历史变短,如 `editAndResend` 删掉多轮后只剩更少轮次)仍走 `coveredCount >= n` 分支整段复用旧摘要 → 摘要描述已不存在的旧轮。探针:10 轮首压缓存覆盖 7 轮 → 截断到 5 轮后,压缩摘要仍输出 `covered=7` 的旧缓存内容(实际 older 仅 2 轮)。
2. **workingMemory 的捕获大半失效**(`harness/workingMemory.ts:79-118`):CAPTURE_TOOLS 列了 `read/query_data/search_data`,但 `query_data`/`search_data` 的 schema 没有 `jsonPath` 参数、结果是 JSON(`{"matched":…,"results":[{"path":…}]}` 或 `{"matched":…,"results":[{"path":…,"value":…}]}`)、不含 `@ path` 前缀 → 这两类工具**永远捕获不到**;多路径 `read({jsonPaths})` 被记为 `(root)`;hash 正则 `content.match(/hash=…/)` 取**首个**匹配,数据载荷里出现 `hash=…` 时先于结果尾部的真实 `(hash=…)` 被捕获(探针:read 返回 `"hash=decoy123" … (hash=real456)` → 记成 decoy123;write 的「新 hash=」同形)。文档与注释宣称的「read/query/search 定位 + hash」仅单路径 read 成立。
3. **长期 `memory` 的持久化是半截链路**(`sdk/createChatSdk.ts:1999-2007, 2379`、`sdk/sessionLifecycle.ts:131-194, 249`、`createChatSdk.ts:1621-1622`):`persistRuntime` 不写 `memory`;只有传了 `options.memory` 的初始化与 `switchSession` 才写 `memory` kind;而 `applySnapshot` 又在 `options.memory` 存在时忽略它;`sdk.setMemory()` / `refreshMemory()` 完全不落盘。探针:无 `options.memory` 时 `setMemory('LTM_RUNTIME_SET')` → `switchSession()` 后为 `''`、切回原会话仍为 `''`、backend 无 `memory` kind 键;文档 `persistence-schema.md` 却写 memory「每轮 / 启动」落盘。结果:持久化的 `memory` 在常规路径(带 options.memory)是只写不读,`setMemory` 动态更新在切会话/刷新时静默丢失。
4. **关键词召回对中文基本无效**(`composables/contextIndex.ts:16-23`):`tokenize` 按非字母数字汉字切分,整段无标点中文(默认 locale 的常态)被当成**一个 token**;`hay.includes(kw)` 只有整句原样出现才命中。探针:`tokenize('导航栏的颜色是什么')` → `['导航栏的颜色是什么']`,召回 0 条;带空格才命中。`enableRecall` 默认 true、`aggressive/complex` 预设加大 topK,实际收益接近零。
5. **`memory`(长期指令)段不在系统预算 pin 集合**:`createAgent.ts:394` 的 `PIN_SEGMENT_NAMES` 含 mission/workingMemory/intentGuard/resumeNotice/pageContext/hostNotice/proposalNotice/actionNotice,不含 `memory`;系统段超 25% 窗口时非 pin 段按 token 从大到小 drop,长 memory(如 RAG 资料)或超大 schema 挤压预算时会被静默丢弃(已有 `lastSystemSegments` 可观察,但无人兜底)。

同批检查还确认了一批**已在 `openspec/deferred.md` 登记的既有项**(不在本 change 重复修):mission `setMission({})` 清空不落盘(deferred 持久化 #1)、checkpoint restore 不重置乐观锁基线(数据写链 #7)、PIN 缺 focus/resourcesPin(目标漂移 #3)、累积摘要只增不减(上下文 #4)、applySnapshot 无结构校验(持久化 #2)、多标签页同会话分叉(持久化 #5)、quota/evicted/degraded 静默(持久化 #4)、switchSession 补 persist 不含 messages/todos(持久化 #7)、hydrate 合并非替换(vfs 种子复活,P1-6)、单条巨型消息三层不可裁(上下文 #3)、recall 与 mission 无交叉校验(目标漂移 #4)、长任务无完成检测(目标漂移 #1)、checkpoint/persistRuntime 每轮全量深拷贝与 JSON round-trip(性能 #2/#3)、`maxMemoryRounds` 默认值文档漂移(`context-management.md` 写 50,代码 30,见 §What Changes 第 6 条本文修正)、中文门禁正则(en-US 第二期,deferred 2026-12-28)。跨会话长期记忆 store 属「记忆分层 ❌ 不做」(deferred 2026-12-24 段),本次不改方向;本 change 只把现有「会话级 memory 持久化」修成名副其实。

## What Changes

1. **摘要缓存边界(`useContextManager.cacheCovers`)**:缓存仅当 `coveredCount <= older.length` 且全部覆盖轮签名逐位匹配时可用;否则丢弃(置 null)按首次触发重建(index 模板 + 后台 LLM 刷新)。无需新 API、不依赖调用方通知(宿主可直接改 `sdk.messages`,签名校验仍是唯一可靠依据)。
2. **workingMemory 捕获修复**:
   - `query_data`/`search_data` 从 JSON 结果解析 `results[].path`(批量 queries 嵌套);
   - 多路径 `read({jsonPaths})` 逐路径记录(用 args.jsonPaths;hash 为整表 hash 仍记这些路径);
   - hash 提取取**尾部标记**(锚定 `(hash=…)` / `(新 hash=…)` 结尾,或最后一个匹配),不被数据载荷里的伪 `hash=` 抢;
   - `restore` 对 `lastHashes` 同样做 LRU 上限(≤10,防篡改/旧版快照膨胀);
   - `setData` 替换主数据后清空 workingMemory 的 locatedPaths/lastHashes(旧路径/旧 hash 已失效);checkpoint restore 后清 `lastHashes`(bind 已回退,旧 hash 失配)。
3. **`memory` 持久化闭环**:
   - `persistRuntime` 写入 `memory` kind(capabilities.memory 开启时,值为当前解析文本 `memoryMw.get()`;空串也写以覆盖旧值);
   - `switchSession` 切走前同样落盘当前会话 memory(去掉 `if (options.memory)` 限制;`options.memory` 仍优先在恢复时覆盖快照);
   - `setMemory` / `refreshMemory` 更新后落盘(异步函数求值完成 `.then` 落盘;失败保留当前值);
   - `applySnapshot`:`!options.memory` 时按 `snap.memory` 恢复(含空串清空);`options.memory` 存在时以选项为准(现状保持);
   - 文档同步(`persistence-schema.md` / `context-persistence.md` 写清写入时机与优先级)。
4. **中文召回分词**:`tokenize` 保留拉丁/数字按词切分的既有行为;连续汉字串改为**字二元组**(长度 ≤2 的整串保留、>2 的滑窗 bigram)并同样过停用词表;召回命中率恢复(默认 locale 下 `enableRecall` 不再是空转)。既有 tokenize 断言同步更新(新增中文用例)。
5. **`memory` 段进 `PIN_SEGMENT_NAMES`**:长期指令与 mission/workingMemory 同级,系统段超预算时不被 drop(focus/resourcesPin 仍按既有 deferred 条目处理,不夹带)。
6. **文档对齐**:`context-management.md` / `.en.md` 两处 `maxMemoryRounds` 默认值 50 → 30(与 `createChatSdk.ts:112` 及 `context-persistence.md` 一致);workingMemory 能力描述与实现对齐(第 2 条修完后「read/query/search 定位」才成立);`persistence-schema.md` memory 行写入时机按第 3 条改准。

## Capabilities

### New Capabilities

- `memory-architecture-integrity`: 长短期记忆链路的数据完整性 —— 跨轮摘要缓存只复用仍覆盖当前历史的已校验前缀;工作记忆捕获真实定位与准确 hash 并在数据替换/回退后失效;会话级 `memory` 运行时可持久化并在切会话/刷新后往返;中文关键词召回有效;长期指令段不被系统预算裁剪。

### Modified Capabilities

(无。既有核心行为语义不变,对 `page-agent-core` 等 legacy 主 spec 不写 MODIFIED 增量,按归档注记走 ADDED 新能力。)

## Impact

- **代码**:`src/core/composables/useContextManager.ts`(cacheCovers 边界);`src/core/harness/workingMemory.ts`(捕获解析 / hash 锚定 / restore 上限 / clear 出口);`src/core/sdk/createChatSdk.ts`(persistRuntime/switchSession/setMemory/refreshMemory/applySnapshot memory 接线、setData 清 workingMemory、checkpoint restore 清 hashes、PIN_SEGMENT_NAMES 增 memory、`createAgent.ts` 常量);`src/core/composables/contextIndex.ts`(tokenize 中文 bigram)。
- **公共面**:无新增配置项、无类型变化。行为变化:无 `options.memory` 时 `setMemory` 值跨切会话/刷新保留(修复前丢);中文查询召回可能命中更多旧轮;`memory` 段超预算不 drop。按 semver 属修复(不破坏既有语义,带 options.memory 的优先级不变)。
- **测试**:
  - selftest:`useContextManager` 截断后摘要不引用已删轮 + 前缀扩展仍复用 + 签名变更丢弃(sec-146 扩展或新 sec-151);workingMemory 捕获(query/search/多路径/hash 伪值/恢复上限/清空);tokenize 中文 bigram + 召回命中;memory 持久化(用 createSessionStore 或 e2e 测,selftest 触不到 createChatSdk 顶层则 e2e 补);
  - e2e(storage/session 相关):`setMemory` → `switchSession` → 切回 → 刷新新实例恢复;`options.memory` 优先级不变;`memory` 段超预算不 drop(inspect().systemSegments dropped 标记)。
  - 计数同步(CLAUDE.md / README / CHANGELOG 计数行按实施后真值更新)。
- **风险**:缓存丢弃更保守 → 极端截断场景首次压缩回退索引模板,后台刷新后恢复 LLM 摘要(质量一过性降级,可接受);中文 bigram 召回可能引入误召回(限 topK,且 prompt 有「可能相关」措辞),selftest 加精度用例;`setMemory` 后切会话现在保留值,若宿主原依赖「切会话自动清」需改用 `setMemory('')`(文档注明)。
- **不做**:mission 清空持久化、checkpoint 基线重置、PIN 缺 focus/resourcesPin、跨会话长期记忆 store、en-US 第二期门禁正则等已登记 deferred 项;`setData` 清 workingMemory 之外的 focus/mission 联动不在本 change。
