# storage-backend-reliability Specification

## Purpose

自定义/内置存储后端的可靠性:写失败与状态事件可观察且去重、启动期事件不丢;超时按逻辑操作有界并支持取消;in-flight 与 flush 语义正确;写去重收口到 SessionStore 单层;IDB 错误可归一化;并提供宿主控制面 flushStorage 与 inspect().storage。

## Requirements

### Requirement: 写失败与状态事件可观察、去重且启动期不丢

`SessionStore` SHALL 在非配额写失败(含超时)、meta/会话级写失败与镜像失败时发出 `write_failed` 事件(`target`、`kind: StorageKind` 必填);同一 `(target, agentId, sessionId, kind)` 连续失败 SHALL 只首次 emit、成功后复位,`lastError/lastErrorAt` 每次更新。`createChatSdk` SHALL 把存储事件写 `debugLogs`(启动期先入 `initLogs` 缓冲)并外发 `SdkEvent {type:'storage', event}`(不含 `flush`)。写失败 SHALL NOT 令业务调用 reject。

#### Scenario: 后端写持续失败

- **GIVEN** 自定义后端 `set` 持续抛 `Error('HTTP 500')`,`sdk.hook` 已订阅
- **WHEN** 连续两轮 `afterRound`/`flush`
- **THEN** 同一 `(primary, agentId, sessionId, kind)` 只收到一条 `write_failed`(debugLogs 同步一条);`send`/`flush` 不 reject;`lastError`/`lastErrorAt` 更新为最后一次失败;后端恢复并写入成功后再次失败会重新 emit

#### Scenario: 启动期即后端故障

- **GIVEN** 自定义后端 `createSession` 的 meta `set` 失败或初始化即 degraded
- **WHEN** 构造并 `mount()`
- **THEN** `inspect().storage.lastError` 可见;agent 构造后 `debugLogs` 含对应 `storage_write_failed`/`storage_degraded` 记录(不因 agent 未就绪静默丢)

#### Scenario: 事件 payload 约束与 flush 不外发

- **GIVEN** 任意写失败事件
- **WHEN** 检查事件对象
- **THEN** `target` 必填且为 `primary`/`sync`;`kind` 属于 `StorageKind`(快照 kind / `__meta__` / `__session__`);`sdk.hook` 收不到 `{ type:'storage', event:{ type:'flush' } }`

### Requirement: 超时按逻辑操作有界、可取消且不堵串行链

`StorageConfig.opTimeoutMs` SHALL 默认 10000,仅有限正数生效(其余视为关闭并夹取上限);`StorageBackend` 五方法 SHALL 接受可选末尾参数 `signal?: AbortSignal`。一次逻辑操作(commit/load/createSession/updateTitle/deleteSession/scan)内的所有后端调用 SHALL 共享同一截止时间与 `AbortController`;任一调用超时即整操作失败,后续子调用不发起;超时错误 SHALL 带 `code='STORAGE_TIMEOUT'`(`timeout` 标记进 `write_failed`),底层迟到 reject SHALL 被吞掉;`scan` 超时后迟到回调 SHALL 被忽略;统一包装 SHALL 使用单 timer 并在 settle 时 `clearTimeout`。

#### Scenario: 单次后端挂起

- **GIVEN** 自定义后端 `set` 永不 resolve,`opTimeoutMs: 30`
- **WHEN** 保存该会话 kind
- **THEN** 整个 commit 在约 30ms 内以 `write_failed{timeout:true}` 收口(不发起后续 set meta);后端收到的 `signal.aborted === true`;随后同会话下一次保存正常成功(串行链未被永久占用)

#### Scenario: 一次 commit 多调用共享截止

- **GIVEN** `opTimeoutMs: 30`,后端 `get` 慢 20ms、`set` 挂起
- **WHEN** commit
- **THEN** 总耗时受同一截止时间约束(不因每调用各有 30ms 而累加超时),整 commit 失败一次

#### Scenario: 关闭超时与同步后端边界

- **GIVEN** `opTimeoutMs: 0`/`Infinity`/`NaN`
- **WHEN** 后端响应慢但最终返回
- **THEN** 正常等待并成功;`scan(prefix, cb, signal)` 回调参数转发正确;WebStorage 同步写不可被中断(文档声明,仅保证 Promise 有界)

### Requirement: in-flight commit 与 flush 语义

`SessionStore` SHALL 跟踪每个 key 的 in-flight commit;`flush()` SHALL 等待「当前 pending + 当前 in-flight」,SHALL NOT 对同一 pending 重复提交;`flushTimeoutMs`(默认 5000)超时 SHALL 仅放行调用方并发 `degraded` 事件,不取消 in-flight;in-flight 最终按 `opTimeoutMs` 以 `write_failed{timeout:true}` 结束。`deleteSession` SHALL 先等待该会话前缀的 in-flight 写有界落定再 `clearPrefix`,防幽灵复活。

#### Scenario: debounce 已触发后 flush

- **GIVEN** debounce timer 已触发、commit 正挂起,`flushTimeoutMs` 大于 opTimeout
- **WHEN** 调用 `flush()`/`sdk.flushStorage()`
- **THEN** 调用等待该 in-flight 完成(或超时按上面语义)而非立即返回;不会产生第二个 commit

#### Scenario: flush 超时后挂起写

- **GIVEN** `flushTimeoutMs: 50`,`opTimeoutMs: 200`,后端 `set` 挂起
- **WHEN** flush 后再次 flush
- **THEN** 第一次 50ms 左右 resolve 并 emit degraded;第二次不重复提交;200ms 左右 write_failed{timeout:true};解堵后下一次保存成功

#### Scenario: 删除与在途写竞态

- **GIVEN** 某会话有一个慢 in-flight `set`
- **WHEN** `deleteSession(id)`
- **THEN** 删除等待在途写落定后清前缀(或 abort 该写),删除完成后该会话数据不复活

### Requirement: 写去重收口 SessionStore 单层

`SessionStore` SHALL 按 `fullKey` 维护上次成功写入签名(长度+哈希,复用一次序列化),同值 pending 复用不重设 timer,新值与 `lastCommitted` 相同 SHALL 跳过写;签名 SHALL 仅在 commit 成功时更新;配额拒写/非配额失败 SHALL NOT 更新签名;`deleteSession`/`maybeEvict`/`clearPrefix` SHALL 清对应前缀签名;`load` 成功后 SHALL 为读到的 kind 播种签名;空标记(workingMemory 空对象、todos `[]`、focus `null`、memory `''`)因值与旧值不同 SHALL 照常落盘。`sessionLifecycle` SHALL NOT 再维护独立去重签名。

#### Scenario: 未变化 kind 不重复写

- **GIVEN** 计数后端,`memory` 与 `workingMemory` 值不变
- **WHEN** 连续两轮 `afterRound`
- **THEN** 第二轮对这两个 kind 不产生后端 `set`(不增加调用计数);第一轮正常写

#### Scenario: 清空标记仍落盘

- **GIVEN** 已落盘非空 workingMemory
- **WHEN** `setData` 清空后触发 `afterRound` / 切会话
- **THEN** 空标记写入后端;刷新/切回不复活旧值

#### Scenario: 配额拒写与恢复

- **GIVEN** 某 kind 因 `maxBytesPerSession` 被拒(只发 quota)
- **WHEN** 宿主调大配额后下一轮持久化
- **THEN** 同值仍会重写(签名未更新);不因 quota 事件永久跳过

#### Scenario: sync 失败不触发本地重写

- **GIVEN** primary 写成功、mirror 失败(`write_failed{target:'sync'}`)
- **WHEN** 下一轮值未变化
- **THEN** primary 该 kind 不被重写(签名只受 primary 结果影响)

#### Scenario: 直接写入口与切换播种

- **GIVEN** `setMemory`/`refreshMemory`/init memory/vfs/`planConfirmation`/`importSession` 任一写入口,或 `load` 恢复后切会话
- **WHEN** 触发后续持久化
- **THEN** 同一值不重复写(签名覆盖所有 `save` 入口);load 后未变 kind 不重写

### Requirement: IDB 错误归一化

IndexedDB 后端 `onerror`/`onabort` SHALL 处理 `r.error/tx.error` 为 null 的情况(回退为明确 Error);配额错误 SHALL 能被 `isQuotaError` 识别并走降级分支。

#### Scenario: IDB 返回 null 错误

- **GIVEN** 注入事务 `onerror` 携带 null error 的假场景
- **WHEN** 执行写
- **THEN** 以非 null Error reject;不出现 TypeError;配额类错误可触发既有降级/事件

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
