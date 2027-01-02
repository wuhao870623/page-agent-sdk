# server-backup-sync Specification

## Purpose

固定流程入口 `createServerSyncStorage`:本地为主(≈内存缓存)+ 服务端备份(≈硬盘)双向版本同步;空缓存启动先服务端灌入再读;本地先写+持久化队列+自动重试;`flushStorage({sync:true})` 双向有界;`inspect().storage` 原生可观察;零策略/调优配置;旧 local-first 行为与数据隔离零变化。

## Requirements

### Requirement: 零策略固定入口与空缓存启动灌入

`createServerSyncStorage({ server, cache?, dbName? })` SHALL 返回 `StorageConfig`,内部固定执行「本地为主 + 服务端备份双向同步」流程;`server` SHALL 接受 `StorageBackend` 或 `baseUrl`/HTTP 选项;本地缓存默认 `indexed`;SHALL NOT 暴露策略/超时/重试/clientId/fallbackRead 配置;`ready` SHALL 在 SessionStore 首次读前限时(内部预算,含本地写,不等待推送)拉取服务端命名空间合并入本地缓存,本地为空 SHALL 灌入服务端会话/记忆,远端不可用/超时 SHALL 用本地缓存启动且不 reject。

#### Scenario: 前端空缓存启动先拉服务端再读

- **GIVEN** 本地缓存为空(新设备/清缓存),服务端存有会话 A(含 `memory`、`messages`、`__meta__`)
- **WHEN** `createChatSdk({ storage: createServerSyncStorage({ server }) })` 初始化
- **THEN** `ready` 先拉取并写入本地缓存;`listSessions()` 可见 A、`autoResume`/`session.id='A'` 恢复记忆与消息;不触发 `fallbackRead` 逐会话远端回退;本地缓存已落盘

#### Scenario: 服务端不可用/超时走本地缓存

- **GIVEN** 本地缓存有数据或为空,服务端挂起/报错
- **WHEN** 启动 `ready`
- **THEN** 在启动预算内 resolve(不阻塞 mount 超过就绪窗口,不等待推送);本地有数据正常加载;`inspect().storage.remoteAvailable=false` 且 `lastError` 可见;空缓存先空启动并保留重试

#### Scenario: 旧 local-first 行为与配置无新增项

- **GIVEN** 4.34 `createSyncedBackend` 调用与 `StorageConfig`/`flushStorage` 既有用法
- **WHEN** 升级到 4.35 不修改代码
- **THEN** 行为/数据格式/测试与 4.34 完全一致;无 `strategy/startupTimeoutMs/retryIntervalMs/clientId/fallbackRead/pull` 等公共配置项

### Requirement: 本地先写、持久化队列、自动重试与恢复双向同步

写入 SHALL 先落本地缓存并立即返回,待推送元数据持久化于本地保留键后后台推送(80ms debounce);远端失败/超时 SHALL 保留队列并按内部指数退避重试(2.5s 起上限 30s,成功复位);恢复连通 SHALL 执行「拉取合并服务端 + 推送本地队列」;`flushStorage({sync:true})` SHALL 按「本地 flush → 拉取合并 → 推送排空」执行,总预算 `syncTimeoutMs`(默认 5000)有界且不 reject;被远端较新版本取代的本地待推送 SHALL 计 `syncConflicts` 并留痕。

#### Scenario: 离线写入本地即时 + 恢复补同步

- **GIVEN** 服务端模拟离线,本地已有会话
- **WHEN** 写入新长期记忆并等待后台推送;随后服务端恢复
- **THEN** 本地读立即返回新值且不等待网络;远端保持旧值、`pendingSync>=1`、`remoteAvailable=false`、`lastError` 有值;恢复后自动/显式同步推送成功,远端更新为最新信封、`pendingSync=0`、`lastSyncAt` 更新;重试同时拉取服务端更新(非只推)

#### Scenario: 待推送队列持久化与刷新恢复

- **GIVEN** 离线写入产生待推送队列后重建 store(同一本地缓存)
- **WHEN** 新实例 `ready` 且服务端恢复
- **THEN** 队列从本地保留键恢复并补推成功;保留键不出现在业务 `get/scan/listSessions`;有待推送的会话不被 LRU 淘汰;队列持久化失败更新 `lastError` 并留痕

#### Scenario: flushStorage sync 双向有界

- **GIVEN** 本地有离线待推送记忆;或服务端有更新版本;或服务端挂起
- **WHEN** `await sdk.flushStorage({ sync: true, syncTimeoutMs: 3000 })`
- **THEN** 先本地 flush 入队再拉取合并/推送排空;服务端更新采纳后 `inspect().storage.lastPullAt` 更新;挂起时预算内 resolve(不 reject)并留痕;local-first 同调用保持 4.34 语义

### Requirement: 原生状态、事件、控制面与生命周期

`StorageStatus` SHALL 新增可选 `remoteAvailable?`/`lastPullAt?`/`syncConflicts?`(非 server-sync 省略),连同既有 `sync/pendingSync/lastError/lastErrorAt/lastSyncAt/degraded` 经 `inspect().storage` O(1) 反射;失败 SHALL 复用 `write_failed{target:'sync'}` 去重/复位与 debugLogs;server-sync 控制面 SHALL 满足:strict 读解包保留损坏检测、`setPrimaryOnly` 信封化不 bump 版本不入队、`loadFallback` no-op、`clearPrefixPrimaryOnly` 只清本地、`dispose` 清 timer/abort 在途/timer unref;启动期失败 SHALL 可经事件或 status 观察。

#### Scenario: 状态反射与生命周期

- **GIVEN** server-sync 可用/不可用切换、冲突、待推送变化
- **WHEN** 调用 `inspect().storage` 与 `sdk.hook`;随后 `sdk.unmount()`
- **THEN** 状态含新字段且 O(1) 无后端额外调用;失败产生去重 `write_failed{target:'sync'}` 与 debugLogs `storage_write_failed`;冲突留痕 debugLogs `storage_sync_conflict`;unmount/`store.dispose()` 后无重试/推送 timer、无在途远端请求、Node 进程可退出

#### Scenario: SessionStore 路径信封不泄漏

- **GIVEN** server-sync 下 `load`/`listSessions`/`deleteSession`/`maybeEvict`/meta touch
- **WHEN** 执行读写与淘汰
- **THEN** 业务读到的 `memory/messages/meta` 均为原始值不含 `__pgSync`;损坏记录仍抛错;LRU 淘汰只清本地缓存不删服务端数据

### Requirement: 本地缓存隔离、配额容错与无缓存直连说明

server-sync 本地缓存 SHALL 使用独立命名空间(与 local-first primary 隔离)且支持 `indexed/local/memory/自定义`;缓存初始化失败 SHALL 降级 memory 并留痕;启动合并写本地 SHALL 逐键容错(配额错误跳过并记 `lastError`,不打断 ready);文档 SHALL 给出「无前端缓存直连 `createHttpStorageBackend`」与 `cache:'memory'` 代价说明。

#### Scenario: 缓存隔离与配额

- **GIVEN** 同一 `dbName` 下曾用 local-first,随后使用 server-sync;或合并写入触发本地配额错误
- **WHEN** 启动与读取
- **THEN** 互不读坏(无信封当业务值泄漏);配额错误单键跳过并留痕,ready 仍完成,其余键可读;`cache:'memory'` 刷新丢本地/队列的代价文档明示

### Requirement: 前端缓存容量管理与淘汰

server-sync 本地缓存 SHALL 受容量预算约束(`indexed` 默认 50MB/`local` 4MB/`memory` 不限额),按会话 `lastAccessed` LRU 在高水位(90%)淘汰完整最旧空闲会话到低水位(70%);含待推送/最近活跃会话与内部保留键 SHALL 永不淘汰;淘汰只删本地缓存不删服务端、不写删除水印、不入队列;配额错误 SHALL 先淘汰空闲缓存重试,仍失败逐键留痕不打断 ready/不丢待推送元数据;超过预算的单会话 SHALL 不缓存快照并在线按需读取,离线显式报缓存不可用不覆盖;`inspect().storage` SHALL 提供 `cacheBytes?/cacheLimit?`。

#### Scenario: LRU 淘汰空闲会话并保护待推送

- **GIVEN** 本地缓存超 90% 预算,含最近会话、最旧空闲会话与含待推送会话;服务端全部有备份
- **WHEN** 启动合并/写后触发缓存管理
- **THEN** 最旧空闲会话本地缓存被淘汰至 ≤70%,服务端数据保持不动、无删除水印;待推送/最近活跃会话/队列保留键不被淘汰;状态 `cacheBytes/cacheLimit` 更新;被淘汰会话下次在线启动可回填

#### Scenario: 配额错误与大快照

- **GIVEN** 写入触发缓存 `QuotaExceededError`,或单会话大于缓存预算
- **WHEN** 本地写入/合并/加载
- **THEN** 先淘汰空闲缓存重试;仍失败单键跳过并记 `lastError`,ready 仍完成,待推送数据不丢;超大单会话在线按需读取、离线显式缓存不可用不误建空会话覆盖
