# Tasks

> 约定:每任务完成即勾选;实施注记直接写在任务行下。本 change 已按 2026-12-28 三路评审修订并**全 29 任务实施完成**(待提交/发布)。顺序:1 → 2 → 3 → 4 → 5 → 6 → 7;1/2/3 可部分并行,4 依赖 1/2/3 的 payload/状态口径,5 依赖 2/3/4 的接口与事件。

## 1 · 类型基础、配置校验与旧问题 #28

- [x] 1.1 `storage.ts` 类型加法:`StorageKind`、`StorageBackendMeta`、`StorageBackend` 可选 `ready?`/`meta?`/五方法可选 `signal?`;`StorageEvent` 新成员 `write_failed { target:'primary'|'sync'; agentId; sessionId; kind: StorageKind; error; timeout? }`;`StorageConfig.opTimeoutMs?: number`。同步 `src/core/types/index.ts`、`types/index.d.ts`、`types/headless.d.ts`、`src/core/index.ts`/`index.headless.ts` 导出清单与 `tests/types.test-d.ts`。
- [x] 1.2 `createSessionStoreImpl` 校验:对象 `backend` 缺任一五方法 → 抛 `TypeError`(文案含缺的方法名,不再静默回退 indexed);`storage` 顶层类型保持 `StorageBackendType | StorageConfig | false`(不加实例 union);`StorageConfig.backend` 文档/注释明确唯一实现槽。
- [x] 1.3 抽共享 `createBuiltinBackend(type, dbName)` 供 `createSessionStoreImpl`/`createSyncedBackend`(与 SkillStore 启动分支可复用,不改 SkillStore 对外接口);核对 `defaultMaxBytesFor` 等既有行为不变。
- [x] 1.4 **#28**:IDB `onerror/onabort` 的 `r.error/tx.error` 为 null 时归一为明确 Error(非 null),保留原 DOMException;`isQuotaError` 分支可达。测试:selftest 注入 null error 断言 reject 非 null、配额类错误触发既有降级路径。

## 2 · 超时(逻辑操作级)、in-flight 与 flush

- [x] 2.1 统一超时辅助(单 timer + `finally clearTimeout`;`opTimeoutMs` 归一 `Number.isFinite(n)&&n>0 ? Math.min(n, 2_147_483_647) : 0`;超时 `ctrl.abort()` + reject 内部 `StorageTimeoutError{name,code:'STORAGE_TIMEOUT'}`;迟到 reject `.catch`;不导出类但固定 code)。测试:快路径 timer 清理(无可观察残留 timer 计数)、`opTimeoutMs:0/负数/NaN/Infinity/超大值` 语义、同步抛错/迟到 reject 不产生 unhandledRejection、`scan(prefix,cb,signal)` 参数转发、超时后迟到 `cb` 被忽略。
- [x] 2.2 **逻辑操作截止**:`commit`(get meta/get old/set kind/set meta)、`load`(meta+kinds)、`createSession`、`updateTitle`、`deleteSession`、`maybeEvict` 一次 scan 各共享同一截止时间/AbortSignal;任一子调用超时即整操作失败且不再发起后续调用。测试(selftest,可控 gate):`get` 慢 20ms + `set` 挂起、`opTimeoutMs:30` → 总耗时 < 30ms×2 且只失败一次;`load` 中途超时不继续读剩余 kind。
- [x] 2.3 **in-flight commit + flush**:`inFlight` 表跟踪每 fullKey;timer 触发从 pending 移入 inFlight;`flush()` 等 pending + inFlight(identity 守卫不误删同 key 新 pending;同 key 不重复 commit);`flushTimeoutMs` 超时只释放调用方+emit degraded(不取消操作,等 opTimeout 后 write_failed{timeout:true});并发 `flush()` 合并等待同一 inFlight。测试:可控 gate 覆盖「timer 已触发后 flush」「flush 超时后二次 flush」「并发 flush 只一次 commit」「挂起 commit 最终超时后下一次保存成功」。
- [x] 2.4 **deleteSession 竞态**:先等待/abort 该会话前缀 in-flight 写(受 opTimeout 有界)再 `clearPrefix`;清 pending/timers;迟到完成不写回。测试:slow set 在途 + deleteSession → 删除完成后后端无该会话数据、不复活;删除后下一次保存正常。
- [x] 2.5 `flushTimeoutMs` 与 `opTimeoutMs` 关系定稿文档 + 测试:默认 5000/10000 的行为(flush 早放行 degraded、操作稍后 timeout、不重复提交);`opTimeoutMs:0` 关闭超时时挂起写仍占 in-flight 但 flush 不重提、可被 deleteSession abort/后续 dispose 清理。

## 3 · 写去重(下沉 SessionStore 单层)

- [x] 3.1 `SessionStore` 签名去重:每 fullKey `lastCommitted {sig,seq}`(sig=len+hash,序列化一次复用给 pending 比较与字节估算);`debouncedSave` 同值 pending 复用(不重设 timer)、与 lastCommitted 同值跳过;commit 成功才更新(seq 守卫防旧覆盖新);配额拒写/非配额失败不更新;delete/evict/clearPrefix 清前缀缓存;`load` 成功后对读到的 kinds 播种签名;`dispose` 清全部。测试(计数后端):连续两轮无变化第二轮零 set;失败/配额后同值重写;sync 失败不触发 primary 重写;删除后重建同值会写。
- [x] 3.2 入口覆盖测试:`setMemory`/`refreshMemory`/init memory/vfs/`planConfirmation`/`importSession`/`switchSession` 切走前补存/`load` 后切回:相同值不重复写、变化值必写;空标记(workingMemory 空对象、todos `[]`、focus `null`、memory `''`)覆写旧快照仍落盘;`setData` 清空后切走再切回不复活。
- [x] 3.3 清理 lifecycle 旧设计:`sessionLifecycle` 不新增 `lastPersisted`/事件清理;将 `persistRuntime` 与 `switchSession` 重复 kind 采集收敛为 helper(行为不变);既有 `memory-architecture` / `storage` e2e 全绿。
- [x] 3.4 轻量性能断言(结构化不卡墙钟):计数后端 1MB `messages` 一轮写入的 `JSON.stringify` 次数不增加(复用串)、连续稳定轮次 set 次数下降;`lastCommitted` 不保留完整 JSON 字符串(断言内存/sig 长度)。

## 4 · 事件、启动缓冲、StorageStatus 与宿主 API

- [x] 4.1 事件发射与去重:SessionStore 维护 `(target,agentId,sessionId,kind)` 失败去重(连续失败首次 emit、同 key 写成功复位)、`lastError/lastErrorAt` 每次更新(截断 200);write_failed 覆盖 commit 非 quota/降级重写、createSession/updateTitle/delete clearPrefix 失败(primary)与 mirror 失败(sync);primary 不重复 emit。测试:连续两轮失败只 1 条事件;成功后失败再 emit;不同 kind/target 各自计数;quota 发 quota 不发 write_failed。
- [x] 4.2 `createChatSdk` 接线:订阅全部 StorageEvent;`quota`(stage `storage_quota` 既有)/`degraded`→`storage_degraded`/`evicted`→`storage_evicted`/`write_failed`→`storage_write_failed` 写 debugLogs;启动期(agent 未构造)入 `initLogs` 缓冲(声明前移)、agent 建好后补写;新增 `SdkEvent { type:'storage'; event }` 外发(排除 `flush`)。测试:启动即后端失败 debugLogs 有记录;hook 收到 write_failed 且无 flush;既有 quota/会话恢复事件不破。
- [x] 4.3 `StorageStatus` 与 `SessionStore.getStatus?()`:实现缓存状态 `{backend: StorageBackendType|'custom',sync,degraded,pendingSync,lastError?,lastErrorAt?,lastSyncAt?}`;backend 来源 `meta?.type ?? config 字符串 ?? 'custom'`;`degraded` 仅实际降级内存(初始化失败/quota/primary 降级);`pendingSync`=队列+在飞;O(1) 不触后端;`SessionStore` 接口选方法;`inspect().storage = store?.getStatus?.()`(storage:false → undefined);`exportDiagnostics` 自动含。测试(计数后端):重复 inspect 零后端调用;初始/失败/恢复/degraded/quota/组合 pending 变化;`storage:'memory'` degraded 为 false;自定义/组合 backend 类型如实。
- [x] 4.4 `sdk.flushStorage(opts?)`:默认等本地 pending+in-flight(`timeoutMs ?? flushTimeoutMs`,超时 resolve 不 reject);`sync:true` 用独立有限总预算 `syncTimeoutMs ?? 5000`(不受 opTimeout:0 影响)等队列+在飞 mirror 排空(single-flight);无 store resolve;`ChatSdk` 接口 + 主/headless d.ts 同步。测试:headless `stream()` 后 `afterRound()+flushStorage()` 本地可恢复;hung mirror 下默认耗时只含本地;`sync:true` 50ms 有界 resolve 不 reject;并发 flushStorage 不重复 drain。

## 5 · 本地优先组合后端 `createSyncedBackend`

- [x] 5.1 工厂与元信息:`createSyncedBackend({primary,mirror,dbName?,fallbackRead?,fallbackTimeoutMs?,mirrorTimeoutMs?,onEvent?})` 返回 `StorageBackend`(带 `ready`/`meta` + 同模块 WeakMap `control`);primary 类型经 `createBuiltinBackend(type, dbName)` 创建;`dbName` 默认 `'chat-sdk'`,与 `StorageConfig.dbName` 不一致时 `createSessionStore` 抛错;`StorageBackend.ready` 接入 `createSessionStoreImpl` ready race + `durablePending`;`meta.type` 驱动默认配额/状态;导出与主/headless d.ts。测试:IDB 打开延迟 gate(ready 前 load 被拒/不建空会话)、dbName 不一致报错、local 默认 4MB 配额、未配置组合后端零变化。
- [x] 5.2 严格读/primary-only:composite 转发 `STRICT_GET` 给 primary;primary corrupt(strict throw)时 `load` 抛错不 fallback;`load` meta touch 与 fallback 写回走 `setPrimaryOnly`(不镜像、不发 sync 事件);普通 get/scan 只读 primary。测试:WebStorage 损坏 meta 经组合后端仍报错(不覆盖空会话、不 fallback);本地已有会话 load 全程 mirror 零调用(计数断言)。
- [x] 5.3 写路径与 mirror 队列:`set/del/clearPrefix` 先 primary(失败照常 reject → SessionStore write_failed primary;成功后入该会话串行 mirror 队列,不阻塞调用方);队列仅存 op 元数据(不存 value);drain 时 primary-only 读当前值,读不到跳过;mirror 调用受 `mirrorTimeoutMs`;失败保留队列(仍为最新 op 时)/成功移除+复位 sync 失败标记+更新 lastSyncAt;旧完成/失败若被更新 op 或墓碑取代则丢弃;queue/墓碑持久化到 `v:1::__pg_sync__::<dbName>::…`(只元数据、不被 scan 命中、不进 session 配额;清单写失败留痕不阻塞);刷新后恢复队列(忽略 primary 已无值的 set)。测试(可控 mirror):远端挂起时 send/flush/switch 不等待;远端失败仅 `write_failed{target:'sync'}`;远端恢复后 flush/下次写补同步;刷新恢复队列补同步;同 key v1/v2 乱序完成旧值不覆盖;clearPrefix 与在飞 set 竞态不复活;多实例共享 primary 不丢清单键(或明确文档约束并测试单写者行为)。
- [x] 5.4 删除/淘汰语义:`deleteSession` 镜像 clearPrefix + 写墓碑直到成功、清该前缀队列项;`maybeEvict` 调 `clearPrefixPrimaryOnly`(不镜像/不写墓碑/保留远端备份);文档说明 autoResume 不会拉回淘汰会话、显式 `session.id`/`switchSession(id)` 可恢复。测试:删除时 mirror 离线 → 墓碑持久化、本地 list/load 不复活、恢复后 mirror 删除;淘汰后 mirror 仍有备份、本地 list 不含、显式 switch 恢复、listSessions 不触网。
- [x] 5.5 读回退 `loadFallback`:SessionStore 对 composite 走 control:primary strict meta 存在→只读本地;缺失且 `fallbackRead` 开且无墓碑 → `fallbackTimeoutMs`(默认 3000)总预算读 mirror meta+kinds;失败/超时按 miss 不抛;命中后总字节 ≤ `maxBytesPerSession` 才 primary-only 写回(meta bytes 正确),超限仅返回内存快照并留痕;`listSessions` 始终本地 scan(不做 mirror 列表)。测试:新设备 `session.id` 恢复含 memory/workingMemory;本地已存在不触网;mirror 挂起 mount 有界不阻塞;远端超配额不写回;`listSessions` 无远端调用。
- [x] 5.6 配额降级:composite primary 撞 QuotaExceededError 时 `control.degradePrimary()` 仅切 primary 为内存并保留 mirror/队列/事件,SessionStore 不对 composite 整体 `backend=createMemoryBackend()`;`degraded=true` 事件;单内置/非组合自定义保持现状。测试:local 配额触发后 mirror/队列仍可工作、状态 degraded true、后续写继续成功。
- [x] 5.7 e2e 端到端:`storage:{ backend: createSyncedBackend({ primary:'indexed'(或自定义本地 Map), mirror: 可故障/可恢复远端 }) }`:本地优先、慢/挂 mirror 不影响 send/switch/load 耗时;mirror 失败事件进 debugLogs/hook;恢复后背景/flush 补同步;本地清空后 session.id 恢复;本地损坏不覆盖;`storage:false`/`'memory'`/纯远端回归零变化;`inspect().storage` 全字段与 `flushStorage({sync:true})` 有界。

## 6 · 文档与类型门禁

- [x] 6.1 `doc/persistence-schema.md`:组合后端架构/请求时序、保留键 `v:1::__pg_sync__::` 布局、墓碑/淘汰/列表本地-only、事件节流与 flush/opTimeout 关系、`StorageStatus`、`flushStorage`、仍不做项(事务/CAS/批量/多端合并);§1.3 自定义后端补 `ready`/`meta`/`signal`/错误观察。
- [x] 6.2 `doc/usage-guide.md` 与 `.en.md`:存储配置表加 `opTimeoutMs`;组合后端 `createSyncedBackend` 示例 + `flushStorage` + `inspect().storage` + 事件订阅示例;明确「默认 storage 为内存、浏览器持久化用 indexed/local」;中英同步。
- [x] 6.3 `CLAUDE.md` 持久化/事件契约句(StorageEvent/SdkEvent 新成员、去重/超时/flush 语义)与 `doc/architecture.md` ⑥/⑦ 同步;`openspec/deferred.md` 标注 #27/#28 已由本 change 处理,#29/#30 后续。

## 7 · 收尾与门禁

- [x] 7.1 全量门禁:`npm test`、`npm run build && npm run test:e2e`、`npm run test:browser`(如触及 UI 事件流)、`test:types` / `test:types-alignment` / `test:types-novue` / `test:exports` / `test:size` / `node scripts/check-test-counts.mjs`;`openspec validate storage-backend-hardening --strict`。
- [x] 7.2 计数同步(CLAUDE.md / README 中英 / CHANGELOG `[Unreleased]`);盘点测试是否覆盖第 1–5 组所有场景(无遗漏则逐项勾选);`openspec/changes/README.md` 更新任务数与状态。

## 实施注记(2026-12-28)

- 1.1–1.4:类型(additive)与 `createSyncedBackend` 已导出主/headless 入口并同步双份手写 d.ts;`createBuiltinBackend` 复用至 `skillStore`;残缺对象 backend 抛 `TypeError`;IDB 错误归一化 `normalizeIdbError`(null → 明确 Error,`isQuotaError` 可达)。
- 2.1–2.5:`OpDeadline` 单 timer + 共享 `AbortSignal` 贯穿 commit/load/createSession/updateTitle/deleteSession/scan;in-flight 跟踪与 `flush(timeoutMs?)` 等待 pending+in-flight;`deleteSession` 先等在途落定(超时取消)再 clearPrefix;**实现期修一处回归**:`commitOp` 必须与 `updateTitle`/`load` 共用 `chains` 串行队列(否则 meta/标题 lost-update,auto-title e2e 抓到)。
- 3.1–3.4:`SessionStore` 单层签名去重(len+hash,成功才更新,load 播种,删除/淘汰清理);`sessionLifecycle` 抽出 `persistRuntimeStateKinds` 供 persistRuntime/switchSession 共用;`JSON.stringify` 计数断言(首轮 ≤3 次、稳定轮次零 set)。
- 4.1–4.4:`write_failed` 事件去重/复位 + 启动期 `initLogs` 缓冲 + `SdkEvent{type:'storage',event}`(不含 flush);`StorageStatus`/`getStatus?()`/`inspect().storage` O(1);`sdk.flushStorage({sync?,timeoutMs?,syncTimeoutMs?})`。
- 5.1–5.7:`createSyncedBackend`:ready/dbName/STRICT_GET 转发、primary-only 写回、轻量持久化队列(`v:1::__pg_sync__::<dbName>::state`)+ 墓碑 + 淘汰只清本地 + 按会话 fallback 读(超配额不写回留痕)+ primary 配额降级保留 mirror/队列;e2e 新增 `storage-sync` 27 条。
- 6.1–6.3:`doc/persistence-schema.md`(§1.3 自定义后端/§1.4 组合后端/§7 表/Q11)、`doc/usage-guide.md`+`.en.md` §10、`CLAUDE.md`(持久化契约段 + 超时表述)、`doc/architecture.md` §⑥/矩阵、`openspec/deferred.md`(#27/#28 标 ✅,#29/#30 留)→ 全部同步。
- 7.1–7.2 门禁:selftest **4777**(+新 `sec-152` 113 条)、e2e **1500**(+`storage-sync` 27 条)、browser **204 passed + 1 skipped**;types/alignment/novue/exports/size(阈值按实测×≈10% 重校)/counts/tsc 真错 0 全绿;`openspec validate storage-backend-hardening --strict` 通过。
