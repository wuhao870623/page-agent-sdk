// server-backup-sync e2e(4.35.0):
// - createChatSdk + createServerSyncStorage:空缓存从服务端灌入 / 离线写→恢复补同步 / inspect().storage 新字段
// - 版本防覆盖:服务端旧版不覆盖本地新记忆;服务端新版重载生效;flushStorage({sync:true}) 双向有界不 reject
// - HTTP StorageBackend + server-file-storage CAS 原子条件写(真实临时 HTTP 服务)
// - 跨端共享信封向量(TS 客户端 / JS 服务端一致) + 无缓存直连 createHttpStorageBackend
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setupEnv, createAssert, MIN_CAPS, createChatSdk, createMemoryBackend } from './_helpers.mjs'
import { stubModel } from './_stub-model.mjs'
import {
  createServerSyncStorage,
  createHttpStorageBackend,
  createSessionStore,
  createSyncedBackend,
} from '../../dist/page-agent-sdk.js'
import {
  startServerFileStorage,
  isStrictEnvelope as jsIsStrictEnvelope,
  compareEnvelope as jsCompareEnvelope,
} from '../../examples/node/server-file-storage.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CAPS = { ...MIN_CAPS, memory: true }
const env = (value, version, updatedAt, writer = 'w', extra = {}) => ({ __pgSync: 1, value, version, updatedAt, writer, ...extra })
const tomb = (version, updatedAt, writer = 'w') => ({ __pgSync: 1, version, updatedAt, writer, deleted: true })

function makeServer(withCas = true) {
  const map = new Map()
  const stats = { get: 0, set: 0, scan: 0, clearPrefix: 0, cas: 0 }
  const state = { offline: false }
  const mem = createMemoryBackend()
  const server = {
    map, stats, state,
    async get(key, signal) {
      stats.get++
      if (state.offline) throw new Error('server-offline')
      return map.has(key) ? map.get(key) : undefined
    },
    async set(key, value) {
      stats.set++
      if (state.offline) throw new Error('server-offline')
      map.set(key, value)
    },
    async del(key) {
      if (state.offline) throw new Error('server-offline')
      map.delete(key)
    },
    async scan(prefix, cb) {
      stats.scan++
      if (state.offline) throw new Error('server-offline')
      for (const k of Array.from(map.keys()).sort()) {
        if (k.startsWith(prefix) && cb(k, map.get(k)) === false) return
      }
    },
    async clearPrefix(prefix) {
      stats.clearPrefix++
      if (state.offline) throw new Error('server-offline')
      for (const k of Array.from(map.keys())) if (k.startsWith(prefix)) map.delete(k)
    },
  }
  if (withCas) {
    server.putIfNewer = async (key, candidate) => {
      stats.cas++
      if (state.offline) throw new Error('server-offline')
      const raw = map.has(key) ? map.get(key) : undefined
      if (raw === undefined) { map.set(key, candidate); return { applied: true } }
      const cur = jsIsStrictEnvelope(raw) ? raw : { __pgSync: 1, value: raw, version: 0, updatedAt: 0, writer: 'legacy' }
      if (jsCompareEnvelope(candidate, cur) > 0) { map.set(key, candidate); return { applied: true } }
      return { applied: false, current: cur }
    }
  }
  void mem
  return server
}

function makeMemCache() {
  return createMemoryBackend()
}

export async function run() {
  setupEnv()
  const ctx = createAssert(); const { assert } = ctx

  console.log('[e2e:server-backup-sync] 跨端信封向量(TS/JS 一致) + 入口校验')
  {
    const vectors = JSON.parse(await readFile('tests/fixtures/sync-envelope-vectors.json', 'utf8'))
    for (const v of vectors.compare) {
      const sign = Math.sign(jsCompareEnvelope(v.a, v.b))
      assert(sign === v.expect, `✓ JS 服务端 compareEnvelope 与共享向量一致:${v.name}`)
    }
    for (const v of vectors.strict) {
      assert(jsIsStrictEnvelope(v.raw) === v.valid, `✓ JS 服务端 isStrictEnvelope 与共享向量一致:${v.name}`)
    }
    let bad = false
    try { createServerSyncStorage({ server: {} }) } catch (e) { bad = e instanceof TypeError }
    assert(bad, '✓ createServerSyncStorage 非法 server → TypeError')
    let badDb = false
    try { createServerSyncStorage({ server: makeServer(), dbName: 'a::b' }) } catch (e) { badDb = e instanceof TypeError }
    assert(badDb, '✓ createServerSyncStorage dbName 含 "::" → TypeError')
  }

  console.log('[e2e:server-backup-sync] 空缓存启动从服务端灌入(会话/记忆/消息) + inspect().storage 新字段')
  {
    const id = 'e2e-sbs-empty'
    const sid = 'sid-server-1'
    const db = 'e2e-sbs-empty'
    const server = makeServer()
    server.map.set(`v:1::${db}::${id}::${sid}::__meta__`, env({ agentId: id, sessionId: sid, createdAt: 1, lastAccessed: 2, bytes: 16, title: '服务端会话' }, 2, 2000, 'server'))
    server.map.set(`v:1::${db}::${id}::${sid}::memory`, env('SERVER_MEM', 1, 1500, 'server'))
    server.map.set(`v:1::${db}::${id}::${sid}::messages`, env([{ role: 'user', content: 'SERVER_MSG', timestamp: 1 }], 1, 1500, 'server'))
    const cache = makeMemCache()
    const sdk = createChatSdk({
      ui: false, id,
      session: { id: sid },
      storage: createServerSyncStorage({ server, cache, dbName: db }),
      llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: CAPS,
    })
    await sdk.mount()
    assert(sdk.sessionId === sid, '✓ 空缓存启动显式 session.id 可从服务端灌入恢复(不降级换 id)')
    assert(sdk.messages.some((m) => m.content === 'SERVER_MSG'), '✓ 空缓存启动恢复服务端 messages')
    assert(sdk.inspect().memory === 'SERVER_MEM', '✓ 空缓存启动恢复服务端 memory')
    const st = sdk.inspect().storage
    assert(st && st.sync === true && st.remoteAvailable === true && st.syncConflicts === 0 && typeof st.cacheBytes === 'number' && st.pendingSync === 0, '✓ inspect().storage 反射新字段(remoteAvailable/syncConflicts/cacheBytes)')
    assert(st.lastSyncAt !== undefined, '✓ 启动拉取成功更新 lastSyncAt')
    sdk.unmount()
  }

  console.log('[e2e:server-backup-sync] 空缓存 autoResume / listSessions 发现服务端已有会话')
  {
    const id = 'e2e-sbs-resume'
    const db = 'e2e-sbs-resume'
    const server = makeServer()
    const putSession = (sid, la, mem, msg) => {
      server.map.set(`v:1::${db}::${id}::${sid}::__meta__`, env({ agentId: id, sessionId: sid, createdAt: la, lastAccessed: la, bytes: mem.length }, 1, la, 'server'))
      server.map.set(`v:1::${db}::${id}::${sid}::memory`, env(mem, 1, la, 'server'))
      server.map.set(`v:1::${db}::${id}::${sid}::messages`, env([{ role: 'user', content: msg, timestamp: 1 }], 1, la, 'server'))
    }
    putSession('older', 100, 'OLD_MEM', 'OLD_MSG')
    putSession('newer', 500, 'NEW_MEM', 'NEW_MSG')
    const sdk = createChatSdk({
      ui: false, id,
      session: { autoResume: true },
      storage: createServerSyncStorage({ server, cache: makeMemCache(), dbName: db }),
      llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: CAPS,
    })
    await sdk.mount()
    assert(sdk.sessionId === 'newer', '✓ 空缓存启动 autoResume 选中服务端最近会话(newer)')
    const list = await sdk.listSessions()
    assert(list.length === 2 && list[0].sessionId === 'newer' && list[1].sessionId === 'older', '✓ 空缓存启动 listSessions 可见全部服务端会话并按最近访问排序')
    assert(sdk.messages.some((m) => m.content === 'NEW_MSG') && sdk.inspect().memory === 'NEW_MEM', '✓ autoResume 恢复对应会话消息与 memory')
    sdk.unmount()
  }

  console.log('[e2e:server-backup-sync] 离线写→本地即时→恢复 flushStorage({sync:true}) 补同步 + debugLogs')
  {
    const id = 'e2e-sbs-offline'
    const db = 'e2e-sbs-offline'
    const server = makeServer()
    const cache = makeMemCache()
    const sdk = createChatSdk({
      ui: false, id, session: { title: 'offline' },
      storage: createServerSyncStorage({ server, cache, dbName: db }),
      llm: stubModel({ text: 'reply' }), autoTitle: false, capabilities: CAPS,
    })
    await sdk.mount()
    const sid = sdk.sessionId
    await sdk.setMemory('v1')
    await sdk.flushStorage({ sync: true, syncTimeoutMs: 1000 })
    assert(sdk.inspect().storage?.pendingSync === 0, '✓ 在线 setMemory + flushStorage sync 推送成功')
    server.state.offline = true
    await sdk.setMemory('offline-new')
    await sdk.flushStorage()
    await sleep(160)
    const stOffline = sdk.inspect().storage
    assert(stOffline?.pendingSync >= 1 && stOffline?.remoteAvailable === false && !!stOffline?.lastError, '✓ 离线写:本地 pending>=1 + remoteAvailable=false + lastError')
    assert(sdk.inspect().memory === 'offline-new', '✓ 离线写本地读立即返回新值')
    assert(sdk.debugLogs.value.some((l) => l.data?.stage === 'storage_write_failed' && l.data?.target === 'sync'), '✓ 离线推送失败进 debugLogs storage_write_failed(target=sync)')
    const before = server.map.get(`v:1::${db}::${id}::${sid}::memory`)
    assert(before && before.value === 'v1', '✓ 离线期间服务端保持旧值')
    server.state.offline = false
    const t0 = Date.now()
    await sdk.flushStorage({ sync: true, syncTimeoutMs: 1500 })
    const elapsed = Date.now() - t0
    const rawAfter = server.map.get(`v:1::${db}::${id}::${sid}::memory`)
    assert(rawAfter && rawAfter.value === 'offline-new' && sdk.inspect().storage?.pendingSync === 0, '✓ 恢复后 flushStorage({sync:true}) 补推送成功 pendingSync=0')
    assert(elapsed < 1000 && typeof sdk.inspect().storage?.lastSyncAt === 'number', `✓ 双向同步有界完成(elapsed ${elapsed}ms)且更新 lastSyncAt`)
    sdk.unmount()
  }

  console.log('[e2e:server-backup-sync] 服务端新版采纳/旧版不覆盖 / flushStorage 挂起有界不 reject')
  {
    const id = 'e2e-sbs-version'
    const db = 'e2e-sbs-version'
    const server = makeServer()
    const cache = makeMemCache()
    const mk = () => createChatSdk({
      ui: false, id, session: { id: 'sid-v' },
      storage: createServerSyncStorage({ server, cache, dbName: db }),
      llm: stubModel({ text: 'reply' }), autoTitle: false, capabilities: CAPS,
    })
    const sdk1 = mk()
    await sdk1.mount()
    await sdk1.setMemory('v1')
    await sdk1.flushStorage({ sync: true, syncTimeoutMs: 1000 })
    const key = `v:1::${db}::${id}::sid-v::memory`
    const cur = server.map.get(key)
    // 服务端更新版本 → 静态 flush 采纳,新实例 reload 后生效
    server.map.set(key, env('server-newer', cur.version + 1, cur.updatedAt + 1000, 'other'))
    const beforePull = sdk1.inspect().storage?.lastPullAt
    await sdk1.flushStorage({ sync: true, syncTimeoutMs: 1000 })
    assert(sdk1.inspect().storage?.lastPullAt !== undefined && sdk1.inspect().storage?.lastPullAt !== beforePull, '✓ 服务端新版被拉取采纳 lastPullAt 更新')
    sdk1.unmount()
    const sdk2 = mk()
    await sdk2.mount()
    assert(sdk2.inspect().memory === 'server-newer', '✓ 服务端新版在重载后生效')
    // 本地离线写最新 → 服务端旧版不覆盖本地
    server.state.offline = true
    await sdk2.setMemory('local-latest')
    await sdk2.flushStorage()
    await sleep(150)
    server.state.offline = false
    await sdk2.flushStorage({ sync: true, syncTimeoutMs: 1500 })
    assert(sdk2.inspect().memory === 'local-latest' && server.map.get(key)?.value === 'local-latest', '✓ 服务端旧版本不覆盖本地最新记忆,本地最新上传')
    assert((sdk2.inspect().storage?.syncConflicts ?? 0) === 0, '✓ 本地最新覆盖远端旧版不计冲突')
    sdk2.unmount()
    // 服务端挂起:flushStorage({sync:true}) 有界 resolve 不 reject
    const hangingServer = {
      async get() { return new Promise(() => {}) },
      async set() { return new Promise(() => {}) },
      async del() { return new Promise(() => {}) },
      async scan() { return new Promise(() => {}) },
      async clearPrefix() { return new Promise(() => {}) },
    }
    const sdkH = createChatSdk({
      ui: false, id: 'e2e-sbs-hang', session: { id: 'h1' },
      storage: createServerSyncStorage({ server: hangingServer, cache: makeMemCache(), dbName: 'e2e-sbs-hang' }),
      llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: CAPS,
    })
    // 不等 mount 太久? mount init 的 store.ready 有 1.2s 启动预算,先 mount(约 1.2s)
    await sdkH.mount()
    await sdkH.setMemory('hang-local')
    const t0 = Date.now()
    let rejected = false
    try { await sdkH.flushStorage({ sync: true, syncTimeoutMs: 80 }) } catch { rejected = true }
    const elapsed = Date.now() - t0
    assert(!rejected && elapsed < 400, `✓ 服务端挂起 flushStorage({sync:true,syncTimeoutMs:80}) 有界 resolve 不 reject(elapsed ${elapsed}ms)`)
    assert(!!sdkH.inspect().storage?.lastError, '✓ 挂起同步超时留痕 lastError')
    sdkH.unmount()
  }

  console.log('[e2e:server-backup-sync] HTTP 后端 + server-file-storage CAS 原子条件写(真实临时服务)')
  {
    const dir = await mkdtemp(join(tmpdir(), 'page-agent-sbs-'))
    const file = join(dir, 'server-memory.json')
    const started = startServerFileStorage({ filePath: file, port: 0, host: '127.0.0.1', basePath: '/api/server-memory' })
    const server = started.server
    if (!server.listening) await new Promise((resolve) => server.once('listening', resolve))
    const port = server.address().port
    const baseUrl = `http://127.0.0.1:${port}/api/server-memory`
    const http = createHttpStorageBackend({ baseUrl })
    try {
      await http.set('k1', 'v1')
      assert(await http.get('k1') === 'v1', '✓ createHttpStorageBackend set/get 往返')
      const scanned = []
      await http.scan('k', (k, v) => { scanned.push([k, v]) })
      assert(scanned.length === 1 && scanned[0][0] === 'k1' && scanned[0][1] === 'v1', '✓ createHttpStorageBackend scan')
      await http.del('k1')
      assert(await http.get('k1') === undefined, '✓ createHttpStorageBackend del / 404→undefined')
      assert(typeof http.putIfNewer === 'function', '✓ createHttpStorageBackend 暴露 putIfNewer')

      // CAS:首次接受 / 过期拒绝不落盘返回 current / 并发两候选只接受新 / 非法信封 400
      const oldCand = env('old', 1, 100, 'a')
      const newCand = env('new', 1, 200, 'a')
      const r1 = await http.putIfNewer('cas-key', newCand)
      assert(r1.applied === true, '✓ CAS 首次写入 accepted')
      const r2 = await http.putIfNewer('cas-key', oldCand)
      assert(r2.applied === false && r2.current?.value === 'new' && r2.current?.updatedAt === 200, '✓ CAS 过期候选拒绝且返回归一化 current')
      const probe = await http.get('cas-key')
      assert(probe?.value === 'new', '✓ CAS 拒绝不写盘(文件保持新值)')
      const rSame = await http.putIfNewer('cas-key', newCand)
      assert(rSame.applied === false && rSame.current?.value === 'new', '✓ CAS 相等版本拒绝(不重复写)')
      const rTomb = await http.putIfNewer('cas-key', tomb(3, 300, 'b'))
      assert(rTomb.applied === true && (await http.get('cas-key'))?.deleted === true, '✓ CAS 较新墓碑信封接受并落盘')
      // legacy 裸值归一 v0
      await http.set('legacy-key', { raw: 'legacy' })
      const legacyAccept = env('upgraded', 1, 1, 'a')
      const rLegacy = await http.putIfNewer('legacy-key', legacyAccept)
      assert(rLegacy.applied === true && (await http.get('legacy-key'))?.value === 'upgraded', '✓ CAS legacy 裸值归一 v0 后可被新信封升级')
      const olderThanLegacy = env('very-old', 1, 0, 'a')
      const rLegacyReject = await http.putIfNewer('legacy-key', olderThanLegacy)
      assert(rLegacyReject.applied === false && rLegacyReject.current?.version === 1, '✓ CAS 拒绝更新之外候选并返回 current')
      // 并发两个候选
      const c1 = env('c-one', 1, 500, 'a')
      const c2 = env('c-two', 1, 600, 'b')
      const [ra, rb] = await Promise.all([http.putIfNewer('race-key', c1), http.putIfNewer('race-key', c2)])
      // 串行写链:先到 who;若旧候选先落盘,较新候选随后仍被视为更新而接受;最终应一致为新候选
      assert(ra.applied || rb.applied, '✓ 并发 CAS 至少一个候选被接受')
      assert((await http.get('race-key'))?.value === 'c-two', '✓ 并发 CAS 最终保留较新候选 c-two')
      const finalRace = await http.putIfNewer('race-key', c1)
      assert(finalRace.applied === false && finalRace.current?.value === 'c-two', '✓ 并发 CAS 后旧候选再写必被拒绝')
      // 非法信封 400
      const badRes = await fetch(`${baseUrl}/kv`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'bad-key', value: { __pgSync: 1, value: 'x', version: 1 }, ifNewer: true }),
      })
      assert(badRes.status === 400, '✓ server-file-storage ifNewer 非法信封 → 400')
      assert(!started.store || (await started.store.get('bad-key')).exists === false, '✓ 非法信封不落盘')

      // server-sync 走真实 HTTP + CAS 完整推送
      const db = 'e2e-sbs-http'
      const store = createSessionStore({ ...createServerSyncStorage({ server: { baseUrl }, cache: makeMemCache(), dbName: db }), debounceMs: 0 })
      await store.ready
      const sid = await store.createSession('ag', 'http')
      await store.save('ag', sid, { memory: 'via-http' })
      await store.flush()
      await new Promise((r) => setTimeout(r, 150))
      const doc = JSON.parse(await readFile(file, 'utf8'))
      const rawMem = doc[`v:1::${db}::ag::${sid}::memory`]
      assert(rawMem && rawMem.__pgSync === 1 && rawMem.value === 'via-http', '✓ server-sync 经 HTTP CAS 推送写入服务端文件信封')
      store.dispose()
      // server 传 baseUrl 字符串形式
      const dbStr = 'e2e-sbs-httpstr'
      const storeStr = createSessionStore({ ...createServerSyncStorage({ server: baseUrl, cache: makeMemCache(), dbName: dbStr }), debounceMs: 0 })
      await storeStr.ready
      const sidStr = await storeStr.createSession('ag', 'str')
      await storeStr.save('ag', sidStr, { memory: 'via-string-url' })
      await storeStr.flush()
      await new Promise((r) => setTimeout(r, 150))
      const docStr = JSON.parse(await readFile(file, 'utf8'))
      const rawMemStr = docStr[`v:1::${dbStr}::ag::${sidStr}::memory`]
      assert(rawMemStr && rawMemStr.__pgSync === 1 && rawMemStr.value === 'via-string-url', '✓ createServerSyncStorage({server: baseUrl 字符串}) 经 HTTP CAS 推送成功')
      storeStr.dispose()
      // 无缓存直连:createHttpStorageBackend 作为普通 storage.backend
      const directStore = createSessionStore({ backend: http, dbName: 'e2e-sbs-direct', debounceMs: 0 })
      await directStore.ready
      const dsid = await directStore.createSession('ag')
      await directStore.save('ag', dsid, { memory: 'direct' })
      await directStore.flush()
      const directRaw = await http.get(`v:1::e2e-sbs-direct::ag::${dsid}::memory`)
      assert(directRaw === 'direct', '✓ 无缓存直连:createHttpStorageBackend 作 storage.backend 直接读写服务端(无信封)')
      directStore.dispose()
      // 普通 local-first 回归:无新字段/无信封
      const mirror = createMemoryBackend()
      const lf = createSessionStore({ backend: createSyncedBackend({ primary: createMemoryBackend(), mirror, dbName: 'e2e-sbs-lf' }), dbName: 'e2e-sbs-lf', debounceMs: 0 })
      await lf.ready
      const lfSt = lf.getStatus?.()
      assert(lfSt?.sync === true && !('remoteAvailable' in lfSt) && !('cacheBytes' in lfSt), '✓ createSyncedBackend local-first 状态无 server-sync 新字段')
      lf.dispose()
    } finally {
      await new Promise((resolve) => server.close(resolve))
      await rm(dir, { recursive: true, force: true })
    }
  }
  return ctx
}
