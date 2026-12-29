/**
 * 持久化存储 —— IndexedDB(降级内存)+ 三层命名空间隔离 + 全局配额/LRU 淘汰
 *
 * 三层 key:`v:1::{dbName}::{agentId}::{sessionId}::{kind}`
 *   kind ∈ SNAPSHOT_KINDS + `__meta__`
 *   注:用户创建的 skill 不在此快照内,由独立 SkillStore(`backends/skillStore.ts`)持久化。
 *
 * 架构(可注入后端,为可测 + 零成本降级):
 *   SessionStore(纯编排:key 编码 / 字节估算 / debounce / 配额 meta / 单会话软上限 / LRU 选择 / 写去重 / 事件)
 *     └ StorageBackend(注入):IdbBackend(浏览器原生)/ WebStorageBackend / MemoryBackend(测试 + 降级共用)
 *     └ createSyncedBackend(组合后端:本地 primary 优先 + 远端 mirror 后台镜像/按会话补缺)
 *
 * 并发安全:同一会话的 meta 读-改-写经 per-session 串行队列(runSerial),避免 lost-update;
 *   不同会话并行。逻辑操作(commit/load/createSession/updateTitle/deleteSession/scan)共享截止时间与 AbortSignal。
 */
import type { AgentMessage, TokenUsage } from '../types'
import type { VfsFile, Todo, Mission, WorkingMemory, Focus } from '../harness/state'
import type { PlanConfirmationRecord } from '../harness/humanConfirm'
import { makeId } from '../utils/id'
import type { StorageEnvelope, VersionedResult } from './syncEnvelope'
export type { StorageEnvelope, VersionedResult } from './syncEnvelope'

// ===== 默认值 =====
const DEFAULT_DB_NAME = 'chat-sdk'
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024 // indexed/memory 默认全局总配额 50MB
const DEFAULT_WEB_STORAGE_MAX_BYTES = 4 * 1024 * 1024 // local/session 默认配额 4MB(浏览器 WebStorage ~5MB,留余量给宿主页)
const DEFAULT_MAX_BYTES_PER_SESSION = 10 * 1024 * 1024 // 单会话软上限 10MB
const DEFAULT_WATERMARK = 0.9 // 淘汰到 0.9*maxBytes 留余量
const DEFAULT_DEBOUNCE_MS = 500
/** flush 调用方等待上界默认值(非取消):超时先放行调用方,操作继续在途至 opTimeout 收口 */
const DEFAULT_FLUSH_TIMEOUT_MS = 5000
/** 每逻辑操作超时默认值(10s):commit/load/createSession/updateTitle/deleteSession/scan 共享 */
const DEFAULT_OP_TIMEOUT_MS = 10000
/** 组合后端远端补缺总预算默认值 */
const DEFAULT_FALLBACK_TIMEOUT_MS = 3000
const MAX_TIMEOUT_MS = 2_147_483_647
const EVICT_DELAY_MS = 300
export const META_KIND = '__meta__'
export const KEY_PREFIX = 'v:1'
/** 组合后端队列/墓碑保留前缀(不落在任何 dbName 会话前缀下,不被 list/evict scan 扫到) */
const SYNC_PREFIX = 'v:1::__pg_sync__'

export type SnapshotKind = 'messages' | 'vfs' | 'todos' | 'memory' | 'checkpoints' | 'usage' | 'mission' | 'workingMemory' | 'focus' | 'planConfirmation'
export const SNAPSHOT_KINDS: SnapshotKind[] = ['messages', 'vfs', 'todos', 'memory', 'checkpoints', 'usage', 'mission', 'workingMemory', 'focus', 'planConfirmation']
/** StorageKind:快照 kind + 会话级 meta/删除操作(写入失败事件与队列元数据的类型字段) */
export type StorageKind = SnapshotKind | '__meta__' | '__session__'

// ===== 数据结构 =====
export interface SessionMeta {
  agentId: string
  sessionId: string
  createdAt: number
  /** LRU 依据:每次 load/save 刷新 */
  lastAccessed: number
  /** 本会话各 kind 字节和 */
  bytes: number
  title?: string
}

export interface SessionSnapshot {
  messages: AgentMessage[]
  vfs: Record<string, VfsFile>
  todos: Todo[]
  memory: string
  /** automation 断点续跑:checkpoint 栈快照(刷新/崩溃后恢复 restoreLastCheckpoint 能力);仅 capabilities.automation 开启时写入 */
  checkpoints?: unknown[]
  /** automation 断点续跑:累计 token usage(刷新后续跑,预算统计连续) */
  usage?: TokenUsage
  /** 会话任务目标(context-persist-resilience:刷新后长任务目标不丢;capabilities.missionAnchor 开启时写入) */
  mission?: Mission
  /** 跨压缩工作记忆 path/hash 备忘(context-persist-resilience:刷新后少重复 read;capabilities.workingMemory 开启时写入) */
  workingMemory?: WorkingMemory
  /** 上下文聚焦焦点(multi-focus:Focus[] 数组;null=清除标记;旧版本存单个 Focus 对象,applySnapshot 读时归一化 [focus]) */
  focus?: Focus[] | null
  /** 方案确认留痕(save-and-plan-gates 3c:RHC 带 options 的方案被点选;ApprovalBar 上下文提示 + bulk-change-guard 豁免;切/重置会话清除) */
  planConfirmation?: PlanConfirmationRecord
}

/** 持久化的用户创建 skill(getContent 函数不可序列化,故 content 直接存字符串)
 *
 * @deprecated 已迁移至独立 SkillStore(`backends/skillStore.ts`),与聊天历史分离;
 *   此处保留仅为类型兼容,不再写入 SessionSnapshot。 */
export interface PersistedSkill {
  name: string
  description: string
  content: string
}

/** 后端类型:indexed(默认,大容量)/ session(sessionStorage,刷新保留关页清)/ local(localStorage,跨页持久)/ memory(纯内存,降级用) */
export type StorageBackendType = 'indexed' | 'session' | 'local' | 'memory'

export interface StorageConfig {
  /** 后端类型,默认 'indexed';也可传自定义 StorageBackend 实例(服务端持久化注入点:实现 get/set/del/scan/clearPrefix 指向 REST API 即可) */
  backend?: StorageBackendType | StorageBackend
  /** 是否启用(默认 true;false 等同 storage:false 关闭) */
  enabled?: boolean
  /** DB 命名空间,默认 'chat-sdk'(作为 key 前缀段) */
  dbName?: string
  /** 全局总配额(字节),默认 50MB */
  maxBytes?: number
  /** 单会话软上限(字节),默认 10MB;超限拒写该 kind 并回调 */
  maxBytesPerSession?: number
  /** 淘汰水位(0-1),默认 0.9 */
  evictionWatermark?: number
  /** 落盘 debounce(ms),默认 500 */
  debounceMs?: number
  /** flush 调用方等待上界(ms),默认 5000 —— 超时放行调用方、in-flight 操作继续至 opTimeout */
  flushTimeoutMs?: number
  /** 每逻辑操作超时(ms),默认 10000;仅有限正数生效(0/负数/NaN/Infinity = 关闭;上界 2^31-1) */
  opTimeoutMs?: number
}

export type StorageEvent =
  | { type: 'degraded'; reason: string }
  | { type: 'quota'; sessionBytes: number; limit: number }
  | { type: 'evicted'; agentId: string; sessionId: string; bytes: number }
  | { type: 'flush' }
  | { type: 'write_failed'; target: 'primary' | 'sync'; agentId: string; sessionId: string; kind: StorageKind; error: string; timeout?: boolean }

export interface StorageStatus {
  /** 主后端类型(meta.type ?? 配置字符串 ?? 'custom';非恒 'indexed') */
  backend: StorageBackendType | 'custom'
  /** 是否组合后端(含远端镜像) */
  sync: boolean
  /** 是否实际降级到非持久内存(初始化失败/配额降级/primary 降级) */
  degraded: boolean
  /** 队列 + 在飞 mirror 条目数(无 mirror 恒 0) */
  pendingSync: number
  /** 最近一次 primary/sync 错误(截断 200 字) */
  lastError?: string
  lastErrorAt?: number
  /** 最近一次 mirror 同步成功时间 */
  lastSyncAt?: number
  /** 仅 server-sync:服务端备份当前是否可达(启动探测后布尔) */
  remoteAvailable?: boolean
  /** 仅 server-sync:最近一次拉取采纳了远端更新(>0 条)的时间;宿主据此决定 reload */
  lastPullAt?: number
  /** 仅 server-sync:本地待推送被远端较新版本取代的累计次数 */
  syncConflicts?: number
  /** 仅 server-sync:本地缓存已用字节 */
  cacheBytes?: number
  /** 仅 server-sync:本地缓存容量上限(默认 indexed 50MB / local 4MB / memory 不限额) */
  cacheLimit?: number
}

export interface SessionStore {
  /** resolve=false 表示已降级到内存(非持久) */
  ready: Promise<boolean>
  listSessions(agentId: string): Promise<SessionMeta[]>
  load(agentId: string, sessionId: string): Promise<SessionSnapshot | undefined>
  save(agentId: string, sessionId: string, snap: Partial<SessionSnapshot>): Promise<void>
  /** 更新会话标题(自动从首条 user 消息生成,供历史列表显示;替代「会话 xxxxxx」) */
  updateTitle(agentId: string, sessionId: string, title: string): Promise<void>
  flush(timeoutMs?: number): Promise<void>
  deleteSession(agentId: string, sessionId: string): Promise<void>
  createSession(agentId: string, title?: string, sessionId?: string): Promise<string>
  onEvent(cb: (e: StorageEvent) => void): void
  /** 宿主状态反射(O(1) 读缓存;可选方法避免源级破坏自定义替身) */
  getStatus?(): StorageStatus
  /** 释放:清所有 timer + resolve pending + 清监听器 + 关连接 */
  dispose(): void
}

export interface StorageBackendMeta {
  type?: StorageBackendType | 'custom'
  sync?: boolean
  dbName?: string
}

// ===== 后端接口(注入点)=====
export interface StorageBackend {
  get(key: string, signal?: AbortSignal): Promise<unknown | undefined>
  set(key: string, value: unknown, signal?: AbortSignal): Promise<void>
  del(key: string, signal?: AbortSignal): Promise<void>
  /** 范围扫描(粗筛 + JS 层 startsWith 精确);cb 返回 false 停止 */
  scan(prefix: string, cb: (key: string, value: unknown) => boolean | void, signal?: AbortSignal): Promise<void>
  /** 范围删除(游标逐条 startsWith 精确删) */
  clearPrefix(prefix: string, signal?: AbortSignal): Promise<void>
  /** 可选:异步后端就绪(如内部打开 IDB);缺省视为立即就绪 */
  ready?: Promise<boolean>
  /** 可选:元数据(组合后端/自定义后端声明主类型与 dbName,供配额默认值与状态反射) */
  meta?: StorageBackendMeta
  /** 可选版本条件写(wire v1):仅当 candidate 比当前条目新时原子写入;不实现时引擎回退 get→compare→set */
  putIfNewer?(key: string, candidate: StorageEnvelope, signal?: AbortSignal): Promise<VersionedResult>
}

/** 后端类型 → 默认全局配额(WebStorage 贴合浏览器 ~5MB 上限并留余量,避免运行时频繁 QuotaExceeded) */
export function defaultMaxBytesFor(backendType: StorageBackendType | 'custom'): number {
  return backendType === 'local' || backendType === 'session' ? DEFAULT_WEB_STORAGE_MAX_BYTES : DEFAULT_MAX_BYTES
}

/** 判断是否存储配额超限错误(QuotaExceededError / NS_ERROR_DOM_QUOTA_REACHED / legacy code) */
export function isQuotaError(err: unknown): boolean {
  if (err == null || typeof err !== 'object') return false
  const e = err as { name?: string; code?: number }
  if (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true
  return e.code === 22 || e.code === 1014 // DOMException.QUOTA_ERR(legacy)
}

// ===== 纯函数:key 编码 / 字节估算 / LRU 选择(可单测)=====
export function encodeKey(dbName: string, agentId: string, sessionId: string, kind: string): string {
  return [KEY_PREFIX, dbName, agentId, sessionId, kind].join('::')
}
export function sessionPrefix(dbName: string, agentId: string, sessionId: string): string {
  return [KEY_PREFIX, dbName, agentId, sessionId].join('::') + '::'
}
export function agentPrefix(dbName: string, agentId: string): string {
  return [KEY_PREFIX, dbName, agentId].join('::') + '::'
}
export function globalPrefix(dbName: string): string {
  return [KEY_PREFIX, dbName].join('::') + '::'
}
function syncStateKey(dbName: string): string {
  return `${SYNC_PREFIX}::${dbName}::state`
}

let _encoder: TextEncoder | null = null
function encoder(): TextEncoder {
  if (!_encoder) _encoder = new TextEncoder()
  return _encoder
}
function utf8Bytes(s: string): number {
  return encoder().encode(s).length
}
/** JSON 序列化后的 UTF-8 字节长度(与 MemoryBackend 一致,跨后端可比) */
export function estimateBytes(value: unknown): number {
  try {
    const s = JSON.stringify(value)
    return s === undefined ? 0 : utf8Bytes(s)
  } catch {
    return 0
  }
}

function hashString(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
  return h.toString(36)
}
/** 一次序列化得到签名(长度+hash)与字节数;不长期保留序列化串 */
function serializeMeta(value: unknown): { sig: string; bytes: number } {
  try {
    const s = JSON.stringify(value)
    const json = s === undefined ? 'null' : s
    return { sig: `${json.length}:${hashString(json)}`, bytes: utf8Bytes(json) }
  } catch {
    return { sig: 'unserializable', bytes: 0 }
  }
}

/** 选择需淘汰的会话(按 lastAccessed 升序 = 最旧优先),使总量降到 ≤ maxBytes*watermark */
export function selectForEviction(metas: SessionMeta[], maxBytes: number, watermark: number): SessionMeta[] {
  let total = metas.reduce((s, m) => s + m.bytes, 0)
  if (total <= maxBytes) return []
  const target = maxBytes * watermark
  const sorted = [...metas].sort((a, b) => a.lastAccessed - b.lastAccessed)
  const victims: SessionMeta[] = []
  for (const m of sorted) {
    if (total <= target) break
    victims.push(m)
    total -= m.bytes
  }
  return victims
}

// ===== 超时与取消(逻辑操作级,单 timer + finally clearTimeout)=====
class StorageTimeoutError extends Error {
  readonly code = 'STORAGE_TIMEOUT'
  constructor(readonly timeoutMs: number, readonly op: string) {
    super(`存储操作超时(${op},${timeoutMs}ms)`)
    this.name = 'StorageTimeoutError'
  }
}
class StorageCancelledError extends Error {
  readonly code = 'STORAGE_CANCELLED'
  constructor(readonly op: string) {
    super(`存储操作已取消(${op})`)
    this.name = 'StorageCancelledError'
  }
}
function isStorageTimeout(err: unknown): boolean {
  return err instanceof StorageTimeoutError || (err != null && typeof err === 'object' && (err as { code?: unknown }).code === 'STORAGE_TIMEOUT')
}
function isStorageCancelled(err: unknown): boolean {
  return err instanceof StorageCancelledError || (err != null && typeof err === 'object' && (err as { code?: unknown }).code === 'STORAGE_CANCELLED')
}
function errorMessage(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 200)
}

/** 归一 opTimeoutMs:undefined → 默认 10000;仅有限正数生效(0/负/NaN/Infinity = 关闭 = 0),上界 2^31-1 */
function normalizeOpTimeout(v: number | undefined): number {
  if (v === undefined) return DEFAULT_OP_TIMEOUT_MS
  return Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), MAX_TIMEOUT_MS) : 0
}
/** 归一独立超时(如 fallbackTimeoutMs/mirrorTimeoutMs):undefined → 默认;仅有限正数生效否则关闭 0 */
function normalizeOptionalTimeout(v: number | undefined, dflt: number): number {
  if (v === undefined) return dflt
  return Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), MAX_TIMEOUT_MS) : 0
}

/**
 * 一次逻辑操作的共享截止时间:单 AbortController + 单 timer;所有子调用经 call() 共用。
 * 超时 abort 并让在途/后续 call 统一 reject StorageTimeoutError;底层迟到 Promise 拒绝被吞。
 */
export class OpDeadline {
  readonly signal: AbortSignal | undefined
  private readonly ctrl: AbortController | undefined
  private readonly timer: ReturnType<typeof setTimeout> | undefined
  private readonly waiters = new Set<(err: StorageTimeoutError) => void>()
  private timeoutError: StorageTimeoutError | null = null
  private cancelledError: StorageCancelledError | null = null
  private disposed = false

  constructor(private readonly ms: number, private readonly op: string) {
    if (ms > 0) {
      this.ctrl = new AbortController()
      this.signal = this.ctrl.signal
      this.timer = setTimeout(() => this.fireTimeout(), ms)
    }
  }

  private fireTimeout(): void {
    if (this.disposed || this.timeoutError || this.cancelledError) return
    this.timeoutError = new StorageTimeoutError(this.ms, this.op)
    this.abortInternal(this.timeoutError)
    this.rejectWaiters(this.timeoutError)
  }

  /** deleteSession 取消在途操作(不产生 write_failed) */
  cancel(): void {
    if (this.disposed || this.timeoutError || this.cancelledError) return
    this.cancelledError = new StorageCancelledError(this.op)
    this.abortInternal(this.cancelledError)
    this.rejectWaiters(this.cancelledError)
  }

  private abortInternal(err: Error): void {
    try { this.ctrl?.abort(err) } catch { /* ignore */ }
  }

  private rejectWaiters(err: StorageTimeoutError | StorageCancelledError): void {
    for (const w of Array.from(this.waiters)) {
      try { w(err as StorageTimeoutError) } catch { /* ignore */ }
    }
    this.waiters.clear()
  }

  get timedOut(): boolean { return !!this.timeoutError }
  get cancelled(): boolean { return !!this.cancelledError }
  get failed(): boolean { return !!(this.timeoutError || this.cancelledError) }

  call<T>(fn: (signal?: AbortSignal) => Promise<T>): Promise<T> {
    if (this.timeoutError) return Promise.reject(this.timeoutError)
    if (this.cancelledError) return Promise.reject(this.cancelledError)
    if (this.disposed) return Promise.reject(new StorageCancelledError(this.op))
    if (this.ms <= 0) {
      try { return Promise.resolve(fn(undefined)) } catch (e) { return Promise.reject(e) }
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const waiter = (err: StorageTimeoutError) => {
        if (settled) return
        settled = true
        reject(err)
      }
      this.waiters.add(waiter)
      let p: Promise<T>
      try {
        p = Promise.resolve(fn(this.signal))
      } catch (e) {
        this.waiters.delete(waiter)
        reject(e)
        return
      }
      p.then(
        (v) => {
          if (settled) return
          settled = true
          this.waiters.delete(waiter)
          resolve(v)
        },
        (e) => {
          if (settled) return
          settled = true
          this.waiters.delete(waiter)
          reject(e)
        },
      )
    })
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.waiters.clear()
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/** 等待 promise 落定但有界;返回是否已完成 */
async function waitBounded(promise: Promise<unknown>, ms: number): Promise<boolean> {
  if (ms <= 0) {
    await Promise.resolve(promise).then(() => undefined, () => undefined)
    return true
  }
  let done = false
  await Promise.race([
    Promise.resolve(promise).then(() => { done = true }, () => { done = true }),
    sleep(ms).then(() => undefined),
  ])
  return done
}

/** 校验 StorageBackend 形状(缺方法抛 TypeError,不静默回退内置) */
export function assertStorageBackend(backend: unknown, label = 'StorageBackend'): asserts backend is StorageBackend {
  const methods = ['get', 'set', 'del', 'scan', 'clearPrefix'] as const
  const missing = backend && typeof backend === 'object'
    ? methods.filter((m) => typeof (backend as Record<string, unknown>)[m] !== 'function')
    : [...methods]
  if (!backend || typeof backend !== 'object' || missing.length) {
    throw new TypeError(`非法 ${label}:缺少方法 ${missing.join('/')}${backend && typeof backend === 'object' ? '' : '(非对象)'}`)
  }
}

// ===== MemoryBackend(测试 + 降级共用)=====
export function createMemoryBackend(): StorageBackend {
  const map = new Map<string, unknown>()
  return {
    async get(key) {
      return map.has(key) ? map.get(key) : undefined
    },
    async set(key, value) {
      map.set(key, value)
    },
    async del(key) {
      map.delete(key)
    },
    async scan(prefix, cb) {
      for (const k of Array.from(map.keys()).sort()) {
        if (k.startsWith(prefix)) {
          if (cb(k, map.get(k)) === false) return
        }
      }
    },
    async clearPrefix(prefix) {
      for (const k of Array.from(map.keys())) {
        if (k.startsWith(prefix)) map.delete(k)
      }
    },
  }
}

// ===== IdbBackend(浏览器原生 IndexedDB)=====
/** #28:IDB 事务/请求错误 normalize —— DOM 事务错误可能为 null,统一回退明确 Error,保证 isQuotaError 分支可达 */
export function normalizeIdbError(err: unknown, fallback = 'IndexedDB 事务失败(无错误对象)'): Error {
  if (err instanceof Error) return err
  if (err && typeof err === 'object') {
    const e = err as { name?: unknown; message?: unknown; code?: unknown }
    const out = new Error(typeof e.message === 'string' && e.message ? e.message : fallback)
    if (typeof e.name === 'string') out.name = e.name
    if (typeof e.code === 'number') (out as Error & { code?: number }).code = e.code
    return out
  }
  return new Error(fallback)
}

export function createIdbBackend(dbName: string): Promise<StorageBackend> {
  return new Promise<StorageBackend>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB 不可用'))
      return
    }
    const req = indexedDB.open(dbName, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv') // out-of-line keys
    }
    req.onblocked = () => reject(new Error('indexedDB 升级被阻塞,请关闭其他标签页后重试'))
    req.onsuccess = () => {
      const db = req.result
      // 未来版本升级时,旧连接收到 versionchange → 主动 close(避免进入 invalid 态后写盘静默失败)
      db.onversionchange = () => {
        db.close()
      }
      const backend: StorageBackend = {
        get(key) {
          return new Promise((res, rej) => {
            const r = db.transaction('kv', 'readonly').objectStore('kv').get(key)
            r.onsuccess = () => res(r.result)
            r.onerror = () => rej(normalizeIdbError(r.error, 'IndexedDB 读取失败(无错误对象)'))
          })
        },
        set(key, value) {
          return new Promise((res, rej) => {
            const tx = db.transaction('kv', 'readwrite')
            tx.objectStore('kv').put(value, key)
            tx.oncomplete = () => res()
            tx.onerror = () => rej(normalizeIdbError(tx.error))
            tx.onabort = () => rej(normalizeIdbError(tx.error, 'IndexedDB 事务中止(无错误对象)'))
          })
        },
        del(key) {
          return new Promise((res, rej) => {
            const tx = db.transaction('kv', 'readwrite')
            tx.objectStore('kv').delete(key)
            tx.oncomplete = () => res()
            tx.onerror = () => rej(normalizeIdbError(tx.error))
            tx.onabort = () => rej(normalizeIdbError(tx.error, 'IndexedDB 事务中止(无错误对象)'))
          })
        },
        scan(prefix, cb) {
          return new Promise((res, rej) => {
            let stopped = false
            const tx = db.transaction('kv', 'readonly')
            const range = IDBKeyRange.bound(prefix, prefix + '￿')
            const cur = tx.objectStore('kv').openCursor(range)
            cur.onsuccess = () => {
              const c = cur.result
              if (!c || stopped) return
              const key = c.key as string
              // range 仅粗筛,JS 层 startsWith 精确过滤(防前缀碰撞,如 sess1 vs sess1a)
              if (key.startsWith(prefix)) {
                if (cb(key, c.value) === false) {
                  stopped = true
                  return
                }
              }
              c.continue()
            }
            cur.onerror = () => rej(normalizeIdbError(cur.error, 'IndexedDB 游标失败(无错误对象)'))
            tx.oncomplete = () => res()
            tx.onerror = () => rej(normalizeIdbError(tx.error))
            tx.onabort = () => rej(normalizeIdbError(tx.error, 'IndexedDB 事务中止(无错误对象)'))
          })
        },
        clearPrefix(prefix) {
          return new Promise((res, rej) => {
            const tx = db.transaction('kv', 'readwrite')
            const range = IDBKeyRange.bound(prefix, prefix + '￿')
            const cur = tx.objectStore('kv').openCursor(range)
            cur.onsuccess = () => {
              const c = cur.result
              if (!c) return
              if ((c.key as string).startsWith(prefix)) c.delete()
              c.continue()
            }
            cur.onerror = () => rej(normalizeIdbError(cur.error, 'IndexedDB 游标失败(无错误对象)'))
            tx.oncomplete = () => res()
            tx.onerror = () => rej(normalizeIdbError(tx.error))
            tx.onabort = () => rej(normalizeIdbError(tx.error, 'IndexedDB 事务中止(无错误对象)'))
          })
        },
      }
      resolve(backend)
    }
    req.onerror = () => reject(normalizeIdbError(req.error, 'indexedDB 打开失败(无错误对象)'))
  })
}

/** WebStorage 后端(localStorage/sessionStorage 适配 StorageBackend 接口;同步 API 包 Promise) */
/** 存储记录存在但无法解析 —— 与「不存在」是两回事:读到它的调用方不能据此认定没有已存内容 */
export class CorruptRecordError extends Error {
  constructor(key: string) {
    super(`存储记录损坏,无法解析:${key}`)
    this.name = 'CorruptRecordError'
  }
}
/** 严格读(模块内部通道,不在 StorageBackend 接口上):记录存在但无法解析时抛 CorruptRecordError。load 用它区分
 *  「损坏」与「不存在」(fix-silent-data-loss-followups D6);`get` 本身维持 P1-12 口径(损坏 → undefined,写路径照常自愈) */
export const STRICT_GET = Symbol('pageAgentStrictGet')

export function createWebStorageBackend(storage: Storage): StorageBackend {
  const backend: StorageBackend = {
    async get(key) {
      const v = storage.getItem(key)
      if (v == null) return undefined
      // 修复(P1-12):损坏记录 JSON.parse 抛穿 → load/listSessions 永久失败。降级 undefined,守「storage 永不冒泡」
      try { return JSON.parse(v) } catch { return undefined }
    },
    async set(key, value) {
      storage.setItem(key, JSON.stringify(value))
    },
    async del(key) {
      storage.removeItem(key)
    },
    async scan(prefix, cb) {
      const keys: string[] = []
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i)
        if (k && k.startsWith(prefix)) keys.push(k)
      }
      keys.sort()
      for (const k of keys) {
        const raw = storage.getItem(k)
        if (raw == null) continue
        // 修复(P1-12):损坏记录 JSON.parse 抛穿 → 跳过该条,守「storage 永不冒泡」
        let parsed: unknown
        try { parsed = JSON.parse(raw) } catch { continue }
        if (cb(k, parsed) === false) return
      }
    },
    async clearPrefix(prefix) {
      const keys: string[] = []
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i)
        if (k && k.startsWith(prefix)) keys.push(k)
      }
      for (const k of keys) storage.removeItem(k)
    },
  }
  return Object.assign(backend, {
    [STRICT_GET]: async (key: string): Promise<unknown> => {
      const v = storage.getItem(key)
      if (v == null) return undefined
      try { return JSON.parse(v) } catch { throw new CorruptRecordError(key) }
    },
  })
}

/** 共享内置后端工厂(createSessionStoreImpl / createSyncedBackend / SkillStore 复用启动分支) */
export async function createBuiltinBackend(type: StorageBackendType, dbName: string): Promise<StorageBackend> {
  if (type === 'indexed') {
    if (typeof indexedDB === 'undefined') throw new Error('indexedDB 不可用')
    return createIdbBackend(dbName)
  }
  if (type === 'session') {
    if (typeof sessionStorage === 'undefined') throw new Error('sessionStorage 不可用')
    return createWebStorageBackend(sessionStorage)
  }
  if (type === 'local') {
    if (typeof localStorage === 'undefined') throw new Error('localStorage 不可用')
    return createWebStorageBackend(localStorage)
  }
  return createMemoryBackend()
}

/** per-key 串行队列:同一 metaKey 的 read-modify-write 不并发(防 lost-update) */
export function runSerial<T>(chains: Map<string, Promise<unknown>>, key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  chains.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

// ===== 组合后端(本地优先 + 远端镜像)=====
export interface CreateSyncedBackendOptions {
  /** 本地主后端:内置类型(经 dbName 创建)或 StorageBackend 实例 */
  primary: StorageBackendType | StorageBackend
  /** 远端镜像后端(同一 StorageBackend 接口) */
  mirror: StorageBackend
  /** 库名(默认 'chat-sdk');须与 StorageConfig.dbName 一致(不一致 createSessionStore 抛错) */
  dbName?: string
  /** 仅影响显式 load 的本地缺失恢复,默认 true */
  fallbackRead?: boolean
  /** 远端补缺总预算(ms),默认 3000;仅有限正数生效,0 关闭 */
  fallbackTimeoutMs?: number
  /** mirror 单操作超时(ms),默认 10000;仅有限正数生效,0 关闭 */
  mirrorTimeoutMs?: number
  /** 独立使用工厂时的事件回调(SessionStore 另经 internal control 订阅,可并存) */
  onEvent?: (e: StorageEvent) => void
}

interface SyncOp {
  op: 'set' | 'del' | 'clearPrefix'
  key?: string
  prefix?: string
  agentId: string
  sessionId: string
  kind: StorageKind
  seq: number
}

interface ParsedSessionKey {
  agentId: string
  sessionId: string
  kind: string
}

export function parseSessionKey(key: string): ParsedSessionKey | null {
  const parts = key.split('::')
  if (parts.length < 5 || parts[0] !== KEY_PREFIX) return null
  return { agentId: parts[2], sessionId: parts[3], kind: parts[4] }
}
export function parseSessionPrefix(prefix: string): { agentId: string; sessionId: string } | null {
  const trimmed = prefix.endsWith('::') ? prefix.slice(0, -2) : prefix
  const parts = trimmed.split('::')
  if (parts.length < 4 || parts[0] !== KEY_PREFIX) return null
  return { agentId: parts[2], sessionId: parts[3] }
}
function sessionMapKey(agentId: string, sessionId: string): string {
  return `${agentId}\u0000${sessionId}`
}
function isSnapshotKind(kind: string): kind is SnapshotKind {
  return (SNAPSHOT_KINDS as string[]).includes(kind)
}
function toStorageKind(kind: string): StorageKind {
  if (isSnapshotKind(kind)) return kind
  if (kind === META_KIND) return '__meta__'
  return '__meta__'
}

export interface SyncedControl {
  loadFallback(agentId: string, sessionId: string, signal?: AbortSignal): Promise<{ snapshot: SessionSnapshot; meta: SessionMeta } | undefined>
  setPrimaryOnly(key: string, value: unknown, signal?: AbortSignal): Promise<void>
  clearPrefixPrimaryOnly(prefix: string, signal?: AbortSignal): Promise<void>
  degradePrimary(): void
  drainSync(budgetMs: number): Promise<void>
  syncStatus(): {
    pendingSync: number
    lastSyncAt?: number
    lastError?: string
    lastErrorAt?: number
    remoteAvailable?: boolean
    lastPullAt?: number
    syncConflicts?: number
    cacheBytes?: number
    cacheLimit?: number
    degraded?: boolean
  }
  subscribe(cb: (e: StorageEvent) => void): () => void
  /** 仅 server-sync:该前缀是否有待推送(淘汰保护);未实现视为 false */
  isPrefixPending?(prefix: string): boolean
  /** 仅 server-sync:本地缓存缺失且被标记为淘汰/超大时在线按需加载;抛错=缓存不可用且服务端不可用 */
  loadMissing?(agentId: string, sessionId: string, budgetMs: number): Promise<{ snapshot: SessionSnapshot; meta: SessionMeta } | undefined>
  /** 仅 server-sync:flush 前取消 push debounce timer */
  cancelDebounce?(): void
  /** 仅 server-sync:缓存写配额由引擎自行处理(不触发 SessionStore 整体降级内存) */
  ownsQuotaHandling?: boolean
  /** 内部 debug 留痕订阅(stage: storage_sync_conflict 等,不新增 StorageEvent 类型) */
  subscribeDebug?(cb: (entry: { stage: string; [k: string]: unknown }) => void): () => void
  /** 生命周期释放(清 timer/abort 在途);未实现为 no-op */
  dispose?(): void
}

const syncedControls = new WeakMap<StorageBackend, SyncedControl>()
/** 供 SessionStore / 测试内部取组合后端控制面(不导出于包入口) */
export function getSyncedControl(backend: StorageBackend | null | undefined): SyncedControl | undefined {
  return backend ? syncedControls.get(backend) : undefined
}
/** 内部:serverSync 引擎注册控制面(不导出于包入口) */
export function registerSyncedControl(backend: StorageBackend, control: SyncedControl): void {
  syncedControls.set(backend, control)
}

export function createSyncedBackend(opts: CreateSyncedBackendOptions): StorageBackend {
  const dbName = opts.dbName ?? DEFAULT_DB_NAME
  const mirror = opts.mirror
  assertStorageBackend(mirror, 'createSyncedBackend mirror')
  if (typeof opts.primary === 'object') assertStorageBackend(opts.primary, 'createSyncedBackend primary')
  const mirrorTimeoutMs = normalizeOptionalTimeout(opts.mirrorTimeoutMs, DEFAULT_OP_TIMEOUT_MS)
  const fallbackTimeoutMs = normalizeOptionalTimeout(opts.fallbackTimeoutMs, DEFAULT_FALLBACK_TIMEOUT_MS)
  const fallbackRead = opts.fallbackRead !== false
  const primaryType: StorageBackendType | 'custom' = typeof opts.primary === 'string'
    ? opts.primary
    : (opts.primary.meta?.type ?? 'custom')

  let primaryResolved: StorageBackend | null = null
  let primaryDegraded = false
  const primaryPromise: Promise<StorageBackend> = typeof opts.primary === 'object'
    ? Promise.resolve(opts.primary).then(async (b) => {
        if (b.ready) {
          const ok = await b.ready
          if (ok === false) throw new Error('primary 后端未就绪')
        }
        if (!primaryDegraded) primaryResolved = b
        return b
      })
    : createBuiltinBackend(opts.primary, dbName).then((b) => {
        if (!primaryDegraded) primaryResolved = b
        return b
      })
  primaryPromise.catch(() => { /* 失败由 ready / getPrimary 兜底处理,避免 unhandled */ })

  function memoryFallback(): StorageBackend {
    return createMemoryBackend()
  }
  async function getPrimary(): Promise<StorageBackend> {
    if (primaryDegraded && !primaryResolved) {
      primaryResolved = memoryFallback()
    }
    if (primaryResolved) return primaryResolved
    try {
      const b = await primaryPromise
      primaryResolved = b
      return b
    } catch {
      if (!primaryResolved) primaryResolved = memoryFallback()
      return primaryResolved
    }
  }

  // ----- sync 状态 -----
  const jobQueue: SyncOp[] = []
  const tombstones = new Map<string, { agentId: string; sessionId: string }>()
  const syncFailed = new Set<string>()
  let seqCounter = 0
  let activeOp: SyncOp | null = null
  let activeMirrorCount = 0
  let drainPromise: Promise<void> | null = null
  let lastSyncAt: number | undefined
  let ctlLastError: string | undefined
  let ctlLastErrorAt: number | undefined
  let restored = false
  let persistChain: Promise<void> = Promise.resolve()
  const listeners = new Set<(e: StorageEvent) => void>()

  function emitEvent(e: StorageEvent): void {
    try { opts.onEvent?.(e) } catch { /* 独立回调异常不影响同步 */ }
    for (const cb of Array.from(listeners)) {
      try { cb(e) } catch { /* ignore */ }
    }
  }
  function recordCtlError(msg: string): void {
    ctlLastError = msg.slice(0, 200)
    ctlLastErrorAt = Date.now()
  }

  function serializableOps(): Array<{ op: 'set' | 'del' | 'clearPrefix'; key?: string; prefix?: string; agentId: string; sessionId: string; kind: StorageKind; seq: number }> {
    const list: SyncOp[] = []
    if (activeOp) list.push(activeOp)
    list.push(...jobQueue)
    return list.map((o) => ({ ...o }))
  }
  function persistState(): void {
    const snapshot = {
      ops: serializableOps(),
      tombstones: Array.from(tombstones.values()).map((t) => ({ ...t })),
    }
    persistChain = persistChain
      .then(async () => {
        const p = await getPrimary()
        await p.set(syncStateKey(dbName), snapshot)
      })
      .catch((err: unknown) => {
        console.warn('[page-agent-sdk][storage] sync 队列持久化失败(已忽略):', errorMessage(err))
      })
  }

  async function restoreStateFrom(primary: StorageBackend): Promise<void> {
    if (restored) return
    restored = true
    try {
      const raw = await primary.get(syncStateKey(dbName)) as { ops?: unknown; tombstones?: unknown } | undefined
      if (!raw || typeof raw !== 'object') return
      const ops = Array.isArray(raw.ops) ? raw.ops : []
      for (const it of ops) {
        if (!it || typeof it !== 'object') continue
        const o = it as Partial<SyncOp>
        if (o.op !== 'set' && o.op !== 'del' && o.op !== 'clearPrefix') continue
        if (typeof o.agentId !== 'string' || typeof o.sessionId !== 'string' || typeof o.seq !== 'number') continue
        const op: SyncOp = {
          op: o.op,
          ...(typeof o.key === 'string' ? { key: o.key } : {}),
          ...(typeof o.prefix === 'string' ? { prefix: o.prefix } : {}),
          agentId: o.agentId,
          sessionId: o.sessionId,
          kind: (typeof o.kind === 'string' ? o.kind : '__meta__') as StorageKind,
          seq: o.seq,
        }
        // 去重(同 key 取最大 seq;set/del 保留最新)
        if ((op.op === 'set' || op.op === 'del') && op.key) {
          const idx = jobQueue.findIndex((q) => (q.op === 'set' || q.op === 'del') && q.key === op.key)
          if (idx >= 0) {
            if (jobQueue[idx].seq >= op.seq) continue
            jobQueue.splice(idx, 1)
          }
        }
        jobQueue.push(op)
        seqCounter = Math.max(seqCounter, op.seq)
      }
      jobQueue.sort((a, b) => a.seq - b.seq)
      const tbs = Array.isArray(raw.tombstones) ? raw.tombstones : []
      for (const t of tbs) {
        if (!t || typeof t !== 'object') continue
        const tt = t as { agentId?: unknown; sessionId?: unknown }
        if (typeof tt.agentId === 'string' && typeof tt.sessionId === 'string') {
          tombstones.set(sessionMapKey(tt.agentId, tt.sessionId), { agentId: tt.agentId, sessionId: tt.sessionId })
        }
      }
    } catch (err) {
      console.warn('[page-agent-sdk][storage] sync 队列恢复失败(已忽略):', errorMessage(err))
    }
  }

  const restorePromise: Promise<void> = primaryPromise
    .then((b) => restoreStateFrom(b))
    .catch(() => { /* primary 打开失败:照常落定,getPrimary 回退内存 */ })
  const stateReady: Promise<void> = restorePromise
  const ready: Promise<boolean> = primaryPromise
    .then(async () => {
      await restorePromise
      return true
    })
    .catch(() => false)

  function isOpSuperseded(op: SyncOp): boolean {
    for (const q of jobQueue) {
      if (q.seq <= op.seq) continue
      if (q.op === 'clearPrefix' && q.prefix) {
        if (op.key && op.key.startsWith(q.prefix)) return true
        if (op.op === 'clearPrefix' && op.prefix && q.prefix === op.prefix) return true
      }
      if (op.key && (q.op === 'set' || q.op === 'del') && q.key === op.key) return true
    }
    return false
  }

  function syncFailureKey(op: SyncOp): string {
    return `${sessionMapKey(op.agentId, op.sessionId)}|${op.kind}`
  }
  function emitSyncFailure(op: SyncOp, err: unknown, timeout: boolean): void {
    const msg = errorMessage(err)
    recordCtlError(msg)
    const fkey = syncFailureKey(op)
    if (syncFailed.has(fkey)) return
    syncFailed.add(fkey)
    emitEvent({
      type: 'write_failed',
      target: 'sync',
      agentId: op.agentId,
      sessionId: op.sessionId,
      kind: op.kind,
      error: msg,
      ...(timeout ? { timeout: true } : {}),
    })
  }
  function resetSyncFailure(op: SyncOp): void {
    syncFailed.delete(syncFailureKey(op))
  }

  function removeQueuedOpsFor(key: string, prefix?: string): void {
    for (let i = jobQueue.length - 1; i >= 0; i--) {
      const q = jobQueue[i]
      if (q === activeOp) continue
      if (key && (q.op === 'set' || q.op === 'del') && q.key === key) jobQueue.splice(i, 1)
      else if (prefix && q.op === 'clearPrefix' && q.prefix === prefix) {
        // 同会话旧 clearPrefix 可被新的取代(仅移除旧的;保留墓碑)
        jobQueue.splice(i, 1)
      }
    }
  }

  function nextSeq(): number {
    seqCounter += 1
    return seqCounter
  }

  function enqueueWriteOp(op: 'set' | 'del', key: string): void {
    void stateReady.then(() => {
      const parsed = parseSessionKey(key)
      const agentId = parsed?.agentId ?? ''
      const sessionId = parsed?.sessionId ?? ''
      const kind: StorageKind = parsed ? toStorageKind(parsed.kind) : '__meta__'
      // 同 key 未开始的旧 set/del 合并为最新一次
      removeQueuedOpsFor(key)
      const seq = nextSeq()
      jobQueue.push({ op, key, agentId, sessionId, kind, seq })
      persistState()
      scheduleDrain()
    })
  }

  function enqueueClearPrefixOp(prefix: string): void {
    void stateReady.then(() => {
      const parsedPrefix = parseSessionPrefix(prefix)
      const agentId = parsedPrefix?.agentId ?? ''
      const sessionId = parsedPrefix?.sessionId ?? ''
      if (parsedPrefix) tombstones.set(sessionMapKey(agentId, sessionId), { agentId, sessionId })
      // 清掉该前缀下尚未开始的 set/del(已被删除取代);保留/清掉同会话旧 clearPrefix 以新的取代
      for (let i = jobQueue.length - 1; i >= 0; i--) {
        const q = jobQueue[i]
        if (q === activeOp) continue
        if ((q.op === 'set' || q.op === 'del') && q.key && q.key.startsWith(prefix)) jobQueue.splice(i, 1)
        else if (q.op === 'clearPrefix' && q.prefix === prefix) jobQueue.splice(i, 1)
      }
      const seq = nextSeq()
      jobQueue.push({ op: 'clearPrefix', prefix, agentId, sessionId, kind: '__session__', seq })
      persistState()
      scheduleDrain()
    })
  }

  function scheduleDrain(): void {
    if (drainPromise) return
    const p = startDrain()
    p.catch(() => { /* startDrain 内部已吞;防御 */ })
  }

  function startDrain(): Promise<void> {
    if (drainPromise) return drainPromise
    const run = (async () => {
      await stateReady
      while (true) {
        const op = jobQueue[0]
        if (!op) break
        if (isOpSuperseded(op)) {
          jobQueue.shift()
          persistState()
          continue
        }
        jobQueue.shift()
        activeOp = op
        activeMirrorCount = 1
        let failed = false
        let needPersist = false
        try {
          if (op.op === 'set' && op.key) {
            const p = await getPrimary()
            let value: unknown
            const readDeadline = new OpDeadline(mirrorTimeoutMs, 'mirror-read-primary')
            try {
              value = await readDeadline.call((signal) => p.get(op.key!, signal))
            } finally {
              readDeadline.dispose()
            }
            if (value === undefined) {
              // primary 已无值(删除/淘汰后):跳过镜像写;视为已完成(队列移除)
              needPersist = true
            } else {
              const deadline = new OpDeadline(mirrorTimeoutMs, 'mirror-set')
              try {
                await deadline.call((signal) => mirror.set(op.key!, value, signal))
              } finally {
                deadline.dispose()
              }
              resetSyncFailure(op)
              lastSyncAt = Date.now()
              needPersist = true
            }
          } else if (op.op === 'del' && op.key) {
            const deadline = new OpDeadline(mirrorTimeoutMs, 'mirror-del')
            try {
              await deadline.call((signal) => mirror.del(op.key!, signal))
            } finally {
              deadline.dispose()
            }
            resetSyncFailure(op)
            lastSyncAt = Date.now()
            needPersist = true
          } else if (op.op === 'clearPrefix' && op.prefix) {
            const deadline = new OpDeadline(mirrorTimeoutMs, 'mirror-clearPrefix')
            try {
              await deadline.call((signal) => mirror.clearPrefix(op.prefix!, signal))
            } finally {
              deadline.dispose()
            }
            // 镜像删除成功:清该会话墓碑(若之后又有新 clearPrefix 排队则保留)
            const skey = sessionMapKey(op.agentId, op.sessionId)
            const hasLaterClear = jobQueue.some((q) => q.op === 'clearPrefix' && q.agentId === op.agentId && q.sessionId === op.sessionId)
            if (!hasLaterClear) tombstones.delete(skey)
            resetSyncFailure(op)
            lastSyncAt = Date.now()
            needPersist = true
          } else {
            // 不完整 entry(恢复损坏):丢弃
            needPersist = true
          }
        } catch (err) {
          if (isOpSuperseded(op)) {
            // 被更新写或墓碑取代:丢弃旧失败
            needPersist = true
          } else {
            jobQueue.unshift(op)
            emitSyncFailure(op, err, isStorageTimeout(err))
            failed = true
          }
        } finally {
          activeOp = null
          activeMirrorCount = 0
        }
        if (needPersist) persistState()
        if (failed) break
      }
    })()
    drainPromise = run.then(
      () => { drainPromise = null },
      () => { drainPromise = null },
    )
    return drainPromise
  }

  async function drainSync(budgetMs: number): Promise<void> {
    await stateReady
    const ms = Number.isFinite(budgetMs) && budgetMs > 0 ? Math.min(Math.floor(budgetMs), MAX_TIMEOUT_MS) : 5000
    const deadline = Date.now() + ms
    if (jobQueue.length === 0 && !activeOp) return
    if (!drainPromise) {
      const attempt = startDrain()
      await Promise.race([attempt, sleep(ms)])
      return
    }
    const remaining = Math.max(1, deadline - Date.now())
    await Promise.race([drainPromise, sleep(remaining)])
  }

  const control: SyncedControl = {
    async loadFallback(agentId, sessionId, signal) {
      if (!fallbackRead) return undefined
      if (fallbackTimeoutMs <= 0) return undefined
      if (tombstones.has(sessionMapKey(agentId, sessionId))) return undefined
      if (signal?.aborted) return undefined
      const op = new OpDeadline(fallbackTimeoutMs, 'fallback')
      try {
        const meta = await op.call((s) => mirror.get(encodeKey(dbName, agentId, sessionId, META_KIND), s)) as SessionMeta | undefined
        if (!meta) return undefined
        const snapshot: SessionSnapshot = { messages: [], vfs: {}, todos: [], memory: '' }
        for (const kind of SNAPSHOT_KINDS) {
          const v = await op.call((s) => mirror.get(encodeKey(dbName, agentId, sessionId, kind), s))
          if (v != null) (snapshot as unknown as Record<string, unknown>)[kind] = v
        }
        return { snapshot, meta }
      } catch (err) {
        if (!isStorageCancelled(err)) recordCtlError(`远端回退读失败:${errorMessage(err)}`)
        return undefined
      } finally {
        op.dispose()
      }
    },
    async setPrimaryOnly(key, value, signal) {
      const p = await getPrimary()
      await p.set(key, value, signal)
    },
    async clearPrefixPrimaryOnly(prefix, signal) {
      const p = await getPrimary()
      await p.clearPrefix(prefix, signal)
    },
    degradePrimary() {
      primaryDegraded = true
      primaryResolved = memoryFallback()
    },
    drainSync,
    syncStatus() {
      return {
        pendingSync: jobQueue.length + activeMirrorCount,
        ...(lastSyncAt !== undefined ? { lastSyncAt } : {}),
        ...(ctlLastError !== undefined ? { lastError: ctlLastError } : {}),
        ...(ctlLastErrorAt !== undefined ? { lastErrorAt: ctlLastErrorAt } : {}),
      }
    },
    subscribe(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
  }

  const composite: StorageBackend = {
    async get(key, signal) {
      const p = await getPrimary()
      return p.get(key, signal)
    },
    async set(key, value, signal) {
      const p = await getPrimary()
      await p.set(key, value, signal)
      if (signal?.aborted) return
      enqueueWriteOp('set', key)
    },
    async del(key, signal) {
      const p = await getPrimary()
      await p.del(key, signal)
      if (signal?.aborted) return
      enqueueWriteOp('del', key)
    },
    async scan(prefix, cb, signal) {
      const p = await getPrimary()
      await p.scan(prefix, cb, signal)
    },
    async clearPrefix(prefix, signal) {
      const p = await getPrimary()
      await p.clearPrefix(prefix, signal)
      if (signal?.aborted) return
      enqueueClearPrefixOp(prefix)
    },
    ready,
    meta: { type: primaryType, sync: true, dbName },
  }
  Object.assign(composite, {
    [STRICT_GET]: async (key: string, signal?: AbortSignal): Promise<unknown> => {
      const p = await getPrimary()
      const fn = (p as unknown as Record<symbol, ((k: string, s?: AbortSignal) => Promise<unknown>) | undefined>)[STRICT_GET]
      if (typeof fn === 'function') return fn.call(p, key, signal)
      return p.get(key, signal)
    },
  })
  syncedControls.set(composite, control)
  return composite
}

// ===== SessionStore(编排层)=====
export function createSessionStore(config: StorageConfig = {}): SessionStore {
  // backend 传实例(服务端持久化注入点)→ 直达就绪,不走内置后端启动分支
  const custom = typeof config.backend === 'object' && config.backend ? config.backend : undefined
  return createSessionStoreImpl(config, custom)
}

/** 指定后端实例构造 store(selftest 故障注入/自定义后端直连;createChatSdk 集成走 storage:{backend: 实例} 即可,无需直接调它) */
export function createSessionStoreWithBackend(config: StorageConfig, backendOverride: StorageBackend): SessionStore {
  return createSessionStoreImpl(config, backendOverride)
}

function createSessionStoreImpl(config: StorageConfig = {}, backendOverride?: StorageBackend): SessionStore {
  const suppliedBackend = backendOverride ?? (typeof config.backend === 'object' && config.backend ? config.backend : undefined)
  if (suppliedBackend) assertStorageBackend(suppliedBackend, '非法 StorageBackend')

  const dbName = config.dbName ?? suppliedBackend?.meta?.dbName ?? DEFAULT_DB_NAME
  if (suppliedBackend?.meta?.dbName && dbName !== suppliedBackend.meta.dbName) {
    throw new Error(`StorageConfig.dbName(${config.dbName}) 与组合后端 dbName(${suppliedBackend.meta.dbName}) 不一致`)
  }
  // 主后端类型:custome meta.type ?? 配置字符串 ?? 'custom'(内置默认未传 config.backend 时按 'indexed')
  const backendKind: StorageBackendType | 'custom' = suppliedBackend
    ? (suppliedBackend.meta?.type ?? (typeof config.backend === 'string' ? config.backend : 'custom'))
    : (typeof config.backend === 'string' ? config.backend : 'indexed')
  const maxBytes = config.maxBytes ?? defaultMaxBytesFor(backendKind)
  // team-audit P1#7:maxBytes:Infinity(容量管理交服务端,usage-guide 承诺口径)→ 单会话上限同关;
  // 显式传 maxBytesPerSession 优先不变;非 Infinity 场景 10MB 默认零变化
  const maxBytesPerSession = config.maxBytesPerSession ?? (maxBytes === Infinity ? Infinity : DEFAULT_MAX_BYTES_PER_SESSION)
  const watermark = config.evictionWatermark ?? DEFAULT_WATERMARK
  const debounceMs = config.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const opTimeoutMs = normalizeOpTimeout(config.opTimeoutMs)

  const listeners = new Set<(e: StorageEvent) => void>()
  function emit(e: StorageEvent): void {
    for (const cb of Array.from(listeners)) {
      try {
        cb(e)
      } catch {
        /* 监听器异常不影响存储 */
      }
    }
  }

  // backend 预置内存后端(异步 init 落定前可被安全调用;durablePending 拦截未就绪窗口的 load)
  let backend: StorageBackend = createMemoryBackend()
  let degradedToMemory = false // 运行时撞配额一次降级标志(避免反复重试)
  let degradedFlag = false // 状态 degraded:仅实际落入非持久内存
  let settled = false
  const durablePending = () => !settled && backendKind !== 'memory'
  // 自定义/组合后端带 ready 时:未 settle 前 load 拒绝(避免把「预置内存没有」当作「不存在」)
  let readyResolve!: (v: boolean) => void
  const ready = new Promise<boolean>((r) => {
    readyResolve = r
  })
  const settle = (ok: boolean) => {
    if (settled) return
    settled = true
    readyResolve(ok)
  }

  // 状态字段(O(1) 读)
  let lastError: string | undefined
  let lastErrorAt: number | undefined
  const failureEmitted = new Set<string>()
  function failureKey(target: 'primary' | 'sync', agentId: string, sessionId: string, kind: StorageKind): string {
    return `${target}|${agentId}|${sessionId}|${kind}`
  }
  function recordPrimaryError(msg: string): void {
    lastError = msg.slice(0, 200)
    lastErrorAt = Date.now()
  }
  function emitFailure(target: 'primary', agentId: string, sessionId: string, kind: StorageKind, err: unknown, timeout = false): void {
    const msg = errorMessage(err)
    recordPrimaryError(msg)
    const key = failureKey(target, agentId, sessionId, kind)
    if (failureEmitted.has(key)) return
    failureEmitted.add(key)
    emit({ type: 'write_failed', target, agentId, sessionId, kind, error: msg, ...(timeout ? { timeout: true } : {}) })
  }
  function clearFailure(target: 'primary', agentId: string, sessionId: string, kind: StorageKind): void {
    failureEmitted.delete(failureKey(target, agentId, sessionId, kind))
  }

  let controlUnsub: (() => void) | null = null
  let controlDebugUnsub: (() => void) | null = null
  const debugListeners = new Set<(entry: { stage: string; [k: string]: unknown }) => void>()
  const debugBuffer: Array<{ stage: string; [k: string]: unknown }> = []
  function emitStorageDebug(entry: { stage: string; [k: string]: unknown }): void {
    if (debugListeners.size === 0) {
      if (debugBuffer.length < 50) debugBuffer.push(entry)
      return
    }
    for (const cb of Array.from(debugListeners)) {
      try { cb(entry) } catch { /* ignore */ }
    }
  }
  function attachControl(backendObj: StorageBackend): void {
    const ctl = getSyncedControl(backendObj)
    if (!ctl || controlUnsub) return
    controlUnsub = ctl.subscribe((e) => {
      if (e.type === 'write_failed') recordPrimaryError(e.error)
      emit(e)
    })
    if (ctl.subscribeDebug) {
      controlDebugUnsub = ctl.subscribeDebug((entry) => emitStorageDebug(entry))
    }
  }

  // 启动:按 backend 类型或注入实例选后端;不可用降级 memory(永不冒泡)
  ;(async () => {
    try {
      if (suppliedBackend) {
        // 先接控制面:server-sync 启动期（await ready 前）失败/冲突事件可观察(缓冲于 initLogs)
        attachControl(suppliedBackend)
        if (suppliedBackend.ready) {
          let ok = false
          try { ok = await suppliedBackend.ready } catch { ok = false }
          backend = suppliedBackend
          if (ok === false && backendKind !== 'memory') {
            degradedFlag = true
            const reason = '同步后端 primary 初始化失败,已降级内存'
            recordPrimaryError(reason)
            Promise.resolve().then(() => emit({ type: 'degraded', reason }))
          }
          settle(ok !== false)
        } else {
          backend = suppliedBackend
          settle(true)
        }
        return
      }
      if (backendKind === 'memory') {
        backend = createMemoryBackend()
        settle(false)
        return
      }
      backend = await createBuiltinBackend(backendKind as StorageBackendType, dbName)
      attachControl(backend)
      settle(true)
    } catch (err: unknown) {
      backend = createMemoryBackend()
      degradedFlag = true
      const reason = err instanceof Error ? err.message : String(err)
      recordPrimaryError(reason)
      // 延迟到微任务:确保 createSessionStore 返回、onEvent 注册后再 emit,避免事件丢失;先排微任务再 settle,
      // 保证 await store.ready 的调用方恢复前已收到 degraded 事件
      Promise.resolve().then(() => emit({ type: 'degraded', reason }))
      settle(false)
    }
  })()

  // pending debounce:per kind 保留最新值 + 签名/字节(一次序列化) + resolve 句柄
  interface Pending {
    value: unknown
    sig: string
    bytes: number
    seq: number
    agentId: string
    sessionId: string
    kind: SnapshotKind
    resolve: () => void
  }
  interface InFlight {
    promise: Promise<void>
    sig: string
    resolve: () => void
    abort: () => void
  }
  const pending = new Map<string, Pending>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const inFlight = new Map<string, InFlight>()
  const chains = new Map<string, Promise<unknown>>()
  // 写去重:每 fullKey 上次成功写入签名 + seq(成功才更新;不保留完整 JSON)
  const lastCommitted = new Map<string, { sig: string; seq: number }>()
  let writeSeq = 0
  const nextWriteSeq = (): number => {
    writeSeq += 1
    return writeSeq
  }

  /** 实际写入(单逻辑操作:meta get → old get → 配额检查 → set kind → set meta → 调度淘汰) */
  async function commitOp(fullKey: string, item: Pending, op: OpDeadline): Promise<'ok' | 'quota' | 'failed' | 'cancelled'> {
    const { agentId, sessionId, kind, bytes: newBytes } = item
    const metaKey = encodeKey(dbName, agentId, sessionId, META_KIND)
    // 同一 metaKey 的 read-modify-write 必须串行(与 updateTitle/load 共用 chains;防 meta 增量/标题 lost-update)
    return runSerial(chains, metaKey, async (): Promise<'ok' | 'quota' | 'failed' | 'cancelled'> => {
      const writeOnce = async (): Promise<'ok' | 'quota'> => {
        const meta = (await op.call((s) => backend.get(metaKey, s))) as SessionMeta | undefined
        const old = await op.call((s) => backend.get(fullKey, s))
        const oldBytes = old != null ? estimateBytes(old) : 0
        const sessionTotal = (meta?.bytes ?? 0) + (newBytes - oldBytes)
        if (sessionTotal > maxBytesPerSession) {
          emit({ type: 'quota', sessionBytes: sessionTotal, limit: maxBytesPerSession })
          return 'quota'
        }
        await op.call((s) => backend.set(fullKey, item.value, s))
        const now = Date.now()
        const updated: SessionMeta = meta ?? { agentId, sessionId, createdAt: now, lastAccessed: now, bytes: 0 }
        updated.bytes += newBytes - oldBytes
        updated.lastAccessed = now
        await op.call((s) => backend.set(metaKey, updated, s))
        scheduleEviction()
        return 'ok'
      }
      try {
        const r = await writeOnce()
        return r === 'quota' ? 'quota' : 'ok'
      } catch (err) {
        if (isStorageCancelled(err)) return 'cancelled'
        if (isQuotaError(err) && !degradedToMemory) {
          const quotaCtl = getSyncedControl(backend)
          if (quotaCtl?.ownsQuotaHandling) {
            // server-sync 自行处理缓存配额(淘汰重试后仍失败):不整体降级内存,失败可观察
            emitFailure('primary', agentId, sessionId, kind, err, isStorageTimeout(err) || op.timedOut)
            return 'failed'
          }
          degradedToMemory = true
          degradedFlag = true
          try {
            await maybeEvict()
          } catch { /* 淘汰失败忽略 */ }
          const ctl = getSyncedControl(backend)
          if (ctl) ctl.degradePrimary()
          else backend = createMemoryBackend()
          Promise.resolve().then(() =>
            emit({ type: 'degraded', reason: '存储配额超限(QuotaExceededError),已淘汰最旧会话并降级内存' }),
          )
          try {
            const r2 = await writeOnce() // 降级后重写(写进内存,数据不丢)
            return r2 === 'quota' ? 'quota' : 'ok'
          } catch (err2) {
            if (isStorageCancelled(err2)) return 'cancelled'
            emitFailure('primary', agentId, sessionId, kind, err2, isStorageTimeout(err2) || op.timedOut)
            return 'failed'
          }
        }
        emitFailure('primary', agentId, sessionId, kind, err, isStorageTimeout(err) || op.timedOut)
        return 'failed'
      } finally {
        op.dispose()
      }
    })
  }

  /** 启动一次 commit(跟踪 inFlight;同 key 串行;永不 reject) */
  function startCommit(fullKey: string, item: Pending): Promise<void> {
    const op = new OpDeadline(opTimeoutMs, `commit:${item.kind}`)
    const entry: InFlight = {
      promise: Promise.resolve(),
      sig: item.sig,
      resolve: item.resolve,
      abort: () => op.cancel(),
    }
    const prev = inFlight.get(fullKey)
    const run = async (): Promise<void> => {
      const outcome = await commitOp(fullKey, item, op)
      if (outcome === 'ok') {
        const cur = lastCommitted.get(fullKey)
        if (!cur || item.seq >= cur.seq) lastCommitted.set(fullKey, { sig: item.sig, seq: item.seq })
        clearFailure('primary', item.agentId, item.sessionId, item.kind)
        clearFailure('primary', item.agentId, item.sessionId, '__meta__')
      }
    }
    const chained = (prev ? prev.promise.then(run, run) : run()).catch(() => { /* commitOp 已吞;防御 */ })
    entry.promise = chained
    inFlight.set(fullKey, entry)
    void chained.finally(() => {
      if (inFlight.get(fullKey) === entry) inFlight.delete(fullKey)
      try { item.resolve() } catch { /* ignore */ }
    })
    return chained
  }

  function debouncedSave(agentId: string, sessionId: string, kind: SnapshotKind, value: unknown): Promise<void> {
    const fullKey = encodeKey(dbName, agentId, sessionId, kind)
    const meta = serializeMeta(value)
    const prev = pending.get(fullKey)
    if (prev && prev.sig === meta.sig) {
      // 同值 pending 复用:不重设 timer,本次直接收口
      return Promise.resolve()
    }
    if (!prev) {
      const running = inFlight.get(fullKey)
      if (running && running.sig === meta.sig) return Promise.resolve()
      const committed = lastCommitted.get(fullKey)
      if (committed && committed.sig === meta.sig) return Promise.resolve()
    }
    // 被同 kind 后续 save 取代:立即 resolve 旧 Promise(语义:已并入下次)
    if (prev) prev.resolve()
    const running = inFlight.get(fullKey)
    if (running) running.resolve()
    const prevTimer = timers.get(fullKey)
    if (prevTimer) clearTimeout(prevTimer)
    return new Promise<void>((resolve) => {
      const item: Pending = { value, sig: meta.sig, bytes: meta.bytes, seq: nextWriteSeq(), agentId, sessionId, kind, resolve }
      pending.set(fullKey, item)
      const timer = setTimeout(() => {
        timers.delete(fullKey)
        const w = pending.get(fullKey)
        pending.delete(fullKey)
        if (!w) {
          resolve()
          return
        }
        void startCommit(fullKey, w)
      }, debounceMs)
      timers.set(fullKey, timer)
    })
  }

  let evictTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleEviction(): void {
    if (evictTimer) return
    evictTimer = setTimeout(() => {
      evictTimer = null
      void maybeEvict()
    }, EVICT_DELAY_MS)
  }

  /** 扫全局 meta → 总量超配额 → 按 lastAccessed 升序整会话清主后端到 ≤ watermark。内部吞错留痕。 */
  async function maybeEvict(): Promise<void> {
    if (maxBytes === Infinity) return
    const op = new OpDeadline(opTimeoutMs, 'evict-scan')
    try {
      const metas: SessionMeta[] = []
      await op.call((signal) => backend.scan(globalPrefix(dbName), (key, value) => {
        if (op.timedOut || op.cancelled) return false
        if (key.endsWith('::' + META_KIND)) metas.push(value as SessionMeta)
      }, signal))
      const victims = selectForEviction(metas, maxBytes, watermark)
      for (const m of victims) {
        const prefix = sessionPrefix(dbName, m.agentId, m.sessionId)
        const ctl = getSyncedControl(backend)
        if (ctl?.isPrefixPending?.(prefix)) continue // server-sync:含待推送的会话不被 LRU 淘汰
        if (ctl) await op.call((signal) => ctl.clearPrefixPrimaryOnly(prefix, signal))
        else await op.call((signal) => backend.clearPrefix(prefix, signal))
        clearCommittedPrefix(prefix)
        emit({ type: 'evicted', agentId: m.agentId, sessionId: m.sessionId, bytes: m.bytes })
      }
    } catch (err) {
      emit({ type: 'degraded', reason: `淘汰扫描失败(已跳过,不影响读写):${err instanceof Error ? err.message : String(err)}` })
    } finally {
      op.dispose()
    }
  }

  function clearCommittedPrefix(prefix: string): void {
    for (const k of Array.from(lastCommitted.keys())) if (k.startsWith(prefix)) lastCommitted.delete(k)
  }

  /** 严格读通道(WebStorage/组合转发):不存在 undefined;损坏抛 CorruptRecordError */
  function strictGetter(): (key: string, signal?: AbortSignal) => Promise<unknown> {
    const b = backend as unknown as Record<symbol, ((k: string, s?: AbortSignal) => Promise<unknown>) | undefined>
    const fn = b[STRICT_GET]
    if (typeof fn === 'function') return (key, signal) => fn.call(backend, key, signal)
    return (key, signal) => backend.get(key, signal)
  }

  function seedCommitted(agentId: string, sessionId: string, snapshot: SessionSnapshot): void {
    for (const kind of SNAPSHOT_KINDS) {
      const v = snapshot[kind]
      if (v === undefined) continue
      const fullKey = encodeKey(dbName, agentId, sessionId, kind)
      const { sig } = serializeMeta(v)
      const cur = lastCommitted.get(fullKey)
      if (!cur || cur.seq <= writeSeq) lastCommitted.set(fullKey, { sig, seq: 0 })
    }
  }

  function collectStatus(): StorageStatus {
    const ctl = getSyncedControl(backend)
    const cs = ctl?.syncStatus()
    let err = lastError
    let errAt = lastErrorAt
    if (cs?.lastError !== undefined && cs.lastErrorAt !== undefined && (errAt === undefined || cs.lastErrorAt > errAt)) {
      err = cs.lastError
      errAt = cs.lastErrorAt
    }
    return {
      backend: backendKind,
      sync: !!ctl,
      degraded: degradedFlag || cs?.degraded === true,
      pendingSync: cs?.pendingSync ?? 0,
      ...(err !== undefined ? { lastError: err.slice(0, 200) } : {}),
      ...(errAt !== undefined ? { lastErrorAt: errAt } : {}),
      ...(cs?.lastSyncAt !== undefined ? { lastSyncAt: cs.lastSyncAt } : {}),
      ...(cs?.remoteAvailable !== undefined ? { remoteAvailable: cs.remoteAvailable } : {}),
      ...(cs?.lastPullAt !== undefined ? { lastPullAt: cs.lastPullAt } : {}),
      ...(cs?.syncConflicts !== undefined ? { syncConflicts: cs.syncConflicts } : {}),
      ...(cs?.cacheBytes !== undefined ? { cacheBytes: cs.cacheBytes } : {}),
      ...(cs?.cacheLimit !== undefined ? { cacheLimit: cs.cacheLimit } : {}),
    }
  }

  const storeObj: SessionStore = {
    ready,
    async listSessions(agentId) {
      const op = new OpDeadline(opTimeoutMs, 'listSessions')
      try {
        const metas: SessionMeta[] = []
        await op.call((signal) => backend.scan(agentPrefix(dbName, agentId), (key, value) => {
          if (op.timedOut || op.cancelled) return false
          if (key.endsWith('::' + META_KIND)) metas.push(value as SessionMeta)
        }, signal))
        return metas.sort((a, b) => b.lastAccessed - a.lastAccessed) // 最近在前
      } finally {
        op.dispose()
      }
    },
    async load(agentId, sessionId) {
      // 未就绪窗口:拒绝读,调用方按读失败降级(防把预置内存的「没有」当作不存在覆盖原会话)
      if (durablePending()) throw new Error('存储尚未就绪(初始化超时放行窗口内),无法确认已存内容')
      const metaKey = encodeKey(dbName, agentId, sessionId, META_KIND)
      const ctl = getSyncedControl(backend)
      const op = new OpDeadline(opTimeoutMs, 'load')
      try {
        const read = await op.call(async (signal) => {
          const strict = strictGetter()
          const snap = await runSerial(chains, metaKey, async () => {
            const meta = (await strict(metaKey, signal)) as SessionMeta | undefined
            if (!meta) return undefined
            const s: SessionSnapshot = { messages: [], vfs: {}, todos: [], memory: '' }
            for (const kind of SNAPSHOT_KINDS) {
              const v = await strict(encodeKey(dbName, agentId, sessionId, kind), signal)
              if (v != null) (s as unknown as Record<string, unknown>)[kind] = v
            }
            return s
          })
          return snap
        })
        if (read) {
          // 读取的 kinds 播种签名(切会话/恢复后未变 kind 不重写)
          seedCommitted(agentId, sessionId, read)
          // meta.lastAccessed touch 单独尽力而为(不连坐快照读取;组合后端/普通后端走 primary-only)
          const touchOp = new OpDeadline(opTimeoutMs, 'load-touch')
          try {
            const strict = strictGetter()
            const meta = await strict(metaKey) as SessionMeta | undefined
            if (meta) {
              meta.lastAccessed = Date.now()
              if (ctl) await touchOp.call((signal) => ctl.setPrimaryOnly(metaKey, meta, signal))
              else await touchOp.call((signal) => backend.set(metaKey, meta, signal))
            }
          } catch { /* touch 失败/超时跳过,不影响读取 */ } finally { touchOp.dispose() }
          return read
        }
        // 本地缺失:组合后端按会话回退远端(仅显式 load;listSessions 不触网)
        if (!ctl) return undefined
        if (ctl.loadMissing) {
          const r = await ctl.loadMissing(agentId, sessionId, opTimeoutMs)
          if (!r) return undefined
          seedCommitted(agentId, sessionId, r.snapshot)
          return r.snapshot
        }
        const fb = await ctl.loadFallback(agentId, sessionId)
        if (!fb) return undefined
        // 配额校验:总字节 ≤ maxBytesPerSession 才写回本地(meta.bytes 按实际 kinds 重算)
        const bytesByKind = new Map<string, number>()
        let total = 0
        for (const kind of SNAPSHOT_KINDS) {
          const v = fb.snapshot[kind]
          if (v === undefined) continue
          const b = estimateBytes(v)
          bytesByKind.set(kind, b)
          total += b
        }
        if (total > maxBytesPerSession) {
          recordPrimaryError('回退快照超过单会话上限,已跳过本地写回')
          return fb.snapshot
        }
        const writebackOp = new OpDeadline(opTimeoutMs, 'fallback-writeback')
        try {
          const now = Date.now()
          for (const kind of SNAPSHOT_KINDS) {
            const v = fb.snapshot[kind]
            if (v === undefined) continue
            const key = encodeKey(dbName, agentId, sessionId, kind)
            await writebackOp.call((signal) => ctl.setPrimaryOnly(key, v, signal))
          }
          const meta: SessionMeta = {
            agentId,
            sessionId,
            createdAt: typeof fb.meta.createdAt === 'number' ? fb.meta.createdAt : now,
            lastAccessed: now,
            bytes: total,
            ...(typeof fb.meta.title === 'string' ? { title: fb.meta.title } : {}),
          }
          await writebackOp.call((signal) => ctl.setPrimaryOnly(metaKey, meta, signal))
          seedCommitted(agentId, sessionId, fb.snapshot)
        } catch (err) {
          recordPrimaryError(`回退快照本地写回失败:${errorMessage(err)}`)
        } finally {
          writebackOp.dispose()
        }
        return fb.snapshot
      } catch (err) {
        if (isStorageTimeout(err)) recordPrimaryError(errorMessage(err))
        throw err
      } finally {
        op.dispose()
      }
    },
    async save(agentId, sessionId, snap) {
      const tasks: Promise<void>[] = []
      for (const kind of SNAPSHOT_KINDS) {
        if (snap[kind] === undefined) continue
        tasks.push(debouncedSave(agentId, sessionId, kind, snap[kind]))
      }
      await Promise.all(tasks)
    },
    async updateTitle(agentId, sessionId, title) {
      const metaKey = encodeKey(dbName, agentId, sessionId, META_KIND)
      const op = new OpDeadline(opTimeoutMs, 'updateTitle')
      try {
        await runSerial(chains, metaKey, async () => {
          const meta = (await op.call((s) => backend.get(metaKey, s))) as SessionMeta | undefined
          if (!meta) return
          meta.title = title
          meta.lastAccessed = Date.now()
          await op.call((s) => backend.set(metaKey, meta, s))
          clearFailure('primary', agentId, sessionId, '__meta__')
        })
      } catch (err) {
        if (!isStorageCancelled(err)) emitFailure('primary', agentId, sessionId, '__meta__', err, isStorageTimeout(err) || op.timedOut)
      } finally {
        op.dispose()
      }
    },
    async flush(timeoutMsOverride?: number) {
      // 把全部 pending 提前转成 in-flight(每个 fullKey 只提交一次);同时等待既有 in-flight
      for (const k of Array.from(timers.keys())) {
        const t = timers.get(k)
        if (t) {
          clearTimeout(t)
          timers.delete(k)
        }
      }
      for (const [k, w] of Array.from(pending.entries())) {
        pending.delete(k)
        void startCommit(k, w)
      }
      const flushMsRaw = timeoutMsOverride ?? config.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS
      const flushMs = Number.isFinite(flushMsRaw) && flushMsRaw > 0 ? Math.min(Math.floor(flushMsRaw), MAX_TIMEOUT_MS) : DEFAULT_FLUSH_TIMEOUT_MS
      const entries = Array.from(inFlight.entries())
      const promises = entries.map(([, e]) => e.promise)
      if (promises.length) {
        const all = Promise.allSettled(promises)
        let timedOut = false
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          all,
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              timedOut = true
              const running = entries.filter(([k]) => inFlight.has(k)).map(([k]) => k)
              emit({ type: 'degraded', reason: `flush 落盘超时(${flushMs}ms,key=${running.join(',') || '?'}),已放行;操作继续在途至超时收口` })
              resolve()
            }, flushMs)
          }),
        ])
        if (timer) clearTimeout(timer)
        if (!timedOut) {
          // 等待期间可能新增 in-flight(如 flush 与写并发)或 pending 被新 save 写入;不再递归等待,保持既有语义
        }
      }
      emit({ type: 'flush' })
      void maybeEvict() // flush 立即淘汰(pagehide 兜底场景);void 不 await
    },
    async deleteSession(agentId, sessionId) {
      const prefix = sessionPrefix(dbName, agentId, sessionId)
      // 清该前缀 pending/timers(防幽灵会话复活)
      for (const [k, p] of Array.from(pending.entries())) {
        if (k.startsWith(prefix)) {
          p.resolve()
          pending.delete(k)
        }
      }
      for (const [k, t] of Array.from(timers.entries())) {
        if (k.startsWith(prefix)) {
          clearTimeout(t)
          timers.delete(k)
        }
      }
      // 等待该前缀 in-flight 落定(有界);超时则取消在途再清前缀
      const affected: Array<[string, InFlight]> = Array.from(inFlight.entries()).filter(([k]) => k.startsWith(prefix))
      if (affected.length) {
        const done = await waitBounded(Promise.allSettled(affected.map(([, e]) => e.promise)), opTimeoutMs)
        if (!done) {
          for (const [, e] of affected) e.abort()
          // 给 abort 的微任务一个落定机会;不无限等
          await sleep(0)
        }
      }
      const op = new OpDeadline(opTimeoutMs, 'deleteSession')
      try {
        await op.call((signal) => backend.clearPrefix(prefix, signal))
        clearFailure('primary', agentId, sessionId, '__session__')
        for (const k of Array.from(inFlight.keys())) if (k.startsWith(prefix)) inFlight.delete(k)
      } catch (err) {
        if (!isStorageCancelled(err)) emitFailure('primary', agentId, sessionId, '__session__', err, isStorageTimeout(err) || op.timedOut)
      } finally {
        op.dispose()
      }
      clearCommittedPrefix(prefix)
      for (const k of Array.from(failureEmitted.keys())) {
        if (k.startsWith(`primary|${agentId}|${sessionId}|`)) failureEmitted.delete(k)
      }
    },
    async createSession(agentId, title, sessionId) {
      const sid = sessionId ?? makeId()
      const now = Date.now()
      const meta: SessionMeta = { agentId, sessionId: sid, createdAt: now, lastAccessed: now, bytes: 0, title }
      const op = new OpDeadline(opTimeoutMs, 'createSession')
      try {
        await op.call((s) => backend.set(encodeKey(dbName, agentId, sid, META_KIND), meta, s))
        clearFailure('primary', agentId, sid, '__meta__')
      } catch (err) {
        // 后端写失败不冒泡(降级语义):会话 id 照常返回;失败事件可观察
        if (!isStorageCancelled(err)) emitFailure('primary', agentId, sid, '__meta__', err, isStorageTimeout(err) || op.timedOut)
      } finally {
        op.dispose()
      }
      return sid
    },
    onEvent(cb) {
      listeners.add(cb)
    },
    getStatus() {
      return collectStatus()
    },
    dispose() {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
      for (const p of pending.values()) p.resolve()
      pending.clear()
      if (evictTimer) {
        clearTimeout(evictTimer)
        evictTimer = null
      }
      // 取消在途(不产生 write_failed);清缓存与监听
      for (const e of inFlight.values()) {
        try { e.abort() } catch { /* ignore */ }
      }
      inFlight.clear()
      lastCommitted.clear()
      failureEmitted.clear()
      chains.clear()
      listeners.clear()
      controlUnsub?.()
      controlUnsub = null
      controlDebugUnsub?.()
      controlDebugUnsub = null
      const ctl = getSyncedControl(backend)
      try { ctl?.dispose?.() } catch { /* ignore */ }
      debugListeners.clear()
      debugBuffer.length = 0
    },
  }
  storeSyncDrainers.set(storeObj, (ms) => {
    const ctl = getSyncedControl(backend)
    return ctl ? ctl.drainSync(ms) : Promise.resolve()
  })
  storeSyncCancelers.set(storeObj, () => {
    const ctl = getSyncedControl(backend)
    try { ctl?.cancelDebounce?.() } catch { /* ignore */ }
  })
  storeDebugHooks.set(storeObj, {
    subscribe(cb) {
      debugListeners.add(cb)
      for (const e of debugBuffer.splice(0)) {
        try { cb(e) } catch { /* ignore */ }
      }
      return () => { debugListeners.delete(cb) }
    },
  })
  return storeObj
}

const storeSyncDrainers = new WeakMap<SessionStore, (budgetMs: number) => Promise<void>>()
const storeSyncCancelers = new WeakMap<SessionStore, () => void>()
interface StoreDebugHook { subscribe(cb: (entry: { stage: string; [k: string]: unknown }) => void): () => void }
const storeDebugHooks = new WeakMap<SessionStore, StoreDebugHook>()
/** Host API 内部用:触发组合后端 sync 队列排空并有界等待(无组合后端立即 resolve) */
export function drainSessionStoreSync(store: SessionStore, budgetMs: number): Promise<void> {
  const fn = storeSyncDrainers.get(store)
  return fn ? fn(budgetMs) : Promise.resolve()
}
/** Host API 内部用:flush sync 前取消 server-sync push debounce(让本地 flush 入队后由 syncNow 统一拉+推) */
export function cancelSessionStoreSyncDebounce(store: SessionStore): void {
  storeSyncCancelers.get(store)?.()
}
/** 内部 debug 留痕订阅(createChatSdk 接 debugLogs;不新增 StorageEvent 类型) */
export function subscribeSessionStoreDebug(store: SessionStore, cb: (entry: { stage: string; [k: string]: unknown }) => void): () => void {
  const hook = storeDebugHooks.get(store)
  return hook ? hook.subscribe(cb) : () => {}
}
