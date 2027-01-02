# Spec Delta

## Purpose

为 4.35 `server-backup-sync` 更新既有存储可靠性主 spec:`flushStorage`/`StorageStatus` 涵盖 server-sync 双向字段与语义、类型/文档要求去掉「不提供 CAS」绝对表述并补可选 CAS/新入口。

## MODIFIED Requirements

### Requirement: 宿主控制面 flushStorage 与 inspect().storage

`ChatSdk.flushStorage(opts?: {sync?, timeoutMs?, syncTimeoutMs?})` SHALL 保持签名不变且不 reject;默认等本地 pending+in-flight;`sync:true` 在 local-first SHALL 在独立有限 `syncTimeoutMs`(默认 5000)内等队列+在飞镜像排空,在 server-sync SHALL 以同预算执行「本地 flush → 拉取合并 → 推送排空」;无 store resolve。`inspect().storage` SHALL 反射 O(1) `StorageStatus`,server-sync 附加可选 `remoteAvailable?/lastPullAt?/syncConflicts?/cacheBytes?/cacheLimit?`,非 server-sync 不输出。

#### Scenario: 无头确认本地落盘

- **GIVEN** headless `stream()` 跑完一轮,存储为本地后端(含慢/挂 mirror 的组合后端)
- **WHEN** `afterRound(); await sdk.flushStorage()`
- **THEN** 本地快照在 Promise 完成时已可恢复;耗时不含远端 mirror

#### Scenario: 可选等待远端备份恒有界

- **GIVEN** 组合后端有 pending sync 且 mirror 挂起,`opTimeoutMs: 0`;或 server-sync 服务端挂起
- **WHEN** `await sdk.flushStorage({ sync: true, syncTimeoutMs: 50 })`
- **THEN** 约 50ms 内 resolve(不 reject,不永挂);失败经事件/debugLogs/status 留痕;server-sync 自动拉取合并与推送均计入预算

#### Scenario: 状态反射与 O(1)

- **GIVEN** 存储开启(默认/自定义/local-first 组合/server-sync)并有失败与恢复
- **WHEN** 重复调用 `sdk.inspect().storage`
- **THEN** 返回 `backend`/`sync`/`degraded`/`pendingSync`/`lastError?`/`lastErrorAt?`/`lastSyncAt?`(server-sync 另含 `remoteAvailable?`/`lastPullAt?`/`syncConflicts?`/`cacheBytes?`/`cacheLimit?`);不触发任何后端 `get/scan`;`storage:false` 为 undefined;自定义/组合后端 `backend` 按 `meta.type` 如实反映(非恒 `'indexed'`)

### Requirement: 类型与文档同步

`StorageConfig.opTimeoutMs`、`StorageBackend` 可选 `ready?/meta?/signal?/putIfNewer?`、`StorageEvent.write_failed`、`StorageKind`、`SdkEvent storage`、`StorageStatus`(含 server-sync 可选字段)、`SessionStore.getStatus?`、`ChatSdk.flushStorage`、`createSyncedBackend`、`createServerSyncStorage`、`createHttpStorageBackend` 与 `StorageEnvelope/VersionedResult` 等 SHALL 同步主/headless d.ts 与入口导出;文档 SHALL 说明超时/flush/事件/状态与同步边界(不提供跨 key 事务/批量协议/多端字段级合并;server-sync 提供可选 CAS 与版本 LWW+删除水印,非 CRDT/版本向量),`deferred.md` SHALL 更新 #27/#28 状态。

#### Scenario: 类型对齐

- **GIVEN** 实施后的源码与类型声明
- **WHEN** 运行 `npm run test:types` / `test:types-alignment` / `test:exports`
- **THEN** 全部通过(含 storage 类型 Same/keyof 双向断言)
