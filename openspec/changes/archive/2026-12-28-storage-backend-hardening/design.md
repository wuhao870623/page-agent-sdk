# Design

## Context

检查与三路评审事实(2026-12-28 读码核对):

- `storage.ts`: `commit` 同一会话经 `runSerial(chains, metaKey)` 串行,内部 4 次后端调用(get meta/get old/set kind/set meta);`catch` 只处理 `isQuotaError`,其它静默;`flushTimeoutMs` 默认 5000 只 race resolve;`debouncedSave` 定时器先把 `pending` 删再 `commit` → `flush()` 只等当时 pending,不等 in-flight;`load` 读 meta + 10 kind 顺序并 `meta.lastAccessed=Date.now(); backend.set(metaKey, meta)`;`backendType` 对非字符串 backend 恒取 `'indexed'`;`backendOverride` 直接 `settle(true)`,`durablePending` 恒 false;配额降级 `backend = createMemoryBackend()` 整体替换;WebStorage 损坏记录靠模块私有 `STRICT_GET` Symbol 区分(组合后端必须转发);IDB `onerror/onabort` `rej(r.error/tx.error)` 可能为 null(#28)。
- `createChatSdk.ts`: `store.onEvent` 在 `core.agent` 构造前注册,当前只处理 quota 且直接 push `core.agent?.debugLogs` → 启动期事件丢失(已有 `initLogs` 在 resolveAndLoad/补写点);`storage` 选项类型 `StorageBackendType | StorageConfig | false`,对象一律按 StorageConfig;`inspect()` 经 getInfo 反射;`afterRound` 为 void。
- `sessionLifecycle.ts`: `persistRuntime`/`switchSession` 各自采集一批 kind 并 `persistSave`,memory-architecture-fixes 后 `memory`/`workingMemory` 也每轮写;所有写经 `SessionStore.save` 收口。
- `skillStore.ts`: 独立后端启动分支与 storage 内置分支重复;`SkillStoreConfig.backend` 仅类型字符串。
- `doc/persistence-schema.md` §7 已明示无跨 key 事务/无 CAS/N+1/last-writer-wins。

## Goals / Non-Goals

**Goals:**

- 写失败/降级/淘汰可观察(去重 `StorageEvent` + debugLogs + `sdk.hook`),不破坏「storage 失败不冒泡业务」;启动期事件不丢。
- 超时按**逻辑操作**有界、可取消、不堵 `runSerial`;`flush`/`flushStorage` 真正等待 pending+in-flight 且不重复提交;显式 `deleteSession` 不与在途写竞态。
- 去重下沉 `SessionStore` 单层,覆盖所有写入口,成功才更新签名;未变 kind 不重复落盘;空标记覆写。
- 本地优先组合后端:本地始终主;远端 mirror 后台异步不阻塞;队列轻量持久化 + 序号 + 墓碑;本地缺失仅显式按会话恢复;远端/本地故障双向隔离。
- API 面向加法最小化、类型主/headless 对齐、行为默认零变化。

**Non-Goals:**

- 不做跨 key 事务、版本 CAS、多端冲突合并、多标签页同步(保留 last-writer-wins,服务端职责)。
- 不做服务端批量/预取协议(登记 deferred);不做实时双向同步/远端推送、`listSessions` 远端合并。
- 不做主后端失败的业务层自动重试队列(写失败留痕+去重失效,下一轮持久化或调用方重试);mirror pending 队列重试属本 change。
- 不改变 `SkillStore` 对外接口/事件/状态/超时(仅抽共享 `createBuiltinBackend` 到可复用位置,后续另议)。
- 不新增顶层 `storage: StorageBackend` 实例语法。

## Decisions

### D1 · 事件模型、去重与启动期缓冲

```ts
export type StorageKind = SnapshotKind | '__meta__' | '__session__'   // 新增导出(与 d.ts 同步)
export type StorageEvent =
  | { type: 'degraded'; reason: string }
  | { type: 'quota'; sessionBytes: number; limit: number }
  | { type: 'evicted'; agentId: string; sessionId: string; bytes: number }
  | { type: 'flush' }
  | { type: 'write_failed'; target: 'primary' | 'sync'; agentId: string; sessionId: string;
      kind: StorageKind; error: string; timeout?: boolean }
```

- 触发:commit 非 quota 失败/降级后重写失败(`primary`)、mirror 失败/超时(`sync`)、createSession/updateTitle/deleteSession.clearPrefix 失败(`primary`;kind `__meta__`/`__session__`)。事件仍不 reject 业务。
- **去重/节流在 SessionStore**:按 `(target, agentId, sessionId, kind)` 维护连续失败标记——连续失败只在首次 emit `write_failed`,同 key 后续写成功(commit 成功或 mirror drain 成功)复位标记;`lastError/lastErrorAt` 每次都更新(状态见 D6)。debugLogs 与 `sdk.hook` 收到同一份去重后事件(有限 FIFO 300);不需要额外成功事件。
- `createChatSdk`:订阅全部事件;`write_failed`/`degraded`/`evicted`/`quota` 写 debugLogs(stage `storage_*`,含 target 等);**启动期(agent 未构造)入 `initLogs` 缓冲**,agent 建好后在既有补写点(createChatSdk.ts:2595)补写(把 initLogs 声明前移到 store 订阅之前)。新增 `SdkEvent { type: 'storage'; event: StorageEvent }` 外发;**`flush` 不进入 SdkEvent**(仍经 `SessionStore.onEvent` 可见),避免每轮高频事件。
- 旧通道关系文档写明:`PERSIST_FLUSH_FAILED` 保留给 flush 自身 reject 的既有极端路径;`persist_save_failed` 保留为 save promise 拒绝兜底;正常后端失败统一走 `write_failed` + `StorageStatus.lastError`。

### D2 · 超时(逻辑操作级)+ AbortSignal + in-flight

- `StorageConfig.opTimeoutMs?: number`:默认 `10000`;归一 `const ms = Number.isFinite(n) && n > 0 ? Math.min(n, 2_147_483_647) : 0`(0 = 关闭)。`StorageBackend` 五方法可选末尾 `signal?: AbortSignal`(类型加法,旧实现可忽略)。
- 统一辅助:每次逻辑操作创建一个 `AbortController` 与单 timer(截止时间 = 开始 + opTimeout);所有内部 backend 调用传 `signal` 并检查剩余预算(仅传 `Promise.race` + 该 timer,不重复建 timer);`finally clearTimeout`;超时 `ctrl.abort()` 后 reject `StorageTimeoutError`(`name='StorageTimeoutError'; code='STORAGE_TIMEOUT'`,内部类不导出;对外 `write_failed.timeout=true`)。底层迟到 Promise 挂 `.catch(()=>{})`。
- **逻辑操作边界**:`commit`(4 次调用共享一个截止)、`load`(meta+kinds 共享)、`createSession`、`updateTitle`、`deleteSession`、`maybeEvict` 的一次 scan 均按一次操作计时与 abort;任一子调用超时即整操作失败,后续子调用不再发起。
- `scan(prefix, cb, signal)` 包装:转发参数;超时后忽略迟到回调(settled 守卫);WebStorage 同步写不可中断只保证 Promise 有界(文档明示)。
- **in-flight 跟踪**:`inFlight: Map<fullKey, Promise<void>>`;debounce timer 触发时把项从 pending 移入 inFlight(同值 pending 合并逻辑保留);`flush()` 取「当前 pending + 当前 inFlight」等待(identity 守卫防误删新 pending),同一 fullKey 不重复 `commit`;`flushTimeoutMs`(默认 5000)保留为调用方等待上界:到点 emit `degraded` 并 resolve 调用方,但 in-flight 继续直到 `opTimeoutMs` 以 abort 收口(之后 emit `write_failed{timeout:true}`),期间再次 flush 只 await 同一 in-flight;文档写清两者关系与「flush 超时 ≠ 操作失败」。
- `deleteSession`:先等待该 session 前缀下的 in-flight commit 落定(受 opTimeout 有界),再 `clearPrefix`;并清 pending/timers;取消/忽略迟到完成(见 D5 seq)。
- #28:IDB `onerror/onabort` 的 `r.error/tx.error` 为 null 时归一为 `new Error('IndexedDB 事务失败(无错误对象)')`(保留原对象若有),保证 `isQuotaError` 判断可达。

### D3 · 写去重下沉 `SessionStore` 单层

- 新增内部签名 `sig(value)=len:hash`(一次 `JSON.stringify` 得到串,`len=串字符长度` + 现有 `hashString` 或 djb2;串本身不长期保留,避免 MB 级缓存;`Pending` 与 `estimateBytes` 复用该串估算字节,少一次 stringify)。
- `lastCommitted: Map<fullKey, { sig: string; seq: number }>` + 全局写序号。`debouncedSave`:① 若 pending 存在且同 sig → 复用 pending(不新设 timer、直接 resolve 本次);② 若 pending 不存在且 `lastCommitted.get(fullKey)?.sig === sig` → 直接 resolve(跳过写);否则进 pending(新 timer)。
- `commit` 成功 → 更新 `lastCommitted`(若携带 seq 仍 ≥ 当前已记录 seq);**配额拒写**(`sessionTotal > maxBytesPerSession`)不更新签名(下次同值仍会重试);非配额失败不更新签名(旧值签名仍在,下次同新值仍写);`target:'sync'` 失败不影响 primary 签名。
- 失效点:`deleteSession`/`maybeEvict`/`clearPrefix` 清对应前缀的 `lastCommitted` 与 in-flight 记录;`dispose` 清全部;`load` 成功后对各 kind 播种 `lastCommitted` 签名(读/写签名算法一致;失败/不存在的 kind 不播种),使切会话/恢复后首轮未变 kind 不重复写(首轮 messages 通常变化仍写)。
- 空标记自然成立:`workingMemory {locatedPaths:[],lastHashes:{}}`、`todos []`、`focus null`、`memory ''` 与旧值 sig 不同 → 写;同空值重复 → 跳过。`setMemory`/`refreshMemory`/init memory/vfs/`planConfirmation`/`importSession` 都经 `save` → 自动覆盖。
- `sessionLifecycle`:删除原计划 `lastPersisted` 逻辑;把 `persistRuntime` 与 `switchSession` 切走前重复的 kind 采集收敛为一个 `collectRuntimeKinds()` helper(可选小重构,行为不变)。
- 边界:同 store 生命周期内若外部直接改后端内容,dédup 可能跳过同值写;last-writer-wins 语义下可接受,文档注明(多端并发本就不在保证内)。

### D4 · `StorageBackend` 可选扩展与内置工厂复用

```ts
export interface StorageBackendMeta {
  type?: StorageBackendType | 'custom'
  sync?: boolean
  dbName?: string
}
export interface StorageBackend {
  get(key: string, signal?: AbortSignal): Promise<unknown | undefined>
  set(key: string, value: unknown, signal?: AbortSignal): Promise<void>
  del(key: string, signal?: AbortSignal): Promise<void>
  scan(prefix: string, cb: (key: string, value: unknown) => boolean | void, signal?: AbortSignal): Promise<void>
  clearPrefix(prefix: string, signal?: AbortSignal): Promise<void>
  /** 可选:异步后端就绪(如内部打开 IDB);缺省视为立即就绪 */
  ready?: Promise<boolean>
  /** 可选:元数据(组合后端/自定义后端声明主类型与 dbName,供配额默认值与状态反射) */
  meta?: StorageBackendMeta
}
```

- `createSessionStoreImpl`:当传入对象后端时先校验五方法齐全(否则 `throw new TypeError('非法 StorageBackend:缺少 get/set/del/scan/clearPrefix')`,不再静默回退 indexed);若后端有 `ready`,用 `Promise.race([backend.ready, 5s timeout])` 决定 `settle`(超时沿用 `STORAGE_READY_TIMEOUT` 语义);未 settle 前 `durablePending()` 为 true(load 拒绝);`backendType`/默认配额:字符串用自身,对象用 `meta?.type ?? 'custom'`,`custom` 默认 50MB(与现状自定义后端一致);`StorageStatus.backend` 同源。
- 抽共享 `createBuiltinBackend(type, dbName): Promise<StorageBackend> | StorageBackend`(供 createSessionStoreImpl / createSyncedBackend / createSkillStore 复用启动分支;SkillStore 其余契约不变)。
- `storage` 顶层类型不变;不新增顶层实例 union;文档强调 `storage: { backend }` 是唯一配置面。

### D5 · 本地优先 + 远端同步组合后端 `createSyncedBackend`

```ts
export function createSyncedBackend(opts: {
  primary: StorageBackendType | StorageBackend   // 内置类型(经 dbName)或实例
  mirror: StorageBackend                           // 远端(同五方法接口;内部亦走超时/取消)
  dbName?: string                                  // 默认 'chat-sdk';须与 StorageConfig.dbName 一致(不一致 createSessionStore 抛错)
  fallbackRead?: boolean                           // 默认 true;仅影响显式 load 的本地缺失恢复
  fallbackTimeoutMs?: number                       // 远端补缺总超时,默认 3000(有限正值生效,0 关)
  mirrorTimeoutMs?: number                         // mirror 操作超时,默认取 StorageConfig.opTimeoutMs 规则(默认 10000)
  onEvent?: (e: StorageEvent) => void              // 独立使用工厂时的事件回调;SessionStore 另经 control 订阅(可并存,不覆盖)
}): StorageBackend   // 返回对象带 ready、meta{type: primary 类型|'custom', sync:true, dbName} 与内部 control
```

- 内部 `control`(同模块 `WeakMap<StorageBackend, SyncedControl>` 注册,SessionStore 取用;不进公共接口):`loadFallback(agentId, sessionId, signal)`、`setPrimaryOnly(key, value)`、`clearPrefixPrimaryOnly(prefix)`、`drainSync(deadlineMs)`、`syncStatus()`、`subscribe(cb)`。避免现规划的多 Symbol/隐藏方法混用;外部行为只靠公共 `StorageBackend` 五方法 + `ready`/`meta`。
- **STRICT_GET 转发**:composite 对象携带 `STRICT_GET` 方法委托 primary(若 primary 有);primary 损坏(strict get 抛错)抛给 `load`,绝不 fallback mirror。write-only 等 primary 无 strict 时退回 `get`。
- **写(主先、镜像后台)**:
  - `set/del/clearPrefix` 先执行 primary(受调用方 session 逻辑操作 deadline+signal);主成功即返回;随后把 op 元数据 `{op, key|prefix, agentId, sessionId, kind, seq}` 入该会话的串行 mirror 队列(不阻塞主调用;不存 value;每个会话一条 FIFO 链保证同 key 旧写不会晚于新写完成,`clearPrefix` 作为屏障排在前序 set 之后、后序新写重新入队)。
  - drain 时 `set` 从 primary **primary-only** 读当前值(读不到则跳过/清除,视为已删);`del`/`clearPrefix` 调 mirror 对应方法;每次调用受 `mirrorTimeoutMs` 限制。成功 → 移除该项并复位该 key 的 sync 失败去重标记、更新 `lastSyncAt`;失败/超时 → 若该项仍是该 key/前缀的最新 op 则保留队列(pending 持久化),按 D1 去重 emit `write_failed{target:'sync'}`;若已被更新 op/墓碑取代则直接丢弃(防旧值覆盖新值)。
  - **队列/墓碑持久化**:仅元数据写入主后端独立保留根前缀 `v:1::__pg_sync__::<dbName>::pending`(及 tombstone 同键结构 `{ops:[...], tombstones:[...]}`;JSON 长度有界),不走 session 配额、不被 `listSessions`/`maybeEvict` 的 `v:1::<dbName>::` 前缀 scan 扫到;写入按会话串行(同 primary 多实例/多标签页各用自己内存队列但共享持久化清单会冲突 —— 设计取舍:以「同一 primary 单写者」为主承诺,文档明示多标签页同库并发不在保证范围(与 last-writer-wins 一致);写入时读-合并-写,不丢其他前缀条目)。刷新/新实例初始化时从该键恢复队列(忽略已无 primary 值的 set;保留墓碑直到对应 mirror 删除成功);recovered 项在首次 `drainSync` 重试。队列写失败留痕 debugLogs(不阻塞主写)。
  - **显式删除 vs LRU 淘汰**:`deleteSession` 调 `backend.clearPrefix` → 镜像清远端 + 写墓碑(`{kind:'clearPrefix', agentId, sessionId}`)直到镜像成功;墓碑期间 fallback load/list 过滤该会话。`maybeEvict` 调 `control.clearPrefixPrimaryOnly(prefix)`(只清 primary,不镜像、不写墓碑、不更新 primary 以外状态),保留远端备份;文档说明被淘汰会话可通过显式 `session.id`/`switchSession(id)` 从远端恢复(但 `listSessions` 不列远端,autoResume 不会自动拉回)。
- **读(本地优先,清单不触网)**:
  - `load` 由 SessionStore 识别 composite:先对 primary 做 strict meta 读(用 `STRICT_GET`/primary `get`,经 composite 但只读 primary):存在 → 全 kinds 只读 primary(不触网);抛错(损坏) → 向上抛;缺失且 `fallbackRead !== false` 且无墓碑 → `control.loadFallback(agentId, sessionId, signal)` 用 `fallbackTimeoutMs` 总预算读 mirror meta+全部 kind(缺失 kind 跳过);meta 缺失/超时/失败返回 undefined(不抛,不把远端不可用升级 restore failed;debugLogs/status lastError 留痕)。命中后由 SessionStore 经配额校验(总字节 ≤ maxBytesPerSession,否则不写回,留痕;内存快照仍返回)按 primary-only 写回各 kind+meta(bytes 计算正确),再返回快照(播种 lastCommitted)。
  - `load` 的 `meta.lastAccessed = Date.now(); set meta` 改为 `control.setPrimaryOnly(metaKey, meta)`(若存在 composite),不镜像不触网。
  - `listSessions` 始终只 `scan` primary(不再设计 `scanWithFallback`);`maybeEvict` 只扫 primary meta;保留前缀天然不匹配 `v:1::<dbName>::`。
  - `deleteSession` 对 composite 清队列中该前缀 op(避免已删会话的待同步 set 继续写远端),并置墓碑。
- **配额降级**:primary 为内置 WebStorage/IDB 撞 QuotaExceededError 时,SessionStore 不再整体 `backend = createMemoryBackend()`:若后端是 composite,调 `control.degradePrimary()`(primary 换 `createMemoryBackend()`,保留 mirror 与队列/事件)并 emit `degraded`;非组合自定义/单内置后端保持现状降级语义。`StorageStatus.degraded` 置 true。
- **组合下所有路径的原始事件**:primary 失败由 SessionStore 发 `write_failed{target:'primary'}`;mirror 失败由 control 发 `write_failed{target:'sync'}`(经控制订阅进入 store emit),不重复发 primary。

### D6 · 宿主便利 API:`flushStorage` 与 `inspect().storage`

- **`sdk.flushStorage(opts?: { sync?: boolean; timeoutMs?: number; syncTimeoutMs?: number }): Promise<void>`**
  - 无 store → resolve。
  - 默认:调用/复用 `store.flush(opts?.timeoutMs)`(默认 `flushTimeoutMs` 5000):等待当前 pending + in-flight commit 完成(不重复提交);到点未完成 emit degraded 并 resolve(不 reject),status 反映 lastError/degraded。
  - `sync:true`:本地部分完成后,以独立总预算 `syncTimeoutMs ?? 5000`(有限正值;与 `opTimeoutMs:0` 无关,恒有界)等待 control 的队列+在飞 mirror 排空(single-flight;超时/失败只留痕 resolve,不 reject;无 composite 直接 resolve)。
  - 不改变 send/UI/switchSession 既有内部 flush 语义。
- **`StorageStatus` + `getStatus()` / `inspect().storage`**
  ```ts
  export interface StorageStatus {
    backend: StorageBackendType | 'custom'   // meta.type ?? 字符串后台类型 ?? 'custom'
    sync: boolean                            // composite(含 mirror)
    degraded: boolean                        // 实际运行在降级内存(初始化失败/quota/primary 降级)
    pendingSync: number                      // 队列 + 在飞 mirror 条目数(无 mirror 恒 0)
    lastError?: string                       // 最近一次 primary/sync 错误(截断 200)
    lastErrorAt?: number
    lastSyncAt?: number                      // 最近一次 mirror 成功
  }
  ```
  - `SessionStore.getStatus?(): StorageStatus` 为**可选方法**(公共接口加法兼容自定义替身);实现为 O(1) 读内存计数(`inFlight.size`/队列计数/状态对象),不 scan、不序列化;`inspect().storage = store?.getStatus?.()`(storage:false → undefined);`exportDiagnostics` 已 `...info` 自动包含。
  - 状态维护:SessionStore 记 `degraded`(仅真实降级,默认 memory 模式不置 true)、lastError/lastErrorAt(每次失败更新,截断);composite control 提供 `pendingSync`/`lastSyncAt` 合并读;`StorageEvent` 与 status 同源(去重 emit 不改 lastError 每次更新)。

### D7 · 类型/文档清单

- 同步:主包 + headless `types/*.d.ts`、`src/core/types/index.ts`(`SdkEvent` 新成员 + `AgentInfo.storage`)、`src/core/index.ts` / `index.headless.ts`(导出 `createSyncedBackend`、类型 `StorageStatus`/`StorageKind`/`StorageBackendMeta`);`ChatSdk` 接口加 `flushStorage`。
- 文档:`persistence-schema.md`(组合架构、保留键布局 `v:1::__pg_sync__::`、墓碑/淘汰、list 本地-only、事件节流、超时/flush 语义、`StorageStatus`、仍不做项);`usage-guide.md/.en.md`(配置示例、flushStorage、事件观察、默认 storage 为内存);`CLAUDE.md`/architecture 同步;清理旧 `syncBackend` 残留文案与 mirror/sync/remote 术语统一(文档中文统一「远端镜像」,代码参数 `mirror`/事件 `target:'sync'` 首次出现给映射)。

## Risks / Trade-offs

- [默认 10s 超时误伤慢后端] → 归一有限正值、可配 `0` 关闭;flushTimeoutMs 5s 是调用方等待上界而非取消失败,文档写清;in-flight 去重避免二次提交。
- [去重漏写] → 成功才更新签名;配额/失败不更新;delete/evict/clearPrefix 清缓存;load 播种;空标记按值改写;外部直改后端同值跳过已文档化。
- [同步队列冲突/顺序] → 轻量 op 元数据 + 会话串行 + seq/墓碑;单 primary 单写者承诺,多标签页并发不保证(与 last-writer-wins 一致,文档明示)。
- [墓碑读取遗漏导致复活] → fallback load 首步查墓碑;`deleteSession` 清队列前缀;淘汰不写墓碑且不列远端,恢复仅显式 by-id。
- [事件噪音] → SessionStore 连续失败首次 emit + 成功复位;`flush` 不外发 SdkEvent;启动期缓冲。
- [fallback 拖慢启动] → 仅本地 meta 缺失时发生、独立 `fallbackTimeoutMs` 默认 3000、失败按 miss;本地有数据不触网(meta touch primary-only)。
- [写回绕过配额] → SessionStore 先校验总字节 ≤ maxBytesPerSession 再 primary-only 写回,meta bytes 正确;超限仅返回内存快照并留痕。
- [ready/dbName 错配] → composite 暴露 `ready`/`meta.dbName`;SessionStore 等待 ready、校验 dbName 不一致抛错、按 meta.type 取默认配额。
- [资源占用] → 去重减写;queue 不存 value;`flushStorage({sync:true})` 总预算有限;仍保留 N+1 单 kind 写(批量协议 deferred)。

## Migration Plan

无存储格式/行为迁移(成功路径默认零变化;`opTimeoutMs` 默认仅超 10s 生效;失败由静默变可观察 = 修复)。新增保留命名空间 `v:1::__pg_sync__::` 仅组合后端使用;旧快照无改动。定级 minor(公共面全为加法,`SessionStore.getStatus?` 可选)。实施顺序:先提交已完成的 `memory-architecture-fixes`,再按 tasks 1→7。
