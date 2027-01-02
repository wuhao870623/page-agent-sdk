# Spec Delta

## Purpose

界定既有 `createSyncedBackend` 仅覆盖 local-first 语义并在 4.35 保持签名/行为零变化;server-sync 由独立入口 `createServerSyncStorage` 承载,`StorageBackend.putIfNewer?` 为可选加法。

## MODIFIED Requirements

### Requirement: 组合后端并入 StorageBackend 抽象且默认行为不变

SDK SHALL 导出 `createSyncedBackend({primary, mirror, dbName?, fallbackRead?, fallbackTimeoutMs?, mirrorTimeoutMs?, onEvent?}) => StorageBackend`(带 `ready/meta`),`primary` 接受内置类型或 `StorageBackend`;本能力(local-first 单向/回退/轻量队列)SHALL 仅适用于该工厂且 4.35 签名/行为/数据格式不变;server 备份双向同步由独立入口 `createServerSyncStorage` 提供;两者本地缓存命名空间 SHALL 隔离;`StorageBackend.putIfNewer?` 为可选加法;`storage` 顶层类型不变,残缺后端抛 `TypeError`,`dbName` 不一致抛错。

#### Scenario: 现状零变化与残缺后端报错

- **GIVEN** `storage:'indexed'`、`storage:{ backend: customBackend }`、未传 `storage`、或 4.34 `createSyncedBackend` 既有调用
- **WHEN** 保存/恢复/切换会话
- **THEN** 与 4.34 一致无额外 mirror 调用/无信封;GIVEN 传入只有 get/set 的残缺 backend 对象,THEN 抛类型错误不静默用 indexedDB

#### Scenario: 异步 primary 与 dbName

- **GIVEN** `createSyncedBackend({ primary: 'indexed', mirror, dbName: 'my-app' })` 放入 `storage:{ dbName:'my-app', backend }`
- **WHEN** 构造 store 与 `mount()`
- **THEN** `store.ready` 等 inner IDB 打开后才 settle(未就绪窗口 `load` 被 `durablePending` 拒绝,不会读空建空会话);打开的是 `my-app` 库;若 `storage.dbName` 与工厂 `dbName` 不一致则构造抛错

#### Scenario: primary 为 local 的默认配额与状态

- **GIVEN** `createSyncedBackend({ primary: 'local', mirror })`
- **WHEN** `inspect().storage` 与默认配额初始化
- **THEN** `backend==='local'`,默认配额按 localStorage 4MB(非 indexed 50MB);`degraded` 仅在实际降级后为 true
