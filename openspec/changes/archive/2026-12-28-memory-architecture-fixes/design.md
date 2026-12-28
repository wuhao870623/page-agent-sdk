# Design

## Context

动机与探针证据见 proposal.md「Why」。实现事实(2026-12-28 读码核对):

- 摘要压缩:`src/core/composables/useContextManager.ts` 在 llm 模式用闭包 `llmCache { coveredCount, text, keys }` 做前缀复用;`cacheCovers(older)` 只比对 `min(coveredCount, keys.length, older.length)` 轮;后台 fire-and-forget 写入缓存(`fireBackgroundLlmSummary`);头部裁剪经 `notifyHistoryTrimmed` 下调覆盖计数。**没覆盖**的截断路径:`editAndResend` 的 `state.messages.splice(index)`(及宿主直接改 `sdk.messages`)、`regenerate` 删回复,这些只靠 `roundKey` 签名比对兜底;但 `coveredCount > older.length` 时签名循环的上界是 `older.length`,多出来的覆盖轮从未被校验。
- workingMemory:`wrapToolCall` 捕获 `CAPTURE_TOOLS = {read, query_data, search_data}`;read 分支用 `args.jsonPath || ''`(多路径时为空 → `(root)`),hash 用 `content.match(/hash=([0-9a-z]{6,})/i)`;query/search 分支期望 `args.jsonPath` 和 `@ path` 文本;写分支对 `write/draft_commit` 用 `content.match(/新 hash=…/)` 并把路径经 `extractEffectScopes` 展开。实际 `dataOps.ts` 的 `query_data`/`search_data` schema 只有 `expr/queries/limit`、`query/mode/limit…`,结果是 JSON:`{"matched":…,"results":[{"path":…,"index":…,"value":…}]}`(`query_data`)与 `{"matched":…,"results":[{"path":…,"value":…}]}`(`search_data`)。
- memory 持久化:`SessionStore.save` 只写 `snap[kind] !== undefined` 的 kind;`SNAPSHOT_KINDS` 已含 `memory`;`load` 默认给 `memory: ''`。`persistRuntime`(sessionLifecycle.ts:131-194)没有写 memory;写点只有 `createChatSdk.ts:2379`(初始化结尾,`if (options.memory)`)与 `sessionLifecycle.ts:249`(switchSession 结尾,同样条件)。`applySnapshot`(createChatSdk.ts:1621-1622)只在 `snap.memory && !options.memory` 时恢复。`setMemory`(1999-2003)与 `refreshMemory`(2005-2007)只更新中间件闭包。
- 中文召回:`contextIndex.ts` 的 `tokenize` `text.toLowerCase().split(/[^a-z0-9一-龥]+/i)` → 连续汉字整段一个 token;`recallRounds` 用 `hay.includes(kw)`。
- 系统段预算:`createAgent.ts:394` `PIN_SEGMENT_NAMES`;`buildSystemPrompt()`(571-604)超 `caps.contextWindow * 0.25` 时把非 pin 段按 tokens 降序 drop 到 ≤ 预算。

## Goals / Non-Goals

**Goals:**

- 每条记忆链路的行为与其文档/类型注释一致(摘要缓存、workingMemory、memory 持久化、中文召回)。
- 修复不改公共类型/配置;不改 `options.memory` 优先级语义;不改既有 zh 文案与 prompt 快照。
- 每个修复配一条先红后绿的回归(能复现的探针已在本机 `local/probe-memory-arch.ts` / `local/probe-wm.ts` / `local/probe-recall.ts`)。

**Non-Goals:**

- 不重写上下文压缩架构(3 层 + 外存保持);不引入跨会话长期记忆 store;`focus/resourcesPin` 之外的 PIN 调整不做;不碰 deferred 既有项(列表见 proposal)。
- 不做 memory 的跨 agent 共享或压缩成摘要(保持纯文本指令)。

## Decisions

### D1 · 摘要缓存:覆盖范围必须完整落在当前 older 内

`cacheCovers(older)` 加硬前置:

```ts
if (llmCache.coveredCount > older.length) { llmCache = null; return false }
const keys = llmCache.keys
if (!keys || keys.length < llmCache.coveredCount) { llmCache = null; return false }
for (let i = 0; i < llmCache.coveredCount; i++) {
  if (keys[i] !== roundKey(older[i])) { llmCache = null; return false }
}
```

- `coveredCount <= older.length` 时前缀复用分支(`llmCache.text + indexSummarize(older.slice(coveredCount))`)不变;`coveredCount === older.length` 时整段复用。
- 截短后(`coveredCount > older.length`)直接丢弃缓存,首次触发走 `index_summary(llm_background)` 并后台重算;不新增 `notifyHistoryTruncated` 控制面(宿主可直接改 `sdk.messages`,`roundKey` 签名校验是唯一可靠真相;`editAndResend` 无需记得调)。
- **备选(否决)**:仅把 `compress` 的 `llmCache.coveredCount >= n` 改为 `===` 并在前缀分支用 `slice(0, n)` 截断文本。文本是自然语言摘要,无法按轮切,截不得;直接丢弃最稳。
- 回归:`sec-146` 既有用例不破;新增「缓存覆盖 7 轮 → 历史截断到 5 轮 → 下次压缩不得含第 6/7 轮」「后台摘要 in-flight 期间截断(trimGen」既有)用例。

### D2 · workingMemory 捕获:按工具真实结果形态解析

- **query_data / search_data**:把结果 `JSON.parse`(失败则留着不捕),解析路径:
  - `query_data`:单条 `{results:[{path}]}`;批量 `{batch:true, results:[{ok, results:[{path}]}|{ok:false,error}]}`(ok 项展开取 path);
  - `search_data`:`{results:[{path}]}`。
  逐 path `capturePath`,并 `captureHash(path, 整表 hash)`?—— 注意这两个结果**不含 hash 字段**;只有 read/write 结果带 hash。所以 query/search 仅补 locatedPaths;hash 仍由后续 read 或 write 捕获。写清注释避免误解。
- **多路径 read**:`args.jsonPaths`(字符串数组)优先于 `args.jsonPath`;逐路径 `capturePath(p)`;hash 记到每个路径(或至少 `(root)`? 取逐路径更贴合「lastHashes keyed by path」语义;hash 为整表 hash 口径,与现有写侧一致)。
- **hash 锚定**:结果尾部始终是 `… (hash=XXX)` / `… (新 hash=XXX)`(或 `多路径读取(…,hash=XXX)`)。提取规则:
  - read/多路径:优先匹配尾部 `hash=([0-9a-z]{6,})\)` 取**最后一个**匹配(数据载荷里的 `(hash=…)` 即使出现也会更早 → 最后一个是真实尾部;若载荷恰好以同样形态收尾,用 `lastIndexOf`/尾部正则仍选末尾)。
  - write/draft_commit:`新 hash=([0-9a-z]{6,})` 取最后一个匹配(防止 safeStringify 600 字载荷含伪串;真实尾部总在最后)。
  - 实现:`const re = /.../gi; let m; while ((m = re.exec(content))) last = m[1]`(注意 `String.prototype.match` 加 g 只返回全串不分组;用循环或 `matchAll`)。只改正则取值,不改结果文案。
- **restore 上限**:`restore` 对 `lastHashes` 逐条经 `captureHash`(或等价 LRU 截断到 MAX_ENTRIES),防旧快照/篡改超 10 条;`locatedPaths` 已有 slice(0, MAX_ENTRIES)。
- **失效**:
  - `sdk.setData`:bind 整体换 → `workingMemoryMw.reset()`(清 locatedPaths + lastHashes);在 `createChatSdk.setData` 调(与 `dataOpsController.set` 同点)。`importData` 也是整体替换 —— 查实现同样清(若可拿到 workingMemoryMw;在 createChatSdk 持有闭包,直接调)。
  - checkpoint restore:bind 回退到旧值,workingMemory 的 lastHashes 对应的是回退前状态 → 清 `lastHashes`(保留 locatedPaths,路径可能仍存在)。接法:`CheckpointDeps` 加可选 `onRestore?: () => void`(内部接口,不进公共 d.ts;或 createChatSdk 在 `restore_last_checkpoint` 工具与 `restoreLastCheckpoint` 包装层调用),最简:在 `createCheckpointManager` deps 注入 `onRestore: () => workingMemoryMw.clearHashes?.()`? — 注意 `workingMemoryMw` 在 createChatSdk 430 行附近初始化,checkpointMgr 在 596 行创建,顺序可行。公开给中间件的新方法 `clearHashes()`(或在 `reset` 之外)。若不想扩接口:restore 后执行 `whole` 失效的另一路是递增 data 变更;但 `CheckpointManager.restore` 多处调用(工具、automation、onUndo、sdk.restoreLastCheckpoint),deps 回调是最小改动。设计选定:`CheckpointDeps.onRestore?: () => void`,manager.restore 成功尾部调;createChatSdk 传 `() => workingMemoryMw.clearHashes?.()`(实现 `clearHashes` 清闭包 lastHashes 并刷新 state 投影? state 每轮 beforeModel 投影闭包,无需手动;若在 invoke 中恢复,下一次 beforeModel 同步)。

### D3 · 会话级 `memory` 持久化闭环

语义定义(写清供实施与文档):

1. **真相源**:运行期当前 memory 文本 = `memoryMw.get()`(string source 恒为该字符串;函数 source 为最近一次解析值;未解析为 `''`)。
2. **写入时机**:
   - `persistRuntime`(每轮结束):capabilities.memory 开启时 `persistSave({ memory: memoryMw.get() })`(始终写,含空串,覆盖旧值);
   - `switchSession` 切走前:同样落盘当前会话 memory(与 mission/wm/focus 补存并列;`await store.flush()` 已在其后);去掉 `if (options.memory)` 门;
   - `setMemory(source)`:`memoryMw.reset(source)` 后,若 string 立即 `persistSave({ memory: memoryMw.get() })`;若是函数,后台 `refresh()` 完成后 `.then((text) => persistSave({ memory: text }))`(失败保留当前/旧值不写脏?求值失败 memoryMw 会降级 `''` — 照当前 `resolve` 行为落盘 `''` 或不写;设计:仅在解析成功时写,`refresh()` 失败返回 `''` 无法区分 —— 简化:写 `get()`,与求值失败降级 `''` 一致,文档注明失败降级);
   - `refreshMemory()`:同上,解析后落盘（调用方 await 返回后已写盘? `persistSave` 是 fire-and-forget debounce;与其它持久写一致;可选返回前不等）。
3. **读取优先级**(不变 + 修准):`applySnapshot` 时 `options.memory` 存在 → 选项优先(不读 snap.memory);不存在 → `memoryMw.reset(snap.memory)`(恢复包括空串;`SessionStore.load` 对缺失 kind 给 `memory: ''` 默认,恢复为空即空,与现行为一致)。`resolveAndLoad` 初始化末尾现有 `if (options.memory) persistSave({ memory: ... })` 保留(把选项文本写入当前会话快照,供下次不带 options 时仍有历史值;文档写明「快照保存选项文本 + 运行期更新」)。
4. **switchSession 重置**:`if (!options.memory) mw.memoryMw.reset('')` 保持不变(切会话先清,再由 applySnapshot 按新会话快照恢复);`resetSession` 同(新会话空)。
5. **回归**:无 options.memory:`setMemory('X')` → switchSession()(新会话空) → switchSession(idA)(恢复 'X');setMemory('') → 切走切回仍 '';新实例(autoResume 或 session.id)恢复 'X'。有 options.memory:'A':初始化/恢复均为 'A',setMemory('B') 运行期生效但刷新后仍 'A'(选项优先,文档明确;快照仍记最新值供去掉选项后恢复)。

### D4 · 中文召回:字二元组 tokenize

```ts
// 拉丁/数字按现有切分,中文连续串拆 bigram
export function tokenize(text: string): string[] {
  const out: string[] = []
  const lower = String(text || '').toLowerCase()
  // 先切出 [a-z0-9]+ 与 [一-龥]+ runs(其余为分隔)
  for (const run of lower.match(/[a-z0-9]+|[一-龥]+/g) ?? []) {
    if (/^[一-龥]+$/.test(run)) {
      if (run.length <= 2) out.push(run)
      else for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2))
    } else if (run.length >= 2) out.push(run)
  }
  return [...new Set(out)].filter((t) => !STOP_WORDS.has(t))
}
```

- 长度过滤:拉丁 token ≥2(保持现行为);中文单字 run 长度 1 丢弃(与现「length>=2」一致);2 字 whole;>2 滑窗 bigram。停用词表过滤作用在最终 token 上(单字停用词 `的/了/是…` 不会成为 bigram,但 2 字停用词如 `一个/什么/怎么/如何/为什么` 现表里多为 2-3 字;bigram 可能命中 `什么/怎么/如何/可以/需要/想要` 等已入表项,过滤生效)。
- 召回 `score` 按命中 token 计数;bigram 使常见字组合(如「颜色」「导航」)更易匹配 → 提高召回;`recallTopK` 限流 + prompt 措辞「可能相关」兜底。
- **备选(否决)**:引入中文分词库(体积/依赖);整句 substring(无变化);单字 token(噪大)。
- 既有测试里的 `tokenize` 断言(若断言整串/拉丁行为)同步改为期望 bigram;拉丁 token 行为逐字不变。

### D5 · `memory` 纳入 PIN_SEGMENT_NAMES

`createAgent.ts:394` 集合增 `'memory'`(中间件名 = `createMemoryMiddleware` 的 `name: 'memory'`)。影响只在系统段超 25% 预算时:`memory` 段不再被 drop。`lastSystemSegments` 显示 dropped=false。selftest:e2e 或 selftest 构造超预算 system(巨型 augment 段 / 大 schema)断言 `inspect().systemSegments.find(s => s.name==='memory').dropped === false` 且系统提示仍含记忆文本。不把 focus/resourcesPin 一并改(已有 deferred #3,避免夹带)。

### D6 · 文档对齐

- `doc/context-management.md`(两处:参数表 / 配置节)与 `doc/context-management.en.md`(对应 229/358):`maxMemoryRounds` 默认 `50` → `30`(代码 `DEFAULT_MAX_MEMORY_ROUNDS = 30` 与 `context-persistence.md` 一致)。
- `doc/persistence-schema.md` §4.4 / 字段表:`memory` 何时写 → 「每轮结束(afterRound)、切会话前、`setMemory/refreshMemory`(解析后)」;恢复时 `options.memory` 优先,否则取快照值。
- `doc/context-persistence.md`:§四「存什么」/ 写入时机表补 memory 行(如已有则校正);`memory` 字段说明与 D3 一致。
- `doc/usage-guide.md`/`.en.md` 的 memory 小段补一句 `setMemory` 会随会话持久化、`options.memory` 存在时优先(一句话)。
- `CLAUDE.md` 记忆与上下文管理段工作记忆描述与实现一致(修完 query/search 捕获后即可保留)。

## Risks / Trade-offs

- [缓存丢弃导致一次压缩质量降级] → 仅历史截断使覆盖越界时发生;索引模板 + 后台刷新是既有降级路径,可接受。
- [中文 bigram 召回误召回] → topK ≤5 默认 3;召回段在 prompt 标注「可能相关」;selftest 用精度样本(不相关查询不命中)锁。
- [memory 持久化改变现有「切会话清空」行为] → 本来是 bug;有 options.memory 的宿主零变化;仅无 options.memory 且用 `setMemory` 的宿主得到持久化(文档注明 `setMemory('')` 清空)。
- [setData 清 workingMemory 可能丢掉仍然有效的定位] → 数据整体替换后旧路径/hash 本就失效,清空更安全;`importData` 同口径。
- [checkpoint restore 清 hashes] → 只清 hash,保留 locatedPaths;需要 onRestore 钩子的小接口扩展(内部 CheckpointDeps 非公共类型;实施时核对 `types/index.d.ts` 未导出 CheckpointDeps)。

## Migration Plan

无配置/存储格式迁移(仍用既有 `memory` kind;修复的是写入缺失)。发 patch 或 minor 随下一个发布。可与任何不碰这些文件的 change 并行,但 `createChatSdk.ts` / `useContextManager.ts` 属热点,建议单独实施。
