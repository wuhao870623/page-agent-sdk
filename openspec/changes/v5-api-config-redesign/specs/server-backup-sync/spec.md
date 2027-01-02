# Spec Delta

## Purpose

随 5.0 接口简化更新服务端备份同步主 spec:双向同步的等待入口由 `flushStorage({sync:true})` 改为 `flush({sync:true})`,执行顺序、预算与结果语义不变。

## MODIFIED Requirements

### Requirement: 本地先写、持久化队列、自动重试与恢复双向同步

写入 SHALL 先落本地缓存并立即返回,待推送元数据持久化于本地保留键后后台推送(80ms debounce);远端失败/超时 SHALL 保留队列并按内部指数退避重试(2.5s 起上限 30s,成功复位);恢复连通 SHALL 执行「拉取合并服务端 + 推送本地队列」;`flush({sync:true})` SHALL 按「本地 flush → 拉取合并 → 推送排空」执行,总预算 `syncTimeoutMs`(默认 5000)有界且不 reject;被远端较新版本取代的本地待推送 SHALL 计 `syncConflicts` 并留痕。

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
- **WHEN** `await sdk.flush({ sync: true, syncTimeoutMs: 3000 })`
- **THEN** 先本地 flush 入队再拉取合并/推送排空;服务端更新采纳后 `inspect().storage.lastPullAt` 更新;挂起时预算内 resolve(不 reject)、返回的 `sync` 为 `timeout` 并留痕;local-first 同调用保持 4.34 语义
