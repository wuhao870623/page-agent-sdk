# storage-local-first-sync Specification

## Purpose

通过组合 `StorageBackend`(`createSyncedBackend`)实现本地优先 + 可选远端同步:前端本地存储始终先可用、不受远端接口中断影响;远端仅作镜像与本地缺失时的按会话恢复;`storage` 配置与 `backend` 实现概念收敛,不使用时保持现状。

## Requirements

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

### Requirement: 远端同步失败不影响本地落盘与会话功能且不进入等待路径

组合后端的镜像写入与队列排空 SHALL 在后台异步执行;`SessionStore.flush()` / `sdk.flushStorage()` 的完成 SHALL 只等待本地 primary(及既有 flush 语义);`save`/`flush`/`send`/`switchSession` SHALL 不因远端慢/挂而增加延迟或失败;mirror 失败/超时 SHALL 仅发 `write_failed{target:'sync'}`(去重)并保留 pending 元数据,SHALL NOT 改变本地写入结果/签名。primary 失败 SHALL 照常由 SessionStore 发 `write_failed{target:'primary'}`,组合后端不重复 emit primary。

#### Scenario: 远端挂起时使用速度不变

- **GIVEN** `mirror.set` 永不 resolve,`mirrorTimeoutMs` 较大
- **WHEN** 发送消息完成触发持久化/flush,或 `switchSession()`
- **THEN** 调用只等待本地并很快完成(不等待远端超时);本地快照已更新;远端后台超时后仅留痕/入队

#### Scenario: 本地有数据时不触网

- **GIVEN** 本地已有会话 A 快照,`mirror` 很慢/离线
- **WHEN** 启动恢复/`switchSession('A')` 调 `load`(含 `meta.lastAccessed` touch 与 kinds 读取)
- **THEN** 全程不产生任何 mirror 调用(`load` 的 meta touch 走 primary-only);不产生 sync 失败事件/pending 项

### Requirement: 轻量持久化 sync 队列、顺序与墓碑

组合后端镜像队列 SHALL 只存 op 元数据(按会话串行、带 seq),`set` 排空时从 primary 以 primary-only 读取当前值;旧完成/失败若被更新 op 或墓碑取代 SHALL 丢弃。队列与墓碑 SHALL 持久化到独立保留前缀 `v:1::__pg_sync__::<dbName>::…`(不被列表/淘汰 scan 命中);显式删除 SHALL 镜像删除并写墓碑,LRU 淘汰 SHALL 只清 primary(不镜像、不写墓碑)。

#### Scenario: 远端恢复后补同步

- **GIVEN** 远端 `set` 失败,元数据入队并持久化
- **WHEN** 刷新后新实例初始化(队列恢复)且远端恢复、触发 flush/持久化
- **THEN** 从 primary 读取当前值写入远端并从队列移除;清单不存完整 messages 大对象

#### Scenario: 旧写/迟到完成不覆盖新写或墓碑

- **GIVEN** 同 key 连续写 v1、v2(v1 慢),或 clearPrefix 与在飞 set 并发
- **WHEN** v1 在 v2/墓碑之后才失败/完成
- **THEN** 旧结果被丢弃;远端最终是 v2 或已删除,不出现旧值回写/删后复活

#### Scenario: 显式删除 vs 淘汰

- **GIVEN** 组合后端,`deleteSession(A)` 成功而 mirror 离线;另会话 B 被 LRU 淘汰
- **WHEN** 查看队列/墓碑与后续恢复
- **THEN** A 有墓碑且清掉该前缀队列项,fallback 不会恢复 A(墓碑排空后 mirror 已删);B 无墓碑、远端数据保留,但 `listSessions` 不列 B、autoResume 不拉回;显式 `session.id`/`switchSession(B)` 可从远端恢复

### Requirement: 本地缺失仅显式按会话恢复

`load(agentId, sessionId)` SHALL 先对 primary 做严格读判 meta:存在 → 只读本地 kinds(不触网);**损坏(strict read 抛错) → 向上抛,SHALL NOT fallback mirror**;缺失且 `fallbackRead !== false` 且无墓碑 → 经 `fallbackTimeoutMs`(默认 3000,有限正数)总预算从 mirror 读 meta+全 kinds,命中后由 SessionStore 校验总字节 ≤ `maxBytesPerSession`(超限不写回、留痕,内存快照仍返回)并按 primary-only 写回各 kind+meta(meta bytes 正确)再返回。远端失败/超时按 miss(返回 undefined),不抛给 `load` 造成 restore failed 升级,只留痕。`listSessions` SHALL 始终只读本地,不做远端列表回退。组合后端 SHALL 转发 `STRICT_GET` 给 primary。

#### Scenario: 新设备按 session.id 恢复

- **GIVEN** 本地无会话 A(meta/kinds 均无),远端存有 A(含 memory/workingMemory)
- **WHEN** 新实例以 `session:{ id:'A' }` 启动(或 `switchSession('A')`)
- **THEN** 经 fallback 读恢复内容并 primary-only 写回本地(meta bytes 正确、不触 mirror);后续切走/刷新只读本地

#### Scenario: 本地损坏记录

- **GIVEN** 组合后端 primary 为 WebStorage 且会话 meta 损坏(JSON 解析失败)
- **WHEN** `load(agentId, 'A')` / 启动恢复
- **THEN** 抛 CorruptRecordError 走现有读失败降级(换新会话 id,原数据不动);不使用 mirror 旧值覆盖/掩盖

#### Scenario: fallback 超时与配额

- **GIVEN** 本地无 A、mirror 挂起;或远端快照总字节超 `maxBytesPerSession`
- **WHEN** `load(agentId,'A')`
- **THEN** 挂起场景在 `fallbackTimeoutMs` 左右按 miss 返回(不无限阻塞启动);超配额场景返回快照但不写回 primary 并留痕

### Requirement: 组合后端的配额降级不丢失 mirror/队列

primary 内置后端遇到 `QuotaExceededError` 时,组合后端 SHALL 仅将 primary 切换为内存后端继续服务(`degraded=true` 事件),SHALL 保留 mirror 配置、pending 队列与事件订阅;SessionStore SHALL NOT 将整个组合后端替换为纯内存。

#### Scenario: primary 配额失败

- **GIVEN** 组合后端 `primary:'local'` 触发配额错误
- **WHEN** commit 撞配额
- **THEN** 发 quota/degraded 事件;primary 降级为内存继续接受写;mirror 配置与队列仍在,后续同步不丢失;`inspect().storage.degraded === true`

### Requirement: 诊断与旧问题归档

`inspect().storage` SHALL 能反映组合后端的 `sync`/`pendingSync`(含队列+在飞)/`lastSyncAt`;测试 SHALL 覆盖已知旧问题 #28(IDB null error);归档时 `deferred.md` SHALL 标注 #27/#28 已由本 change 处理,#29/#30 留后续。

#### Scenario: 状态区分失败来源与在途

- **GIVEN** 组合后端 mirror 失败并有 2 项待同步/在飞、后恢复 1 项
- **WHEN** 查看 `inspect().storage`
- **THEN** `sync===true`、`pendingSync` 随队列+在飞变化、成功后 `lastSyncAt` 更新、`lastError` 区分 primary/sync 文案截断;上述状态读取不触发任何后端调用
