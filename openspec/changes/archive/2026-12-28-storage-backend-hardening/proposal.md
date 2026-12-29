# Proposal

## Why

2026-12-28 对「用后端接口(自定义 `StorageBackend`)提供持久化」做检查(`storage.ts` / `createChatSdk.ts` / `sessionLifecycle.ts` / `persistence-schema.md`),基础读写闭环可用,但离生产级后端持久化不完善:

1. **写失败静默**(`backends/storage.ts:504-526`):`commit()` 只对浏览器 `QuotaExceededError` 做降级处理;其它写入异常(HTTP 5xx、断网、超时、权限错误)被 `catch` 吞掉,不发事件、不 reject、不写日志。`createSession` 的 meta 写失败同样被吞;`degraded`/`evicted` 只有 debug console,`createChatSdk` 只把 `quota` 记入 `debugLogs`。另 IDB 的 `onerror/onabort` 直接 `rej(tx.error)` 可能为 `null`(deferred #28),配额降级分支不可达。
2. **每操作无超时/不可取消**(`createChatSdk.ts:423`、`storage.ts` 所有 `backend.*` 调用):后端挂死会堵住该会话 `runSerial` 链;`flushTimeoutMs`(5s) 只放行调用方不解除阻塞;`flush()` 只等 pending 不等已触发的 in-flight commit,并发 flush 还会重复提交同一 pending(deferred #27)。
3. **请求放大**:每 kind 一次 `commit` 4 次后端调用(get meta/get kind/set kind/set meta);`persistRuntime` 每轮写多个 kind(memory-architecture-fixes 后 `memory`/`workingMemory` 也每轮写);`load` 是 1 meta + 最多 10 kind 顺序 GET。
4. **事务/并发边界需明示**:kind 与 meta 两次写非原子,无版本/CAS,last-writer-wins,保留为后端/服务端职责。
5. **「本地兜底 + 远端同步」不存在**:自定义 `StorageBackend` 是**替换**内置存储而非叠加;接口中断时运行时功能不受影响但持久化连续性受影响(写失败静默丢弃、无本地兜底)。默认不传 `storage` 是 `'memory'`(纯内存);浏览器持久化需显式 `storage: 'indexed' | 'local'`。
6. **架构收敛结论(2026-12-28)**:`StorageBackend` 是唯一持久化契约(内置 IndexedDB/local/session/memory 与自定义后端都是实现)。本地优先 + 远端同步不再加 `syncBackend` 第二字段,而是导出**组合后端工厂** `createSyncedBackend({ primary, mirror, ... })` 返回普通 `StorageBackend`;`storage` 仍是「持久化管线配置」,`backend` 是唯一可插拔实现槽(保持 `storage: { backend }`,不新增顶层实例 union)。

### 评审修订(2026-12-28 三路只读评审后)

规划已按评审修订:
- **不新增顶层 `storage: StorageBackend` 实例语法**(与 `StorageConfig.backend` 重复且丢配置);统一 `storage: { backend: createSyncedBackend(...) }`;对缺方法的残缺对象后端显式报错而非静默回退内置存储。
- **去重下沉 `SessionStore` 单层**(原 `sessionLifecycle.lastPersisted` 重复且漏 `setMemory`/vfs/`planConfirmation`/`importSession`,配额拒写与 mirror 失败还会导致永不落盘或每轮重写):按 `fullKey` 维护上次成功写入签名,成功才更新,删除/淘汰清缓存;空标记按值比较自然覆写;`load` 播种基线。
- **组合后端补齐 ready/dbName/primaryType/STRICT_GET/primary-only 写**:`StorageBackend` 可选 `ready?`/`meta?`;组合后端转发严格读(本地损坏不得被当无快照或 fallback 掩盖);`load` 的 meta touch 与 fallback 写回只写 primary 不镜像;配额降级不整体替换组合后端(只降级 primary,保留 mirror/队列)。
- **超时按逻辑操作**:一次 commit/load 共享截止时间与 AbortSignal;维护 in-flight commit,`flush`/`flushStorage` 等待「pending + in-flight」且不重复提交;`deleteSession` 先处理在途写再 `clearPrefix`;`flushStorage({sync:true})` 用独立有限总预算(不受 `opTimeoutMs:0` 影响)与 single-flight。
- **sync 队列轻量化 + 顺序/墓碑闭环**:队列只存 `{op,key,prefix,seq,agentId,sessionId,kind}`(不存完整 value),drain 时读 primary 当前值;按会话串行保证顺序、seq 丢弃过期失败/完成;持久化在独立保留根前缀(`v:1::__pg_sync__::<dbName>::…`,不被 list/evict scan 扫到);`clearPrefix` 清队列对应项并设墓碑;**墓碑过滤 fallback load**;显式 `deleteSession` 镜像删除,LRU 淘汰只清本地保留远端备份(**不镜像删除、不写墓碑**,仅显式 `load(sessionId)`/`session.id` 可按 id 恢复;`listSessions` 不做远端列表回退以免 autoResume 拉回已删/已淘汰会话)。
- **事件口径统一**:`write_failed` 的 `target` 必填、`kind` 用 `StorageKind`;`SessionStore` 按 `(target,agentId,sessionId,kind)` 连续失败只 emit 一次、成功写入复位(可同时给 debugLogs 与 hook 同口径,无需成功事件);启动期事件先入 `initLogs` 缓冲;`sdk.hook` 的 `storage` 事件不外发高频 `flush`。
- **并入 deferred #28**(IDB 错误 null 归一化);#27 由 in-flight/逻辑操作超时覆盖;#29/#30 不并入(归档时更新 deferred 状态)。
- **Status/API 收紧**:`StorageStatus.backend` 复用 `StorageBackendType | 'custom'`;`degraded` 仅表示实际落入非持久内存;`SessionStore.getStatus?()` 设为可选方法避免源级破坏;`inspect().storage` O(1) 读缓存;`createSyncedBackend` 参数拆 `mirrorTimeoutMs`/`fallbackTimeoutMs` 避免三层同名超时;抽共享 `createBuiltinBackend` 复用内置后端初始化(含 SkillStore 启动分支)。

## What Changes

1. **写失败与状态事件可观察**
   - `StorageEvent` 追加 `{ type: 'write_failed'; target: 'primary' | 'sync'; agentId: string; sessionId: string; kind: StorageKind; error: string; timeout?: boolean }`(新增 `StorageKind = SnapshotKind | '__meta__' | '__session__'`);`commit` 非 quota 失败/降级重写失败、`createSession`/`updateTitle`、`deleteSession.clearPrefix` 失败、mirror 失败均按 `target` emit(仍不 reject)。
   - `SessionStore` 内部按 `(target, agentId, sessionId, kind)` 做失败去重:连续失败首次 emit、成功写入同 key 后复位(debugLogs 与 `sdk.hook` 同口径,不刷屏);`lastError/lastErrorAt` 每次失败都更新。
   - `createChatSdk`:订阅全部事件,不过滤 `flush` 外发?——`SdkEvent` 新增 `{ type: 'storage'; event: StorageEvent }`(不含 `flush`;`flush` 仍经 `SessionStore.onEvent` 可见);`quota`/`degraded`/`evicted`/`write_failed` 写 `debugLogs`(stage `storage_*`),启动期(agent 未构造)先入 `initLogs` 缓冲、agent 建好后补写。
2. **每操作超时(逻辑操作级)与取消**
   - `StorageConfig.opTimeoutMs`(默认 10000;仅有限正数生效,`<=0`/NaN/`Infinity`/超 2^31-1 关闭/夹取);`StorageBackend` 五方法可选 `signal?: AbortSignal`。
   - 一次逻辑操作(commit/load/createSession/updateTitle/deleteSession/scan)共享截止时间与 AbortController:任一后端调用超时即整操作失败、后续调用不再发起;超时错误 `name='StorageTimeoutError'`、`code='STORAGE_TIMEOUT'`(内部类;对外经 `write_failed.timeout` 与错误文案可见);底层迟到 reject 吞掉;`scan` 超时后忽略迟到回调。
   - 统一包装实现单 timer + `finally clearTimeout`、`scan(prefix, cb, signal)` 参数正确转发;文档声明 WebStorage 同步写不可中断(只保证 Promise 有界)。
   - 维护 per-key in-flight commit:`flush`/`flushStorage` 等「pending + in-flight」且不重复提交;`deleteSession` 先等在途写(有界)再 `clearPrefix`;`flushTimeoutMs`(默认 5000)保留为调用方等待上界,文档写清与 `opTimeoutMs` 的关系(flush 早放行发 degraded,不取消操作;in-flight 不重提;最终超时发 `write_failed{timeout:true}`)。
   - IDB `onerror/onabort` 归一化 `null` 错误(#28):保证 `isQuotaError` 分支可达。
3. **写请求去重(下沉 SessionStore 单层)**
   - `SessionStore` 按 `fullKey` 维护 `lastCommitted` 签名(长度+哈希,基于一次序列化,`Pending` 与 `estimateBytes` 复用);新值与 pending 或 lastCommitted 相同则跳过(同值 pending 复用不重设 timer);成功才更新签名;配额拒写不更新(可重试);删除/淘汰/`clearPrefix` 清前缀缓存;`load` 用读到的 snapshot 播种签名(切会话/恢复后不重写未变 kind);空标记(workingMemory 空对象、todos `[]`、focus `null`、memory `''`)因值不同照常覆写。
   - `sessionLifecycle` 不再新增 `lastPersisted`/监听事件;顺手把 `persistRuntime` 与 `switchSession` 重复的 kind 采集收敛为一个函数(内部优化)。
4. **本地优先 + 远端同步(组合后端 `createSyncedBackend`)**
   - 导出 `createSyncedBackend({ primary, mirror, dbName?, fallbackRead?, fallbackTimeoutMs?, mirrorTimeoutMs?, onEvent? }) => StorageBackend`:`primary` 为 `StorageBackendType | StorageBackend`,工厂内部用共享 `createBuiltinBackend(type, dbName)` 创建内置后端;`dbName` 默认 `'chat-sdk'`,与 `StorageConfig.dbName` 不一致时 `createSessionStore` 抛错;返回后端带可选 `ready`(等 primary 就绪)与 `meta { type, sync:true, dbName }`。
   - `StorageBackend` 可选 `ready?: Promise<boolean>` 与 `meta?: { type?: StorageBackendType | 'custom'; sync?: boolean; dbName?: string }`(加法);`createSessionStoreImpl` 等待异步 backend ready(沿用 5s ready race + `durablePending` 覆盖未就绪窗口)、按 `meta.type` 取默认配额与 `StorageStatus.backend`。
   - 写:先 primary;成功后按**会话串行**进入 mirror 队列(不阻塞主链);队列只存 op 元数据(不存 value),drain 时读 primary 当前值;mirror 失败/超时按 `(target:'sync', …, kind)` emit `write_failed`(去重规则同上)并保留持久化 pending 元数据;`clearPrefix`(显式删除)清队列对应前缀 + 墓碑;LRU 淘汰只清 primary(`clearPrefixPrimaryOnly`),不镜像不写墓碑。
   - 读:普通 `get/scan` 只走 primary(commit/内部字节核算不触网);`load` 经会话级回退入口:primary strict get 判 meta —— 存在则只读本地(不触网);**损坏抛错**(不 fallback);缺失且 `fallbackRead` 开且无删除墓碑 → 从 mirror 读 meta+kinds(独立 `fallbackTimeoutMs` 默认 3000),命中走 SessionStore 配额校验后 primary-only 写回(meta bytes 正确;超配额仍返回内存快照但跳过写回并留痕);远端失败/超时按 miss 降级。`listSessions` **只读本地**,不做远端列表回退(避免 autoResume 复活已删/淘汰会话);显式 `session.id` / `switchSession(id)` 走 `load` 可按远端恢复(含 memory/workingMemory)。
   - 内存字符串键 `v:1::__pg_sync__::<dbName>::…` 存 pending/墓碑清单(大小有界,只含 key/op/seq,不占 session 配额;不被 `listSessions`/`maybeEvict` scan 扫到);同 key 后写覆盖、seq 单调;mirror 完成/失败若已被更新写或墓碑取代则丢弃(防旧值覆盖新值/删后复活);`drainSync` single-flight + 总截止时间;组合后端配额降级仅把 primary 切内存并保留 mirror/队列(不整体替换 `backend`)。
5. **宿主便利 API**
   - `sdk.flushStorage(opts?: { sync?: boolean; timeoutMs?: number; syncTimeoutMs?: number }): Promise<void>`:默认等待本地 pending+in-flight commit 落定(超时 `timeoutMs ?? flushTimeoutMs`,超时 resolved 不 reject,degraded 事件+status 反映);`sync: true` 额外以**独立有限总预算** `syncTimeoutMs ?? 5000`(不受 `opTimeoutMs:0` 影响)等待队列+在飞 mirror 排空(single-flight,失败只留痕不 reject);无 store resolve。
   - `SessionStore.getStatus?(): StorageStatus` + `inspect().storage`:最小字段 `{ backend: StorageBackendType | 'custom'; sync: boolean; degraded: boolean; pendingSync: number; lastError?: string; lastErrorAt?: number; lastSyncAt?: number }`;`pendingSync` = 队列 + 在飞 mirror 条目数;`degraded` 仅表示已降级为非持久内存(含初始化失败/运行时 quota/组合 primary 降级),瞬时错误只进 `lastError`(截断 200 字);getStatus O(1) 读缓存计数;`storage:false` → undefined。`SessionStore` 接口里 `getStatus` 为可选方法(避免源级破坏)。
6. **文档与类型**
   - 同步主包/headless d.ts(`StorageEvent`/`SdkEvent`/`StorageConfig.opTimeoutMs`/`StorageBackend.ready?/meta?/signal?`/`StorageKind`/`StorageStatus`/`SessionStore.getStatus?`/`ChatSdk.flushStorage`/`createSyncedBackend` 导出与 `index.ts`/`index.headless.ts`)。
   - `persistence-schema.md` 补:组合后端架构与请求时序、保留键布局、墓碑/淘汰语义、`listSessions` 本地-only、失败事件与节流、超时/flush 语义、`StorageStatus`、仍不提供的事务/CAS/批量协议;`usage-guide.md/.en.md` 补示例;`CLAUDE.md` 持久化契约同步。
   - `deferred.md` 更新 #27/#28 已随本 change 处理;#29/#30 留后续。

## Capabilities

### New Capabilities

- `storage-backend-reliability`:自定义后端持久化的失败可观察性(去重事件/启动缓冲)、逻辑操作级超时与取消、in-flight flush 语义、SessionStore 单层写去重、`flushStorage` 与 `inspect().storage` 控制面、IDB 错误归一化。
- `storage-local-first-sync`:基于组合 `StorageBackend`(`createSyncedBackend`)的本地优先 + 远端镜像隔离 —— ready/dbName/严格读/primary-only 写、轻量持久化 sync 队列与墓碑、显式删除镜像/淘汰保留远端备份、本地缺失仅按会话恢复(列表不触网)、远端失败不影响本地、宿主控制面。

### Modified Capabilities

(无。legacy 单文件主 spec 不写 MODIFIED,归档时走 ADDED 新能力。)

## Impact

- **代码**:`src/core/backends/storage.ts`(超时/逻辑操作截止、in-flight、去重、事件/状态、`createBuiltinBackend`、`createSyncedBackend`);`src/core/backends/skillStore.ts`(复用 `createBuiltinBackend`);`src/core/sdk/createChatSdk.ts`(事件订阅/initLogs 缓冲/SdkEvent、`flushStorage`、`inspect().storage`、storage 选项校验、setData 等既有);`src/core/sdk/sessionLifecycle.ts`(kind 采集收敛、监听 in-flight 去重后无需 lastPersisted);`src/core/sdk/optionsResolver.ts`(不扩顶层实例 union;配置校验);`src/core/types/index.ts` + `types/index.d.ts` / `types/headless.d.ts` + `src/core/index.ts`/`index.headless.ts` 导出清单。
- **公共面(加法,minor)**:`StorageConfig.opTimeoutMs`;`StorageBackend` 可选 `ready?`/`meta?`/方法 `signal?`;`StorageEvent` 新成员 `write_failed`(target/kind 必填);`StorageKind`/`StorageStatus` 类型;`SdkEvent` `{type:'storage', event}`;`SessionStore.getStatus?()` 可选方法;`ChatSdk.flushStorage()`;导出 `createSyncedBackend`。`storage` 顶层类型不变(仍 string|StorageConfig|false)。
- **测试**:selftest(超时单 timer/清理/边界、逻辑操作截止、in-flight/flush、去重各入口与配额/sync 失败、IDB null 错误、组合后端 ready/dbName/严格读/primary-only/tombstone/队列序号/超时、StorageStatus);e2e(故障/挂起/恢复自定义后端、sync 本地优先、慢 mirror 不影响 send/switch/load、本地损坏、队列持久化/多实例、storage:false/memory、type 对齐与计数);既有 storage/memory 测试全绿。
- **不做**:跨 key 事务、版本/CAS、多端冲突合并、服务端批量/预取协议、`SkillStore` 对外接口的行为/状态/超时改造(仅复用 `createBuiltinBackend` 初始化);不做主后端失败的业务层自动重试队列(由去重失效+下一轮/调用方重试;mirror 队列重试属本 change)。
- **顺序**:先提交已完成的 `memory-architecture-fixes`(工作区),再实施本 change。
