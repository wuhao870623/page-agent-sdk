# Spec Delta

## Purpose

随 5.0 接口简化更新存储可靠性主 spec:宿主控制面的 `flushStorage`(与 `afterRound`)合并为返回 `FlushResult` 的 `flush`,等待范围、预算与状态反射不变。

## MODIFIED Requirements

### Requirement: 宿主控制面 flushStorage 与 inspect().storage

`ChatSdk.flush(opts?: {sync?, timeoutMs?, syncTimeoutMs?, trim?}): Promise<FlushResult>` SHALL 不 reject,取代 `afterRound()` 与 `flushStorage()`;默认先裁剪并等待本地 pending+in-flight;`sync:true` 在 local-first SHALL 在独立有限 `syncTimeoutMs`(默认 5000)内等队列+在飞镜像排空,在 server-sync SHALL 以同预算执行「本地 flush → 拉取合并 → 推送排空」;无 store 时返回 `local:'skipped'`。`inspect().storage` SHALL 反射 O(1) `StorageStatus`,server-sync 附加可选 `remoteAvailable?/lastPullAt?/syncConflicts?/cacheBytes?/cacheLimit?`,非 server-sync 不输出。

#### Scenario: 无头确认本地落盘

- **GIVEN** headless `stream()` 跑完一轮,存储为本地后端(含慢/挂 mirror 的组合后端)
- **WHEN** `const r = await sdk.flush()`
- **THEN** 本地快照在 Promise 完成时已可恢复,`r.local` 为 `ok`;耗时不含远端 mirror

#### Scenario: flush 结果信号

- **GIVEN** 组合后端有 pending sync 且 mirror 挂起,`opTimeoutMs: 0`;另有 `storage:false` 的实例
- **WHEN** `await sdk.flush({ sync: true, syncTimeoutMs: 50 })`,以及 `await sdk.flush()`
- **THEN** 第一次约 50ms 内 resolve 且 `sync` 为 `timeout`;第二次 `local` 为 `skipped`;均不 reject,失败经事件/debugLogs/status 留痕

#### Scenario: 可选等待远端备份恒有界

- **GIVEN** 组合后端有 pending sync 且 mirror 挂起,`opTimeoutMs: 0`;或 server-sync 服务端挂起
- **WHEN** `await sdk.flush({ sync: true, syncTimeoutMs: 50 })`
- **THEN** 约 50ms 内 resolve(不 reject,不永挂);失败经事件/debugLogs/status 留痕;server-sync 自动拉取合并与推送均计入预算

#### Scenario: 状态反射与 O(1)

- **GIVEN** 存储开启(默认/自定义/local-first 组合/server-sync)并有失败与恢复
- **WHEN** 重复调用 `sdk.inspect().storage`
- **THEN** 返回 `backend`/`sync`/`degraded`/`pendingSync`/`lastError?`/`lastErrorAt?`/`lastSyncAt?`(server-sync 另含 `remoteAvailable?`/`lastPullAt?`/`syncConflicts?`/`cacheBytes?`/`cacheLimit?`);不触发任何后端 `get/scan`;`storage:false` 为 undefined;自定义/组合后端 `backend` 按 `meta.type` 如实反映(非恒 `'indexed'`)

### Requirement: 类型与文档同步

`StorageConfig.opTimeoutMs`、`StorageBackend` 可选 `ready?/meta?/signal?/putIfNewer?`、`StorageEvent.write_failed`、`StorageKind`、`SdkEvent storage`、`StorageStatus`(含 server-sync 可选字段)、`SessionStore.getStatus?`、`ChatSdk.flush` 与 `FlushResult`、`createSyncedBackend`、`createServerSyncStorage`、`createHttpStorageBackend` 与 `StorageEnvelope/VersionedResult` 等 SHALL 同步主/headless d.ts 与入口导出;文档 SHALL 说明超时/flush/事件/状态,`deferred.md` SHALL 更新 #27/#28 状态。

#### Scenario: 类型对齐

- **GIVEN** 实施后的源码与类型声明
- **WHEN** 运行 `npm run test:types` / `test:types-alignment` / `test:exports`
- **THEN** 全部通过(含 storage 类型 Same/keyof 双向断言)

## ADDED Requirements

### Requirement: 同步边界文档

存储文档 SHALL 说明不提供跨 key 事务、批量协议与多端字段级合并;server-sync 提供可选 CAS 与版本 LWW + 删除水印,不是 CRDT 或版本向量。

#### Scenario: 边界表述可查

- **GIVEN** 实施后的 `doc/persistence-schema.md`
- **WHEN** 检索同步边界一节
- **THEN** 上述四项边界均有表述,且与 `storage-backend-reliability` 的类型要求不冲突
