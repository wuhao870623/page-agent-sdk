# tests/parity —— 配置面对拍基线(parity golden)

OpenSpec `v5-api-config-redesign` 任务 0.2。5.0 要把 66 个顶层配置键收成 18 个;为证明「功能不减」,
在**改动之前**用当前 `dist/` 产物对 45 个代表性配置采集「派生物」写成基线 JSON;迁移完成后用同一脚本
再采一遍逐 JSON 路径比较 —— 不在豁免清单里的差异就是回归。

2027-01-02 补盲(5.0 阶段 1「归一化先行」验收):数值限额与辅助模型参数在 `inspect()` 里没有反射面,原 45 个配置看不到,
新增 15 个「运行时行为」场景把它们采进基线(见下「补盲的 15 个配置」),基线值采自重构前的构建(`1af9ad1`)。

2027-01-02 重采(发布 4.36.0):基线改为**从 4.36.0 发布构建重新采集**(61 个配置,`golden-4.36.0.json`),豁免清单清空。
原因:4.35 基线里有两个配置记的是缺陷(`verify-true` 与 `context-false` 构造期崩溃),这两个缺陷已在 4.36.0 修复;
重采前先用发布候选构建对 4.35 旧基线比过 —— 952 处差异全部落在这两个配置的豁免项内,**0 处未豁免**(其余 59 个配置逐项一致)。
5.0 的「功能不减」从此以 4.36.0 的行为为准。

## 怎么跑

```bash
node tests/parity/parity.mjs --capture                    # 采集 → tests/parity/golden-<package.json version>.json
node tests/parity/parity.mjs --capture --out <文件>       # 采集到指定文件(临时对比用)
node tests/parity/parity.mjs --compare                    # 重新采集并与默认基线比较;未豁免差异 → 退出码 1
node tests/parity/parity.mjs --compare --golden <文件>    # 指定基线
node tests/parity/parity.mjs --compare --allowed <文件>   # 指定豁免清单(默认 tests/parity/allowed-diffs.json)
node tests/parity/parity.mjs --capture --only default,focus -v   # 只跑指定配置(调试;--only 时跳过 headless 冒烟)
node tests/parity/parity.mjs --compare --dist <目录>      # 从另一份 dist 产物采集(默认 ../../dist;main/headless 都从该目录动态 import)
node tests/parity/parity.mjs --capture --only a,b --dist <旧构建 dist> --merge-into tests/parity/golden-<version>.json
                                                           # 只采 a,b 并把条目并入现有基线(见下「给基线补新场景」)
```

- 前置:`dist/` 已从当前源码构建(**脚本不构建、不改 src/dist/package.json**)。整个采集一次运行 ≈ 9 秒(补盲场景带轮询等待),无真 LLM;
  辅助模型走本地 `http.createServer`(随机端口,只在进程内)。
- 退出码:`0` 一致 / `1` 有未豁免差异 / `2` 用法或基线文件缺失 / `3` 采集过程异常(含场景内 `waitFor` 超时 —— 等待的条件没成立就让采集失败显形,不把未落定态写进基线)。
- 5.0 迁移后:`--compare` 看差异 → 逐条判断是「有意改动」(登记到 `allowed-diffs.json`,每条带原因)还是「回归」(修到差异消失)。

### 给基线补新场景(并基线)

新场景的基线值必须采自**重构前**的构建,且不能动原有条目。做法:

1. 把重构前的源码树解到某目录(如 `local/baseline-<commit>/`),`node_modules` 软链到仓库,`npm run build` 得到一份旧 `dist/`。
2. 在 `CONFIGS` 末尾追加新场景(名字不能与旧条目重名;重名会被 `--merge-into` 视为覆盖)。
3. `node tests/parity/parity.mjs --capture --only <新名字,逗号分隔> --dist local/baseline-<commit>/dist --merge-into tests/parity/golden-<ver>.json`
   —— 只采集指定配置;`configNames` 末尾追加、`configs` 追加条目,`sdkVersion/capturedFrom/headless` 与旧条目原样保留。
   写回前三道校验,任一失败即拒绝合并:旧文件能被同一序列化器逐字节往返(`JSON.stringify(…, null, 1) + '\n'`);
   旧条目序列化逐字节不变;`configNames` 前 N 项同序。写回后重新读盘对旧条目做深比较。
4. 再用当前仓库的 `dist/` 跑 `--compare`,新场景应 0 处未豁免差异;**连跑 3 次结果必须一致**。场景不确定就放弃它(不要登记进 `allowed-diffs.json`)。

### 豁免清单格式

```json
{ "allowed": [
  { "path": "configs.default.firstRequest.systemText", "reason": "5.0 默认提示词改写(设计决定 #12)" },
  { "path": "configs.*.after.storage.backend", "kind": "changed", "reason": "存储组统一成 storage:{...},反射名变" }
] }
```

- `path` 是点分 JSON 路径,数组下标写成 `[3]`;`*` 匹配一个段(不含 `.`/`[`),`**` 匹配任意多段。
- `kind` 可选:`changed`(值变)/ `added`(基线没有、现在有)/ `removed`(基线有、现在没有);不填 = 任意。
- 差异是**叶子级**的:对象内容变化报在叶子路径上(如 `configs.focus.after.storage.backend`),对象整体从有到无/从无到有才报在父路径上
  (`added`/`removed configs.focus.after.storage`)。要豁免整个子树用 `path: "configs.<name>.after.storage.**"`,再补一条不带 `kind` 的父路径。
- 顶层 `sdkVersion` 不参与比较(必变)。`configNames[*]` 参与:配置被删/改名会报差异,要有意豁免。

## 基线文件结构(`golden-<package.json version>.json`,当前为 `golden-4.36.0.json`)

```
sdkVersion            package.json 版本(不记采集时间戳)
capturedFrom          采集自哪些 dist 入口
configNames           配置清单(顺序即采集顺序)
headless              dist/page-agent-sdk.headless.js 冒烟:exports 数、inspect().tools(name/source)、middleware、resolveCapabilities({})
configs.<name>
  constructError      构造期抛错时记录 { name, message };此时其余字段不存在。4.36.0 基线里没有这种条目(4.35 基线的 verify-true / context-false 曾是)
  resolvedCapabilities   resolveCapabilities(<配置的 capabilities>) 全量 20 开关
  resolvedContextOptions resolveContextOptions({ contextPreset, contextOptions }, 200000)(压缩阈值/召回/窗口)
  capabilityKeys      配置里显式写了哪些 capabilities 键
  before              运行前的 inspect() 投影(见下)
  firstRequest        第一次模型请求(从桩模型收到的请求里取):
                        systemText 逐字节全文 / boundToolNames 绑定顺序 /
                        boundTools 每个工具 { name, descHash, schemaHash }(description 与参数 JSON schema 的 sha1 前 12 位)/ messageTypes
  run                 via(send|stream)、审批裁决、hookEvents(sdk.hook 收到的 e.type 序列,工具类事件带 :name)、
                        streamEvents(sdk.stream 回调收集,仅 stream 路径)
  after               运行后的 inspect() 投影(同 before,另含每轮覆盖的字段)
  modelRequests       桩模型收到的全部请求:systemTextHash/Len、boundCount/Hash、messages(system/human/ai/tool 类型序列;
                        tool 消息带 name + 回执全文;human 带 sdkFeedback 标记;ai 带 tool_calls name/id)。
                        首个请求的 system 全文在 firstRequest;后续请求(如 autoTitle 的标题生成)保留全文
  usage               sdk.usage
  messages            sdk.messages(send 路径才有;stream 不落 messages)
  consoleLines        构造+运行期间 console.warn/info/error 里 [page-agent-sdk…] 开头的行(W:/I:/E: 前缀)
  (以下只出现在补盲的 15 个配置里;原 45 个配置不传 extra,记录形状逐字不变)
  auxRequests         本地 HTTP 桩收到的辅助模型请求(summaryLlm / titleLlm / 压缩决策 / subagent.llm 配置对象路径):
                        kind(title|summary|decision|subagent)/ model / temperature / maxTokens(max_tokens)/ maxCompletionTokens /
                        stream / toolNames / roles / systemHash / systemLen / humanHash(user 消息内容哈希)/ abortedBeforeResponse
  boundFlags          与 modelRequests 平行:该主模型请求是否经「绑工具」路径发出(createAgent 收口综合用裸 llm → false)
  systemHints         与 modelRequests 平行:该请求 system 是否含「工具调用次数已达上限」(wrapUp)/「轮次预算提醒|告急」(roundBudget)
  hookDetail          sdk.hook 收到的每个事件的稳定字段 { type, name?, code?, status?, via?, severity?, kind? }
                        (message / context / durationMs 可能含毫秒与随机 id,不取)
  streamError         run.expectReject 场景:sdk.stream 的 reject { rejected, name, status }(message 含 waitedMs,不取)
  dataAfter           审批自动拒后 data bind 的终值
  sleepsRecorded / sleepsOverlap  并行场景:执行了的 sleep 工具标签 / 两个执行区间是否重叠(布尔;毫秒数不记)
  sessionsAfter / sessionTitlesBefore / sessionTitlesAfter  会话列表标题(sdk.sessions 响应式 / sdk.listSessions() 权威态)
  summaryDigestApplied 裁剪摘要 system 消息是否被 LLM 摘要替换(超时场景应 false)
```

### inspect() 投影(before / after)采了什么

- 工具池:`tools[].name` 顺序 + `source`(builtin / user / mcp:<name>)+ description 哈希
- 中间件装载顺序:`middleware`
- 身份:`systemPromptHash/Len`、`model`、`memory`、`skills`、`data.{description, schemaTopKeys}`
- 压缩:`contextPreset`、`compression.{contextWindow, summaryThresholdRatio, promptSoftCap}`、`lastCompression`
- 规划/锚定:`planPhase`(limit = maxPlanRevisions)、`todos`、`mission`、`planConfirmation`、`workingMemory`、`focus`/`focuses`
- 子 agent:`subagent.{enabled, maxDepth, maxParallel, timeoutMs, allowedTools, lockedComponents, active, history}`;
  `subagents[]` 每项 `{ id, description, keys(配置键形状), writablePaths, allowedTools, thinkingMode, thinkingApplied, systemPromptHash, toolNames }`
- 存储:`storage.{backend, sync, degraded, pendingSync, lastError, remoteAvailable, syncConflicts}`(storage:false → null)
- 其他反射:`verify`、`mcp`、`checkpoints.{enabled, auto, list[].{id,label,messageCount}}`、`proposals`(id 归一)、`hostWatch`、
  `approvals.{remember, grantedTools}`、`actions`、`systemSegments`、`gates`、`context`(上下文构成快照)、
  `staleReadsInvalidated`、`hostReadsInvalidated`、`injectionSuspicions`、`llmRetries`、`llmCallFailures`

## 原 45 个配置(全部 `ui:false`、固定 id、桩模型;条目在 golden 里逐字节冻结)

| # | 名称 | 说明 |
|---|---|---|
| 1 | `default` | 不传 capabilities/data/storage(全默认;autoTitle 默认开 → 第二请求为标题生成) |
| 2 | `minimal` | e2e MIN_CAPS 七能力全关 |
| 3 | `minimal-data-write` | MIN_CAPS + data;read→write(vfs 关:大结果不外存) |
| 4 | `page-assistant` | dataOps:false + domInspect + pageContext,无 data(页面内容助手身份) |
| 5 | `data-basic` | data + 默认能力;read→write(写驱动过期读失效默认开) |
| 6 | `data-no-stale-invalidation` | 同 data-basic 但 staleReadInvalidation:false(旧 read 结果不置占位) |
| 7 | `html-auto` | schema 含 components[].code → 装配期自动装配 HTML 子 agent(info 留痕) |
| 8 | `html-explicit` | 显式 createHtmlSubagent({ writablePaths }) |
| 9 | `rag` | createRagSubagent({ retriever: 桩 }) |
| 10 | `verify-true` | capabilities.verify:true 单独使用(4.36.0 起正常构造并启用默认写后读回检查;4.35 构造期 TypeError) |
| 11 | `verify-true-with-options` | capabilities.verify:true + verify:{}(4.35 时代唯一能跑的形态;现与 `verify-true` 行为相同) |
| 12 | `verify-custom` | verify:{ check: 自定义, maxAttempts:1 } |
| 13 | `automation` | capabilities.automation:true + 三预算键(tokenBudget/timeBudgetMs/maxAutoRetries) |
| 14 | `approval-tools` | approval:{ tools:["write"] };桩调 write → stream 回调里允许 |
| 15 | `approval-confirm-reject` | approval:{ confirm: 自定义判定 };桩调 write → stream 回调里拒绝 |
| 16 | `approval-remember` | approval:{ remember:true }(一次性授权入口;不调工具) |
| 17 | `human-confirm-off` | humanConfirm:false(不装 request_human_confirmation) |
| 18 | `approval-human-tool-off` | approval:{ humanConfirmTool:false } |
| 19 | `subagent-off-predeclared` | capabilities.subagent:false + subagents:[worker](4.35 实测:预声明被整体忽略,无 use_worker、inspect.subagents=[]) |
| 20 | `focus` | setFocus({ path:"title" }) 后运行(焦点段进 system;focuses 反射) |
| 21 | `focus-off` | capabilities.focus:false(无 set_focus 等工具) |
| 22 | `dom-edit` | domInspect + domEdit(dom_edit/dom_restore 装配) |
| 23 | `draft-write` | capabilities.draftWrite:true(draft_write/draft_commit) |
| 24 | `checkpoint` | checkpoint:true(自动 checkpoint + 回滚工具) |
| 25 | `proposals` | proposals:{ read, onProposal };桩调 read_content → propose_content |
| 26 | `actions` | actions:{ save, propose(deferredWrite) };桩调两动作,运行后 resolveAction |
| 27 | `permissions` | permissions:[{ write deny $.secret }];桩写被拒路径 |
| 28 | `custom-tool-and-skill` | defineTool + defineSkill(用户工具/技能进池顺序) |
| 29 | `custom-middleware` | 自定义中间件(augmentPrompt 固定段) |
| 30 | `images-describe` | images:{ describe: 桩 } + domInspect(take_screenshot 装配条件成立) |
| 31 | `i18n-en` | i18n:{ locale:"en-US" }(模型可见文本切英文) |
| 32 | `preset-conservative` | contextPreset:"conservative" |
| 33 | `preset-aggressive` | contextPreset:"aggressive" |
| 34 | `preset-complex` | contextPreset:"complex" |
| 35 | `agent-compression` | capabilities.agentCompression:true(需 summarization) |
| 36 | `context-rounds-mode` | contextOptions 轮数模式 { contextWindow:0, windowRounds:1, summaryThresholdRounds:2 } |
| 37 | `host-watch` | hostWatch:true(node 特性探测降级;inspect().hostWatch 反射) |
| 38 | `storage-off` | storage:false(inspect().storage 为 undefined) |
| 39 | `storage-memory` | storage:"memory" |
| 40 | `storage-synced` | createSyncedBackend({ primary, mirror })(两个内存后端) |
| 41 | `storage-server-sync` | createServerSyncStorage({ server: 内存后端, cache:"memory" }) |
| 42 | `limits` | 一组 limits/数值覆盖(轮次/重试/预算/超时/压缩细参/conflict/并行) |
| 43 | `summary-title-llm-config` | summaryLlm / titleLlm 传配置对象(autoTitle:false 避免真实 HTTP) |
| 44 | `planning-todos` | 默认能力;桩 write_todos → update_todo(completed)→ 文本收口(规划门禁链) |
| 45 | `custom-system-prompt` | 自定义 systemPrompt(appendReliableWriteRules 默认追加)+ augmentSystem 动态段 |

## 补盲的 15 个配置(2027-01-02;数值限额 / 辅助模型参数;基线采自重构前 `1af9ad1` 的构建)+ 缺陷修复场景 `context-false`(第 61 行)

此前这些配置值没有 `inspect()` 反射面,「零行为变化」只能靠读代码保证。这 15 个场景把它们变成**可观察的运行时结果**。
主模型仍是 `Recorder` 桩,`storage:false` + 固定 id(需要会话列表/标题落盘的两个用 `storage:'memory'`)。

| # | 名称 | 钉住的配置值 | 怎么触发 | 记录什么 |
|---|---|---|---|---|
| 46 | `aux-summary-title` | `summaryLlm` / `titleLlm`(配置对象,不同 model)、`summaryTemperature` / `summaryMaxTokens`、`maxMemoryRounds` | `maxMemoryRounds:1` 连发 3 轮;每轮后**轮询**等标题落盘 / 裁剪摘要落地再发下一轮 | `auxRequests`(标题 `temp 0 / max_tokens 30`;摘要 `temp 0.1 / max_tokens 512` ×2)、裁剪后 `messages` 角色序列 + 摘要正文、`sessionsAfter` |
| 47 | `aux-decision` | `capabilities.agentCompression`、`summaryLlm`、`decisionMaxTokens` / `decisionTimeoutMs` | 轮数模式(`windowRounds:1, summaryThresholdRounds:2`)第 3 轮开头触发压缩决策;桩先回 `inspect_context` 的 `tool_calls`,末条消息是 `tool` 时回决策 JSON | 两次决策请求(均 `temp 0 / max_tokens 256 / tools [inspect_context]`,第二次 roles 含 assistant+tool)、`after.compression` / `lastCompression` |
| 48 | `aux-timeout` | `summaryTimeoutMs` | 桩对摘要请求延迟 800ms,`summaryTimeoutMs:200` → 客户端先断开 | `auxRequests[].abortedBeforeResponse:true`、`summaryDigestApplied:false`(模板占位保留) |
| 49 | `limits-tool-rounds` | `maxToolRounds` | `maxToolRounds:2`,桩恒调 `read`:第 3 次请求是收口综合 | `boundFlags=[true,true,false]`、`systemHints.wrapUp` 第 3 次 true、`hookDetail` 含 `REACT_CALL_LIMIT_EXCEEDED`、收口 system 全文 |
| 50 | `limits-round-budget-hint` | `maxToolRounds`(70% 档提示) | `maxToolRounds:10`,桩连调 `read` 7 次 | 第 8 次请求 `systemHints.roundBudget:true`(「轮次预算提醒:已用 7/10 轮」) |
| 51 | `limits-retry` | `maxRetries` | 首响应 `throw` status 503(retry.ts:5xx 可重试),第二次正常 | `modelRequests.length=2`、`after.llmRetries=1` / `llmCallFailures=0`(退避 waitMs 含抖动,不记) |
| 52 | `limits-parallel-timeout` | `maxParallelTools` / `toolTimeoutMs` | 两个 `defineTool` sleep 工具同一响应并行调用;再调永不 settle 的 `parity_hang` | `sleepsOverlap:true`、`hookDetail`(sleep 的 tool_result done → hang 的 error)、看门狗回执「工具执行超时:parity_hang 超过 300ms 未返回…」 |
| 53 | `limits-stall` | `streamStallMs` | 走 `sdk.stream`,桩响应 `{ text, stallMs:800 }`(Recorder 新形态:先吐一个 chunk 再停) | `run.streamEvents=[round_start,text]`、`streamError={rejected:true,name:"StreamStalledError",status:408}`、`after.llmCallFailures=1` |
| 54 | `limits-round-token-budget` | `roundTokenBudget` | 桩两次 read 响应各带 `usage.total_tokens=80000`,`roundTokenBudget:100000` | `modelRequests.length=2`、`hookDetail` 含 `ROUND_TOKEN_BUDGET_EXCEEDED`、`usage` 累计 160000、预算耗尽文案 |
| 55 | `approval-timeout` | `approval.timeoutMs` | `approval:{ tools:["write"], timeoutMs:300 }` 走 `send`(无应答方) | `hookDetail`(`approval_resolved via:timeout` → `APPROVAL_AUTO_REJECTED`)、被拒回执「用户拒绝了 write 调用(path=title)…」、`dataAfter` 不变 |
| 56 | `subagent-model` | `subagent.{ llm, temperature, maxTokens, systemPrompt, allowedTools, maxDepth, maxParallel, timeoutMs }` | 桩调 `spawn_agent`;子 agent 走 stream 路径(桩回 SSE) | `auxRequests[0]`(`temp 0.2 / max_tokens 100 / model / toolNames = 只读白名单 ∪ allowedTools ∪ spawn 工具 / system = systemPrompt 原文`)、`after.subagent.{maxDepth,maxParallel,timeoutMs,allowedTools,history}` |
| 57 | `checkpoint-max` | `checkpoint.maxCheckpoints` | `{ maxCheckpoints:2 }` 连发 3 轮 | `after.checkpoints.list` 只留 `#2 #3` |
| 58 | `snapshots-max` | `maxSnapshots` | `maxSnapshots:2` 连写 3 次后 `history_data({id:1})` 与 `{id:3}` | `SNAPSHOT_NOT_FOUND`(#1 已淘汰)+ `快照 #3[edit] = {title:"v2",count:1}`(`{list:true}` 回执含墙钟时间,不采) |
| 59 | `vfs-max-bytes` | `vfs.{ initialFiles, maxBytes, poolBytes }` | `maxBytes` 是 LRU 淘汰上限(非硬拒):两份初始文件 + 写第三份超总量;再写超 `poolBytes.userFiles` 的内容 | `vfs_read` 初始文件 → 写入 → `vfs_read` `NOT_FOUND` → `vfs_ls` 只剩新文件 → `VFS_POOL_LIMIT_EXCEEDED` |
| 60 | `session-title` | `session.title` | `storage:'memory'`,`autoTitle:false`;挂载后轮询会话列表非空 | `sessionTitlesBefore:["自定义标题"]`(配置值)→ `sessionTitlesAfter` 规则标题覆盖 |
| 61 | `context-false` | `contextOptions:false` | 4.36.0 起按文档关闭 summarization 中间件(4.35 构造期 TypeError) | 中间件序列无 `summarization`、其余默认中间件照常;`contextPreset:'auto'` |

**放弃 / 未做**:冲突策略(`conflictWatchFields` + read 与 write 之间宿主改 bind,对比 `conflictPolicy:'overwrite'` 与缺省 `'ask'`)属「有余力再做」,本次未做 —— 需要给 `Recorder` 加「响应后回调」并把宿主改 bind 的时序钉死在两次工具调用之间,留给下一轮。

## 为确定性排除 / 归一化的字段

| 类别 | 处理 | 原因 |
|---|---|---|
| `inspect().id`、`sessionId` | id 是脚本常量不采;sessionId 整键丢弃 | 会话 id 随机 |
| `messages[].timestamp`、`checkpoints.list[].timestamp`、`storage.lastErrorAt/lastSyncAt/lastPullAt`、子 agent `startedAt/durationMs`、`steps[].ts` | 丢弃(`EXCLUDED_KEYS`) | 时间戳 / 耗时 |
| 子 agent `active[]/history[].taskId` | 丢弃 | 含随机后缀 |
| `storage.cacheBytes` | 丢弃 | 会话 JSON(含时间戳)长度,随时序浮动 |
| `proposals.pending[].id`、`lastResolved.id` | `prop-1-xxxxxx` → `prop-1` | 随机后缀 |
| 工具 `description` / 参数 schema、子 agent `systemPrompt`、`inspect().systemPrompt`、`tools[].schema`、`data.schema` | 存 sha1 前 12 位(zod 对象另存顶层 key 列表) | 哈希足以发现变化且不把 zod 内部结构写进文件;system 全文另从首个请求逐字节采集 |
| 非有限数(`Infinity`) | 转字符串 `"Infinity"` | `JSON.stringify(Infinity)` 会变成 `null`,与真空值混淆 |
| `debugLogs`、`sdk.sessions`、`usage` 之外的运行统计 | 不采 | 含时间戳 / 随机 id;`gates`、`llmRetries` 等计数已从 inspect 取 |
| `titleLlm` / `summaryLlm` 的配置对象本身(原 45 个里的 `summary-title-llm-config`) | 不采(只验证构造成功 + 其余反射不变;autoTitle 关着不发 HTTP) | inspect 没有反射面;真正的请求参数由补盲场景 `aux-*` 经 HTTP 桩采集 |
| 数值 limits(`maxToolRounds/maxRetries/streamStallMs/toolTimeoutMs/roundTokenBudget/maxMemoryRounds/maxSnapshots/checkpoint.maxCheckpoints/approval.timeoutMs/vfs.maxBytes`) | 原 45 个配置只能间接看(`planPhase.limit`、`compression`、`resolvedContextOptions`);**补盲场景 46-60 直接采运行时结果**(请求次数 / 事件 code / 回执全文 / 终值) | inspect 没有反射面 |
| HTTP 桩端口、`performance.now()` 区间、重试退避 `waitMs`、`StreamStalledError.waitedMs`、`APPROVAL_AUTO_REJECTED` 的 waitedMs、`tool_result.durationMs` | 不采;时长类只记布尔(`abortedBeforeResponse` / `sleepsOverlap` / `rejected`) | 毫秒数随时序浮动 |
| `history_data({list:true})` 回执 | 不采(补盲场景改用 `{id}` 形态) | 含 `toLocaleTimeString` 墙钟时间 |
| 事件 `message` / `context` 字段 | 不采(`hookDetail` 只取 type/name/code/status/via/severity/kind) | 可能含毫秒与随机 id |
| 异步副作用(标题落盘 / 裁剪摘要落地 / HTTP 请求到达) | 轮询 `waitFor` / `stub.waitIdle(minRequests)` 等条件成立,**不用固定 sleep** | 裁剪的 LLM 摘要 fire-and-forget:不等它落地就发下一轮,下一轮裁剪会把模板占位当 prevSeg,终态随时序而变 |

环境桩:node 无 DOM,`window`/`document` 用最小 stub(含固定 `location.href`/`title`,让 pageContext 段有确定内容);
`hostWatch:true` 在 node 走特性探测降级(`inspect().hostWatch = { enabled:true, url:true, pushState:false, title:false }`)。

## 采集时发现的 4.35 行为(已如实写进当时的基线)

1. **`capabilities:{ verify:true }` 单独使用构造期崩溃**:`TypeError: Cannot read properties of undefined (reading 'check')`
   —— `createChatSdk.ts` 里 `useVerify = caps.verify || …` 为真,但紧接着读 `options.verify!.check`(非空断言撒谎)。
   e2e 一直与 `verify:{}` 搭配没踩到。当时的基线里 `verify-true.constructError` 记录了崩溃。**2027-01-02 已修复(4.36.0)**。
2. `capabilities.subagent:false` + `subagents:[…]`:预声明子 agent 被整体忽略(无 `use_worker`、`inspect().subagents.subagents=[]`)。
3. `dataOps:false`(无 data)时 focus 四工具(`set_focus/clear_focus/add_focus/remove_focus`)也不装配。
4. `storage:false` 时 autoTitle 不触发(桩只收到 1 个请求);storage 未配置 ≡ `'memory'` 的反射(都是 `{backend:'memory'}`),只有显式 `false` 才是 `undefined`。
5. `load_skill` / `spawn_agent` / `spawn_agents` 的 `source` 是 `'user'` 而非 `'builtin'`(其余内置工具都是 builtin)。
6. `page-assistant` / `dom-edit` 装配时有 `take_screenshot` 未装载的 warn(主模型 vision=false 且未配 describe),已进 `consoleLines`。
7. **`contextOptions:false` 构造期崩溃**:`TypeError: boolean false is not iterable` —— 文档承诺「关闭 summarization 中间件」,实际能力位不受影响而 `trimPreserve` 取到 `false`,`new Set(false)` 抛错;该取值从未真正可用。**2027-01-02 已修复(4.36.0)**:现在等同 `capabilities.summarization:false`;基线里对应第 61 个配置 `context-false`。

## 采集补盲场景时发现的行为(2027-01-02,已如实写进基线)

1. `history_data({list:true})` 回执每行带 `toLocaleTimeString` 墙钟 —— 不可进基线;`snapshots-max` 改用 `{id:1}`(已淘汰 → `SNAPSHOT_NOT_FOUND`)+ `{id:3}`(内容)钉住 `maxSnapshots`。
2. `vfs.maxBytes` 是 LRU 淘汰上限不是硬拒(没有 VFS_FULL 之类的错误):超总量时写成功、最旧文件被淘汰(`vfs_read` → `NOT_FOUND`);单文件超 `poolBytes.<池>` 才显式 `VFS_POOL_LIMIT_EXCEEDED`。
3. 裁剪的 LLM 摘要增强是 fire-and-forget,且与下一轮 send 有竞态(见上表);`aux-summary-title` 每轮后等到摘要落地再发下一轮才确定。
4. `subagent.llm` 传配置对象时须自带 `contextWindow`(≥200K):未知模型查表 32768,`runSubagent` 直接抛「小于最小支持 200000」,请求都不发。
5. `sdk.stream` 停滞 → Promise reject(`StreamStalledError`,status 408);hook 里**没有** `error` 事件(agent 不把模型错误转事件;`send` 路径才 emit fatal `error`)。
6. `maxToolRounds` 很小时(如 2),从第 1 次请求起 system 就带 usageHints 的「剩 ≤2 轮告急」段(`roundBudget:true`),与 70% 档的「轮次预算提醒」(`limits-round-budget-hint`)是两处来源。
7. 既有配置 `custom-tool-and-skill` 里 `defineTool` 的执行体写成了 `run:`(正确字段是 `handler:`);该配置从不调用 `parity_echo`,条目不受影响,但若以后让桩调它会得到「工具执行出错」—— 未改(旧条目须逐字节冻结)。
8. `approval_request` 在 `send` 路径不外发;审批超时只见 `approval_resolved(via:timeout)` + `APPROVAL_AUTO_REJECTED`(message / context 带 waitedMs,只记 code)。
