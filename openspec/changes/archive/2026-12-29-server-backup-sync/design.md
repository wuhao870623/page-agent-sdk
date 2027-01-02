# Design

## Context

4.34.0 已发布 `createSyncedBackend`(local-first:本地 primary + 远端 mirror 异步队列/墓碑/回退读/状态)与 `flushStorage({sync})`/`inspect().storage`。示例 `examples/memory-sync-demo/` 已实现并手工验证服务端优先原型(`serverFirstBackend.ts`、`serverStorageBackend.ts`、`localKeyCache.ts`、`server-file-storage.mjs`、`App.vue`)。用户明确心智模型与要求:

- **前端存储≈内存(快、可重建缓存),服务端≈硬盘(持久备份/多端同步源)**;
- 本地正常使用;**前端没有缓存(新设备/清空)启动时先把服务端同步到前端缓存再读**;服务端失联默认走本地,恢复连通后自动补同步;
- 版本/时效保护:服务端旧版本不覆盖前端最新记忆,服务端更新版本可被采纳;
- **不要策略/调优配置**:入口固定流程,只需要接入服务端存储/地址(可选本地缓存类型/dbName),其余内部默认;
- 文档、example、test 同步。

三路只读评审(同步正确性/API与文档/实施可行性)发现并需在规划闭合的问题:`ready` 纳入推送无界、`SyncedControl`/strict read/fallback 信封泄漏、clearPrefix 删除复活(离线/多端)、并发与时钟、待推送被淘汰/配额丢、定时器无 dispose、幽灵 `remoteTimeoutMs`/`flushStorage({pull})` 多余、主 spec「不提供 CAS」冲突、原型 `__memsync` 迁移、同库策略切换读坏、测试/文档缺口。以下决策已吸收。

## Goals / Non-Goals

**Goals:**
- 新入口 `createServerSyncStorage` 固定「本地为主 + 服务端备份双向版本同步」流程;零策略/超时/重试配置;仅 `server` 必填,可选 `cache/dbName`。
- 启动空缓存先拉服务端灌入本地缓存再读;`listSessions`/`autoResume` 可发现服务端会话;`ready` 有界且不等待推送。
- 本地先写立即返回 + 持久化队列 + 后台推送/退避重试 + 恢复后「拉+推」;`flushStorage({sync:true})` 双向有界不 reject;`StorageStatus` 原生可观察(`remoteAvailable/lastPullAt/syncConflicts`)。
- 版本信封/删除水印/可选 CAS 防旧覆盖与删除复活;local-first `createSyncedBackend` 及默认行为零变化;local-first 与 backup-sync 本地缓存命名空间隔离。
- 文档/示例/主 spec/类型/测试全部同步;断言数不减。

**Non-Goals:**
- 公共配置项 `strategy/prefer/startupTimeoutMs/retryIntervalMs/clientId/fallbackRead/fallbackTimeoutMs/pull`;不改 `createSyncedBackend` 选项/签名/行为。
- 无前端缓存直连服务端不新增 SDK 方法(直接用 `createHttpStorageBackend` 作为 `storage.backend`);`cache:'memory'` 仅会话内缓存(刷新丢队列,文档明示)。
- CRDT/版本向量/多主合并/实时推送/服务端鉴权/多租户/增量同步/服务端批量协议。
- 兼容原型 `__memsync` 公共数据(仅本地开发数据,示例清理+文档);4.34 local-first 客户端与 server-backup 客户端共用同一服务端(文档强约束+命名空间隔离)。

## Decisions

### D1 · 极简入口与内部默认

```ts
export interface HttpStorageBackendOptions {
  baseUrl: string
  headers?: Record<string, string>
  fetch?: typeof fetch
}
export interface ServerSyncStorageOptions {
  /** 服务端存储:后端 SDK 的 StorageBackend 实例、baseUrl 字符串或 { baseUrl, headers?, fetch? } */
  server: StorageBackend | string | HttpStorageBackendOptions
  /** 本地缓存:默认 'indexed';可传 'local' | 'memory' | StorageBackend */
  cache?: StorageBackendType | StorageBackend
  /** 库名,默认 'chat-sdk';同时作为返回 StorageConfig.dbName */
  dbName?: string
}
export function createServerSyncStorage(opts: ServerSyncStorageOptions): StorageConfig
export function createHttpStorageBackend(opts: HttpStorageBackendOptions): StorageBackend
```

- `server` 为字符串/对象时经 `createHttpStorageBackend` 按约定 REST 契约访问;为实例时直接使用(后端 SDK 提供的 `StorageBackend`)。`cache` 缺省 `'indexed'`.
- **无公共调优项**:内部常量 — 启动合并预算 1200ms(整体含本地写,受单 deadline 控制,远小于 SessionStore 5s 就绪窗口)、单次远端操作 10000ms、推送 debounce 80ms、重试退避 2.5s→5s→10s→20s(上限 30s)成功复位、clientId 随机、本地缓存内部命名空间隔离(见 D2)。
- 返回 `StorageConfig` 直接用于 `createChatSdk({ storage: createServerSyncStorage({...}) })` 或 `createSessionStore(config)`;`dbName` 一处配置避免 4.34 不一致抛错;`storage` 顶层类型不加字段。
- **旧 `createSyncedBackend` 原样保留**:不改签名/选项/行为/测试;新引擎独立模块 `src/core/backends/serverSync.ts`(+ `httpBackend.ts`/纯函数 `syncEnvelope.ts`),共用 `OpDeadline/runSerial/createBuiltinBackend` 等内部 helper(按需从 storage.ts 导出内部符号或移动共享工具,不进公共入口)。这样默认 local-first 零变化可机械保证。

### D2 · 版本信封、删除水印、命名空间与保留键

```ts
export interface StorageEnvelope {
  __pgSync: 1
  value?: unknown
  version: number
  updatedAt: number
  writer: string
  deleted?: true
}
export interface VersionedResult { applied: boolean; current?: StorageEnvelope }
```

- **比较** `compareEnvelope(a,b)`:`updatedAt` → `version` → 墓碑优先 → `writer` 字典序;>0 表示 a 更新。`decodeEnvelope` **严格校验**:仅当 `__pgSync===1` 且 `version/updatedAt` 为有限数、`writer` 为字符串、键集受限时才当信封,否则按 legacy 裸值 `{value:raw, version:0, updatedAt:0, writer:'legacy'}`(防业务值巧合含 `__pgSync` 误判);信封格式 wire v1 字段只增不改。
- **本地写版本**:`version = max(local.version, knownRemote.version) + 1`;`updatedAt = max(Date.now(), knownRemote.updatedAt ?? 0)`(避免本机时钟落后于已见远端时刚写值被判旧);`writer=clientId`;每次远端读/合并更新 `knownRemote`。跨设备极端时钟偏差与 LWW 限制写入文档;被远端更新取代的本地待推送计 `StorageStatus.syncConflicts` 并留 debugLogs 留痕,不静默。
- **墓碑**:`del` 写墓碑信封(不物理删 key,保留版本信息);`get/scan` 隐藏墓碑返回 undefined/跳过;墓碑 GC 策略写入文档(可后续清理)。
- **删除水印(clearPrefix 防复活)**:`clearPrefix(prefix)` 记录 `{prefix, updatedAt, writer}` 删除水印,持久化:
  - 本地侧:清本地缓存前缀 + 更新本地 watermarks 状态;待推送队列记 clear 操作(含水印时间)。
  - 远端侧:水印存保留键 `v:1::__pg_sync__::<dbName>::deletions`(信封/版本化 JSON map `prefix -> {updatedAt, writer}`;支持 `putIfNewer` 时 CAS 合并,否则读-合并-写 best-effort)。
  - `mergeFromRemote`:先读取远端 watermarks 与本地 watermarks 按 prefix 取较新合并;对远端条目若 `updatedAt <= watermark[prefix]` 则**跳过不采纳**(即使本地缺失);本地已有覆盖条目若 `<= watermark` 则删除本地副本;本地独有键回传前同样检查水印(被删除旧数据不上传);待推送 set/del 若被更新水印覆盖则丢弃;水印之后的新写入(`updatedAt > watermark`)允许保留/新写(合法新记忆)。
  - 远端旧条目 V1 不物理删除(避免误删并发新写);文档提供可选 GC(仅删严格早于水印且无待推送的条目)。
- **保留键与本地缓存隔离**:
  - 本地状态键(仅本地缓存,不上传远端):`v:1::__pg_sync__::<dbName>::backup-state`(待推送队列元数据/本地 watermarks 副本等);业务 `get/scan`、`listSessions`、evict scan 隐藏/不命中;composite `clearPrefix` 保护该键(不因业务 prefix 删除);`dbName` 校验不得含 `::`/为保留名。
  - 本地缓存物理命名空间与 local-first primary 隔离:`createServerSyncStorage` 为内置 `cache` 派生独立库/前缀(IndexedDB DB 名与 localStorage key 前缀带 `::sync-cache` 内部标识);信封只存在该隔离命名空间;4.34 `createSyncedBackend` 读 raw 不会读到信封;切回/混用不损坏;自定义 `cache` 实例由调用方保证独立(文档)。
  - 原型 `__memsync` 不自动兼容(非公共数据):示例升级任务给出清理本地缓存/`local/server-memory.json` 提示;测试数据重建。
  - 本地状态键持久化失败(配额等)记 `lastError`/留痕(不静默吞)。

### D3 · 启动、读、写、同步状态机与 SessionStore 控制面

- **启动 `ready`(严格有界,不等待推送)**:
  1. 初始化本地缓存(内置 cache 打开/失败降级 memory + 状态留痕);读取本地待推送队列/水印
  2. 单 deadline(1200ms,内部常量)内执行 `pullAndMerge`:读取远端删除水印 + `mirror.scan(namespacePrefix)` 合并(**空本地缓存→服务端全部会话/记忆写入本地缓存**;远端更新采纳、本地更新保留并补队列、本地独有有效键在未被水印覆盖时补队列回传);本地写逐键 try/catch(配额错误跳过该键并记 `lastError`,不中断 ready)
  3. 本地写失败/超时/服务端不可用:保留已合并项与本地缓存,resolve `true`(远端失败不阻塞启动);本地缓存完全不可用降级 memory 并置状态
  4. **不等待推送**:合并完成后仅 `schedulePush()` 即 resolve;`flushStorage({sync:true})` 才是等推送排空入口
  5. 推送/合并失败启动重试定时器(退避);恢复连通时重试执行 **pull+merge 然后 push**(不只是推本地);成功清 timer/lastError 复位?(`lastError` 保留最近一次语义,详见 D4)
- **首次读**:SessionStore 在 `ready` 后 `load`/`listSessions` 读本地缓存;空缓存已灌入服务端快照和全部会话 meta → `listSessions`/`autoResume`/`session.id` 均可发现并恢复服务端会话;`fallbackRead/fallbackTimeoutMs` 不适用于 server-sync(无此配置;`loadFallback` 在控制面 no-op 返回 undefined)。
- **读路径**:业务 `get/scan` 读本地缓存并解包/隐藏墓碑与内部键;`strictGetter` 解包信封但记录损坏/损坏检测不变;SessionStore 的 `load`/signatures/applySnapshot 看到原始业务值。
- **写路径**:`set` 写本地信封立即返回 + 入队持久化 + `schedulePush`(80ms);`del` 写本地墓碑信封 + 入队;`clearPrefix` 本地清理 + 水印更新 + 入队。本地写失败照常 reject 给 SessionStore(write_failed primary 语义)。
- **推送 `pushPending`**(single-flight,队列 FIFO,op 引用去重):
  - `set`/`del`:若 `mirror.putIfNewer` 存在 → 原子 CAS;`applied:true` 成功;`applied:false` 时比较 `current`(若远端更新则采纳远端本地、丢弃旧待推送、计 `syncConflicts`;若 candidate 更新但服务端异常拒绝则保留队列重试)。无 CAS → `mirror.get` 解码比较:远端更新采纳本地并丢旧待推送,本地更新才 `mirror.set`;成功更新 `lastSyncAt/remoteAvailable`、清 lastError?、移除 op。
  - `clearPrefix`:合并上传删除水印(见 D2),然后移除/裁剪队列;不物理删除远端新条目。
  - 任何远端错误/超时:保留队列项,置 `remoteAvailable=false/lastError/lastErrorAt`,排退避重试;`pushPending` 不 `await` 在 ready 中。
- **`flushStorage({ sync: true })`(server-sync)**:
  - 顺序:取消推送 debounce → `store.flush(timeoutMs)`(本地 debounce 提交完成并入队)→ 控制面 `syncNow(syncTimeoutMs)`:`pullAndMerge`(含水印/空缓存/远端新版本;记录 `lastPullAt` 若采纳了更新) → `pushPending` 排空;总预算 `syncTimeoutMs`(默认 5000)有界,超时留痕不 reject;成功后 `pendingSync=0`。
  - local-first `createSyncedBackend` 的 `flushStorage({sync:true})` 保持 4.34 语义;未传 sync 只等本地 flush 行为不变。
  - 拉取到更新后当前会话内存中间件不热更新:宿主在 `flushStorage` 后比较 `inspect().storage.lastPullAt` 变化决定 reload/switchSession(示例实现);文档写清。`flushStorage` 签名/返回 `Promise<void>` 不变,不加 `pull` 参数。
- **并发与条件写**:`mergeFromRemote`、`pushPending`、`syncNow`、本地 `set/del/clearPrefix` 通过 sync 互斥/串行队列协调;采用远端值前重读本地信封再次 `compareEnvelope`,只覆盖不新于远端本地值;移除 pending 仅移除版本/时间不新于被采纳/推送成功的条目(不按 key 清空);CAS current 采纳同样条件写;并发测试注入延迟验证不丢新写/不误删。
- **`SyncedControl` server 语义**(内部接口扩展,非公共):
  - `strictGetter`:经 composite STRICT_GET 解包信封并保持损坏检测
  - `setPrimaryOnly(key, value)`:meta touch/本地缓存写回时信封化但不 bump version/updatedAt、不入队、不触远端(保留版本元数据)
  - `loadFallback`:server-sync 返回 undefined(空缓存由启动合并/显式 flush 灌入;不再按会话触碰 mirror)
  - `clearPrefixPrimaryOnly(prefix)`:仅清本地缓存前缀(不写水印、不触远端、不影响队列保留键);如有待推送受保护逻辑见 D5
  - `degradePrimary`:本地缓存切内存、留痕 `degraded`;队列随内存保留(docs 注明 reload 后本地内存缓存/队列丢失,由服务端恢复)
  - `dispose`:清 retry/debounce timer、abort 在途远端调用、标记 disposed 拒绝新调度;`SessionStore.dispose()` 调用;Node timer `unref?.()`;普通 local-first 控制面 dispose 保持无副作用。

### D4 · 状态、事件、生命周期

```ts
export interface StorageStatus {
  // ...4.34 既有字段
  /** 仅 server-sync:服务端备份当前是否可达(启动探测后布尔) */
  remoteAvailable?: boolean
  /** 仅 server-sync:最近一次拉取采纳了远端更新(>0 条)的时间;宿主据此决定 reload */
  lastPullAt?: number
  /** 仅 server-sync:本地待推送被远端较新版本取代的累计次数 */
  syncConflicts?: number
  /** 仅 server-sync:本地缓存已用字节/容量上限(默认 indexed 50MB / local 4MB / memory 不限额) */
  cacheBytes?: number
  cacheLimit?: number
}
```

- 非 server-sync(含 local-first/普通/内存)不输出上述新字段;`sync` server-sync 为 true;`pendingSync`=待推送队列+在途 push 数量;`lastError/lastErrorAt` 保留最近一次错误语义(成功不清空,与 4.34 一致);`lastSyncAt` 最近一次远端写入/拉取成功时间;`degraded` 本地缓存/primary 实际降级。
- `inspect().storage` O(1) 读缓存状态;`collectStatus` 显式合并 control 的新字段(非自动)。
- 失败复用 `write_failed{target:'sync'}`(去重/成功复位)与 debugLogs `storage_write_failed`;新增冲突 debugLogs `stage:'storage_sync_conflict'`。不新增事件类型。
- 启动期同步失败:在 `attachControl` 之前发生 → 确保 SessionStore 在 `await ready` 前/后都转发控制事件或启动期失败缓冲补发(实现选择:先 attach 再 await ready,事件不依赖 backend 变量),使 `onEvent`/debugLogs `initLogs` 可观察;最差至少 `inspect().storage.lastError/remoteAvailable` 可见,测试锁定。
- 生命周期:`SyncedControl.dispose()` 契约见 D3;Node 测试验证 dispose 后无活动 timer/请求;退避定时器 `unref` 防挂进程。

### D5 · 配额、淘汰、队列安全与无缓存直连

- 待推送数据保护:SessionStore `maybeEvict` 在 server-sync 下跳过含待推送 op 的会话前缀(control 提供查询 `isPrefixPending(prefix)`);`clearPrefixPrimaryOnly` 仅在无待推送时清本地;有 pending 的无法淘汰则记录/保留,避免离线写被缓存淘汰吃掉。
- merge 本地写入逐键容错:单 key 配额错误跳过并记 `lastError`/debugLogs,不抛穿 `ready`;缓存初始化失败降级 memory;`localStorage` 容量~5MB 文档注明默认建议 `indexed`,大快照可 `cache` 选型/配额限制。
- 队列持久化失败:更新 `lastError/lastErrorAt` + debugLogs(不静默);保留内存队列继续尝试。
- 本地缓存清空按钮(宿主/示例)在有 pending 时提示;正式 API 无清缓存方法。
- **前端完全无缓存**:文档/示例对照表说明 `storage:{ backend: createHttpStorageBackend({ baseUrl }) }` 直接服务端(服务端唯一存储,无本地队列/版本,失败走 `write_failed{target:'primary'}`);`cache:'memory'` 为仅会话内存缓存(刷新丢队列,文档明示);默认推荐持久化缓存。无新增 SDK 方法。

### D5.1 · 前端缓存空间管理(有限存储)

- **缓存预算**:`cache` 为 `indexed` 默认上限 50MB、`local` 4MB(与现有 `defaultMaxBytesFor` 一致)、`memory` 不限额;custom backend 由实现方约束;业务快照信封计入预算,内部队列/删除水印保留键不参与淘汰且单独预留空间。
- **LRU 淘汰**:启动合并写入后与写后 debounce,若 `cacheBytes > cacheLimit * 0.9` 按会话 `lastAccessed` 升序淘汰**完整最旧会话前缀**(本地缓存 key 全删,不删服务端、不写删除水印、不入待推送队列),直到 `<= cacheLimit * 0.7`;记录缓存淘汰 debugLogs(计数如 `cacheEvictedSessions` 非配置)。
- **保护集合**:含待推送 op 的会话、最近使用/当前活跃会话(最近 `lastAccessed` 至少保留 1 个)、内部保留键(队列/水印)永不淘汰;受保护集合本身超预算时允许临时越过上限(优先把 pending 推到服务端,成功后转为可淘汰);沿用 pending 跳过逻辑。
- **配额错误处理**:本地缓存写(启动合并/业务写/队列持久化)遇 `QuotaExceededError` → 先淘汰空闲会话缓存(再次检查保护集合)后重试一次;仍失败:合并逐键跳过该键并记 `lastError`/debugLogs 不打断 ready;业务写本地失败照常 reject(可观察);待推送元数据无法落盘则保留内存并记 `lastError`,绝不用淘汰/清缓存删除唯一的待推送数据。
- **超大单会话**:单会话快照字节超过缓存预算时跳过缓存其快照 kinds(不强行超限);在线 `load`/`switchSession` 时从服务端按需拉取,离线不可用并显式报「缓存未命中且服务端不可用」而不得当成空快照新建覆盖;文档明示。
- **可观察**:`inspect().storage` 扩展 `cacheBytes?/cacheLimit?`;示例展示缓存占用/上限;文档说明「本地缓存可丢弃、服务端是完整备份;`local` 仅 4MB 建议 `indexed`;清缓存不丢服务端数据」。
- **恢复**:淘汰的会话下次在线启动合并可重新灌入;缓存清空后启动先服务端灌入(已有规则);不因淘汰写删除水印/不触发远端删除。

### D6 · CAS 与服务端文件存储契约

- `StorageBackend` 仅新增可选:
  `putIfNewer?(key: string, candidate: StorageEnvelope, signal?: AbortSignal): Promise<VersionedResult>`
  (删除 `getEnvelope`;读取信封统一 `mirror.get` + 内部 `decodeEnvelope`)。`assertStorageBackend` 仍只校验五方法。
- `examples/node/server-file-storage.mjs`:
  - `PUT /kv` body `{key, value, ifNewer?: true}`:`ifNewer` 时 `value` 必须为合法信封(`__pgSync===1`、有限 `version/updatedAt`、字符串 `writer`、合法 `deleted`),否则 400 `{error:'invalid envelope'}`;在文件串行写链内读取当前条目按与 SDK 相同规则比较:候选更新则原子写入返回 `{ok:true,applied:true}`;旧/相等则不写盘返回 `{ok:true,applied:false,current}`(current 归一化信封,legacy 裸值归一为 v0);非 `ifNewer` 保持 4.34 语义。
  - `GET /kv?key=` 返回存储原值(信封或 legacy 裸值;不再新增 envelope 查询);`POST /scan` 返回当前原值(客户端 decode);独立服务与 Vite 插件共用 handler(`vite.config.ts` 不改接线)。
  - `mutate` 支持条件回调 `{applied:false}` 时不写盘;错误/并发/legacy/畸形信封测试;CORS `*`/无鉴权/单实例文件限制文档注明,生产换 DB 条件写(`UPDATE ... WHERE` / 事务)+鉴权。
  - 比较规则在 TS 客户端与 JS 服务端双实现:文档给规则表 + 跨端共享测试向量 fixture(固定用例在 selftest/e2e 双端跑一致)。
- 无 CAS 远端:回退 `get→compare→set`,文档标明并发窗口 best-effort。

### D7 · 示例升级与文档/测试同步

- **示例**:
  - `examples/memory-sync-demo` 删除 `serverFirstBackend.ts`、`localKeyCache.ts`、`serverStorageBackend.ts`;改用 `createServerSyncStorage({ server: { baseUrl:'/api/server-memory' } })`;UI 去掉策略/模式下拉与重复 serverFirstStatus,保留:长期记忆编辑/保存(`setMemory`+`flushStorage({sync:true})`)、服务端备份状态(`inspect().storage`: remoteAvailable/pendingSync/lastPullAt/lastError)、模拟服务端离线(用 SDK HTTP backend 外包一层离线抛错薄适配)、立即同步(比较 `lastPullAt` 决定 reload 应用服务端新记忆)、清本地缓存并重载(服务端回填,支持 indexed/local 清理)、服务端文件文档查看(标注信封格式可读)。
  - 本地缓存默认 `indexed`(可选文档示例 localStorage;示例不暴露模式选择);原型缓存前缀旧键/旧服务端文件清理提示写入示例 README/注释。
  - `examples/node/server-file-storage.mjs` 实现 CAS;README/示例 README/DevNav/根 README 中英同步(服务端备份同步描述)。
- **文档**:`doc/persistence-schema.md` 新章(类比内存/硬盘、信封/比较、删除水印、保留键、启动顺序/空缓存灌入、队列/重试/flush、CAS HTTP 契约、选型表、限制/迁移/混用/GC;更新 §1.3/1.4、§7、Q11/Q12、`594` LWW 限定、`697` 表述、`83` 不提供项改写)、`doc/usage-guide.md`+`.en.md` §10(最小接入示例、无缓存直连、cache 选型、`flushStorage({sync})` 双向、`inspect().storage` 新字段、server-file-storage 独立运行/CORS/无鉴权限制)、`CLAUDE.md` 持久化/事件/超时/计数契约、`doc/architecture.md` §⑥/矩阵、`skills/page-agent-sdk-integrate/references/{api,advanced,options,integration-prompt}.md`(补 4.34 漏掉的 createSyncedBackend + 新入口/契约/限制)、`CHANGELOG.md` 4.35.0、`openspec/changes/README.md`、v5 规划两步同步(实施前 API 形状:`flush` `sync` 双向、`StorageStatus` 新字段、`createServerSyncStorage` 保留;发布后基线计数/迁移表加新模块示例)。
- **测试**:
  - selftest `sec-153`:比较/严格解包/legacy/坏信封/碰撞表驱动;启动合并/空缓存灌入/超时回退/本地独有回传;离线队列持久化+重建;重试退避与恢复拉+推;旧版不覆盖/新版采纳/`lastPullAt`/`syncConflicts`;删除水印(离线删重载不复活、多端删除旧端不复活、水印后新写保留);并发条件写/按版本清 pending;SyncedControl(strict/touch/loadFallback no-op/LRU 保护/dispose 无 timer 无请求);逐键配额容错/缓存降级;Node 无 window/localStorage(memory cache);local-first 默认零变化;旧原型 `__memsync` 不泄漏。
  - e2e `storage-server-backup-sync.mjs`(注册 e2e-integration):`createChatSdk` + `createServerSyncStorage` 端到端:空缓存启动从服务端灌入会话列表+记忆/autoResume;离线写→恢复补同步;`inspect().storage` 新字段;`flushStorage({sync:true})` 双向有界不 reject/`lastPullAt` 变化;服务端新版重载生效/旧版不覆盖;CAS 真实 `startServerFileStorage(port:0,临时文件)` 接受/拒绝不落盘/legacy/畸形 400/多客户端并发;local-first/普通自定义回归。
  - browser `tests/browser/memory-sync-demo.spec.ts`:mock LLM 或纯存储操作验证示例保存/离线/恢复/清缓存回填/状态显示;更新 CLAUDE spec 清单/计数;类型/对齐(新增 storage 类型 Same/keyof 断言)/导出/体积/计数门禁;基线 4777/1500/204 → 新计数。

## Risks / Trade-offs

- 客户端时钟偏差/LWW 限制:本地写用 `max(Date.now(), knownRemote.updatedAt)` 缓解已见远端;跨设备极端偏差仍可能冲突;CAS 原子兜底,冲突计 `syncConflicts`/留痕;极端场景建议服务端时钟/版本校验(非本 change)。
- 启动拉取全量命名空间 + 本地逐 key 写:适用中小规模;大快照/海量会话性能与 localStorage 限额写入文档;默认 `indexed` + 建议 `maxBytes`;增量同步列为非目标/deferred。
- 删除水印/墓碑保留占用:V1 不物理删旧条目(安全优先);文档 GC 策略;数量增长可观测。
- 混合部署/切换:4.34 local-first 写入者与服务端备份写入者不能共用同一服务端数据命名空间;本地缓存内部隔离;文档强约束 + 测试防信封泄漏;旧原型数据不兼容清理。
- 信封碰撞/损坏:严格结构校验 + 损坏保持既有报错语义;畸形 CAS 400。
- `storage.ts` 体量:新引擎独立模块 `serverSync.ts`/`httpBackend.ts`/`syncEnvelope.ts`,local-first 路径不动;共享 helper 需最小导出内部符号。
- 服务端文件示例安全:无鉴权/CORS 开放/单实例写链,仅演示;生产契约写入文档(DB 条件写/鉴权)。

## Migration Plan

**4.35.0(minor,加法)**:`createSyncedBackend`/local-first/`StorageConfig` 零变化;新入口独立;旧原型 `__memsync` 不兼容(示例清理提示);混用约束/无缓存直连/`cache:'memory'` 代价写文档;发布按 checklist,完成后同步 v5 基线/迁移表并归档本 change(含两个 MODIFIED 主 spec)。
