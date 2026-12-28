// storage-backend-hardening e2e:
// - flushStorage(本地 pending+in-flight / sync:true 有界等 mirror) + headless stream 落盘
// - inspect().storage / SdkEvent storage / 启动期 debugLogs 缓冲
// - 组合后端 createSyncedBackend:本地优先不拖慢 send、mirror 失败事件、恢复补同步
// - 本地缺失 session.id 从远端恢复 / 本地损坏不 fallback
import { setupEnv, createAssert, FAKE_LLM, MIN_CAPS, createChatSdk, createMemoryBackend, z } from './_helpers.mjs'
import { stubModel } from './_stub-model.mjs'
import { createSyncedBackend, createWebStorageBackend } from '../../dist/page-agent-sdk.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()

function mkMemBackend() {
  const map = new Map()
  const stats = { get: 0, set: 0, del: 0, scan: 0, clearPrefix: 0 }
  return {
    map, stats,
    reset() { stats.get = stats.set = stats.del = stats.scan = stats.clearPrefix = 0 },
    async get(k, s) { stats.get++; return map.has(k) ? map.get(k) : undefined },
    async set(k, v, s) { stats.set++; map.set(k, v) },
    async del(k, s) { stats.del++; map.delete(k) },
    async scan(prefix, cb, s) {
      stats.scan++
      for (const [k, v] of Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b))) {
        if (k.startsWith(prefix) && cb(k, v) === false) break
      }
    },
    async clearPrefix(prefix, s) {
      stats.clearPrefix++
      for (const k of Array.from(map.keys())) if (k.startsWith(prefix)) map.delete(k)
    },
  }
}

const DATA = () => ({ schema: z.object({ title: z.string() }), bind: { title: 't' } })

export async function run() {
  setupEnv()
  const ctx = createAssert(); const { assert } = ctx

  console.log('[e2e:storage-sync] 默认 memory 状态反射 / storage:false / flushStorage 无 store')
  {
    const sdk = createChatSdk({ ui: false, id: 'e2e-st-default', llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: MIN_CAPS })
    await sdk.mount()
    const st = sdk.inspect().storage
    assert(st && st.backend === 'memory' && st.sync === false && st.degraded === false && st.pendingSync === 0, '✓ 默认 storage(memory):inspect().storage 反射完整')
    await sdk.flushStorage()
    await sdk.flushStorage({ sync: true, syncTimeoutMs: 50 })
    assert(true, '✓ 非组合后端 flushStorage({sync:true}) 正常 resolve')
    sdk.unmount()

    const noStore = createChatSdk({ ui: false, id: 'e2e-st-false', storage: false, llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: MIN_CAPS })
    await noStore.mount()
    let threw = false
    try { await noStore.flushStorage() } catch { threw = true }
    assert(!threw && noStore.inspect().storage === undefined, '✓ storage:false → inspect().storage undefined 且 flushStorage 不抛')
    noStore.unmount()
  }

  console.log('[e2e:storage-sync] 启动期后端失败可观察(debugLogs 缓冲 + onEvent storage)')
  {
    const failBackend = {
      async get() { return undefined },
      async set() { throw new Error('HTTP 500') },
      async del() { throw new Error('HTTP 500') },
      async scan() {},
      async clearPrefix() { throw new Error('HTTP 500') },
    }
    const events = []
    const sdk = createChatSdk({
      ui: false, id: 'e2e-st-startup-fail',
      storage: { backend: failBackend, maxBytes: Infinity, debounceMs: 0 },
      llm: stubModel({ text: 'reply' }), autoTitle: false, capabilities: MIN_CAPS,
      onEvent: (e) => { if (e.type === 'storage') events.push(e) },
    })
    await sdk.mount()
    const hasStartupEvent = events.some((e) => e.event?.type === 'write_failed' && e.event?.target === 'primary' && e.event?.kind === '__meta__')
    assert(hasStartupEvent, '✓ 启动期 createSession meta 失败 → onEvent 收到 storage/write_failed')
    assert(sdk.inspect().storage?.lastError?.includes('HTTP 500'), '✓ inspect().storage.lastError 可见启动期错误')
    await sleep(10)
    assert(sdk.debugLogs.value.some((l) => l.data?.stage === 'storage_write_failed'), '✓ 启动期事件进入 debugLogs(initLogs 缓冲不丢)')
    const reply = await sdk.send('hi')
    await sleep(30)
    assert(reply === 'reply' && sdk.debugLogs.value.some((l) => l.data?.stage === 'storage_write_failed' && l.data?.kind === 'messages'), '✓ 写失败不冒泡业务(send 仍返回),debugLogs 记录后续写失败')
    assert(!events.some((e) => e.event?.type === 'flush'), '✓ SdkEvent storage 不外发高频 flush')
    sdk.unmount()
  }

  console.log('[e2e:storage-sync] composite:本地优先 + flushStorage 不等待挂起 mirror + sync:true 有界 + session.id 恢复')
  {
    const primary = createMemoryBackend()
    const hangingMirror = {
      async get() { return new Promise(() => {}) },
      async set() { return new Promise(() => {}) },
      async del() { return new Promise(() => {}) },
      async scan() {},
      async clearPrefix() { return new Promise(() => {}) },
    }
    const composite = createSyncedBackend({ primary, mirror: hangingMirror, dbName: 'e2e-st-composite', mirrorTimeoutMs: 120 })
    const id = 'e2e-st-composite-sdk'
    const sdk = createChatSdk({
      ui: false, id,
      storage: { backend: composite, maxBytes: Infinity, debounceMs: 10_000 },
      llm: stubModel({ text: 'reply' }), autoTitle: false, capabilities: MIN_CAPS,
    })
    await sdk.mount()
    const sid = sdk.sessionId
    sdk.messages.push({ role: 'user', content: 'hello-persist', timestamp: 1 })
    await sdk.stream(sdk.messages, () => {})
    sdk.afterRound()
    const t0 = now()
    await sdk.flushStorage()
    const localElapsed = now() - t0
    assert(localElapsed < 150, `✓ flushStorage 默认只等本地 pending+in-flight(elapsed ${localElapsed}ms,不等待挂起 mirror)`)
    const st = sdk.inspect().storage
    assert(st && st.sync === true && st.backend === 'custom', '✓ 组合后端 inspect().storage:sync=true/backend=custom')
    // 本地 primary 已可恢复(直接复用同一 primary 后端)
    const sdkLocal = createChatSdk({
      ui: false, id, session: { id: sid },
      storage: { backend: primary, dbName: 'e2e-st-composite', maxBytes: Infinity, debounceMs: 0 },
      llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: MIN_CAPS,
    })
    await sdkLocal.mount()
    assert(sdkLocal.messages.some((m) => m.role === 'user' && m.content === 'hello-persist'), '✓ headless stream + afterRound + flushStorage 后本地快照可恢复')
    sdkLocal.unmount()
    // sync:true 独立有限预算(不永挂、不 reject)
    const t1 = now()
    await sdk.flushStorage({ sync: true, syncTimeoutMs: 50 })
    const syncElapsed = now() - t1
    assert(syncElapsed < 250, `✓ hung mirror 下 flushStorage({sync:true,syncTimeoutMs:50}) 有界 resolve(elapsed ${syncElapsed}ms,不 reject)`)
    sdk.unmount()
  }

  console.log('[e2e:storage-sync] composite:mirror 失败事件/hook/debugLogs/状态 + 恢复后 flushStorage({sync:true}) 补同步')
  {
    const primary = createMemoryBackend()
    const mirrorMem = mkMemBackend()
    let mirrorFail = true
    const mirror = {
      async get(k, s) { return mirrorMem.get(k, s) },
      async set(k, v, s) { if (mirrorFail) throw new Error('mirror-HTTP-500'); return mirrorMem.set(k, v, s) },
      async del(k, s) { if (mirrorFail) throw new Error('mirror-HTTP-500'); return mirrorMem.del(k, s) },
      async scan(p, cb, s) { return mirrorMem.scan(p, cb, s) },
      async clearPrefix(p, s) { if (mirrorFail) throw new Error('mirror-HTTP-500'); return mirrorMem.clearPrefix(p, s) },
    }
    const composite = createSyncedBackend({ primary, mirror, dbName: 'e2e-st-sync', mirrorTimeoutMs: 150 })
    const id = 'e2e-st-sync-sdk'
    const hookEvents = []
    const sdk = createChatSdk({
      ui: false, id,
      storage: { backend: composite, dbName: 'e2e-st-sync', maxBytes: Infinity, debounceMs: 0 },
      llm: stubModel({ text: 'reply' }), autoTitle: false, capabilities: MIN_CAPS,
    })
    await sdk.mount()
    sdk.hook((e) => { if (e.type === 'storage') hookEvents.push(e) })
    const sid = sdk.sessionId
    await sdk.send('hi')
    await sleep(60)
    assert(hookEvents.some((e) => e.event?.type === 'write_failed' && e.event?.target === 'sync' && e.event?.kind === 'messages'), '✓ mirror 失败 → sdk.hook 收到 storage/write_failed{target:sync}')
    assert(sdk.inspect().storage?.pendingSync >= 1 && sdk.inspect().storage?.lastError?.includes('mirror-HTTP-500'), '✓ inspect().storage 反映 pendingSync 与 lastError')
    assert(sdk.debugLogs.value.some((l) => l.data?.stage === 'storage_write_failed' && l.data?.target === 'sync'), '✓ debugLogs stage storage_write_failed(target=sync)')
    mirrorFail = false
    await sdk.flushStorage({ sync: true, syncTimeoutMs: 500 })
    const mirrored = await mirrorMem.get(`v:1::e2e-st-sync::${id}::${sid}::messages`)
    assert(Array.isArray(mirrored) && mirrored.some((m) => m.content === 'hi'), '✓ 远端恢复后 flushStorage({sync:true}) 补同步成功')
    assert(sdk.inspect().storage?.pendingSync === 0 && typeof sdk.inspect().storage?.lastSyncAt === 'number', '✓ 补同步后 pendingSync=0 / lastSyncAt 更新')
    sdk.unmount()
  }

  console.log('[e2e:storage-sync] composite:新设备 session.id 从远端恢复 / 本地损坏不 fallback')
  {
    const id = 'e2e-st-fallback'
    const sid = 'remote-sid-1'
    const mirrorMem = createMemoryBackend()
    await mirrorMem.set(`v:1::chat-sdk::${id}::${sid}::__meta__`, { agentId: id, sessionId: sid, createdAt: 1, lastAccessed: 1, bytes: 0 })
    await mirrorMem.set(`v:1::chat-sdk::${id}::${sid}::messages`, [{ role: 'user', content: 'REMOTE_MSG', timestamp: 1 }])
    await mirrorMem.set(`v:1::chat-sdk::${id}::${sid}::memory`, 'REMOTE_MEM')
    const mirrorSpy = {
      async get(k, s) { return mirrorMem.get(k, s) },
      async set(k, v, s) { throw new Error('fallback 写回不应镜像') },
      async del(k, s) { throw new Error('unexpected del') },
      async scan(p, cb, s) { return mirrorMem.scan(p, cb, s) },
      async clearPrefix(p, s) { throw new Error('unexpected clearPrefix') },
    }
    const primary = createMemoryBackend()
    const composite = createSyncedBackend({ primary, mirror: mirrorSpy, mirrorTimeoutMs: 200 })
    const sdk = createChatSdk({
      ui: false, id, session: { id: sid },
      storage: { backend: composite, dbName: 'chat-sdk', maxBytes: Infinity, debounceMs: 0 },
      llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: MIN_CAPS,
    })
    await sdk.mount()
    assert(sdk.sessionId === sid, '✓ 本地缺失且远端有快照 → 沿用 session.id 远端恢复(不降级换 id)')
    assert(sdk.messages.some((m) => m.role === 'user' && m.content === 'REMOTE_MSG'), '✓ 恢复远端 messages')
    assert(sdk.inspect().memory === 'REMOTE_MEM', '✓ 恢复远端 memory')
    assert(await primary.get(`v:1::chat-sdk::${id}::${sid}::__meta__`) !== undefined, '✓ 回退命中后 primary-only 写回本地')
    sdk.unmount()

    // 本地损坏:不得用 mirror 旧值掩盖
    const raw = new Map()
    const storageRaw = {
      getItem: (k) => (raw.has(k) ? raw.get(k) : null),
      setItem: (k, v) => { raw.set(k, v) },
      removeItem: (k) => { raw.delete(k) },
      clear: () => raw.clear(),
      key: (i) => Array.from(raw.keys())[i] ?? null,
      get length() { return raw.size },
    }
    raw.set(`v:1::chat-sdk::${id}::corrupt-sid::__meta__`, '{bad json')
    const corruptPrimary = createWebStorageBackend(storageRaw)
    const m2 = createMemoryBackend()
    await m2.set(`v:1::chat-sdk::${id}::corrupt-sid::__meta__`, { agentId: id, sessionId: 'corrupt-sid', createdAt: 1, lastAccessed: 1, bytes: 0 })
    await m2.set(`v:1::chat-sdk::${id}::corrupt-sid::messages`, [{ role: 'user', content: 'MIRROR_OLD', timestamp: 1 }])
    const c2 = createSyncedBackend({ primary: corruptPrimary, mirror: m2, mirrorTimeoutMs: 200 })
    const errors = []
    const sdk2 = createChatSdk({
      ui: false, id, session: { id: 'corrupt-sid' },
      storage: { backend: c2, dbName: 'chat-sdk', maxBytes: Infinity, debounceMs: 0 },
      llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: MIN_CAPS,
      onEvent: (e) => { if (e.type === 'error' && e.code === 'SESSION_RESTORE_FAILED') errors.push(e) },
    })
    await sdk2.mount()
    assert(sdk2.sessionId !== 'corrupt-sid', '✓ 本地损坏 → 走恢复失败降级新会话(换新 id)')
    assert(errors.length === 1, '✓ 本地损坏触发 SESSION_RESTORE_FAILED')
    assert(!sdk2.messages.some((m) => m.content === 'MIRROR_OLD'), '✓ 本地损坏不 fallback 覆盖为远端旧值')
    assert(raw.get(`v:1::chat-sdk::${id}::corrupt-sid::__meta__`) === '{bad json', '✓ 损坏记录原样保留(不被覆盖)')
    sdk2.unmount()
  }

  console.log('[e2e:storage-sync] 未用组合后端回归:普通自定义后端仍按旧行为读写')
  {
    const backend = mkMemBackend()
    const sdk = createChatSdk({
      ui: false, id: 'e2e-st-plain',
      storage: { backend, maxBytes: Infinity, debounceMs: 0 },
      llm: stubModel({ text: 'ok' }), autoTitle: false, capabilities: MIN_CAPS,
    })
    await sdk.mount()
    const sid = sdk.sessionId
    await sdk.send('plain')
    await sdk.flushStorage()
    assert(backend.map.has(`v:1::chat-sdk::e2e-st-plain::${sid}::messages`), '✓ 普通自定义后端写路径零变化')
    assert(sdk.inspect().storage?.sync === false && sdk.inspect().storage?.backend === 'custom', '✓ 普通自定义后端 status sync=false/backend=custom')
    sdk.unmount()
  }

  return { pass: ctx.pass, fail: ctx.fail }
}
