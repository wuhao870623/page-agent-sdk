/**
 * sec-153 — server-backup-sync(4.35.0)自测
 *
 * 覆盖:信封比较/严格解包表驱动(含服务端 JS 同向量)、启动空缓存灌入/超时/本地数据、
 * 离线队列持久化重建、旧版本不覆盖/新版本采纳/冲突留痕、删除水印防复活、墓碑、
 * CAS/无 CAS 回退/并发条件写、SyncedControl(strict/loadFallback/setPrimaryOnly/clearPrefixPrimaryOnly/dispose)、
 * 缓存容量管理(LRU/保护/配额/超大按需/状态)、降级、local-first 零变化、本地命名空间隔离、自动重试。
 */
import { readFileSync } from 'node:fs'
import type { TestCtx } from './_ctx'
import {
  createSessionStore,
  createMemoryBackend,
  createWebStorageBackend,
  encodeKey,
  getSyncedControl,
  drainSessionStoreSync,
  subscribeSessionStoreDebug,
  type StorageBackend,
  type StorageBackendMeta,
  type SessionMeta,
  type StorageEvent,
} from '../../backends/storage'
import { createServerSyncStorage } from '../../backends/serverSync'
import {
  compareEnvelope,
  decodeEnvelope,
  encodeEnvelope,
  encodeTombstone,
  isStrictEnvelope,
  syncDeletionsKey,
  syncStateKey,
} from '../../backends/syncEnvelope'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface TestServer extends StorageBackend {
  map: Map<string, unknown>
  stats: { get: number; set: number; del: number; scan: number; clearPrefix: number; cas: number }
  state: {
    offline: boolean
    delayCasMs: number
    hangScan: boolean
    casRejectWith?: { key: string; env: unknown }
    hideScanKeys: Set<string>
    failGetOffline: boolean
  }
}

function makeServer(withCas = true): TestServer {
  const map = new Map<string, unknown>()
  const stats = { get: 0, set: 0, del: 0, scan: 0, clearPrefix: 0, cas: 0 }
  const state: TestServer['state'] = {
    offline: false,
    delayCasMs: 0,
    hangScan: false,
    hideScanKeys: new Set(),
    failGetOffline: true,
  }
  const fail = () => { throw new Error('server-offline') }
  const server: TestServer = {
    map,
    stats,
    state,
    async get(key, signal) {
      stats.get++
      if (state.offline && state.failGetOffline) fail()
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'STORAGE_CANCELLED' })
      return map.has(key) ? map.get(key) : undefined
    },
    async set(key, value) {
      stats.set++
      if (state.offline) fail()
      map.set(key, value)
    },
    async del(key) {
      stats.del++
      if (state.offline) fail()
      map.delete(key)
    },
    async scan(prefix, cb) {
      stats.scan++
      if (state.offline) fail()
      if (state.hangScan) return new Promise<void>(() => { /* hang */ })
      for (const k of Array.from(map.keys()).sort()) {
        if (!k.startsWith(prefix) || state.hideScanKeys.has(k)) continue
        if (cb(k, map.get(k)) === false) return
      }
    },
    async clearPrefix(prefix) {
      stats.clearPrefix++
      if (state.offline) fail()
      for (const k of Array.from(map.keys())) if (k.startsWith(prefix)) map.delete(k)
    },
  }
  if (withCas) {
    server.putIfNewer = async (key, candidate) => {
      stats.cas++
      if (state.offline) fail()
      if (state.delayCasMs > 0) await sleep(state.delayCasMs)
      if (state.hideScanKeys.has(key)) state.hideScanKeys.delete(key)
      if (state.casRejectWith && state.casRejectWith.key === key) {
        const cur = state.casRejectWith.env
        state.casRejectWith = undefined
        map.set(key, cur)
        return { applied: false, current: decodeEnvelope(cur) }
      }
      const cur = map.has(key) ? map.get(key) : undefined
      if (cur === undefined) {
        map.set(key, candidate)
        return { applied: true }
      }
      const curEnv = decodeEnvelope(cur)
      if (compareEnvelope(candidate, curEnv) > 0) {
        map.set(key, candidate)
        return { applied: true }
      }
      return { applied: false, current: curEnv }
    }
  }
  return server
}

interface TestCache extends StorageBackend {
  map: Map<string, unknown>
  meta: StorageBackendMeta
  clears: string[]
}

function makeCache(opts: { type?: 'local' | 'indexed' | 'custom'; failSet?: (key: string) => boolean; ready?: Promise<boolean> } = {}): TestCache {
  const map = new Map<string, unknown>()
  const clears: string[] = []
  const cache: TestCache = {
    map,
    clears,
    meta: { ...(opts.type ? { type: opts.type } : {}) },
    ...(opts.ready ? { ready: opts.ready } : {}),
    async get(k) { return map.has(k) ? map.get(k) : undefined },
    async set(k, v) {
      if (opts.failSet?.(k)) {
        const e = new Error('quota exceeded')
        e.name = 'QuotaExceededError'
        throw e
      }
      map.set(k, v)
    },
    async del(k) { map.delete(k) },
    async scan(prefix, cb) {
      for (const k of Array.from(map.keys()).sort()) {
        if (k.startsWith(prefix) && cb(k, map.get(k)) === false) return
      }
    },
    async clearPrefix(prefix) {
      clears.push(prefix)
      for (const k of Array.from(map.keys())) if (k.startsWith(prefix)) map.delete(k)
    },
  }
  return cache
}

function metaVal(agentId: string, sessionId: string, extra: Partial<SessionMeta> = {}): SessionMeta {
  return { agentId, sessionId, createdAt: 1, lastAccessed: 2, bytes: 0, ...extra }
}

function mkStore(server: StorageBackend, cache: StorageBackend | 'memory', dbName: string, debounceMs = 0) {
  const cfg = createServerSyncStorage({ server, cache, dbName })
  return createSessionStore({ ...cfg, debounceMs })
}

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  const vectors = JSON.parse(readFileSync('tests/fixtures/sync-envelope-vectors.json', 'utf8')) as {
    compare: Array<{ name: string; a: unknown; b: unknown; expect: number }>
    strict: Array<{ name: string; raw: unknown; valid: boolean }>
  }

  console.log('[sec-153] A 信封纯函数表驱动 / 跨端共享向量')
  {
    for (const v of vectors.compare) {
      const sign = Math.sign(compareEnvelope(v.a as never, v.b as never))
      assert(sign === v.expect, `✓ compareEnvelope 向量:${v.name}`)
    }
    for (const v of vectors.strict) {
      assert(isStrictEnvelope(v.raw) === v.valid, `✓ isStrictEnvelope 向量:${v.name}`)
    }
    const legacyRaw = { __pgSync: 1, business: 'keep' }
    const dec = decodeEnvelope(legacyRaw)
    assert(dec.version === 0 && dec.updatedAt === 0 && dec.writer === 'legacy' && (dec.value as { business: string }).business === 'keep', '✓ 业务对象含 __pgSync:1(多余键)→ 按 legacy 裸值读出')
    const bad = decodeEnvelope({ __pgSync: 1, value: 'x', version: Number.POSITIVE_INFINITY, updatedAt: 1, writer: 'w' })
    assert(bad.writer === 'legacy' && bad.value !== undefined, '✓ 畸形信封(Infinity version)→ legacy 裸值不抛')
    const tomb = encodeTombstone({ version: 1, updatedAt: 5, writer: 'w' })
    const val = encodeEnvelope('x', { version: 1, updatedAt: 5, writer: 'w' })
    assert(compareEnvelope(tomb, val) > 0 && isStrictEnvelope(tomb), '✓ 墓碑信封合法且同版本优先于活值')
    assert(syncStateKey('x').includes('backup-state') && syncDeletionsKey('x').includes('deletions'), '✓ 本地状态/远端删除水印保留键命名')
  }

  console.log('[sec-153] B 启动空缓存灌入 / legacy 兼容 / 旧版不覆盖 / 首次写升级信封')
  {
    const server = makeServer()
    const db = 'sec153-b'
    const sid = 's1'
    const metaKey = encodeKey(db, 'ag', sid, '__meta__')
    const memKey = encodeKey(db, 'ag', sid, 'memory')
    const msgKey = encodeKey(db, 'ag', sid, 'messages')
    server.map.set(metaKey, encodeEnvelope(metaVal('ag', sid, { title: '远端会话' }), { version: 2, updatedAt: 2000, writer: 'remote' }))
    server.map.set(memKey, 'from-legacy') // legacy 裸值
    server.map.set(msgKey, encodeEnvelope([{ role: 'user', content: 'hi', timestamp: 1 }], { version: 1, updatedAt: 1500, writer: 'remote' }))
    const cache = makeCache()
    const store = mkStore(server, cache, db)
    assert((await store.ready) === true, '✓ 空缓存 ready 完成')
    const st = store.getStatus?.()
    assert(st?.sync === true && st?.remoteAvailable === true && st?.pendingSync === 0, '✓ 空缓存启动后 remoteAvailable=true 且不等待推送')
    const list = await store.listSessions('ag')
    assert(list.length === 1 && list[0].title === '远端会话', '✓ listSessions 可见服务端会话(空缓存灌入)')
    const loaded = await store.load('ag', sid)
    assert(loaded?.memory === 'from-legacy' && loaded?.messages?.length === 1, '✓ load 读到服务端 legacy 裸值与消息(不含 __pgSync)')
    assert((cache.map.get(memKey) as { __pgSync?: number })?.__pgSync === 1, '✓ 服务端 legacy 键写入本地缓存时归一化为信封')
    assert(loaded && !('__pgSync' in (loaded as unknown as Record<string, unknown>)), '✓ SessionStore 业务快照不含 __pgSync')
    // 首次写升级信封
    await store.save('ag', sid, { memory: 'upgraded' })
    await store.flush()
    await drainSessionStoreSync(store, 2000)
    const rawRemote = server.map.get(memKey)
    assert(isStrictEnvelope(rawRemote) && (rawRemote as { value: string }).value === 'upgraded' && (rawRemote as { writer: string }).writer !== 'legacy', '✓ 首次写升级为信封并覆盖远端 legacy 值')
    // 服务端旧版本不覆盖本地最新(本地新写离线 → 恢复)
    server.state.offline = true
    await store.save('ag', sid, { memory: 'local-newest' })
    await store.flush()
    await sleep(60)
    server.state.offline = false
    await drainSessionStoreSync(store, 2000)
    assert((await store.load('ag', sid))?.memory === 'local-newest', '✓ 服务端旧版本不覆盖本地最新记忆')
    assert((server.map.get(memKey) as { value: string }).value === 'local-newest', '✓ 本地最新记忆上传覆盖服务端旧版本')
    assert((store.getStatus?.()?.syncConflicts ?? 0) === 0, '✓ 本地更新不被计为冲突')
    store.dispose()
  }

  console.log('[sec-153] B2 服务端不可用/挂起:ready 有界走本地缓存 + 状态可观察')
  {
    const server = makeServer(false)
    const db = 'sec153-b2'
    const sid = 's1'
    const cache = makeCache()
    cache.map.set(encodeKey(db, 'ag', sid, '__meta__'), encodeEnvelope(metaVal('ag', sid), { version: 1, updatedAt: 100, writer: 'w' }))
    cache.map.set(encodeKey(db, 'ag', sid, 'memory'), encodeEnvelope('cached-local', { version: 1, updatedAt: 100, writer: 'w' }))
    server.state.hangScan = true
    const t0 = Date.now()
    const store = mkStore(server, cache, db)
    const ok = await store.ready
    const elapsed = Date.now() - t0
    assert(ok === true && elapsed < 2500, `✓ 服务端挂起 ready 在启动预算内 resolve(elapsed ${elapsed}ms)`)
    assert((await store.load('ag', sid))?.memory === 'cached-local', '✓ 服务端挂起时本地缓存数据正常加载')
    const st = store.getStatus?.()
    assert(st?.remoteAvailable === false && !!st?.lastError, '✓ 服务端挂起 → remoteAvailable=false + lastError 可见')
    store.dispose()
    await sleep(50)
  }

  console.log('[sec-153] C 离线写队列持久化 / 重建恢复 / 保留键隐藏 / 本地独有回传')
  {
    const server = makeServer()
    const db = 'sec153-c'
    const cache = makeCache()
    const cfgC = createServerSyncStorage({ server, cache, dbName: db })
    const s1 = createSessionStore({ ...cfgC, debounceMs: 0 })
    await s1.ready
    const sid = await s1.createSession('ag', 'queue')
    await s1.save('ag', sid, { memory: 'v1' })
    await s1.flush()
    await drainSessionStoreSync(s1, 2000)
    server.state.offline = true
    await s1.save('ag', sid, { memory: 'offline-new' })
    await s1.flush()
    await sleep(160)
    assert((s1.getStatus?.()?.pendingSync ?? 0) >= 1, '✓ 离线写入产生待推送队列')
    const st1 = s1.getStatus?.()
    assert(st1?.remoteAvailable === false && !!st1?.lastError, '✓ 离线失败状态可见')
    assert((await s1.load('ag', sid))?.memory === 'offline-new', '✓ 离线写本地读立即返回新值')
    const memKey = encodeKey(db, 'ag', sid, 'memory')
    assert((server.map.get(memKey) as { value: string }).value === 'v1', '✓ 离线期间服务端仍为旧值')
    s1.dispose()
    // 离线期间本地独有有效键(未上传过)→ 重建后应回传
    const localOnlyKey = encodeKey(db, 'ag', 'only-local', 'memory')
    cache.map.set(localOnlyKey, encodeEnvelope('local-only-val', { version: 1, updatedAt: 5000, writer: 'w' }))
    server.state.offline = false
    const s2 = mkStore(server, cache, db)
    await s2.ready
    assert((await s2.load('ag', sid))?.memory === 'offline-new', '✓ 重建实例从本地缓存读回离线值')
    await drainSessionStoreSync(s2, 2000)
    const st2 = s2.getStatus?.()
    assert(st2?.pendingSync === 0 && (server.map.get(memKey) as { value: string }).value === 'offline-new', '✓ 重建后持久化队列补推成功(pendingSync=0)')
    assert((server.map.get(localOnlyKey) as { value: string } | undefined)?.value === 'local-only-val', '✓ 本地独有键启动合并后补队列回传服务端')
    assert(st2?.lastSyncAt !== undefined && st2?.remoteAvailable === true, '✓ 同步成功更新 lastSyncAt/remoteAvailable')
    // 保留键隐藏于业务 get/scan/listSessions
    const rawKeys: string[] = []
    const cfgBackend = cfgC.backend as StorageBackend
    await cfgBackend.ready
    assert((await cfgBackend.get(syncStateKey(db))) === undefined, '✓ 业务 get 不暴露本地保留状态键')
    await cfgBackend.scan('v:1::', (k) => { rawKeys.push(k) })
    assert(!rawKeys.some((k) => k.startsWith('v:1::__pg_sync__::')), '✓ 业务 scan 不暴露同步保留键')
    const list = await s2.listSessions('ag')
    assert(list.length === 1 && list[0].sessionId === sid, '✓ 保留键不出现在 listSessions')
    s2.dispose()
  }

  console.log('[sec-153] D 远端新版本采纳 / 冲突计数与 debugLogs / 无 CAS 回退')
  {
    const server = makeServer(false)
    const db = 'sec153-d'
    const cache = makeCache()
    const store = mkStore(server, cache, db)
    await store.ready
    const sid = await store.createSession('ag')
    await store.save('ag', sid, { memory: 'v1' })
    await store.flush()
    await drainSessionStoreSync(store, 2000)
    const memKey = encodeKey(db, 'ag', sid, 'memory')
    // 无 pending 时远端更新 → 采纳 + lastPullAt
    const cur = decodeEnvelope(server.map.get(memKey))
    server.map.set(memKey, encodeEnvelope('remote-adopted', { version: cur.version + 1, updatedAt: cur.updatedAt + 1000, writer: 'other' }))
    const beforePull = store.getStatus?.()?.lastPullAt
    await drainSessionStoreSync(store, 2000)
    const st = store.getStatus?.()
    assert((await store.load('ag', sid))?.memory === 'remote-adopted', '✓ 远端更新版本被采纳')
    assert(st?.lastPullAt !== undefined && st?.lastPullAt !== beforePull, '✓ 采纳远端更新刷新 lastPullAt')
    assert((st?.syncConflicts ?? 0) === 0, '✓ 无本地待推送的远端更新不计冲突')
    // 冲突:离线写本地 pending,服务端随后有更新版本
    const debugLogs: Array<{ stage: string; [k: string]: unknown }> = []
    subscribeSessionStoreDebug(store, (e) => debugLogs.push(e))
    server.state.offline = true
    await store.save('ag', sid, { memory: 'local-pending' })
    await store.flush()
    await sleep(30)
    const localEnv = decodeEnvelope(cache.map.get(memKey))
    server.map.set(memKey, encodeEnvelope('remote-wins', { version: localEnv.version + 1, updatedAt: localEnv.updatedAt + 1000, writer: 'other' }))
    server.state.offline = false
    await drainSessionStoreSync(store, 2000)
    const stConflict = store.getStatus?.()
    assert((await store.load('ag', sid))?.memory === 'remote-wins', '✓ 冲突时采纳远端较新版本')
    assert((stConflict?.syncConflicts ?? 0) === 1, '✓ 本地待推送被取代计 syncConflicts')
    assert(stConflict?.pendingSync === 0, '✓ 被取代的旧待推送被清理')
    assert(debugLogs.some((l) => l.stage === 'storage_sync_conflict'), '✓ 冲突留痕 debugLogs stage=storage_sync_conflict')
    store.dispose()
    // 无 CAS 回退:拉取 scan 看不到远端更新,但推送 get 读到更新版本 → 不覆盖
    const server2 = makeServer(false)
    const db2 = 'sec153-d2'
    const cache2 = makeCache()
    const s2 = mkStore(server2, cache2, db2)
    await s2.ready
    const sid2 = await s2.createSession('ag')
    await s2.save('ag', sid2, { memory: 'v1' })
    await s2.flush()
    await drainSessionStoreSync(s2, 2000)
    const k2 = encodeKey(db2, 'ag', sid2, 'memory')
    const env2 = decodeEnvelope(server2.map.get(k2))
    const remoteNewer = encodeEnvelope('no-cas-remote', { version: env2.version + 1, updatedAt: env2.updatedAt + 1000, writer: 'other' })
    server2.map.set(k2, remoteNewer)
    server2.state.hideScanKeys.add(k2) // 拉取 scan 看不到 → 走推送路径
    server2.state.offline = true
    await s2.save('ag', sid2, { memory: 'local-older' })
    await s2.flush()
    await sleep(20)
    // 让推送时 get 读到新版(online 但 scan 仍隐藏)
    server2.state.offline = false
    await drainSessionStoreSync(s2, 2000)
    assert((await s2.load('ag', sid2))?.memory === 'no-cas-remote', '✓ 无 CAS 远端回退 get→compare→set 不覆盖更新版本')
    assert((server2.map.get(k2) as { value: string }).value === 'no-cas-remote' && (s2.getStatus?.()?.syncConflicts ?? 0) >= 1, '✓ 无 CAS 冲突采纳远端并计数')
    s2.dispose()
  }

  console.log('[sec-153] E 删除水印多端防复活 / 水印后新写保留 / 墓碑')
  {
    const server = makeServer()
    const db = 'sec153-e'
    const cacheB = makeCache()
    const sB = mkStore(server, cacheB, db)
    await sB.ready
    const sid = await sB.createSession('ag')
    await sB.save('ag', sid, { memory: 'v1' })
    await sB.flush()
    await drainSessionStoreSync(sB, 2000)
    const cacheA = makeCache()
    const sA = mkStore(server, cacheA, db)
    await sA.ready
    assert((await sA.load('ag', sid))?.memory === 'v1', '✓ 设备 A 初始同步到 v1')
    sA.dispose()
    await sB.deleteSession('ag', sid)
    await drainSessionStoreSync(sB, 2000)
    assert(server.map.has(syncDeletionsKey(db)), '✓ clearPrefix 上传远端删除水印保留键')
    assert((await sB.listSessions('ag')).length === 0, '✓ 删除后本地列表为空')
    // A 旧缓存上线 → 过滤旧副本且不回传
    const oldSetCount = server.stats.set
    const oldGetCount = server.stats.get
    const sA2 = mkStore(server, cacheA, db)
    await sA2.ready
    assert((await sA2.listSessions('ag')).length === 0, '✓ 设备 A 旧缓存上线不复活已删会话')
    assert((await sA2.load('ag', sid)) === undefined, '✓ 被水印覆盖的旧副本读取为 undefined')
    const localOldKey = encodeKey(db, 'ag', sid, 'memory')
    assert(!cacheA.map.has(localOldKey), '✓ 水印过滤删除本地旧副本')
    await drainSessionStoreSync(sA2, 2000)
    assert(server.stats.set === oldSetCount || server.stats.set - oldSetCount <= 1, `✓ A 上线不回传被删旧数据(server.set +${server.stats.set - oldSetCount})`)
    assert(server.stats.get > oldGetCount, '✓ A 启动拉取有远端交互')
    // 水印之后新写保留
    const sidNew = await sB.createSession('ag', 'reborn')
    await sB.save('ag', sidNew, { memory: 'after-watermark' })
    await sB.flush()
    await drainSessionStoreSync(sB, 2000)
    const sA3 = mkStore(server, makeCache(), db)
    await sA3.ready
    assert((await sA3.load('ag', sidNew))?.memory === 'after-watermark', '✓ 水印之后的新写入保留并被新端读取')
    sB.dispose(); sA2.dispose(); sA3.dispose()
    // 墓碑 del
    const dbT = 'sec153-e2'
    const cacheT = makeCache()
    const cfgT = createServerSyncStorage({ server, cache: cacheT, dbName: dbT })
    const cfgBackendT = cfgT.backend as StorageBackend
    const sT = createSessionStore({ ...cfgT, debounceMs: 0 })
    await sT.ready
    const sidT = await sT.createSession('ag')
    await sT.save('ag', sidT, { memory: 'alive' })
    await sT.flush()
    await drainSessionStoreSync(sT, 2000)
    const memKey = encodeKey(dbT, 'ag', sidT, 'memory')
    await cfgBackendT.del(memKey)
    await drainSessionStoreSync(sT, 2000)
    const tombRaw = server.map.get(memKey)
    assert(isStrictEnvelope(tombRaw) && (tombRaw as { deleted?: boolean }).deleted === true, '✓ del 写入远端墓碑信封')
    assert((await cfgBackendT.get(memKey)) === undefined, '✓ 墓碑业务读返回 undefined')
    sT.dispose()
  }

  console.log('[sec-153] F CAS 并发条件写(推送期间本地新写不丢)')
  {
    const server = makeServer(true)
    const db = 'sec153-f'
    const cache = makeCache()
    const store = mkStore(server, cache, db)
    await store.ready
    const sid = await store.createSession('ag')
    const memKey = encodeKey(db, 'ag', sid, 'memory')
    await store.save('ag', sid, { memory: 'v1' })
    await store.flush()
    server.state.delayCasMs = 60
    const draining = drainSessionStoreSync(store, 3000)
    await sleep(15)
    // CAS 往返期间本地写新值
    await store.save('ag', sid, { memory: 'v2' })
    await store.flush()
    await draining
    const st = store.getStatus?.()
    assert((await store.load('ag', sid))?.memory === 'v2', '✓ CAS 在途期间本地写不丢失')
    assert((server.map.get(memKey) as { value: string }).value === 'v2', '✓ 最终推送值为最新本地写 v2')
    assert(st?.pendingSync === 0, '✓ 并发写后 pending 清空(不按 key 清空新 op)')
    assert(server.stats.cas >= 2, `✓ 使用 putIfNewer CAS(stats.cas=${server.stats.cas})`)
    // CAS 被拒当前更新 → 采纳 current + 冲突计数
    server.state.delayCasMs = 0
    await store.save('ag', sid, { memory: 'local-to-reject' })
    await store.flush()
    const localEnv = decodeEnvelope(cache.map.get(memKey))
    const newer = encodeEnvelope('cas-current-wins', { version: localEnv.version + 2, updatedAt: localEnv.updatedAt + 1000, writer: 'other' })
    server.state.hideScanKeys.add(memKey) // 拉取阶段先看不到，留给 CAS 拒绝返回 current
    server.state.casRejectWith = { key: memKey, env: newer }
    await drainSessionStoreSync(store, 2000)
    const st2 = store.getStatus?.()
    assert((await store.load('ag', sid))?.memory === 'cas-current-wins', '✓ CAS 拒绝返回 current → 采纳远端较新版本')
    assert((st2?.syncConflicts ?? 0) >= 1 && st2?.pendingSync === 0, '✓ CAS 拒绝冲突计数 + 清理旧 pending')
    store.dispose()
  }

  console.log('[sec-153] G SyncedControl: strict 读/损坏检测/loadFallback no-op/setPrimaryOnly/clearPrefixPrimaryOnly/dispose')
  {
    const server = makeServer()
    const db = 'sec153-g'
    const fake = new Map<string, string>()
    const storage = {
      get length() { return fake.size },
      key(i: number) { return Array.from(fake.keys())[i] ?? null },
      getItem(k: string) { return fake.has(k) ? fake.get(k)! : null },
      setItem(k: string, v: string) { fake.set(k, v) },
      removeItem(k: string) { fake.delete(k) },
      clear() { fake.clear() },
    } as unknown as Storage
    const cache = createWebStorageBackend(storage)
    const cfg = createServerSyncStorage({ server, cache, dbName: db })
    const store = createSessionStore({ ...cfg, debounceMs: 0 })
    await store.ready
    const sid = await store.createSession('ag')
    await store.save('ag', sid, { memory: 'strict-val' })
    await store.flush()
    await drainSessionStoreSync(store, 2000)
    const loaded = await store.load('ag', sid)
    assert(loaded?.memory === 'strict-val' && !('__pgSync' in (loaded as unknown as Record<string, unknown>)), '✓ strictGetter 解包信封无泄漏')
    const metaKey = encodeKey(db, 'ag', sid, '__meta__')
    const rawMeta = JSON.parse(fake.get(metaKey)!) as { __pgSync: number }
    assert(rawMeta.__pgSync === 1, '✓ 本地缓存物理值为信封')
    // setPrimaryOnly:不 bump version/updatedAt、不入队
    const ctl = getSyncedControl(cfg.backend)!
    const beforePending = store.getStatus?.()?.pendingSync ?? 0
    const beforeSet = server.stats.set
    await ctl.setPrimaryOnly(metaKey, metaVal('ag', sid, { lastAccessed: 9999 }))
    const rawMeta2 = JSON.parse(fake.get(metaKey)!) as { version: number; updatedAt: number; value: { lastAccessed: number } }
    assert(rawMeta2.version === rawMeta.version && rawMeta2.updatedAt === (rawMeta as unknown as { updatedAt: number }).updatedAt && rawMeta2.value.lastAccessed === 9999, '✓ setPrimaryOnly 信封化保留版本元数据(不 bump version/updatedAt)')
    await sleep(120)
    assert((store.getStatus?.()?.pendingSync ?? 0) === beforePending && server.stats.set === beforeSet, '✓ setPrimaryOnly 不入队不触远端')
    // loadFallback no-op
    const beforeGet = server.stats.get
    const fb = await ctl.loadFallback('x', 'y')
    assert(fb === undefined && server.stats.get === beforeGet, '✓ server-sync loadFallback 恒 no-op(不触远端)')
    // 损坏记录仍抛错(strict)
    fake.set(metaKey, '{broken-json')
    let corruptErr = false
    try { await store.load('ag', sid) } catch (e) { corruptErr = String((e as Error).message).includes('损坏') }
    assert(corruptErr, '✓ 本地记录损坏 strict 读仍抛 CorruptRecordError')
    // 恢复 meta 以便后续 clearPrefix
    fake.set(metaKey, JSON.stringify(rawMeta2))
    // clearPrefixPrimaryOnly 只清本地不写水印不触远端
    const sessionPrefix = encodeKey(db, 'ag', sid, '__meta__').slice(0, -('__meta__'.length))
    const clearBefore = server.stats.clearPrefix
    const setBefore = server.stats.set
    await ctl.clearPrefixPrimaryOnly(sessionPrefix)
    assert(!fake.has(metaKey), '✓ clearPrefixPrimaryOnly 清本地缓存前缀')
    assert(server.stats.clearPrefix === clearBefore && server.stats.set === setBefore && !server.map.has(syncDeletionsKey(db)), '✓ clearPrefixPrimaryOnly 不写水印/不触远端')
    // 含待推送会话受保护
    server.state.offline = true
    const sid2 = await store.createSession('ag')
    await store.save('ag', sid2, { memory: 'pending-protected' })
    await store.flush()
    await sleep(20)
    const sp2 = encodeKey(db, 'ag', sid2, '__meta__').slice(0, -('__meta__'.length))
    const pendingBefore = store.getStatus?.()?.pendingSync ?? 0
    await ctl.clearPrefixPrimaryOnly(sp2)
    assert(pendingBefore >= 1 && fake.has(encodeKey(db, 'ag', sid2, 'memory')), '✓ 含待推送会话不被 clearPrefixPrimaryOnly 淘汰')
    // dispose 清 timer/拒绝新调度
    store.dispose()
    const statsAfterDispose = { set: server.stats.set, get: server.stats.get, cas: server.stats.cas }
    await sleep(150)
    assert(server.stats.set === statsAfterDispose.set && server.stats.get === statsAfterDispose.get && server.stats.cas === statsAfterDispose.cas, '✓ dispose 后无重试/推送 timer 触发远端请求')
  }

  console.log('[sec-153] H 缓存容量管理:LRU 淘汰/保护/配额容错/超大按需/降级/状态')
  {
    const server = makeServer()
    const db = 'sec153-h'
    const cache = makeCache({ type: 'local' })
    const cfg = createServerSyncStorage({ server, cache, dbName: db })
    const backend = cfg.backend as StorageBackend
    await backend.ready
    const big = 'x'.repeat(2 * 1024 * 1024)
    const setSession = async (sid: string, la: number, val: string) => {
      await backend.set(encodeKey(db, 'ag', sid, '__meta__'), metaVal('ag', sid, { lastAccessed: la }))
      await backend.set(encodeKey(db, 'ag', sid, 'memory'), val)
    }
    await setSession('A', 1000, big)
    await setSession('B', 5000, big)
    await sleep(180) // 让 push(80ms)+cacheManage(100ms) 落定
    const st1 = backend.ready ? (await backend.ready, (getSyncedControl(backend) as { syncStatus: () => { cacheBytes?: number; cacheLimit?: number } }).syncStatus()) : undefined
    const cacheLimit = 4 * 1024 * 1024
    assert(st1?.cacheLimit === cacheLimit && (st1?.cacheBytes ?? 0) > 0, '✓ status 暴露 cacheBytes/cacheLimit(local=4MB)')
    // 离线写 C 进入 pending,保护不被淘汰
    server.state.offline = true
    await setSession('C', 100, 'pending-small')
    await sleep(180)
    const hasA = cache.map.has(encodeKey(db, 'ag', 'A', 'memory'))
    const hasB = cache.map.has(encodeKey(db, 'ag', 'B', 'memory'))
    const hasC = cache.map.has(encodeKey(db, 'ag', 'C', 'memory'))
    const st2 = (getSyncedControl(backend) as unknown as { syncStatus: () => { cacheBytes: number; cacheLimit: number } }).syncStatus()
    assert(!hasA && hasB, '✓ 超 90% 预算按 lastAccessed LRU 淘汰最旧会话 A,保留最新 B')
    assert(hasC, '✓ 含待推送的会话 C 不被缓存淘汰')
    assert(st2.cacheBytes <= st2.cacheLimit * 0.7 + 1024, `✓ 淘汰到低水位以下(cacheBytes=${st2.cacheBytes})`)
    assert(!server.map.has(syncDeletionsKey(db)), '✓ 缓存淘汰不写删除水印(不删服务端)')
    assert(server.stats.clearPrefix === 0, '✓ 缓存淘汰不调用远端 clearPrefix')
    server.state.offline = false
    await sleep(80)
    // 配额错误合并逐键容错:失败键跳过记 lastError,其他会话可读
    const dbQ = 'sec153-hq'
    const serverQ = makeServer()
    const sidQ = 'q1', sidR = 'r1'
    serverQ.map.set(encodeKey(dbQ, 'ag', sidQ, '__meta__'), encodeEnvelope(metaVal('ag', sidQ), { version: 1, updatedAt: 100, writer: 'w' }))
    serverQ.map.set(encodeKey(dbQ, 'ag', sidQ, 'memory'), encodeEnvelope('q-val', { version: 2, updatedAt: 200, writer: 'w' }))
    serverQ.map.set(encodeKey(dbQ, 'ag', sidR, '__meta__'), encodeEnvelope(metaVal('ag', sidR), { version: 1, updatedAt: 100, writer: 'w' }))
    serverQ.map.set(encodeKey(dbQ, 'ag', sidR, 'memory'), encodeEnvelope('r-val', { version: 1, updatedAt: 100, writer: 'w' }))
    const failKey = encodeKey(dbQ, 'ag', sidQ, 'memory')
    const cacheQ = makeCache({ failSet: (k) => k === failKey })
    const sQ = mkStore(serverQ, cacheQ, dbQ)
    const readyQ = await sQ.ready
    assert(readyQ === true && !!sQ.getStatus?.()?.lastError, '✓ 合并本地写配额错误:跳过该键并记 lastError,ready 仍完成')
    assert((await sQ.load('ag', sidR))?.memory === 'r-val', '✓ 配额错误不影响其他会话读取')
    assert(!cacheQ.map.has(failKey), '✓ 配额失败键未写入(跳过)')
    sQ.dispose()
    // 超大单会话不缓存,在线按需读取,离线显式报错不覆盖
    const dbH = 'sec153-hh'
    const serverH = makeServer()
    const huge = 'y'.repeat(5 * 1024 * 1024)
    const sidH = 'huge'
    serverH.map.set(encodeKey(dbH, 'ag', sidH, '__meta__'), encodeEnvelope(metaVal('ag', sidH), { version: 1, updatedAt: 1000, writer: 'w' }))
    serverH.map.set(encodeKey(dbH, 'ag', sidH, 'memory'), encodeEnvelope(huge, { version: 1, updatedAt: 1000, writer: 'w' }))
    const cacheH = makeCache({ type: 'local' })
    const sH = mkStore(serverH, cacheH, dbH)
    await sH.ready
    assert(!cacheH.map.has(encodeKey(dbH, 'ag', sidH, 'memory')) && (await sH.listSessions('ag')).length === 0, '✓ 超过缓存预算的单会话不缓存快照')
    const onlineSnap = await sH.load('ag', sidH)
    assert(onlineSnap?.memory?.length === huge.length, '✓ 超大单会话在线按需读取成功')
    serverH.state.offline = true
    let missErr = ''
    try { await sH.load('ag', sidH) } catch (e) { missErr = String((e as Error).message) }
    assert(missErr.includes('缓存未命中且服务端不可用'), `✓ 超大单会话离线显式报缓存不可用(${missErr.slice(0, 40)})`)
    sH.dispose()
    // 缓存初始化失败降级 memory + degraded
    const serverD = makeServer(false)
    const badCache = makeCache({ ready: Promise.resolve(false) })
    const sD = createSessionStore({ ...createServerSyncStorage({ server: serverD, cache: badCache, dbName: 'sec153-hd' }), debounceMs: 0 })
    const readyD = await sD.ready
    const stD = sD.getStatus?.()
    assert(readyD === false && stD?.degraded === true && !!stD?.lastError, '✓ cache 初始化失败降级 memory:ready=false/degraded=true/lastError')
    const sidD = await sD.createSession('ag')
    await sD.save('ag', sidD, { memory: 'after-degrade' })
    await sD.flush()
    assert((await sD.load('ag', sidD))?.memory === 'after-degrade', '✓ 降级内存后仍可读写')
    sD.dispose()
    // 队列状态持久化失败:更新 lastError/留痕,但不丢内存队列,推送仍成功
    const dbP = 'sec153-hp'
    const serverP = makeServer(false)
    const cacheP = makeCache({ failSet: (k) => k === syncStateKey(dbP) })
    const sP = mkStore(serverP, cacheP, dbP)
    await sP.ready
    const sidP = await sP.createSession('ag')
    await sP.save('ag', sidP, { memory: 'persist-failed-but-push' })
    await sP.flush()
    assert(!!sP.getStatus?.()?.lastError, '✓ 队列持久化失败更新 lastError(不静默)')
    await drainSessionStoreSync(sP, 2000)
    await sleep(50)
    assert((sP.getStatus?.()?.pendingSync ?? 0) === 0 && (serverP.map.get(encodeKey(dbP, 'ag', sidP, 'memory')) as { value: string } | undefined)?.value === 'persist-failed-but-push', '✓ 队列持久化失败不丢内存队列,仍完成推送')
    sP.dispose()
  }

  console.log('[sec-153] I 本地缓存隔离 / Node 无 localStorage / local-first 零变化 / 旧原型数据不泄漏')
  {
    // 默认 indexed 不可用时降级 memory(selftest Node 无 indexedDB)
    const server = makeServer(false)
    const storeNode = createSessionStore({ ...createServerSyncStorage({ server, dbName: 'sec153-i' }), debounceMs: 0 })
    await storeNode.ready
    const stNode = storeNode.getStatus?.()
    assert(stNode?.degraded === true, '✓ Node 无 indexedDB:默认 indexed 缓存降级 memory(degraded=true)')
    const sidN = await storeNode.createSession('ag')
    await storeNode.save('ag', sidN, { memory: 'node-ok' })
    await storeNode.flush()
    assert((await storeNode.load('ag', sidN))?.memory === 'node-ok', '✓ Node 无浏览器 API 下 server-sync 正常读写(cache 降级内存)')
    storeNode.dispose()
    // Node 显式 cache:'memory' 无降级
    const sMem = mkStore(server, 'memory', 'sec153-im')
    const rMem = await sMem.ready
    assert(rMem === true && sMem.getStatus?.()?.degraded === false && sMem.getStatus?.()?.cacheLimit === undefined, '✓ cache:"memory" 正常启动且不限额(cacheLimit 省略)')
    sMem.dispose()
    // 本地命名空间隔离(local-first 与 server-sync 同 dbName 共用 localStorage 不互读)
    const fake = new Map<string, string>()
    const fakeStorage = {
      get length() { return fake.size },
      key(i: number) { return Array.from(fake.keys())[i] ?? null },
      getItem(k: string) { return fake.has(k) ? fake.get(k)! : null },
      setItem(k: string, v: string) { fake.set(k, v) },
      removeItem(k: string) { fake.delete(k) },
      clear() { fake.clear() },
    } as unknown as Storage
    const prevLS = (globalThis as { localStorage?: Storage }).localStorage
    ;(globalThis as { localStorage?: Storage }).localStorage = fakeStorage
    try {
      const dbIso = 'sec153-iso'
      const lf = createSessionStore({ backend: 'local', dbName: dbIso, debounceMs: 0 })
      await lf.ready
      const sidLf = await lf.createSession('ag')
      await lf.save('ag', sidLf, { memory: 'local-first-val' })
      await lf.flush()
      lf.dispose()
      // 旧原型缓存键(模拟历史 __memsync 数据)不应被读取
      fakeStorage.setItem('page-agent-memory-sync-demo::sf-cache::v:1::' + dbIso + '::ag::legacy::memory', JSON.stringify({ __memsync: 1, value: 'old-proto' }))
      const ss = createSessionStore({ ...createServerSyncStorage({ server, cache: 'local', dbName: dbIso }), debounceMs: 0 })
      await ss.ready
      assert((await ss.listSessions('ag')).length === 0, '✓ 同 dbName 下 server-sync 不读取 local-first/旧原型数据')
      const ssSid = await ss.createSession('ag')
      await ss.save('ag', ssSid, { memory: 'backup-val' })
      await ss.flush()
      await drainSessionStoreSync(ss, 2000)
      const keys = Array.from(fake.keys())
      assert(keys.some((k) => k.startsWith('v:1::' + dbIso + '::')) && keys.some((k) => k.startsWith('__pg_sync_cache__::')), '✓ server-sync 本地缓存物理命名空间独立前缀(不与 local-first 冲突)')
      const rawBackup = JSON.parse(fake.get(`__pg_sync_cache__::v:1::${dbIso}::ag::${ssSid}::memory`)!) as { __pgSync?: number }
      assert(rawBackup.__pgSync === 1, '✓ server-sync 本地信封只存隔离命名空间')
      ss.dispose()
      // 普通 local-first createSyncedBackend 无新字段、无信封
      const mirror = createMemoryBackend()
      const primary = createMemoryBackend()
      const { createSyncedBackend } = await import('../../backends/storage')
      const lf2 = createSessionStore({ backend: createSyncedBackend({ primary, mirror, dbName: 'sec153-lf' }), dbName: 'sec153-lf', debounceMs: 0 })
      await lf2.ready
      const sid2 = await lf2.createSession('ag')
      await lf2.save('ag', sid2, { memory: 'lf' })
      await lf2.flush()
      await drainSessionStoreSync(lf2, 500)
      const st2 = lf2.getStatus?.()!
      assert(st2.sync === true && !('remoteAvailable' in st2) && !('cacheBytes' in st2) && !('syncConflicts' in st2), '✓ local-first 状态无 server-sync 新字段(零变化)')
      const lfRaw = await primary.get(encodeKey('sec153-lf', 'ag', sid2, 'memory'))
      assert(lfRaw === 'lf', '✓ local-first 数据格式仍为裸值无信封')
      lf2.dispose()
    } finally {
      if (prevLS === undefined) delete (globalThis as { localStorage?: Storage }).localStorage
      else (globalThis as { localStorage?: Storage }).localStorage = prevLS
    }
  }

  console.log('[sec-153] J 自动退避重试恢复:拉取+推送双向')
  {
    const server = makeServer(false)
    const db = 'sec153-j'
    const cache = makeCache()
    server.state.offline = true
    const store = mkStore(server, cache, db)
    await store.ready
    const sid = await store.createSession('ag')
    await store.save('ag', sid, { memory: 'offline-later' })
    await store.flush()
    await sleep(180)
    assert((store.getStatus?.()?.pendingSync ?? 0) >= 1, '✓ 离线写入待推送')
    // 同时远端出现新会话(恢复后自动重试应拉取+推送)
    const sidRemote = 'remote-added'
    const remoteKey = encodeKey(db, 'ag', sidRemote, 'memory')
    server.map.set(remoteKey, encodeEnvelope('remote-added-val', { version: 1, updatedAt: Date.now() + 100, writer: 'other' }))
    server.state.offline = false
    let recovered = false
    const t0 = Date.now()
    while (Date.now() - t0 < 4500) {
      await sleep(150)
      const st = store.getStatus?.()
      const memRaw = server.map.get(encodeKey(db, 'ag', sid, 'memory')) as { value?: string } | undefined
      if ((st?.pendingSync ?? 1) === 0 && memRaw?.value === 'offline-later') { recovered = true; break }
    }
    assert(recovered, '✓ 恢复连通后自动退避重试完成推送(pendingSync=0)')
    assert((await store.load('ag', sid))?.memory === 'offline-later', '✓ 自动重试后本地值保留')
    assert(cache.map.has(remoteKey), '✓ 自动重试同时拉取服务端新增数据(双向)')
    store.dispose()
  }
}
