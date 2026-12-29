/**
 * server-backup-sync 引擎(4.35.0):
 * 本地为主(≈内存缓存) + 服务端备份(≈硬盘)双向版本同步;固定流程、零策略配置。
 *
 * 设计要点:
 *  - 本地先写立即返回 + 持久化待推送队列 + 80ms 后台推送 + 指数退避重试;
 *  - 启动 ready 在内部 1200ms 预算内拉取服务端命名空间合并入本地缓存(空缓存先灌入),不等待推送;
 *  - 版本信封/墓碑/clearPrefix 删除水印; CAS(putIfNewer) 优先,无 CAS 回退 get→compare→set;
 *  - 前端缓存容量管理:默认 indexed 50MB / local 4MB / memory 不限额,LRU 淘汰空闲会话并保护待推送;
 *  - 旧 createSyncedBackend(local-first) 路径完全不动,本地缓存物理命名空间隔离。
 */
import {
  assertStorageBackend,
  createIdbBackend,
  createMemoryBackend,
  createWebStorageBackend,
  defaultMaxBytesFor,
  encodeKey,
  estimateBytes,
  isQuotaError,
  sleep,
  OpDeadline,
  parseSessionKey,
  parseSessionPrefix,
  sessionPrefix,
  globalPrefix,
  META_KIND,
  SNAPSHOT_KINDS,
  STRICT_GET,
  registerSyncedControl,
  type StorageBackend,
  type StorageBackendType,
  type StorageConfig,
  type StorageEvent,
  type SyncedControl,
  type SessionMeta,
  type SessionSnapshot,
  type StorageKind,
} from './storage'
import type { StorageEnvelope, VersionedResult } from './syncEnvelope'
import {
  compareEnvelope,
  decodeEnvelope,
  encodeEnvelope,
  encodeTombstone,
  isStrictEnvelope,
  isDeletedEnvelope,
  isReservedSyncKey,
  syncStateKey,
  syncDeletionsKey,
  makeClientId,
  SYNC_STARTUP_BUDGET_MS,
  SYNC_REMOTE_OP_TIMEOUT_MS,
  SYNC_PUSH_DEBOUNCE_MS,
  SYNC_RETRY_BASE_MS,
  SYNC_RETRY_MAX_MS,
  SYNC_CACHE_HIGH_WATERMARK,
  SYNC_CACHE_LOW_WATERMARK,
  LEGACY_WRITER,
} from './syncEnvelope'
import { createHttpStorageBackend, type HttpStorageBackendOptions } from './httpBackend'
export type { HttpStorageBackendOptions } from './httpBackend'

export interface ServerSyncStorageOptions {
  /** 服务端存储:后端 SDK 的 StorageBackend 实例、baseUrl 字符串或 { baseUrl, headers?, fetch? } */
  server: StorageBackend | string | HttpStorageBackendOptions
  /** 本地缓存:默认 'indexed';可传 'local' | 'session' | 'memory' | StorageBackend(测试/Node) */
  cache?: StorageBackendType | StorageBackend
  /** 库名,默认 'chat-sdk'(同时写返回 StorageConfig.dbName) */
  dbName?: string
}

export { createHttpStorageBackend }

interface Watermark { updatedAt: number; writer: string }
interface PendingOp {
  op: 'set' | 'del' | 'clearPrefix'
  key?: string
  prefix?: string
  agentId: string
  sessionId: string
  kind: StorageKind
  seq: number
  version?: number
  updatedAt: number
  writer?: string
}
interface UncachedMarker { agentId: string; sessionId: string }
interface BackupState {
  ops: PendingOp[]
  watermarks: Record<string, Watermark>
  uncached: Record<string, UncachedMarker>
}
interface KeyInfo { sessionPrefix: string; agentId: string; sessionId: string; bytes: number }

function errorMessage(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 200)
}
function isPlainObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function sessionMapKey(agentId: string, sessionId: string): string {
  return `${agentId}\u0000${sessionId}`
}
function isCancelledOrTimeout(err: unknown): { cancelled: boolean; timeout: boolean } {
  const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined
  const name = err && typeof err === 'object' ? (err as { name?: unknown }).name : undefined
  return {
    cancelled: code === 'STORAGE_CANCELLED' || name === 'StorageCancelledError',
    timeout: code === 'STORAGE_TIMEOUT' || name === 'StorageTimeoutError',
  }
}
function normalizeDbName(dbName: unknown): string {
  if (dbName === undefined) return 'chat-sdk'
  if (typeof dbName !== 'string' || !dbName.trim() || dbName.includes('::') || dbName === '__pg_sync__') {
    throw new TypeError('createServerSyncStorage dbName 非法(需非空且不含 "::",不能是保留名 __pg_sync__)')
  }
  return dbName
}

/** 给内置 WebStorage/自定义缓存做 key 物理命名空间隔离(不影响 StorageConfig.dbName 逻辑 key) */
function namespaceBackend(inner: StorageBackend, nsPrefix: string): StorageBackend {
  const mapKey = (k: string) => nsPrefix + k
  const strip = (k: string) => k.slice(nsPrefix.length)
  const backend: StorageBackend = {
    async get(key, signal) { return inner.get(mapKey(key), signal) },
    async set(key, value, signal) { await inner.set(mapKey(key), value, signal) },
    async del(key, signal) { await inner.del(mapKey(key), signal) },
    async scan(prefix, cb, signal) {
      await inner.scan(mapKey(prefix), (k, v) => {
        const logical = strip(k)
        if (!logical.startsWith(prefix)) return
        return cb(logical, v)
      }, signal)
    },
    async clearPrefix(prefix, signal) { await inner.clearPrefix(mapKey(prefix), signal) },
  }
  const strict = (inner as unknown as Record<symbol, unknown>)[STRICT_GET]
  if (typeof strict === 'function') {
    Object.assign(backend, {
      [STRICT_GET]: async (key: string, signal?: AbortSignal): Promise<unknown> => {
        const fn = strict as (k: string, s?: AbortSignal) => Promise<unknown>
        return fn.call(inner, mapKey(key), signal)
      },
    })
  }
  return backend
}

type CacheType = StorageBackendType | 'custom'
interface ResolvedCache {
  backend: StorageBackend
  type: CacheType
  limit: number | undefined
  degraded: boolean
  reason?: string
}

async function resolveCache(cache: StorageBackendType | StorageBackend | undefined, dbName: string): Promise<ResolvedCache> {
  const wanted = cache ?? 'indexed'
  if (typeof wanted === 'object' && wanted) {
    assertStorageBackend(wanted, 'createServerSyncStorage cache')
    let ok = true
    if (wanted.ready) {
      try { ok = (await wanted.ready) !== false } catch { ok = false }
    }
    if (!ok) {
      return { backend: createMemoryBackend(), type: 'memory', limit: undefined, degraded: true, reason: 'cache 后端未就绪,已降级内存' }
    }
    const t: CacheType = wanted.meta?.type ?? 'custom'
    const limit = t === 'indexed' || t === 'local' || t === 'session' ? defaultMaxBytesFor(t) : undefined
    return { backend: wanted, type: t, limit, degraded: false }
  }
  const type: StorageBackendType = wanted as StorageBackendType
  try {
    if (type === 'indexed') {
      if (typeof indexedDB === 'undefined') throw new Error('indexedDB 不可用')
      return { backend: await createIdbBackend(`${dbName}::sync-cache`), type, limit: defaultMaxBytesFor('indexed'), degraded: false }
    }
    if (type === 'local') {
      if (typeof localStorage === 'undefined') throw new Error('localStorage 不可用')
      return { backend: namespaceBackend(createWebStorageBackend(localStorage), '__pg_sync_cache__::'), type, limit: defaultMaxBytesFor('local'), degraded: false }
    }
    if (type === 'session') {
      if (typeof sessionStorage === 'undefined') throw new Error('sessionStorage 不可用')
      return { backend: namespaceBackend(createWebStorageBackend(sessionStorage), '__pg_sync_cache__::'), type, limit: defaultMaxBytesFor('session'), degraded: false }
    }
    if (type === 'memory') {
      return { backend: createMemoryBackend(), type, limit: undefined, degraded: false }
    }
    throw new Error(`未知 cache 类型:${String(type)}`)
  } catch (err) {
    return { backend: createMemoryBackend(), type: 'memory', limit: undefined, degraded: true, reason: `cache 初始化失败(${errorMessage(err)}),已降级内存` }
  }
}

function resolveServerBackend(server: StorageBackend | string | HttpStorageBackendOptions): StorageBackend {
  if (typeof server === 'string') return createHttpStorageBackend({ baseUrl: server })
  if (!server || typeof server !== 'object') throw new TypeError('createServerSyncStorage 需要 server(StorageBackend 或 baseUrl/HTTP 选项)')
  const maybe = server as Partial<StorageBackend> & Partial<HttpStorageBackendOptions>
  if (typeof maybe.get === 'function') {
    assertStorageBackend(server, 'createServerSyncStorage server')
    return server as StorageBackend
  }
  if (typeof maybe.baseUrl === 'string') {
    return createHttpStorageBackend({
      baseUrl: maybe.baseUrl,
      ...(maybe.headers ? { headers: maybe.headers } : {}),
      ...(maybe.fetch ? { fetch: maybe.fetch } : {}),
    })
  }
  throw new TypeError('createServerSyncStorage server 需为 StorageBackend 实例或含 baseUrl 的 HTTP 选项')
}

function parseWatermarkMap(raw: unknown): Record<string, Watermark> {
  const out: Record<string, Watermark> = {}
  if (!isPlainObj(raw)) return out
  for (const [prefix, v] of Object.entries(raw)) {
    if (!isPlainObj(v)) continue
    if (typeof v.updatedAt !== 'number' || !Number.isFinite(v.updatedAt)) continue
    if (typeof v.writer !== 'string') continue
    out[prefix] = { updatedAt: v.updatedAt, writer: v.writer }
  }
  return out
}
function compareWatermark(a: Watermark, b: Watermark): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? 1 : -1
  if (a.writer !== b.writer) return a.writer > b.writer ? 1 : -1
  return 0
}
function mergeWatermarks(a: Record<string, Watermark>, b: Record<string, Watermark>): Record<string, Watermark> {
  const out: Record<string, Watermark> = {}
  for (const [k, v] of Object.entries(a)) out[k] = { ...v }
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k]
    if (!cur || compareWatermark(v, cur) >= 0) out[k] = { ...v }
  }
  return out
}
function watermarkCoverage(key: string, updatedAt: number, wms: Record<string, Watermark>): Watermark | undefined {
  let hit: Watermark | undefined
  for (const [prefix, wm] of Object.entries(wms)) {
    if (!key.startsWith(prefix)) continue
    if (updatedAt > wm.updatedAt) continue
    if (!hit || wm.updatedAt > hit.updatedAt) hit = wm
  }
  return hit
}
function maxWatermarkUpdatedAt(key: string, wms: Record<string, Watermark>): number {
  let max = 0
  for (const [prefix, wm] of Object.entries(wms)) {
    if (key.startsWith(prefix) && wm.updatedAt > max) max = wm.updatedAt
  }
  return max
}
function canonicalizeEnvelope(rawEnv: StorageEnvelope): StorageEnvelope {
  const raw: unknown = rawEnv
  if (isStrictEnvelope(raw)) return raw
  return encodeEnvelope((rawEnv as { value?: unknown }).value, { version: 0, updatedAt: 0, writer: LEGACY_WRITER })
}
function isMetaKey(key: string): boolean {
  return key.endsWith('::' + META_KIND)
}

function createServerSyncBackend(server: StorageBackend, cache: StorageBackendType | StorageBackend | undefined, dbName: string): StorageBackend {
  const clientId = makeClientId()
  const mirror = server
  const stateKey = syncStateKey(dbName)
  const deletionsKey = syncDeletionsKey(dbName)
  const nsPrefix = globalPrefix(dbName)

  // ----- init local cache -----
  let local: StorageBackend = createMemoryBackend()
  const intendedCacheType: CacheType = typeof cache === 'object' && cache
    ? (cache.meta?.type ?? 'custom')
    : ((cache ?? 'indexed') as StorageBackendType)
  let cacheType: CacheType = intendedCacheType
  let cacheLimit: number | undefined = intendedCacheType === 'indexed' || intendedCacheType === 'local' || intendedCacheType === 'session'
    ? defaultMaxBytesFor(intendedCacheType)
    : undefined
  let cacheLimitForStatus: number | undefined = cacheLimit
  let localDegraded = false
  let localDegradedReason: string | undefined
  const localInitPromise: Promise<void> = resolveCache(cache, dbName).then((r) => {
    local = r.backend
    if (r.degraded) {
      localDegraded = true
      localDegradedReason = r.reason
      cacheLimit = undefined
      cacheLimitForStatus = undefined
    } else {
      cacheType = r.type
      cacheLimit = r.limit
      cacheLimitForStatus = r.limit
    }
  })
  localInitPromise.catch(() => { /* resolveCache 内部已兜底 */ })
  async function getLocal(): Promise<StorageBackend> {
    await localInitPromise
    return local
  }

  // ----- status / events / debug -----
  const listeners = new Set<(e: StorageEvent) => void>()
  const debugListeners = new Set<(entry: { stage: string; [k: string]: unknown }) => void>()
  const debugBuffer: Array<{ stage: string; [k: string]: unknown }> = []
  function emitEvent(e: StorageEvent): void {
    for (const cb of Array.from(listeners)) {
      try { cb(e) } catch { /* ignore */ }
    }
  }
  function emitDebug(entry: { stage: string; [k: string]: unknown }): void {
    if (debugListeners.size === 0) {
      if (debugBuffer.length < 50) debugBuffer.push(entry)
      return
    }
    for (const cb of Array.from(debugListeners)) {
      try { cb(entry) } catch { /* ignore */ }
    }
  }

  let lastSyncAt: number | undefined
  let lastError: string | undefined
  let lastErrorAt: number | undefined
  let remoteAvailable: boolean | undefined
  let lastPullAt: number | undefined
  let syncConflicts = 0
  let cacheBytes = 0
  let cacheEvictedSessions = 0
  let disposed = false
  const failureEmitted = new Set<string>()
  function recordError(msg: string): void {
    lastError = msg.slice(0, 200)
    lastErrorAt = Date.now()
  }
  function failureKey(agentId: string, sessionId: string, kind: StorageKind): string {
    return `${agentId}|${sessionId}|${kind}`
  }
  function emitFailure(agentId: string, sessionId: string, kind: StorageKind, err: unknown, timeout = false, options?: { remote?: boolean }): void {
    const msg = errorMessage(err)
    recordError(msg)
    if (options?.remote) remoteAvailable = false
    const fk = failureKey(agentId, sessionId, kind)
    if (failureEmitted.has(fk)) return
    failureEmitted.add(fk)
    emitEvent({
      type: 'write_failed',
      target: 'sync',
      agentId,
      sessionId,
      kind,
      error: msg,
      ...(timeout ? { timeout: true } : {}),
    })
  }
  function resetFailure(agentId: string, sessionId: string, kind: StorageKind): void {
    failureEmitted.delete(failureKey(agentId, sessionId, kind))
  }
  function noteCacheError(err: unknown, agentId = '', sessionId = '', kind: StorageKind = '__meta__'): void {
    emitFailure(agentId, sessionId, kind, err, false, { remote: false })
  }

  // ----- sync mutex -----
  let syncLock: Promise<unknown> = Promise.resolve()
  function withSyncLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = syncLock.then(fn, fn)
    syncLock = run.then(() => undefined, () => undefined)
    return run
  }

  // ----- state (persisted to local reserved key) -----
  const ops: PendingOp[] = []
  let watermarks: Record<string, Watermark> = {}
  let uncached: Record<string, UncachedMarker> = {}
  let seqCounter = 0
  let stateRestored = false
  let persistChain: Promise<void> = Promise.resolve()
  const keyInfo = new Map<string, KeyInfo>()
  const sessionLastAccessed = new Map<string, number>()
  let activeSessionPrefix: string | undefined
  const knownRemote = new Map<string, { version: number; updatedAt: number; writer: string }>()

  function nextSeq(): number {
    seqCounter += 1
    return seqCounter
  }
  function nextOpSeq(): number {
    return nextSeq()
  }
  function snapshotState(): BackupState {
    return {
      ops: ops.map((o) => ({ ...o })),
      watermarks: Object.fromEntries(Object.entries(watermarks).map(([k, v]) => [k, { ...v }])),
      uncached: Object.fromEntries(Object.entries(uncached).map(([k, v]) => [k, { ...v }])),
    }
  }
  function persistStateLocked(): Promise<void> {
    const snapshot = snapshotState()
    const next = persistChain.then(async () => {
      const lb = await getLocal()
      try {
        await lb.set(stateKey, snapshot)
      } catch (err) {
        emitFailure('', '', '__meta__', err, false, { remote: false })
        emitDebug({ stage: 'storage_sync_state_persist_failed', error: errorMessage(err) })
      }
    })
    persistChain = next.then(() => undefined, () => undefined)
    return next
  }
  function restoreStateFromRaw(raw: unknown): void {
    if (!isPlainObj(raw)) return
    const rawOps = Array.isArray(raw.ops) ? raw.ops : []
    for (const it of rawOps) {
      if (!isPlainObj(it)) continue
      const op = it.op
      if (op !== 'set' && op !== 'del' && op !== 'clearPrefix') continue
      if (typeof it.agentId !== 'string' || typeof it.sessionId !== 'string') continue
      if (typeof it.seq !== 'number' || !Number.isFinite(it.seq)) continue
      if (typeof it.updatedAt !== 'number' || !Number.isFinite(it.updatedAt)) continue
      const p: PendingOp = {
        op,
        ...(typeof it.key === 'string' ? { key: it.key } : {}),
        ...(typeof it.prefix === 'string' ? { prefix: it.prefix } : {}),
        agentId: it.agentId,
        sessionId: it.sessionId,
        kind: typeof it.kind === 'string' ? (it.kind as StorageKind) : '__meta__',
        seq: it.seq,
        ...(typeof it.version === 'number' && Number.isFinite(it.version) ? { version: it.version } : {}),
        updatedAt: it.updatedAt,
        ...(typeof it.writer === 'string' ? { writer: it.writer } : {}),
      }
      if ((p.op === 'set' || p.op === 'del') && !p.key) continue
      if (p.op === 'clearPrefix' && !p.prefix) continue
      ops.push(p)
      seqCounter = Math.max(seqCounter, p.seq)
    }
    ops.sort((a, b) => a.seq - b.seq)
    watermarks = parseWatermarkMap(raw.watermarks)
    if (isPlainObj(raw.uncached)) {
      for (const [k, v] of Object.entries(raw.uncached)) {
        if (isPlainObj(v) && typeof v.agentId === 'string' && typeof v.sessionId === 'string') {
          uncached[k] = { agentId: v.agentId, sessionId: v.sessionId }
        }
      }
    }
  }

  // ----- cache index -----
  function recomputeCacheBytes(): void {
    let total = 0
    for (const info of keyInfo.values()) total += info.bytes
    cacheBytes = total
  }
  function parseKeyInfo(key: string): { agentId: string; sessionId: string; kind: string; sp: string } | null {
    const p = parseSessionKey(key)
    if (!p) return null
    return { ...p, sp: sessionPrefix(dbName, p.agentId, p.sessionId) }
  }
  function updateKeyMeta(key: string, rawEnvelope: unknown): void {
    const parsed = parseKeyInfo(key)
    if (!parsed) return
    const prev = keyInfo.get(key)
    const bytes = estimateBytes(rawEnvelope)
    keyInfo.set(key, { sessionPrefix: parsed.sp, agentId: parsed.agentId, sessionId: parsed.sessionId, bytes })
    if (!prev) cacheBytes += bytes
    else cacheBytes += bytes - prev.bytes
    if (cacheBytes < 0) cacheBytes = 0
    const env = decodeEnvelope(rawEnvelope)
    if (parsed.kind === META_KIND && !isDeletedEnvelope(env) && isPlainObj(env.value)) {
      const la = (env.value as Partial<SessionMeta>).lastAccessed
      if (typeof la === 'number' && Number.isFinite(la)) {
        sessionLastAccessed.set(parsed.sp, la)
      }
    }
    const mk = sessionMapKey(parsed.agentId, parsed.sessionId)
    if (uncached[mk]) delete uncached[mk]
  }
  function removeKeyMeta(key: string): void {
    const prev = keyInfo.get(key)
    if (prev) {
      keyInfo.delete(key)
      cacheBytes = Math.max(0, cacheBytes - prev.bytes)
    }
  }
  function removePrefixMeta(prefix: string): void {
    for (const key of Array.from(keyInfo.keys())) {
      if (key.startsWith(prefix)) removeKeyMeta(key)
    }
    for (const sp of Array.from(sessionLastAccessed.keys())) {
      if (sp.startsWith(prefix) || prefix.startsWith(sp)) sessionLastAccessed.delete(sp)
    }
  }
  async function scanLocalCacheLocked(): Promise<void> {
    keyInfo.clear()
    sessionLastAccessed.clear()
    cacheBytes = 0
    const lb = await getLocal()
    await lb.scan(nsPrefix, (key, raw) => {
      if (isReservedSyncKey(key)) return
      updateKeyMeta(key, raw)
    })
    recomputeCacheBytes()
  }

  function getStrictLocal(): (key: string, signal?: AbortSignal) => Promise<unknown> {
    const lb = local
    const fn = (lb as unknown as Record<symbol, ((k: string, s?: AbortSignal) => Promise<unknown>) | undefined>)[STRICT_GET]
    if (typeof fn === 'function') return (key, signal) => fn.call(lb, key, signal)
    return (key, signal) => lb.get(key, signal)
  }
  async function clearLocalPrefixLocked(prefix: string): Promise<void> {
    const lb = await getLocal()
    if (stateKey.startsWith(prefix)) {
      // 不误删本地保留状态键
      const victims: string[] = []
      await lb.scan(prefix, (k) => {
        if (!isReservedSyncKey(k)) victims.push(k)
      })
      for (const k of victims) await lb.del(k)
    } else {
      await lb.clearPrefix(prefix)
    }
    removePrefixMeta(prefix)
  }

  // ----- pending op helpers -----
  function isPrefixPendingLocked(prefix: string): boolean {
    for (const op of ops) {
      if ((op.op === 'set' || op.op === 'del') && op.key && op.key.startsWith(prefix)) return true
      if (op.op === 'clearPrefix' && op.prefix && (prefix.startsWith(op.prefix) || op.prefix.startsWith(prefix))) return true
    }
    return false
  }
  function removeKeyOpsUpToLocked(key: string, version: number, updatedAt: number): boolean {
    let changed = false
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i]
      if ((o.op === 'set' || o.op === 'del') && o.key === key) {
        if ((o.version ?? 0) <= version && o.updatedAt <= updatedAt) {
          ops.splice(i, 1)
          changed = true
        }
      }
    }
    return changed
  }
  function removeAllKeyOpsLocked(key: string): boolean {
    let changed = false
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i]
      if ((o.op === 'set' || o.op === 'del') && o.key === key) {
        ops.splice(i, 1)
        changed = true
      }
    }
    return changed
  }
  function upsertKeyOpLocked(key: string, opType: 'set' | 'del', env: StorageEnvelope): boolean {
    const parsed = parseSessionKey(key)
    if (!parsed) return false
    const existingIdx = ops.findIndex((o) => (o.op === 'set' || o.op === 'del') && o.key === key)
    if (existingIdx >= 0) {
      const ex = ops[existingIdx]
      if (ex.op === opType && ex.version === env.version && ex.updatedAt === env.updatedAt) return false
    }
    // 同 key 只保留最新一个 set/del(位置移动到队尾保证顺序)
    removeAllKeyOpsLocked(key)
    ops.push({
      op: opType,
      key,
      agentId: parsed.agentId,
      sessionId: parsed.sessionId,
      kind: parsed.kind === META_KIND ? '__meta__' : (parsed.kind as StorageKind),
      seq: nextOpSeq(),
      version: env.version,
      updatedAt: env.updatedAt,
      writer: env.writer,
    })
    return true
  }
  function removeSupersededByClearPrefixLocked(prefix: string, updatedAt: number): void {
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i]
      if ((o.op === 'set' || o.op === 'del') && o.key && o.key.startsWith(prefix) && o.updatedAt <= updatedAt) {
        ops.splice(i, 1)
      } else if (o.op === 'clearPrefix' && o.prefix === prefix && o.updatedAt <= updatedAt) {
        ops.splice(i, 1)
      }
    }
  }
  function removeLocalMarkerForSessionLocked(sp: string, agentId?: string, sessionId?: string): void {
    if (agentId && sessionId) delete uncached[sessionMapKey(agentId, sessionId)]
    for (const [k, m] of Object.entries(uncached)) {
      const p = sessionPrefix(dbName, m.agentId, m.sessionId)
      if (p === sp) delete uncached[k]
    }
  }

  // ----- cache eviction (D5.1) -----
  let cacheManageTimer: ReturnType<typeof setTimeout> | null = null
  function unrefTimer(t: ReturnType<typeof setTimeout>): void {
    try { (t as unknown as { unref?: () => void }).unref?.() } catch { /* ignore */ }
  }
  function scheduleCacheManage(): void {
    if (disposed || cacheManageTimer) return
    cacheManageTimer = setTimeout(() => {
      cacheManageTimer = null
      void withSyncLock(async () => {
        if (disposed) return
        try { await enforceCacheBudgetLocked() } catch { /* ignore */ }
      }).catch(() => { /* ignore */ })
    }, 100)
    unrefTimer(cacheManageTimer)
  }
  function protectedSession(prefix: string, latestPrefix: string | undefined): boolean {
    if (activeSessionPrefix && prefix === activeSessionPrefix) return true
    if (latestPrefix && prefix === latestPrefix) return true
    if (isPrefixPendingLocked(prefix)) return true
    return false
  }
  /**
   * 缓存容量管理:超过高水位时按 lastAccessed LRU 淘汰完整最旧空闲会话到低水位。
   * force=true 用于 QuotaExceeded 后强制至少淘汰一个空闲会话。返回是否淘汰了任意会话。
   */
  async function enforceCacheBudgetLocked(force = false): Promise<boolean> {
    if (cacheLimit === undefined || !Number.isFinite(cacheLimit)) return false
    if (!force && cacheBytes <= cacheLimit * SYNC_CACHE_HIGH_WATERMARK) return false
    const sessions = new Map<string, { prefix: string; agentId: string; sessionId: string; bytes: number; lastAccessed: number }>()
    for (const info of keyInfo.values()) {
      let s = sessions.get(info.sessionPrefix)
      if (!s) {
        s = { prefix: info.sessionPrefix, agentId: info.agentId, sessionId: info.sessionId, bytes: 0, lastAccessed: sessionLastAccessed.get(info.sessionPrefix) ?? 0 }
        sessions.set(info.sessionPrefix, s)
      }
      s.bytes += info.bytes
    }
    if (sessions.size === 0) return false
    let latestPrefix: string | undefined
    let latestAt = -1
    for (const s of sessions.values()) {
      if (s.lastAccessed > latestAt) { latestAt = s.lastAccessed; latestPrefix = s.prefix }
    }
    const sorted = Array.from(sessions.values()).sort((a, b) => a.lastAccessed - b.lastAccessed)
    const target = force ? Math.max(0, cacheBytes - 1) : cacheLimit * SYNC_CACHE_LOW_WATERMARK
    let evictedAny = false
    for (const s of sorted) {
      if (!force && cacheBytes <= target) break
      if (force && evictedAny) break
      if (protectedSession(s.prefix, latestPrefix)) continue
      await clearLocalPrefixLocked(s.prefix)
      uncached[sessionMapKey(s.agentId, s.sessionId)] = { agentId: s.agentId, sessionId: s.sessionId }
      sessions.delete(s.prefix)
      cacheEvictedSessions += 1
      evictedAny = true
      emitDebug({ stage: 'storage_cache_evicted', agentId: s.agentId, sessionId: s.sessionId, bytes: s.bytes, cacheBytes, cacheLimit })
      if (force) break
    }
    if (evictedAny) {
      recomputeCacheBytes()
      await persistStateLocked()
    }
    return evictedAny
  }
  async function localSetWithQuotaRetryLocked(key: string, rawEnvelope: StorageEnvelope | BackupState): Promise<void> {
    const lb = await getLocal()
    try {
      await lb.set(key, rawEnvelope)
    } catch (err) {
      if (!isQuotaError(err)) throw err
      await enforceCacheBudgetLocked(true)
      try {
        await localSetAgain(lb, key, rawEnvelope)
      } catch (err2) {
        if (isQuotaError(err2)) {
          // 待推送状态键失败不抛穿业务:记录并留痕
          if (key === stateKey) {
            noteCacheError(err2, '', '', '__meta__')
            return
          }
        }
        throw err2
      }
    }
  }
  async function localSetAgain(lb: StorageBackend, key: string, value: unknown): Promise<void> {
    await lb.set(key, value)
  }

  // ----- sync failure / remote----- 
  function isRemoteErrCancelled(err: unknown): { cancelled: boolean; timeout: boolean } {
    return isCancelledOrTimeout(err)
  }
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let pushTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let pushPromise: Promise<boolean> | null = null
  let pushActiveCount = 0
  const activeOps = new Set<OpDeadline>()
  function trackDeadline(deadline: OpDeadline): void {
    activeOps.add(deadline)
  }
  function untrackDeadline(deadline: OpDeadline): void {
    activeOps.delete(deadline)
    deadline.dispose()
  }

  function scheduleRetry(): void {
    if (disposed || retryTimer) return
    const delay = Math.min(SYNC_RETRY_BASE_MS * Math.pow(2, Math.min(retryAttempt, 4)), SYNC_RETRY_MAX_MS)
    retryAttempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      void runRetry()
    }, delay)
    unrefTimer(retryTimer)
  }
  async function runRetry(): Promise<void> {
    if (disposed) return
    const deadline = new OpDeadline(SYNC_REMOTE_OP_TIMEOUT_MS, 'server-sync-retry')
    trackDeadline(deadline)
    try {
      const pull = await pullAndMerge(deadline)
      if (disposed || deadline.failed) {
        if (!disposed) scheduleRetry()
        return
      }
      if (!pull.ok) {
        scheduleRetry()
        return
      }
      const ok = await pushPending(deadline)
      if (ok && !disposed) retryAttempt = 0
      else if (!disposed) scheduleRetry()
    } catch (err) {
      if (!disposed) {
        if (!isCancelledOrTimeout(err).cancelled) emitFailure('', '', '__meta__', err, isCancelledOrTimeout(err).timeout, { remote: true })
        scheduleRetry()
      }
    } finally {
      untrackDeadline(deadline)
    }
  }

  function schedulePush(delay = SYNC_PUSH_DEBOUNCE_MS): void {
    if (disposed || pushTimer) return
    pushTimer = setTimeout(() => {
      pushTimer = null
      void pushPending().then((ok) => {
        if (!ok && !disposed) scheduleRetry()
      }).catch(() => {
        if (!disposed) scheduleRetry()
      })
    }, delay)
    unrefTimer(pushTimer)
  }

  // ----- pull & merge -----
  interface PullResult { ok: boolean; adopted: number }
  async function readRemoteDeletions(deadline: OpDeadline): Promise<{ ok: boolean; map: Record<string, Watermark>; rawEnv?: StorageEnvelope }> {
    try {
      const raw = await deadline.call((s) => mirror.get(deletionsKey, s))
      if (raw === undefined) return { ok: true, map: {} }
      const env = decodeEnvelope(raw)
      if (isDeletedEnvelope(env)) return { ok: true, map: {} }
      return { ok: true, map: parseWatermarkMap(env.value), rawEnv: env }
    } catch (err) {
      const { cancelled, timeout } = isRemoteErrCancelled(err)
      if (!cancelled) emitFailure('', '', '__meta__', err, timeout, { remote: true })
      return { ok: false, map: {} }
    }
  }

  async function pullAndMerge(deadline: OpDeadline): Promise<PullResult> {
    if (disposed) return { ok: false, adopted: 0 }
    // 读远端删除水印 + 业务命名空间(网络阶段不持 sync 锁,允许本地先写)
    const del = await readRemoteDeletions(deadline)
    if (!del.ok) return { ok: false, adopted: 0 }
    if (deadline.failed) {
      const err = new Error('拉取超时/取消')
      emitFailure('', '', '__meta__', err, deadline.timedOut, { remote: true })
      return { ok: false, adopted: 0 }
    }
    const remoteEntries: Array<[string, unknown]> = []
    try {
      await deadline.call((s) => mirror.scan(nsPrefix, (key, value) => {
        if (deadline.failed) return false
        if (isReservedSyncKey(key)) return
        if (!key.startsWith(nsPrefix)) return
        remoteEntries.push([key, value])
      }, s))
    } catch (err) {
      const { cancelled, timeout } = isRemoteErrCancelled(err)
      if (!cancelled) emitFailure('', '', '__meta__', err, timeout, { remote: true })
      return { ok: false, adopted: 0 }
    }
    if (deadline.failed) {
      emitFailure('', '', '__meta__', new Error('拉取超时/取消'), deadline.timedOut, { remote: true })
      return { ok: false, adopted: 0 }
    }

    const result = await withSyncLock(async (): Promise<PullResult> => {
      if (disposed) return { ok: false, adopted: 0 }
      if (deadline.failed) {
        emitFailure('', '', '__meta__', new Error('拉取超时/取消'), deadline.timedOut, { remote: true })
        return { ok: false, adopted: 0 }
      }
      const lb = await getLocal()
      await ensureStateRestoredLocked()
      const remoteWms = del.map
      const mergedWms = mergeWatermarks(watermarks, remoteWms)
      const remoteMap = new Map<string, { raw: unknown; env: StorageEnvelope }>()
      for (const [key, raw] of remoteEntries) {
        const parsed = parseSessionKey(key)
        if (!parsed) continue
        const env = decodeEnvelope(raw)
        remoteMap.set(key, { raw, env })
      }
      // 本地现有 keys
      const localKeys: string[] = []
      await lb.scan(nsPrefix, (key) => {
        if (!isReservedSyncKey(key)) localKeys.push(key)
      })

      // 超大单会话判断(超过缓存预算且无待推送 → 不缓存,按需在线读取)
      const remoteSessionBytes = new Map<string, number>()
      for (const [key, { raw }] of remoteMap) {
        const info = parseKeyInfo(key)
        if (!info) continue
        remoteSessionBytes.set(info.sp, (remoteSessionBytes.get(info.sp) ?? 0) + estimateBytes(raw))
      }
      const oversized = new Set<string>()
      if (cacheLimit !== undefined && Number.isFinite(cacheLimit)) {
        for (const [sp, bytes] of remoteSessionBytes) {
          if (bytes > cacheLimit && !isPrefixPendingLocked(sp)) oversized.add(sp)
        }
      }

      let adopted = 0
      let stateChanged = false
      const writtenSessions = new Set<string>()
      const failedQuotaSessions = new Set<string>()

      const writeLocalEnvelope = async (key: string, env: StorageEnvelope, info: { agentId: string; sessionId: string; kind: string }): Promise<boolean> => {
        try {
          await localSetWithQuotaRetryLocked(key, env)
          updateKeyMeta(key, env)
          return true
        } catch (err) {
          failedQuotaSessions.add(sessionPrefix(dbName, info.agentId, info.sessionId))
          uncached[sessionMapKey(info.agentId, info.sessionId)] = { agentId: info.agentId, sessionId: info.sessionId }
          noteCacheError(err, info.agentId, info.sessionId, info.kind === META_KIND ? '__meta__' : (info.kind as StorageKind))
          // 删除 meta 避免 load 读半截空快照;在线可按需回填
          try { await lb.del(encodeKey(dbName, info.agentId, info.sessionId, META_KIND)) ; removeKeyMeta(encodeKey(dbName, info.agentId, info.sessionId, META_KIND)) } catch { /* ignore */ }
          return false
        }
      }

      // 处理远端条目(按 session 分组便于超大/配额保护)
      const remoteKeys = new Set<string>()
      for (const [key, { env }] of remoteMap) {
        remoteKeys.add(key)
        const parsed = parseSessionKey(key)
        if (!parsed) continue
        const sp = sessionPrefix(dbName, parsed.agentId, parsed.sessionId)
        if (oversized.has(sp)) {
          // 超大单会话:不缓存;若本地有副本则移除并标记按需读取(先看本地是否真有)
          const rawLocal = await lb.get(key)
          if (rawLocal !== undefined) {
            await clearLocalPrefixLocked(sp).catch(() => { /* ignore */ })
            uncached[sessionMapKey(parsed.agentId, parsed.sessionId)] = { agentId: parsed.agentId, sessionId: parsed.sessionId }
            stateChanged = true
          } else {
            uncached[sessionMapKey(parsed.agentId, parsed.sessionId)] = { agentId: parsed.agentId, sessionId: parsed.sessionId }
            stateChanged = true
          }
          continue
        }
        // knownRemote 记录
        const kr = knownRemote.get(key)
        if (!kr || env.updatedAt > kr.updatedAt || (env.updatedAt === kr.updatedAt && env.version > kr.version)) {
          knownRemote.set(key, { version: env.version, updatedAt: env.updatedAt, writer: env.writer })
        }
        const cov = watermarkCoverage(key, env.updatedAt, mergedWms)
        const rawLocal = await lb.get(key)
        const localEnv = rawLocal !== undefined ? decodeEnvelope(rawLocal) : undefined
        if (cov) {
          // 水印覆盖:不采纳;删除本地旧副本(若也被覆盖)
          if (localEnv && localEnv.updatedAt <= cov.updatedAt) {
            await lb.del(key).catch(() => { /* ignore */ })
            removeKeyMeta(key)
            if (removeKeyOpsUpToLocked(key, cov.updatedAt, cov.updatedAt)) stateChanged = true
          }
          continue
        }
        if (!localEnv) {
          const canonical = canonicalizeEnvelope(env)
          const okWrite = await writeLocalEnvelope(key, canonical, parsed)
          if (okWrite) {
            adopted += 1
            writtenSessions.add(sp)
            // 若之前是待推送?通常无;确保 pending 无
            if (removeKeyOpsUpToLocked(key, env.version, env.updatedAt)) stateChanged = true
          }
          continue
        }
        const cmp = compareEnvelope(env, localEnv)
        if (cmp > 0) {
          // 再次读取本地(条件写防并发;同步锁内仍重读)
          const rawNow = await lb.get(key)
          const envNow = rawNow !== undefined ? decodeEnvelope(rawNow) : undefined
          if (envNow && compareEnvelope(env, envNow) <= 0) {
            // 本地在合并期间更新为不旧于远端:保留本地并补队列
            const opType: 'set' | 'del' = isDeletedEnvelope(envNow) ? 'del' : 'set'
            if (!watermarkCoverage(key, envNow.updatedAt, mergedWms) && upsertKeyOpLocked(key, opType, envNow)) stateChanged = true
            continue
          }
          const hadPending = ops.some((o) => (o.op === 'set' || o.op === 'del') && o.key === key)
          if (hadPending) {
            syncConflicts += 1
            emitDebug({
              stage: 'storage_sync_conflict',
              key,
              agentId: parsed.agentId,
              sessionId: parsed.sessionId,
              localVersion: (envNow?.version ?? localEnv.version),
              localUpdatedAt: (envNow?.updatedAt ?? localEnv.updatedAt),
              remoteVersion: env.version,
              remoteUpdatedAt: env.updatedAt,
            })
          }
          const okWrite = await writeLocalEnvelope(key, env, parsed)
          if (okWrite) {
            adopted += 1
            writtenSessions.add(sp)
            if (removeKeyOpsUpToLocked(key, env.version, env.updatedAt)) stateChanged = true
            if (hadPending) stateChanged = true
          }
        } else if (cmp < 0) {
          // 本地更新:保留本地并确保入队回传(受水印保护)
          if (!watermarkCoverage(key, localEnv.updatedAt, mergedWms)) {
            const opType: 'set' | 'del' = isDeletedEnvelope(localEnv) ? 'del' : 'set'
            if (upsertKeyOpLocked(key, opType, localEnv)) stateChanged = true
          }
        } else {
          // 相等:远端已有相同版本 → 移除对应 pending
          if (removeKeyOpsUpToLocked(key, env.version, env.updatedAt)) stateChanged = true
        }
      }

      // 本地独有键 → 水印过滤/补队列回传
      for (const key of localKeys) {
        if (remoteKeys.has(key)) continue
        const parsed = parseSessionKey(key)
        if (!parsed) continue
        const sp = sessionPrefix(dbName, parsed.agentId, parsed.sessionId)
        if (oversized.has(sp)) {
          await clearLocalPrefixLocked(sp).catch(() => { /* ignore */ })
          uncached[sessionMapKey(parsed.agentId, parsed.sessionId)] = { agentId: parsed.agentId, sessionId: parsed.sessionId }
          stateChanged = true
          continue
        }
        const rawLocal = await lb.get(key)
        if (rawLocal === undefined) continue
        const localEnv = decodeEnvelope(rawLocal)
        const cov = watermarkCoverage(key, localEnv.updatedAt, mergedWms)
        if (cov && localEnv.updatedAt <= cov.updatedAt) {
          await lb.del(key).catch(() => { /* ignore */ })
          removeKeyMeta(key)
          if (removeKeyOpsUpToLocked(key, cov.updatedAt, cov.updatedAt)) stateChanged = true
          continue
        }
        const opType: 'set' | 'del' = isDeletedEnvelope(localEnv) ? 'del' : 'set'
        if (upsertKeyOpLocked(key, opType, localEnv)) stateChanged = true
      }

      // 水印清理 pending:被远端/更新水印覆盖的旧 set/del 丢弃
      for (let i = ops.length - 1; i >= 0; i--) {
        const o = ops[i]
        if (o.op === 'clearPrefix' && o.prefix) {
          const merged = mergedWms[o.prefix]
          const remote = remoteWms[o.prefix]
          if (remote && merged && compareWatermark(merged, { updatedAt: o.updatedAt, writer: o.writer ?? clientId }) >= 0) {
            // 远端已有不旧于本 op 的水印(含自己上次已上传但状态未落盘)
            if (remote.updatedAt > o.updatedAt || remote.updatedAt === o.updatedAt) {
              ops.splice(i, 1)
              stateChanged = true
            }
          }
        } else if ((o.op === 'set' || o.op === 'del') && o.key) {
          const cov = watermarkCoverage(o.key, o.updatedAt, mergedWms)
          if (cov && cov.updatedAt >= o.updatedAt) {
            // 排除自身 clearPrefix 未上传时刚写的?新写 updatedAt 已严格大于水印,不会命中
            ops.splice(i, 1)
            stateChanged = true
          }
        }
      }

      // 写回合并后的水印
      watermarks = mergedWms
      stateChanged = true

      // 缓存容量管理
      const evicted = await enforceCacheBudgetLocked()
      if (evicted) stateChanged = true
      if (stateChanged) await persistStateLocked()

      lastSyncAt = Date.now()
      remoteAvailable = true
      resetFailure('', '', '__meta__')
      if (adopted > 0) lastPullAt = Date.now()
      return { ok: true, adopted }
    }).catch((err) => {
      if (!disposed) emitFailure('', '', '__meta__', err, isCancelledOrTimeout(err).timeout, { remote: true })
      return { ok: false, adopted: 0 }
    })
    return result
  }
  async function ensureStateRestoredLocked(): Promise<void> {
    if (stateRestored) return
    stateRestored = true
    try {
      const lb = await getLocal()
      const raw = await lb.get(stateKey)
      restoreStateFromRaw(raw)
    } catch (err) {
      noteCacheError(err)
    }
  }

  // ----- local writes / queue -----
  function computeWriteMetaLocked(key: string, localEnv: StorageEnvelope | undefined): { version: number; updatedAt: number; writer: string } {
    const known = knownRemote.get(key)
    const baseVersion = Math.max(localEnv?.version ?? 0, known?.version ?? 0)
    const wmMax = maxWatermarkUpdatedAt(key, watermarks)
    const baseUpdatedAt = Math.max(localEnv?.updatedAt ?? 0, known?.updatedAt ?? 0)
    return {
      version: baseVersion + 1,
      updatedAt: Math.max(Date.now(), baseUpdatedAt, wmMax > 0 ? wmMax + 1 : 0),
      writer: clientId,
    }
  }

  async function scanLocalKeysLocked(prefix: string): Promise<string[]> {
    const lb = await getLocal()
    const keys: string[] = []
    await lb.scan(prefix, (key) => {
      if (!isReservedSyncKey(key)) keys.push(key)
    })
    return keys
  }
  async function removeLocalKeyLocked(key: string): Promise<void> {
    const lb = await getLocal()
    try { await lb.del(key) } catch { /* ignore */ }
    removeKeyMeta(key)
  }

  // 计算需补齐 remote 缺失的本地键(LRU 保护等)在 setPrimaryOnly/clearPrefix 使用
  // (force clear local prefix 的占位)

  // ----- push pending -----
  function findOpBySeq(seq: number): PendingOp | undefined {
    return ops.find((o) => o.seq === seq)
  }
  function removeOpBySeq(seq: number): boolean {
    const idx = ops.findIndex((o) => o.seq === seq)
    if (idx >= 0) { ops.splice(idx, 1); return true }
    return false
  }

  async function pushPending(externalDeadline?: OpDeadline): Promise<boolean> {
    if (disposed) return false
    if (pushPromise) return pushPromise
    const run = doPushPending(externalDeadline)
    pushPromise = run.then((r) => { pushPromise = null; return r }, () => { pushPromise = null; return false })
    return pushPromise
  }
  async function doPushPending(externalDeadline?: OpDeadline): Promise<boolean> {
    if (disposed) return false
    await getLocal()
    await withSyncLock(() => ensureStateRestoredLocked())
    while (!disposed) {
      const op = ops[0]
      if (!op) return true
      if (externalDeadline?.failed) return false
      pushActiveCount += 1
      const opDeadline = externalDeadline ?? new OpDeadline(SYNC_REMOTE_OP_TIMEOUT_MS, 'server-sync-push')
      const ownDeadline = !externalDeadline
      if (ownDeadline) trackDeadline(opDeadline)
      let ok = false
      try {
        ok = await processOneOp(op, opDeadline)
      } catch (err) {
        const { cancelled, timeout } = isRemoteErrCancelled(err)
        if (!cancelled && !disposed) {
          emitFailure(op.agentId, op.sessionId, op.kind, err, timeout, { remote: true })
          scheduleRetry()
        }
        ok = false
      } finally {
        pushActiveCount -= 1
        if (ownDeadline) untrackDeadline(opDeadline)
      }
      if (!ok) return false
    }
    return !disposed && ops.length === 0
  }

  async function processOneOp(op: PendingOp, deadline: OpDeadline): Promise<boolean> {
    // 网络调用前在锁内读取当前状态/本地候选
    if (op.op === 'clearPrefix') return processClearPrefixOp(op, deadline)
    const key = op.key
    if (!key) {
      await withSyncLock(async () => { if (removeOpBySeq(op.seq)) await persistStateLocked() })
      return true
    }
    type Prep =
      | { kind: 'remove' }
      | { kind: 'skip' }
      | { kind: 'send'; candidate: StorageEnvelope; localRaw: unknown }
    const prep = await withSyncLock(async (): Promise<Prep> => {
      const lb = await getLocal()
      const raw = await lb.get(key)
      if (raw === undefined) return { kind: 'remove' }
      const localEnv = decodeEnvelope(raw)
      if (watermarkCoverage(key, localEnv.updatedAt, watermarks)) {
        return { kind: 'remove' }
      }
      // 若本地值与此 op 无关的新版本已存在? 仍以本地当前值为候选(推送最新);CAS 会保护
      return { kind: 'send', candidate: canonicalizeEnvelope(localEnv), localRaw: raw }
    })
    if (prep.kind === 'remove') {
      await withSyncLock(async () => {
        if (removeOpBySeq(op.seq) || removeKeyOpsUpToLocked(key, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)) {
          await persistStateLocked()
        }
      })
      return true
    }
    if (prep.kind === 'skip') return true
    const candidate = prep.candidate

    let applied = false
    let current: StorageEnvelope | undefined
    let remoteError: unknown
    try {
      if (typeof mirror.putIfNewer === 'function') {
        const res: VersionedResult = await deadline.call((s) => mirror.putIfNewer!(key, candidate, s))
        if (res.applied) {
          applied = true
        } else {
          current = res.current !== undefined ? decodeEnvelope(res.current) : undefined
        }
      } else {
        const remoteRaw = await deadline.call((s) => mirror.get(key, s))
        const remoteEnv = remoteRaw !== undefined ? decodeEnvelope(remoteRaw) : undefined
        if (remoteEnv && compareEnvelope(remoteEnv, candidate) > 0) {
          current = remoteEnv
        } else {
          await deadline.call((s) => mirror.set(key, candidate, s))
          applied = true
        }
      }
    } catch (err) {
      remoteError = err
    }
    if (remoteError !== undefined) {
      const { cancelled, timeout } = isRemoteErrCancelled(remoteError)
      if (!cancelled && !disposed) {
        emitFailure(op.agentId, op.sessionId, op.kind, remoteError, timeout, { remote: true })
        scheduleRetry()
      }
      return false
    }

    return await withSyncLock(async (): Promise<boolean> => {
      if (disposed) return false
      const lb = await getLocal()
      if (applied) {
        lastSyncAt = Date.now()
        remoteAvailable = true
        resetFailure(op.agentId, op.sessionId, op.kind)
        // 仅移除版本/时间不新于本次推送成功的 pending(不按 key 清空新写)
        removeKeyOpsUpToLocked(key, candidate.version, candidate.updatedAt)
        removeOpBySeq(op.seq)
        await persistStateLocked()
        return true
      }
      // CAS 拒绝 / 无 CAS 发现远端更新
      const currentEnv = current
      if (!currentEnv) {
        // 异常拒绝(无 current):保留队列重试
        emitFailure(op.agentId, op.sessionId, op.kind, new Error('条件写被拒绝且未返回当前版本'), false, { remote: true })
        scheduleRetry()
        return false
      }
      const rawNow = await lb.get(key)
      const localNow = rawNow !== undefined ? decodeEnvelope(rawNow) : undefined
      if (!localNow) {
        // 本地已不存在:采纳远端或删 op
        const cov = watermarkCoverage(key, currentEnv.updatedAt, watermarks)
        if (!cov) {
          await localSetWithQuotaRetryLocked(key, currentEnv).catch((err) => noteCacheError(err, op.agentId, op.sessionId, op.kind))
          updateKeyMeta(key, currentEnv)
        }
        removeKeyOpsUpToLocked(key, currentEnv.version, currentEnv.updatedAt)
        removeOpBySeq(op.seq)
        await persistStateLocked()
        lastSyncAt = Date.now()
        remoteAvailable = true
        return true
      }
      const cmp = compareEnvelope(currentEnv, localNow)
      if (cmp > 0) {
        // 远端更新:采纳当前版本并计冲突(本地待推送被取代)
        const hadPending = ops.some((o) => (o.op === 'set' || o.op === 'del') && o.key === key)
        if (hadPending) {
          syncConflicts += 1
          emitDebug({
            stage: 'storage_sync_conflict',
            key,
            agentId: op.agentId,
            sessionId: op.sessionId,
            localVersion: localNow.version,
            localUpdatedAt: localNow.updatedAt,
            remoteVersion: currentEnv.version,
            remoteUpdatedAt: currentEnv.updatedAt,
          })
        }
        if (!watermarkCoverage(key, currentEnv.updatedAt, watermarks)) {
          try {
            await localSetWithQuotaRetryLocked(key, currentEnv)
            updateKeyMeta(key, currentEnv)
          } catch (err) {
            noteCacheError(err, op.agentId, op.sessionId, op.kind)
          }
        }
        knownRemote.set(key, { version: currentEnv.version, updatedAt: currentEnv.updatedAt, writer: currentEnv.writer })
        removeKeyOpsUpToLocked(key, currentEnv.version, currentEnv.updatedAt)
        removeOpBySeq(op.seq)
        await persistStateLocked()
        lastSyncAt = Date.now()
        remoteAvailable = true
        resetFailure(op.agentId, op.sessionId, op.kind)
        return true
      }
      if (cmp === 0) {
        removeKeyOpsUpToLocked(key, currentEnv.version, currentEnv.updatedAt)
        removeOpBySeq(op.seq)
        await persistStateLocked()
        lastSyncAt = Date.now()
        remoteAvailable = true
        resetFailure(op.agentId, op.sessionId, op.kind)
        return true
      }
      // localNow > currentEnv:本地有更新写(可能并发新写),移除旧 op 让新 op/CAS 重试
      if (localNow.version > candidate.version || localNow.updatedAt > candidate.updatedAt) {
        removeKeyOpsUpToLocked(key, candidate.version, candidate.updatedAt)
        await persistStateLocked()
        return true
      }
      // 否则保留队列重试
      emitFailure(op.agentId, op.sessionId, op.kind, new Error('条件写被拒绝'), false, { remote: true })
      scheduleRetry()
      return false
    })
  }

  async function processClearPrefixOp(op: PendingOp, deadline: OpDeadline): Promise<boolean> {
    const prefix = op.prefix
    if (!prefix) {
      await withSyncLock(async () => { if (removeOpBySeq(op.seq)) await persistStateLocked() })
      return true
    }
    // 合并本地水印 + 远端水印;CAS 优先,失败重试一次(合并 current)
    let mergedMap: Record<string, Watermark> | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      let remoteRaw: unknown
      try {
        remoteRaw = await deadline.call((s) => mirror.get(deletionsKey, s))
      } catch (err) {
        const { cancelled, timeout } = isRemoteErrCancelled(err)
        if (!cancelled && !disposed) {
          emitFailure(op.agentId, op.sessionId, op.kind, err, timeout, { remote: true })
          scheduleRetry()
        }
        return false
      }
      const remoteEnv = remoteRaw !== undefined ? decodeEnvelope(remoteRaw) : undefined
      const remoteMap = remoteEnv && !isDeletedEnvelope(remoteEnv) ? parseWatermarkMap(remoteEnv.value) : {}
      const localMap = await withSyncLock(async () => {
        await ensureStateRestoredLocked()
        return mergeWatermarks(watermarks, {})
      })
      const merged = mergeWatermarks(remoteMap, localMap)
      const baseVersion = remoteEnv?.version ?? 0
      const updatedAt = Math.max(Date.now(), remoteEnv?.updatedAt ?? 0)
      const candidate = encodeEnvelope(merged, { version: baseVersion + 1, updatedAt, writer: clientId })
      let accepted = false
      let currentEnv: StorageEnvelope | undefined
      try {
        if (typeof mirror.putIfNewer === 'function') {
          const res = await deadline.call((s) => mirror.putIfNewer!(deletionsKey, candidate, s))
          if (res.applied) accepted = true
          else currentEnv = res.current !== undefined ? decodeEnvelope(res.current) : undefined
        } else {
          if (remoteEnv && compareEnvelope(remoteEnv, candidate) > 0) currentEnv = remoteEnv
          else {
            await deadline.call((s) => mirror.set(deletionsKey, candidate, s))
            accepted = true
          }
        }
      } catch (err) {
        const { cancelled, timeout } = isRemoteErrCancelled(err)
        if (!cancelled && !disposed) {
          emitFailure(op.agentId, op.sessionId, op.kind, err, timeout, { remote: true })
          scheduleRetry()
        }
        return false
      }
      if (!accepted) {
        // 合并 current(若返回)后重试一次
        if (currentEnv && !isDeletedEnvelope(currentEnv)) {
          const curMap = parseWatermarkMap(currentEnv.value)
          await withSyncLock(async () => {
            watermarks = mergeWatermarks(watermarks, curMap)
            await persistStateLocked()
          })
        }
        if (deadline.failed) return false
        continue
      }
      mergedMap = merged
      break
    }
    if (!mergedMap) {
      emitFailure(op.agentId, op.sessionId, op.kind, new Error('删除水印条件写失败'), false, { remote: true })
      scheduleRetry()
      return false
    }
    await withSyncLock(async () => {
      watermarks = mergeWatermarks(watermarks, mergedMap!)
      // 清理被本水印覆盖的旧 set/del pending 与旧 clearPrefix
      const wm = watermarks[prefix] ?? { updatedAt: op.updatedAt, writer: op.writer ?? clientId }
      for (let i = ops.length - 1; i >= 0; i--) {
        const o = ops[i]
        if ((o.op === 'set' || o.op === 'del') && o.key && o.key.startsWith(prefix) && o.updatedAt <= wm.updatedAt) {
          ops.splice(i, 1)
        } else if (o.op === 'clearPrefix' && o.prefix === prefix && o.updatedAt <= wm.updatedAt) {
          ops.splice(i, 1)
        }
      }
      removeOpBySeq(op.seq)
      await persistStateLocked()
      lastSyncAt = Date.now()
      remoteAvailable = true
      resetFailure(op.agentId, op.sessionId, op.kind)
    })
    return true
  }

  async function syncNow(budgetMs: number): Promise<void> {
    if (disposed) return
    const ms = Number.isFinite(budgetMs) && budgetMs > 0 ? Math.min(Math.floor(budgetMs), 2_147_483_647) : 5000
    const deadline = new OpDeadline(ms, 'server-sync-flush')
    trackDeadline(deadline)
    try {
      await ensureStateRestoredSafe()
      const pull = await pullAndMerge(deadline)
      if (disposed) return
      if (deadline.failed) {
        if (pull.ok === false) {
          // 超时/取消留痕(已记录则去重)
          emitFailure('', '', '__meta__', new Error(`server-sync 同步超时(${ms}ms)`), deadline.timedOut, { remote: true })
        }
        return
      }
      if (!pull.ok) {
        scheduleRetry()
        return
      }
      if (deadline.failed) return
      const pushed = await pushPending(deadline)
      if (!pushed) {
        if (deadline.failed) emitFailure('', '', '__meta__', new Error(`server-sync 同步超时(${ms}ms)`), deadline.timedOut, { remote: true })
        else scheduleRetry()
      } else if (!disposed) {
        retryAttempt = 0
      }
    } catch (err) {
      if (!disposed && !isCancelledOrTimeout(err).cancelled) {
        emitFailure('', '', '__meta__', err, isCancelledOrTimeout(err).timeout, { remote: true })
        scheduleRetry()
      }
    } finally {
      untrackDeadline(deadline)
    }
  }
  async function ensureStateRestoredSafe(): Promise<void> {
    await withSyncLock(() => ensureStateRestoredLocked())
  }

  // ----- control -----
  let readyResolve!: (v: boolean) => void
  const ready = new Promise<boolean>((r) => { readyResolve = r })

  const control: SyncedControl = {
    async loadFallback() { return undefined },
    async setPrimaryOnly(key, value, signal) {
      await getLocal()
      await withSyncLock(async () => {
        if (disposed) return
        const lb = await getLocal()
        const raw = await lb.get(key, signal)
        const existing = raw !== undefined ? decodeEnvelope(raw) : undefined
        const known = knownRemote.get(key)
        const version = existing?.version ?? known?.version ?? 0
        const updatedAt = existing?.updatedAt ?? known?.updatedAt ?? 0
        const writer = existing?.writer ?? known?.writer ?? 'local-meta'
        const env = encodeEnvelope(value, { version, updatedAt, writer })
        try {
          await localSetWithQuotaRetryLocked(key, env)
          updateKeyMeta(key, env)
        } catch (err) {
          noteCacheError(err)
          throw err
        }
        const parsed = parseKeyInfo(key)
        if (parsed && parsed.kind === META_KIND) {
          activeSessionPrefix = parsed.sp
          if (isPlainObj(value) && typeof (value as Partial<SessionMeta>).lastAccessed === 'number') {
            sessionLastAccessed.set(parsed.sp, (value as unknown as SessionMeta).lastAccessed)
          }
        }
      })
    },
    async clearPrefixPrimaryOnly(prefix, signal) {
      await getLocal()
      await withSyncLock(async () => {
        if (disposed) return
        if (isPrefixPendingLocked(prefix)) return // 含待推送会话不淘汰
        await clearLocalPrefixLocked(prefix)
        const parsed = parseSessionPrefix(prefix)
        if (parsed) {
          removeLocalMarkerForSessionLocked(prefix, parsed.agentId, parsed.sessionId)
          uncached[sessionMapKey(parsed.agentId, parsed.sessionId)] = { agentId: parsed.agentId, sessionId: parsed.sessionId }
          await persistStateLocked()
        }
      })
    },
    degradePrimary() {
      if (localDegraded) return
      localDegraded = true
      localDegradedReason = 'primary 降级内存'
      local = createMemoryBackend()
      keyInfo.clear()
      cacheBytes = 0
      emitEvent({ type: 'degraded', reason: localDegradedReason })
    },
    drainSync(budgetMs) {
      return syncNow(budgetMs)
    },
    syncStatus() {
      return {
        pendingSync: ops.length,
        ...(lastSyncAt !== undefined ? { lastSyncAt } : {}),
        ...(lastError !== undefined ? { lastError } : {}),
        ...(lastErrorAt !== undefined ? { lastErrorAt } : {}),
        ...(remoteAvailable !== undefined ? { remoteAvailable } : {}),
        ...(lastPullAt !== undefined ? { lastPullAt } : {}),
        syncConflicts,
        cacheBytes,
        ...(cacheLimitForStatus !== undefined ? { cacheLimit: cacheLimitForStatus } : {}),
        degraded: localDegraded,
      }
    },
    subscribe(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    subscribeDebug(cb) {
      debugListeners.add(cb)
      for (const e of debugBuffer.splice(0)) {
        try { cb(e) } catch { /* ignore */ }
      }
      return () => { debugListeners.delete(cb) }
    },
    isPrefixPending(prefix) {
      return isPrefixPendingLocked(prefix)
    },
    async loadMissing(agentId, sessionId, budgetMs) {
      const mk = sessionMapKey(agentId, sessionId)
      if (!uncached[mk]) return undefined
      if (disposed) throw new Error('缓存未命中且服务端不可用:存储已释放')
      const ms = budgetMs > 0 ? Math.min(budgetMs, SYNC_REMOTE_OP_TIMEOUT_MS) : SYNC_REMOTE_OP_TIMEOUT_MS
      const deadline = new OpDeadline(ms, 'server-sync-on-demand')
      trackDeadline(deadline)
      try {
        const metaKey = encodeKey(dbName, agentId, sessionId, META_KIND)
        const entries: Array<{ key: string; kind: string; env: StorageEnvelope }> = []
        const metaRaw = await deadline.call((s) => mirror.get(metaKey, s))
        if (metaRaw === undefined) {
          await withSyncLock(async () => {
            delete uncached[mk]
            await persistStateLocked()
          })
          return undefined
        }
        const metaEnv = decodeEnvelope(metaRaw)
        const cov = watermarkCoverage(metaKey, metaEnv.updatedAt, watermarks)
        if (isDeletedEnvelope(metaEnv) || cov) {
          await withSyncLock(async () => {
            delete uncached[mk]
            await persistStateLocked()
          })
          return undefined
        }
        if (metaEnv.updatedAt >= 0) knownRemote.set(metaKey, { version: metaEnv.version, updatedAt: metaEnv.updatedAt, writer: metaEnv.writer })
        entries.push({ key: metaKey, kind: META_KIND, env: metaEnv })
        for (const kind of SNAPSHOT_KINDS) {
          const key = encodeKey(dbName, agentId, sessionId, kind)
          const raw = await deadline.call((s) => mirror.get(key, s))
          if (raw === undefined) continue
          const env = decodeEnvelope(raw)
          if (isDeletedEnvelope(env)) continue
          if (watermarkCoverage(key, env.updatedAt, watermarks)) continue
          knownRemote.set(key, { version: env.version, updatedAt: env.updatedAt, writer: env.writer })
          entries.push({ key, kind, env })
        }
        const metaVal = metaEnv.value
        if (!isPlainObj(metaVal)) return undefined
        const meta: SessionMeta = {
          agentId,
          sessionId,
          createdAt: typeof metaVal.createdAt === 'number' ? metaVal.createdAt : Date.now(),
          lastAccessed: Date.now(),
          bytes: typeof metaVal.bytes === 'number' ? metaVal.bytes : 0,
          ...(typeof metaVal.title === 'string' ? { title: metaVal.title } : {}),
        }
        const snapshot: SessionSnapshot = { messages: [], vfs: {}, todos: [], memory: '' }
        for (const e of entries) {
          if (e.kind === META_KIND) continue
          ;(snapshot as unknown as Record<string, unknown>)[e.kind] = e.env.value
        }
        const totalBytes = entries.reduce((sum, e) => sum + estimateBytes(e.env), 0)
        await withSyncLock(async () => {
          if (disposed) return
          activeSessionPrefix = sessionPrefix(dbName, agentId, sessionId)
          const fits = cacheLimit === undefined || !Number.isFinite(cacheLimit) || totalBytes <= cacheLimit
          if (fits) {
            for (const e of entries) {
              const rawNow = await (await getLocal()).get(e.key)
              if (rawNow !== undefined) {
                const nowEnv = decodeEnvelope(rawNow)
                if (compareEnvelope(nowEnv, e.env) > 0) continue // 保留本地更新
              }
              try {
                await localSetWithQuotaRetryLocked(e.key, e.env)
                updateKeyMeta(e.key, e.env)
              } catch (err) {
                removeLocalMarkerForSessionLocked(sessionPrefix(dbName, agentId, sessionId), agentId, sessionId)
                delete uncached[mk]
                uncached[mk] = { agentId, sessionId }
                noteCacheError(err, agentId, sessionId, e.kind === META_KIND ? '__meta__' : (e.kind as StorageKind))
                break
              }
            }
            delete uncached[mk]
            sessionLastAccessed.set(sessionPrefix(dbName, agentId, sessionId), meta.lastAccessed)
            await enforceCacheBudgetLocked()
          } else {
            uncached[mk] = { agentId, sessionId }
          }
          await persistStateLocked()
          lastSyncAt = Date.now()
          remoteAvailable = true
          resetFailure(agentId, sessionId, '__meta__')
        })
        return { snapshot, meta }
      } catch (err) {
        const { cancelled, timeout } = isRemoteErrCancelled(err)
        if (cancelled) throw new Error('缓存未命中且服务端不可用:操作已取消')
        recordError(`缓存未命中且服务端不可用:${errorMessage(err)}`)
        emitFailure(agentId, sessionId, '__meta__', err, timeout, { remote: true })
        throw new Error(`缓存未命中且服务端不可用:${errorMessage(err)}`)
      } finally {
        untrackDeadline(deadline)
      }
    },
    cancelDebounce() {
      if (pushTimer) {
        clearTimeout(pushTimer)
        pushTimer = null
      }
    },
    ownsQuotaHandling: true,
    dispose() {
      if (disposed) return
      disposed = true
      if (pushTimer) { clearTimeout(pushTimer); pushTimer = null }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
      if (cacheManageTimer) { clearTimeout(cacheManageTimer); cacheManageTimer = null }
      for (const d of Array.from(activeOps)) {
        try { d.cancel() } catch { /* ignore */ }
      }
      activeOps.clear()
    },
  }

  // ----- composite StorageBackend -----
  const composite: StorageBackend = {
    async get(key, signal) {
      if (isReservedSyncKey(key)) return undefined
      const lb = await getLocal()
      const raw = await lb.get(key, signal)
      if (raw === undefined) return undefined
      const env = decodeEnvelope(raw)
      if (isDeletedEnvelope(env)) return undefined
      return isStrictEnvelope(env) ? env.value : raw
    },
    async set(key, value, signal) {
      await getLocal()
      await withSyncLock(async () => {
        if (disposed) return
        const lb = await getLocal()
        const raw = await lb.get(key, signal)
        const localEnv = raw !== undefined ? decodeEnvelope(raw) : undefined
        const meta = computeWriteMetaLocked(key, localEnv)
        const env = encodeEnvelope(value, meta)
        try {
          await localSetWithQuotaRetryLocked(key, env)
        } catch (err) {
          noteCacheError(err)
          throw err
        }
        updateKeyMeta(key, env)
        if (upsertKeyOpLocked(key, 'set', env)) await persistStateLocked()
      })
      scheduleCacheManage()
      schedulePush()
    },
    async del(key, signal) {
      await getLocal()
      await withSyncLock(async () => {
        if (disposed) return
        const lb = await getLocal()
        const raw = await lb.get(key, signal)
        const localEnv = raw !== undefined ? decodeEnvelope(raw) : undefined
        const meta = computeWriteMetaLocked(key, localEnv)
        const env = encodeTombstone(meta)
        try {
          await localSetWithQuotaRetryLocked(key, env)
        } catch (err) {
          noteCacheError(err)
          throw err
        }
        updateKeyMeta(key, env)
        if (upsertKeyOpLocked(key, 'del', env)) await persistStateLocked()
      })
      scheduleCacheManage()
      schedulePush()
    },
    async scan(prefix, cb, signal) {
      const lb = await getLocal()
      await lb.scan(prefix, (key, raw) => {
        if (isReservedSyncKey(key)) return
        if (!key.startsWith(prefix)) return
        const env = decodeEnvelope(raw)
        if (isDeletedEnvelope(env)) return
        const value = isStrictEnvelope(env) ? env.value : raw
        return cb(key, value)
      }, signal)
    },
    async clearPrefix(prefix, signal) {
      await getLocal()
      await withSyncLock(async () => {
        if (disposed) return
        await clearLocalPrefixLocked(prefix)
        // 记录前缀删除水印(本地 + 入队上传)
        const now = Date.now()
        const existing = watermarks[prefix]
        const wm: Watermark = { updatedAt: Math.max(now, existing?.updatedAt ?? 0), writer: clientId }
        watermarks[prefix] = wm
        const parsed = parseSessionPrefix(prefix)
        removeSupersededByClearPrefixLocked(prefix, wm.updatedAt)
        const agentId = parsed?.agentId ?? ''
        const sessionId = parsed?.sessionId ?? ''
        ops.push({
          op: 'clearPrefix',
          prefix,
          agentId,
          sessionId,
          kind: '__session__',
          seq: nextOpSeq(),
          updatedAt: wm.updatedAt,
          writer: wm.writer,
        })
        // 清理 uncached 标记(前缀范围)
        if (parsed) {
          for (const [k, m] of Object.entries(uncached)) {
            if (sessionPrefix(dbName, m.agentId, m.sessionId).startsWith(prefix)) delete uncached[k]
          }
        }
        await persistStateLocked()
      })
      schedulePush()
    },
    ready,
    meta: { type: cacheType, sync: true, dbName },
  }
  Object.assign(composite, {
    [STRICT_GET]: async (key: string, signal?: AbortSignal): Promise<unknown> => {
      if (isReservedSyncKey(key)) return undefined
      const lb = await getLocal()
      const raw = await getStrictLocal()(key, signal)
      if (raw === undefined) return undefined
      const env = decodeEnvelope(raw)
      if (isDeletedEnvelope(env)) return undefined
      return isStrictEnvelope(env) ? env.value : raw
    },
  })
  registerSyncedControl(composite, control)

  // ----- ready flow -----
  ;(async () => {
    try {
      await localInitPromise
      await getLocal()
      if (localDegraded && localDegradedReason) {
        recordError(localDegradedReason)
        Promise.resolve().then(() => emitEvent({ type: 'degraded', reason: localDegradedReason! }))
      }
      await withSyncLock(async () => {
        await ensureStateRestoredLocked()
        await scanLocalCacheLocked()
      })
      // 启动合并:有界(1200ms 内部预算,覆盖远端 scan + 本地写),不等待推送
      const deadline = new OpDeadline(SYNC_STARTUP_BUDGET_MS, 'server-sync-ready')
      trackDeadline(deadline)
      try {
        const res = await pullAndMerge(deadline)
        if (!res.ok && !disposed) scheduleRetry()
      } catch (err) {
        if (!disposed && !isCancelledOrTimeout(err).cancelled) {
          emitFailure('', '', '__meta__', err, isCancelledOrTimeout(err).timeout, { remote: true })
          scheduleRetry()
        }
      } finally {
        untrackDeadline(deadline)
      }
      if (ops.length > 0 && !disposed) schedulePush()
      readyResolve(!localDegraded)
    } catch (err) {
      recordError(errorMessage(err))
      readyResolve(!localDegraded)
    }
  })()

  return composite
}

/** 固定流程入口(零策略/调优配置):本地为主 + 服务端备份双向版本同步 */
export function createServerSyncStorage(opts: ServerSyncStorageOptions): StorageConfig {
  if (!opts || typeof opts !== 'object') throw new TypeError('createServerSyncStorage 需要 options')
  const dbName = normalizeDbName(opts.dbName)
  const server = resolveServerBackend(opts.server)
  const backend = createServerSyncBackend(server, opts.cache, dbName)
  return { dbName, backend }
}
