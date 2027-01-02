# Proposal

## Why

用户需要把「记忆同步到服务端文件存储」做成**默认流程而不是一堆配置**：

> 前端存储≈内存（快、可重建的缓存），服务端≈硬盘（持久备份/多端同步源）；前端正常使用本地存储；启动/接入服务端时自动同步——本地空缓存先从服务端灌入，服务端失联走本地，恢复连通后自动补同步；按版本/时效合并，服务端旧版本绝不覆盖前端最新记忆。

现有 4.34.0 `createSyncedBackend` 是 local-first 单向上行镜像（不启动拉取、无版本信封、空缓存只有显式 session.id fallback），不满足上述体验。已在 `examples/memory-sync-demo/` 做过服务端优先原型并手工验证，但只停留在示例内：`inspect().storage` 不反射、本地缓存/队列/墓碑是示例代码、无 CAS、顶层配置繁琐、无测试/文档。

2026-12-29 三路只读评审 + 用户讨论修订结论：
- **不要策略/调优配置项**：入口固定为「本地为主 + 服务端备份双向同步」，只需要接入服务端存储/地址（可选本地缓存类型/dbName），其余内部默认；
- 与用户澄清：**前端无缓存（空/清空/新设备）启动时必须先把服务端同步到前端缓存再读取**，不是直接空启动；`listSessions`/`autoResume` 合并后能发现服务端已有会话；
- 旧 `createSyncedBackend` 保持 4.34 行为不变，不复用策略开关；新能力独立入口 `createServerSyncStorage`；
- 评审发现的 P0/P1 必须在规划中闭合：`ready` 有界不等待推送、删除水印防复活、`SyncedControl`/strict read/fallback 信封不泄漏、定时器生命周期、并发/时钟/配额/原型迁移/主 spec MODIFIED 等。

## What Changes

1. **新固定流程入口 `createServerSyncStorage`（加法 minor，无策略/超时/重试等配置）**
   ```ts
   export interface ServerSyncStorageOptions {
     /** 服务端存储:后端 SDK 的 StorageBackend 实例、baseUrl 字符串或 { baseUrl, headers?, fetch? } */
     server: StorageBackend | string | HttpStorageBackendOptions
     /** 本地缓存:默认 'indexed'(浏览器持久缓存);可传 'local' | 'memory' | StorageBackend(测试/Node) */
     cache?: StorageBackendType | StorageBackend
     /** 库名,默认 'chat-sdk'(写入返回 StorageConfig.dbName,避免两处配置不一致) */
     dbName?: string
   }
   export function createServerSyncStorage(options: ServerSyncStorageOptions): StorageConfig
   export function createHttpStorageBackend(options: HttpStorageBackendOptions): StorageBackend // 可选:前端无缓存直连服务端或给 createServerSyncStorage 内部使用
   ```
   - 语义固定（全部内部默认，无 `strategy/prefer/startupTimeoutMs/retryIntervalMs/clientId/fallbackRead/pull` 配置）：
     - **本地为主 + 服务端备份（前端≈内存缓存、服务端≈硬盘）**：读写走本地缓存立即返回；启动 `ready` 在 SessionStore 首次读之前限时拉取服务端命名空间合并入本地缓存（本地为空→全部服务端快照/会话列表灌入缓存；服务端更新→采纳；本地更新→保留并排队上传；服务端缺失的本地有效键→补队列回传）。`ready` 不等待推送（用内部 1200ms 预算，整个启动合并有界）；服务端不可用/超时直接用本地启动（本地空也先空启动）。
     - **自动同步/失联兜底**：写本地立即返回并入持久化待推送队列（80ms 后台推送）；离线/失败按内部指数退避重试；恢复连通自动 **拉取合并服务端 + 推送本地队列**；`flushStorage({ sync: true })` 在 server-sync 下执行「本地 flush → 拉取合并（含空缓存/新会话）→ 推送排空」，受 `syncTimeoutMs` 有界、不 reject；local-first 语义不变。
     - **版本/时效防覆盖**：信封 `{ __pgSync:1, value, version, updatedAt, writer, deleted? }`；比较顺序 `updatedAt > version > 墓碑优先 > writer`；本地写 `version=max(本地,已知远端)+1`、`updatedAt=max(Date.now(), 已知远端 updatedAt)` 防时钟落后于已见远端；服务端旧版本绝不覆盖本地新记忆；远端更新才采纳并记录 `lastPullAt`；本地待推送被远端更新取代时计 `syncConflicts` 并留痕。
     - **删除不复活**：`del` 墓碑信封；`clearPrefix` 使用持久化**前缀删除水印**（远端保留键 + 本地状态），合并时过滤旧条目/修剪旧本地副本、旧离线端拉取水印后不上传被删旧数据；不依赖物理删除时机。
     - **空缓存/新设备**：启动合并先灌入前端缓存再 `load/listSessions`，`autoResume` 与 `listSessions` 可见服务端已有会话；不再使用 `fallbackRead` 按会话显式回退。
     - **本地缓存隔离与容错**：`createServerSyncStorage` 内部使用独立本地缓存命名空间（与 4.34 local-first 的 primary 数据隔离，信封不泄漏）；支持 `indexed/local/memory/自定义`；缓存初始化失败降级内存并留痕；merge 写本地逐键容错（配额错误跳过并记 `lastError`，不打断 `ready`）；有待推送的会话不被 LRU 淘汰；缓存/队列持久化失败可观察。
     - **生命周期**：`SyncedControl.dispose()` 清所有 retry/push timer、abort 在途远端请求、拒绝新调度；`SessionStore.dispose()` 调用；Node timer `unref`；`SyncedControl` 在 server-sync 下明确 `setPrimaryOnly`（信封化、不 bump 版本、不入队）、`loadFallback` no-op、`clearPrefixPrimaryOnly` 只清本地缓存、`strictGetter` 解包保留损坏检测。
     - **原生状态/事件**：`StorageStatus` 新增可选 `remoteAvailable?`、`lastPullAt?`、`syncConflicts?`、`cacheBytes?`、`cacheLimit?`（非 server-sync 省略）；既有 `sync/pendingSync/lastError/lastErrorAt/lastSyncAt/degraded` 沿用（`lastError` 保留最近一次错误语义）；`inspect().storage` O(1) 反射；失败复用 `write_failed{target:'sync'}` 去重/复位 + debugLogs；启动期失败至少经 `remoteAvailable/lastError` 可见（事件补发或文档明确）；不新增事件类型。
     - **CAS 可选协议**：`StorageBackend` 仅新增可选 `putIfNewer?(key, candidate: StorageEnvelope, signal?) => Promise<VersionedResult>`（删除 `getEnvelope`）；无 CAS 回退 `get→compare→set` 并在文档标 best-effort；`StorageEnvelope`/`VersionedResult` 公共导出（wire v1）；服务端 `examples/node/server-file-storage.mjs` 在串行写链内实现 `PUT /kv {ifNewer:true}` 原子条件写（非法信封 400、拒绝不写盘返回 `{applied:false,current}`、legacy/缺失/相等/墓碑契约写死），`serverStorageBackend` 客户端实现 `putIfNewer`；`compareEnvelope/decodeEnvelope` 仅模块内导出供测试，严格校验信封结构（防业务值含 `__pgSync:1` 被误判）。
     - **并发安全**：merge/pull、push、本地写、CAS 采纳同一 sync 互斥/条件写；采用远端前重读本地再比较；移除 pending 按版本/时间而非按 key 清空；clearPrefix 遇并发新写不误删/不回滚（依赖删除水印与版本比较）。
          - **前端缓存空间管理（有限存储）**：前端缓存≈可丢弃内存，受容量预算约束——`indexed` 默认 50MB / `local` 4MB / `memory` 不限额（custom 由实现方）；启动合并写入与写后按 LRU（`lastAccessed`）淘汰**完整最旧会话**（只删本地缓存，不删服务端、不写删除水印、不入待推送队列）；保护含待推送会话、最近活跃会话与内部保留键（队列/水印，预留空间不参与淘汰）；70% 低水位/90% 高水位防抖动；写入或合并逐键 `QuotaExceededError` 先淘汰空闲缓存再重试，仍失败记 `lastError` 不打断 `ready`、绝不丢待推送元数据；单会话超过预算不缓存其快照，在线时从服务端按需读取（离线显式报缓存不可用，不得误建空会话覆盖）；`StorageStatus` 可观察 `cacheBytes?/cacheLimit?`；淘汰后下次在线启动可从服务端恢复。
     - **无缓存直连场景**：文档/示例表明确「前端完全不要缓存」可直接 `storage:{ backend: createHttpStorageBackend({ baseUrl }) }`（服务端唯一存储，无本地队列/版本；失败走 primary 事件）；`cache:'memory'` 为仅会话内存缓存（刷新丢队列，文档明示）。
     - **原型迁移**：示例删除 `serverFirstBackend.ts`/`localKeyCache.ts`/`serverStorageBackend.ts`（SDK 内置）；原型 `__memsync` 数据不进入公共兼容（仅本地开发数据，清理提示 + docs）；改示例使用 SDK 正式入口与简化 UI（去掉策略/模式下拉，展示服务端备份同步/离线模拟/清缓存回填）。
2. **公共类型/导出**：`StorageEnvelope`、`VersionedResult`、`HttpStorageBackendOptions`、`ServerSyncStorageOptions`、`createServerSyncStorage`、`createHttpStorageBackend`、`StorageBackend.putIfNewer?`、`StorageStatus` 新可选字段；`flushStorage` 签名不变（四种声明处同步 JSDoc）；主/headless d.ts/exports/types-alignment 同步（新增 storage 类型 Same/keyof 断言）。
3. **主 spec MODIFIED**：更新 `storage-backend-reliability` 的 `宿主控制面 flushStorage 与 inspect().storage`、`类型与文档同步`（去掉「不提供 CAS」绝对表述、补 server-sync 字段/语义）；更新 `storage-local-first-sync` 的 `组合后端并入 StorageBackend 抽象且默认行为不变`（限定 local-first；说明新入口独立且 `putIfNewer` 为可选加法）。proposal 标 Modified Capabilities。
4. **文档同步**：`doc/persistence-schema.md`（新增「服务端备份同步」章：类比、信封/比较/删除水印/队列保留键、启动/读写/重试/空缓存灌入、CAS HTTP 契约与限制、混用/时钟/容量/GC、选型表；更新 §1.3/1.4、§7、Q11/Q12 及 594 LWW/697 跨端表述）、`doc/usage-guide.md`+`.en.md` §10（最小接入示例/无缓存直连/`cache` 选型/flush 语义/`inspect().storage` 新字段/服务端文件独立启动与安全限制）、`CLAUDE.md`（持久化/超时/事件/测试计数）、`doc/architecture.md` §⑥/矩阵、`skills/page-agent-sdk-integrate/references/{api,advanced,options,integration-prompt}.md`（补 4.34 漏掉的 `createSyncedBackend` 并加新入口）、README 中英/示例 README/`DevNav.vue`、`CHANGELOG.md`（4.35.0 minor + 计数）、`openspec/changes/README.md`、v5 规划两步同步（实施前 API 形状：`flush` 保留 `sync` 双向语义、`StorageStatus` 新字段、`createServerSyncStorage` 保留；发布后基线/迁移表加新模块与示例）。
5. **测试同步（断言不减）**：
   - selftest 新模块 `sec-153`：纯函数表驱动（比较/严格解包/legacy/坏信封/`__pgSync` 碰撞）、启动合并/超时/空缓存灌入/本地独有回传、离线队列持久化与重建恢复、重试退避与恢复拉+推、服务端旧版不覆盖/新版采纳、删除水印（离线删重载不复活、多端删除旧端不复活）、并发（本地写 vs merge/CAS、按版本移除 pending）、`SyncedControl`（strict/ setPrimaryOnly/loadFallback no-op/clearPrefixPrimaryOnly/dispose 后无 timer 无请求）、配额逐键容错、`__pgSync` 碰撞、local-first 默认零变化、Node 无 window/localStorage（memory cache）。
   - e2e 新模块 `storage-server-backup-sync.mjs`（注册 `e2e-integration.mjs`）：`createChatSdk` + `createServerSyncStorage` 端到端（空缓存启动从服务端灌入含会话列表/记忆、离线写→恢复补同步、`inspect().storage` 字段、`flushStorage({sync:true})` 双向有界/不 reject、`lastPullAt`/`syncConflicts`、服务端更新后重载生效、旧版不覆盖、CAS 真实 `server-file-storage.mjs` 临时 HTTP(port 0) 条件写接受/拒绝/非法信封 400/不落盘、legacy 裸值、local-first/自定义 backend 回归）。
   - browser 新 spec `tests/browser/memory-sync-demo.spec.ts`（mock LLM 或纯存储操作）：保存记忆→服务端文件/状态、模拟离线→pending、恢复→同步、清缓存 reload 回填；更新 CLAUDE browser spec 清单/计数；类型/对齐/导出/体积/计数门禁；基线当前 selftest 4777 / e2e 1500 / browser 204+1 skipped → 按新增更新。

## Capabilities

### New Capabilities

- `server-backup-sync`:固定零策略入口 `createServerSyncStorage`（本地为主 + 服务端备份双向同步：启动空缓存先服务端灌入、本地先写/持久化队列/自动重试、版本防覆盖、删除水印、`:flushStorage({sync:true})` 双向、`StorageStatus`/`inspect().storage`、生命周期/并发/配额/隔离、无缓存直连路径文档）。
- `versioned-sync-conflict`:版本信封与比较、墓碑/clearPrefix 删除水印、可选 CAS `putIfNewer` 契约与 server-file-storage 原子实现、legacy/坏信封/`__pgSync` 碰撞、原型迁移、文档/示例/测试同步。

### Modified Capabilities

- `storage-backend-reliability`: `StorageStatus` 新可选字段与 `flushStorage({sync:true})` 在 server-sync 下的双向语义、CAS 可选协议文档要求更新（去掉「不提供 CAS」绝对表述）。
- `storage-local-first-sync`: 明确既有 `createSyncedBackend` 仅 local-first 语义保持不变；新入口独立，`StorageBackend.putIfNewer?` 为可选加法。

## Impact

- **公共面(加法,minor 4.35.0)**:`createServerSyncStorage`、`createHttpStorageBackend`、`StorageEnvelope`/`VersionedResult`/`HttpStorageBackendOptions`/`ServerSyncStorageOptions`、`StorageBackend.putIfNewer?`、`StorageStatus.{remoteAvailable?,lastPullAt?,syncConflicts?,cacheBytes?,cacheLimit?}`;`createSyncedBackend`/默认 local-first/`StorageConfig` 不变;`flushStorage` 签名不变。
- **代码**:新增 `src/core/backends/serverSync.ts`(或 storage 内分离模块)与 `httpBackend.ts`(可复用纯函数 `syncEnvelope.ts`);`storage.ts` 仅新增类型/可选方法与 `SyncedControl` 最小扩展/dispose 接线;`createChatSdk.ts` `flushStorage` 接 server-sync 双向;`sessionLifecycle`/`SessionStore` 淘汰保护、strict/fallback/touch 语义;示例/服务端文件 handler/类型/文档/测试。
- **非目标**:配置项策略/超时/重试/客户端 ID/fallbackRead/pull;local-first 行为变化;CRDT/版本向量/多主合并/实时推送/服务端鉴权/多租户;服务端批量协议/增量同步(全量 scan 适用规模写入文档);4.34 混合客户端同服务端(文档强约束 + 隔离)。
- **风险**:客户端时钟偏差/并发 LWW/CAS 能力;本地缓存配额与 localStorage 限制(默认建议 indexed);全量启动拉取规模(文档上限/后续增量);混用 local-first 与 server-backup 同服务端/本地命名空间需隔离;旧原型数据清理;`__pgSync` 与业务字段碰撞(严格解包);服务端文件版无鉴权仅本地示例。
