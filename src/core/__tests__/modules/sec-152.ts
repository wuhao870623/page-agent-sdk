/**
 * sec-152 — storage-backend-hardening(4.34.0)自测
 *
 * 覆盖:类型/形状校验与 #28 IDB 错误归一化、逻辑操作超时/取消、in-flight+flush、
 * SessionStore 单层写去重、事件去重/启动口径、StorageStatus/flushStorage 基础、
 * createSyncedBackend(本地优先/远端队列/墓碑/回退读/配额降级/队列持久化)。
 */
import type { TestCtx } from './_ctx'
import {
  createSessionStore,
  createSessionStoreWithBackend,
  createMemoryBackend,
  createWebStorageBackend,
  createSyncedBackend,
  encodeKey,
  drainSessionStoreSync,
  normalizeIdbError,
  isQuotaError,
  type StorageBackend,
  type StorageEvent,
} from '../../backends/storage'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()

interface CountingBackend extends StorageBackend {
  stats: { get: number; set: number; del: number; scan: number; clearPrefix: number; setKeys: Record<string, number> }
  reset(): void
}

function countingBackend(base: StorageBackend = createMemoryBackend()): CountingBackend {
  const stats = { get: 0, set: 0, del: 0, scan: 0, clearPrefix: 0, setKeys: {} as Record<string, number> }
  const backend: CountingBackend = {
    stats,
    reset() {
      stats.get = stats.set = stats.del = stats.scan = stats.clearPrefix = 0
      stats.setKeys = {}
    },
    async get(k, s) { stats.get++; return base.get(k, s) },
    async set(k, v, s) { stats.set++; stats.setKeys[k] = (stats.setKeys[k] ?? 0) + 1; return base.set(k, v, s) },
    async del(k, s) { stats.del++; return base.del(k, s) },
    async scan(p, cb, s) { stats.scan++; return base.scan(p, cb, s) },
    async clearPrefix(p, s) { stats.clearPrefix++; return base.clearPrefix(p, s) },
  }
  return backend
}

function keyCount(stats: CountingBackend['stats'], dbName: string, agentId: string, sessionId: string, kind: string): number {
  return stats.setKeys[encodeKey(dbName, agentId, sessionId, kind)] ?? 0
}

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx

  console.log('[sec-152] A 类型基础 / 残缺后端校验 / #28 IDB 错误归一化')
  {
    const e1 = normalizeIdbError(null)
    assert(e1 instanceof Error && e1.message.includes('无错误对象'), '✓ #28 null 事务错误 → 明确 Error(非 null)')
    const e2 = normalizeIdbError({ name: 'QuotaExceededError', message: 'quota full' })
    assert(e2 instanceof Error && isQuotaError(e2), '✓ #28 对象错误保留 name/message,isQuotaError 可达')

    let threw = false
    try {
      createSessionStore({ backend: { get: async () => undefined, set: async () => {} } as unknown as StorageBackend })
    } catch (e) {
      threw = e instanceof TypeError && String(e.message).includes('del')
    }
    assert(threw, '✓ 残缺对象 backend(仅 get/set)→ 构造期 TypeError 列出缺方法(不静默回退内置)')

    let threw2 = false
    try {
      createSyncedBackend({ primary: { get: async () => undefined } as unknown as StorageBackend, mirror: createMemoryBackend() })
    } catch (e) {
      threw2 = e instanceof TypeError
    }
    assert(threw2, '✓ createSyncedBackend primary 残缺 → TypeError')
  }

  console.log('[sec-152] B 逻辑操作超时 / AbortSignal / 单 timer')
  {
    // B1 opTimeoutMs 关闭语义(0/NaN/Infinity/负数)
    for (const v of [0, Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      const base = createMemoryBackend()
      const slow: StorageBackend = {
        async get(k, s) { await sleep(10); return base.get(k, s) },
        async set(k, val, s) { await sleep(10); return base.set(k, val, s) },
        async del(k, s) { return base.del(k, s) },
        async scan(p, cb, s) { return base.scan(p, cb, s) },
        async clearPrefix(p, s) { return base.clearPrefix(p, s) },
      }
      const store = createSessionStore({ backend: slow, dbName: 'sec152-b1', opTimeoutMs: v as number, debounceMs: 0 })
      await store.ready
      const sid = await store.createSession('ag')
      await store.save('ag', sid, { memory: 'slow-ok' })
      await store.flush(2000)
      assert((await store.load('ag', sid))?.memory === 'slow-ok', `✓ opTimeoutMs=${String(v)} → 视为关闭,慢后端正常完成`)
      store.dispose()
    }

    // B2 挂起 set 超时:30ms 内收口、signal.aborted、write_failed timeout、串行链不阻塞、后续保存正常
    {
      const events: StorageEvent[] = []
      let aborted = false
      let firstHang = true
      const mem = createMemoryBackend()
      const hanging: StorageBackend = {
        async get(k, s) { return mem.get(k, s) },
        async set(k, v, s) {
          if (k.endsWith('::messages') && firstHang) {
            firstHang = false
            return new Promise<void>((_, rej) => {
              s?.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')) })
            })
          }
          return mem.set(k, v, s)
        },
        async del(k, s) { return mem.del(k, s) },
        async scan(p, cb, s) { return mem.scan(p, cb, s) },
        async clearPrefix(p, s) { return mem.clearPrefix(p, s) },
      }
      const store = createSessionStore({ backend: hanging, dbName: 'sec152-b2', opTimeoutMs: 30, debounceMs: 0 })
      store.onEvent((e) => events.push(e))
      await store.ready
      const sid = await store.createSession('ag')
      const t0 = now()
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'x', timestamp: 1 }] as any })
      await store.flush(500)
      const elapsed = now() - t0
      const wf = events.find((e) => e.type === 'write_failed' && e.kind === 'messages') as Exclude<StorageEvent, { type: 'flush' | 'quota' | 'degraded' | 'evicted' }> | undefined
      assert(elapsed < 250, `✓ 挂起 set 30ms 超时收口(elapsed ${elapsed}ms,不永挂)`)
      assert(aborted, '✓ 超时 → 后端收到 signal.aborted=true')
      assert(!!wf && wf.target === 'primary' && wf.timeout === true, '✓ 超时 → write_failed{target:primary,timeout:true}')
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'second', timestamp: 2 }] as any })
      await store.flush(500)
      const loaded = await store.load('ag', sid)
      assert(loaded?.messages?.[0]?.content === 'second', '✓ 超时后串行链未阻塞 → 下一次保存正常成功')
      store.dispose()
    }

    // B3 一次 commit 多调用共享同一截止(不累加)
    {
      const events: StorageEvent[] = []
      const mem = createMemoryBackend()
      const metaKey = encodeKey('sec152-b3', 'ag', 's1', '__meta__')
      const setKeys: string[] = []
      const backend: StorageBackend = {
        async get(k, s) { await sleep(35); return mem.get(k, s) },
        async set(k, v, s) {
          setKeys.push(k)
          if (k.endsWith('::messages')) {
            return new Promise<void>((_, rej) => { s?.addEventListener('abort', () => rej(new Error('aborted'))) })
          }
          return mem.set(k, v, s)
        },
        async del(k, s) { return mem.del(k, s) },
        async scan(p, cb, s) { return mem.scan(p, cb, s) },
        async clearPrefix(p, s) { return mem.clearPrefix(p, s) },
      }
      const store = createSessionStoreWithBackendRaw(backend, 'sec152-b3', 50)
      store.onEvent((e) => events.push(e))
      await store.ready
      const sid = await store.createSession('ag')
      await mem.set(metaKey.replace('s1', sid), { agentId: 'ag', sessionId: sid, createdAt: 1, lastAccessed: 1, bytes: 0 })
      setKeys.length = 0
      const t0 = now()
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'x', timestamp: 1 }] as any })
      await store.flush(500)
      const elapsed = now() - t0
      assert(elapsed < 80, `✓ login 操作共享截止(单次 50ms 内收口,不 35+50 累加;elapsed ${elapsed}ms)`)
      assert(!setKeys.some((k) => k.endsWith('::__meta__')), '✓ 子调用超时后不再发起后续 set meta')
      assert(events.filter((e) => e.type === 'write_failed').length === 1, '✓ 整 commit 只失败一次')
      store.dispose()
    }

    // B4 scan 参数转发 + 超时后迟到 callback 忽略(不产生结果/不炸)
    {
      let sawSignal: AbortSignal | undefined
      let sawPrefix = ''
      let lateCalled = false
      const backend: StorageBackend = {
        async get() { return undefined },
        async set() {},
        async del() {},
        async scan(prefix, cb, signal) {
          sawPrefix = prefix
          sawSignal = signal
          await sleep(40)
          lateCalled = true
          cb(encodeKey('sec152-b4', 'ag', 'late', '__meta__'), { agentId: 'ag', sessionId: 'late', createdAt: 1, lastAccessed: 1, bytes: 0 })
        },
        async clearPrefix() {},
      }
      const store = createSessionStoreWithBackendRaw(backend, 'sec152-b4', 20)
      await store.ready
      let err: any
      try { await store.listSessions('ag') } catch (e) { err = e }
      assert(err?.code === 'STORAGE_TIMEOUT', '✓ listSessions scan 超时 → STORAGE_TIMEOUT')
      assert(!!sawSignal && sawPrefix === 'v:1::sec152-b4::ag::', '✓ scan(prefix, cb, signal) 参数正确转发')
      await sleep(40)
      assert(lateCalled, '✓ 超时后迟到 cb 被忽略(未抛出/无副作用)')
      store.dispose()
    }
  }

  console.log('[sec-152] C in-flight commit / flush / deleteSession 竞态')
  {
    // C1 timer 已触发后 flush 等待同一 in-flight,不重复提交
    {
      let gateOpen!: () => void
      const gate = new Promise<void>((r) => { gateOpen = r })
      const mem = new Map<string, unknown>()
      let setCalls = 0
      const gated: StorageBackend = {
        async get(k) { await gate; return mem.get(k) },
        async set(k, v) { await gate; setCalls++; mem.set(k, v) },
        async del(k) { await gate; mem.delete(k) },
        async scan(p, cb) { await gate; for (const [k, v] of Array.from(mem.entries()).sort()) if (k.startsWith(p) && cb(k, v) === false) break },
        async clearPrefix(p) { await gate; for (const k of Array.from(mem.keys())) if (k.startsWith(p)) mem.delete(k) },
      }
      const store = createSessionStoreWithBackendRaw(gated, 'sec152-c1', 10000, { debounceMs: 10, flushTimeoutMs: 1000 })
      await store.ready
      void store.save('ag', 's1', { messages: [{ role: 'user', content: 'v1', timestamp: 1 }] as any })
      await sleep(30) // debounce 10 触发 → commit 进入 in-flight
      const flushP = store.flush()
      await sleep(20)
      gateOpen()
      await flushP
      assert(setCalls === 2, `✓ flush 等待 in-flight 完成且 commit 只一次(kind+meta;setCalls=${setCalls})`)
      const snap = await store.load('ag', 's1')
      assert(snap?.messages?.[0]?.content === 'v1', '✓ flush 完成时数据已可读回')
      store.dispose()
    }

    // C2 flush 超时只放行调用方;opTimeout 兜底 write_failed;二次 flush 不重复提交;解堵后新保存成功
    {
      const events: StorageEvent[] = []
      const mem = createMemoryBackend()
      let hangOnce = true
      const setCalls: string[] = []
      const backend: StorageBackend = {
        async get(k, s) { return mem.get(k, s) },
        async set(k, v, s) {
          setCalls.push(k)
          if (hangOnce && k.endsWith('::memory')) {
            hangOnce = false
            return new Promise<void>((_, rej) => { s?.addEventListener('abort', () => rej(new Error('aborted'))) })
          }
          return mem.set(k, v, s)
        },
        async del(k, s) { return mem.del(k, s) },
        async scan(p, cb, s) { return mem.scan(p, cb, s) },
        async clearPrefix(p, s) { return mem.clearPrefix(p, s) },
      }
      const store = createSessionStoreWithBackendRaw(backend, 'sec152-c2', 140, { debounceMs: 5, flushTimeoutMs: 25 })
      store.onEvent((e) => events.push(e))
      await store.ready
      void store.save('ag', 's1', { memory: 'v1' })
      await sleep(15) // in-flight
      const t0 = now()
      await store.flush()
      const tFlush = now() - t0
      assert(tFlush < 120, `✓ flushTimeoutMs 25 先放行调用方(elapsed ${tFlush}ms)`)
      assert(events.some((e) => e.type === 'degraded' && /落盘超时/.test(e.reason)), '✓ flush 超时留痕 degraded「落盘超时」')
      await store.flush()
      const msgSetCount = setCalls.filter((k) => k.endsWith('::memory')).length
      assert(msgSetCount === 1, `✓ 并发/二次 flush 不重复提交同一 pending(memory set=${msgSetCount})`)
      await sleep(160)
      assert(events.some((e) => e.type === 'write_failed' && e.kind === 'memory' && e.timeout === true), '✓ 最终 opTimeout 140 → write_failed{timeout:true}')
      await store.save('ag', 's1', { memory: 'v2' })
      await store.flush(500)
      assert((await store.load('ag', 's1'))?.memory === 'v2', '✓ 解堵后下一次保存正常成功')
      store.dispose()
    }

    // C3 deleteSession 等待在途写落定再 clearPrefix(不复活)
    {
      const mem = new Map<string, unknown>()
      const slow: StorageBackend = {
        async get(k) { return mem.get(k) },
        async set(k, v) { await sleep(40); mem.set(k, v) },
        async del(k) { mem.delete(k) },
        async scan(p, cb) { for (const [k, v] of Array.from(mem.entries()).sort()) if (k.startsWith(p) && cb(k, v) === false) break },
        async clearPrefix(p) { for (const k of Array.from(mem.keys())) if (k.startsWith(p)) mem.delete(k) },
      }
      const store = createSessionStoreWithBackendRaw(slow, 'sec152-c3', 10000, { debounceMs: 0 })
      await store.ready
      await store.createSession('ag', undefined, 's1')
      void store.save('ag', 's1', { memory: 'slow' })
      await sleep(10) // in-flight slow set
      await store.deleteSession('ag', 's1')
      const leftover = Array.from(mem.keys()).filter((k) => k.startsWith('v:1::sec152-c3::ag::s1::'))
      assert(leftover.length === 0, `✓ deleteSession 等待在途写后清前缀(无复活,leftover=${leftover.length})`)
      assert((await store.load('ag', 's1')) === undefined, '✓ 删除后 load undefined')
      await store.save('ag', 's1', { memory: 'after-delete' })
      await store.flush(500)
      assert((await store.load('ag', 's1'))?.memory === 'after-delete', '✓ 删除后下一次保存正常')
      store.dispose()
    }
  }

  console.log('[sec-152] D SessionStore 单层写去重')
  {
    // D1 未变 kind 不重复写 + 同值 pending 复用
    {
      const base = countingBackend()
      const store = createSessionStoreWithBackendRaw(base, 'sec152-d1', 10000, { debounceMs: 5 })
      await store.ready
      const sid = await store.createSession('ag')
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'same', timestamp: 1 }] as any, memory: 'M' })
      await store.flush(500)
      const beforeMsgs = keyCount(base.stats, 'sec152-d1', 'ag', sid, 'messages')
      const beforeMem = keyCount(base.stats, 'sec152-d1', 'ag', sid, 'memory')
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'same', timestamp: 1 }] as any, memory: 'M' })
      await store.flush(500)
      assert(beforeMsgs === 1 && keyCount(base.stats, 'sec152-d1', 'ag', sid, 'messages') === 1, '✓ 连续两轮 messages 未变 → 第二轮零 set')
      assert(beforeMem === 1 && keyCount(base.stats, 'sec152-d1', 'ag', sid, 'memory') === 1, '✓ 连续两轮 memory 未变 → 第二轮零 set')
      await store.save('ag', sid, { memory: 'M2' })
      await store.flush(500)
      assert(keyCount(base.stats, 'sec152-d1', 'ag', sid, 'memory') === 2, '✓ 值变化 → 正常再写')
      store.dispose()
    }

    // D2 空标记覆写
    {
      const base = countingBackend()
      const store = createSessionStoreWithBackendRaw(base, 'sec152-d2', 10000, { debounceMs: 0 })
      await store.ready
      const sid = await store.createSession('ag')
      await store.save('ag', sid, { workingMemory: { locatedPaths: ['a'], lastHashes: { a: 'h' } } })
      await store.flush(500)
      await store.save('ag', sid, { workingMemory: { locatedPaths: [], lastHashes: {} } })
      await store.flush(500)
      const snap = await store.load('ag', sid)
      assert(keyCount(base.stats, 'sec152-d2', 'ag', sid, 'workingMemory') === 2, '✓ workingMemory 空标记写 2 次(空值覆写旧值)')
      assert(Array.isArray(snap?.workingMemory?.locatedPaths) && snap!.workingMemory!.locatedPaths.length === 0, '✓ 空标记落盘后读回为空')
      store.dispose()
    }

    // D3 load 播种签名:恢复后未变 kind 不重写
    {
      const base = countingBackend()
      const s1 = createSessionStoreWithBackendRaw(base, 'sec152-d3', 10000, { debounceMs: 0 })
      await s1.ready
      const sid = await s1.createSession('ag')
      await s1.save('ag', sid, { memory: 'load-seed', messages: [{ role: 'user', content: 'm', timestamp: 1 }] as any })
      await s1.flush(500)
      s1.dispose()
      const s2 = createSessionStoreWithBackendRaw(base, 'sec152-d3', 10000, { debounceMs: 0 })
      await s2.ready
      const snap = await s2.load('ag', sid)
      assert(snap?.memory === 'load-seed', '✓ 新 store load 读回快照')
      base.reset()
      await s2.save('ag', sid, { memory: 'load-seed', messages: [{ role: 'user', content: 'm', timestamp: 1 }] as any })
      await s2.flush(500)
      assert(keyCount(base.stats, 'sec152-d3', 'ag', sid, 'memory') === 0, '✓ load 播种签名 → 未变 memory 不重写')
      assert(keyCount(base.stats, 'sec152-d3', 'ag', sid, 'messages') === 0, '✓ load 播种签名 → 未变 messages 不重写')
      s2.dispose()
    }

    // D5 一次序列化复用(1MB 级写入 JSON.stringify 次数不增加)+ 稳定轮次零 set
    {
      const base = countingBackend()
      const store = createSessionStoreWithBackendRaw(base, 'sec152-d5', 10000, { debounceMs: 0 })
      await store.ready
      const sid = await store.createSession('ag')
      const big = Array.from({ length: 1200 }, (_, i) => ({ role: 'user' as const, content: 'x'.repeat(120) + i, timestamp: i }))
      const orig = JSON.stringify
      let calls = 0
      JSON.stringify = function (...args: unknown[]) { calls++; return (orig as (...a: unknown[]) => string).apply(this, args) } as typeof JSON.stringify
      try {
        calls = 0
        await store.save('ag', sid, { messages: big as any })
        await store.flush(500)
        assert(calls <= 3, `✓ 同值序列化只做一次(JSON.stringify 调用 ${calls} 次;不保留完整串)`)
        base.reset()
        calls = 0
        await store.save('ag', sid, { messages: big as any })
        await store.flush(500)
        assert(keyCount(base.stats, 'sec152-d5', 'ag', sid, 'messages') === 0, '✓ 稳定轮次零 set(签名跳过)')
        assert(calls <= 2, `✓ 稳定轮次仅签名序列化(${calls} 次)`)
      } finally {
        JSON.stringify = orig
      }
      store.dispose()
    }

    // D4 配额拒写不更新签名(同值重试仍会写)
    {
      const base = createMemoryBackend()
      let inflate = true
      let setCount = 0
      const backend: StorageBackend = {
        async get(k, s) {
          if (inflate && k.endsWith('::__meta__')) return { agentId: 'ag', sessionId: 'sid', createdAt: 1, lastAccessed: 1, bytes: 9999 }
          return base.get(k, s)
        },
        async set(k, v, s) { setCount++; if (k.endsWith('::memory')) { /* count */ } return base.set(k, v, s) },
        async del(k, s) { return base.del(k, s) },
        async scan(p, cb, s) { return base.scan(p, cb, s) },
        async clearPrefix(p, s) { return base.clearPrefix(p, s) },
      }
      const events: StorageEvent[] = []
      const store = createSessionStoreWithBackendRaw(backend, 'sec152-d4', 10000, { debounceMs: 0, maxBytesPerSession: 100 })
      store.onEvent((e) => events.push(e))
      await store.ready
      await store.createSession('ag', undefined, 'sid')
      await store.save('ag', 'sid', { memory: 'ok' })
      await store.flush(500)
      assert(events.some((e) => e.type === 'quota'), '✓ 单会话超软上限 → quota 事件')
      assert(!events.some((e) => e.type === 'write_failed'), '✓ 软上限拒写不发 write_failed')
      const before = setCount
      inflate = false
      await store.save('ag', 'sid', { memory: 'ok' })
      await store.flush(500)
      assert(setCount > before, '✓ 配额拒写后同值仍重试写入(签名未更新)')
      assert((await store.load('ag', 'sid'))?.memory === 'ok', '✓ 解限后同值落盘成功')
      store.dispose()
    }
  }

  console.log('[sec-152] E 事件去重 / 状态反射')
  {
    // E1 连续失败只首次 emit;成功复位后可再次 emit;lastError 每次更新
    {
      const base = createMemoryBackend()
      let fail = true
      let failN = 0
      const backend: StorageBackend = {
        async get(k, s) { return base.get(k, s) },
        async set(k, v, s) {
          if (fail && k.endsWith('::messages')) { failN++; throw new Error(`fail-${failN}`) }
          return base.set(k, v, s)
        },
        async del(k, s) { return base.del(k, s) },
        async scan(p, cb, s) { return base.scan(p, cb, s) },
        async clearPrefix(p, s) { return base.clearPrefix(p, s) },
      }
      const events: StorageEvent[] = []
      const store = createSessionStoreWithBackendRaw(backend, 'sec152-e1', 5000, { debounceMs: 0 })
      store.onEvent((e) => events.push(e))
      await store.ready
      await store.createSession('ag', undefined, 's1')
      await store.save('ag', 's1', { messages: [{ role: 'user', content: 'v1', timestamp: 1 }] as any })
      await store.flush(500)
      await store.save('ag', 's1', { messages: [{ role: 'user', content: 'v2', timestamp: 1 }] as any })
      await store.flush(500)
      const wf = events.filter((e) => e.type === 'write_failed')
      assert(wf.length === 1, `✓ 同 (target,agent,session,kind) 连续失败只 emit 一次(实际 ${wf.length})`)
      assert(store.getStatus!().lastError === 'fail-2', '✓ 去重不抑制 lastError 更新(最新 fail-2)')
      fail = false
      await store.save('ag', 's1', { messages: [{ role: 'user', content: 'ok', timestamp: 1 }] as any })
      await store.flush(500)
      fail = true
      await store.save('ag', 's1', { messages: [{ role: 'user', content: 'v4', timestamp: 1 }] as any })
      await store.flush(500)
      assert(events.filter((e) => e.type === 'write_failed').length === 2, '✓ 成功后再次失败会重新 emit')
      const wf2 = events.filter((e) => e.type === 'write_failed')[1]
      assert(wf2 && 'target' in wf2 && wf2.target === 'primary' && wf2.kind === 'messages', '✓ 事件 payload target/kind 必填')
      store.dispose()
    }

    // E2 错误截断 200;超长错误不炸
    {
      const base = createMemoryBackend()
      const backend: StorageBackend = {
        async get(k, s) { return base.get(k, s) },
        async set(k, v, s) { if (k.endsWith('::todos')) throw new Error('E'.repeat(400)); return base.set(k, v, s) },
        async del(k, s) { return base.del(k, s) },
        async scan(p, cb, s) { return base.scan(p, cb, s) },
        async clearPrefix(p, s) { return base.clearPrefix(p, s) },
      }
      const events: StorageEvent[] = []
      const store = createSessionStoreWithBackendRaw(backend, 'sec152-e2', 5000, { debounceMs: 0 })
      store.onEvent((e) => events.push(e))
      await store.ready
      await store.createSession('ag', undefined, 's1')
      await store.save('ag', 's1', { todos: [] })
      await store.flush(500)
      const wf = events.find((e) => e.type === 'write_failed')
      assert(!!wf && 'error' in wf && wf.error.length === 200, '✓ 事件/状态错误文案截断 200')
      assert((store.getStatus!().lastError ?? '').length <= 200, '✓ status.lastError 截断 200')
      store.dispose()
    }

    // E3 createSession / updateTitle / deleteSession 失败可观察且不 reject
    {
      const base = createMemoryBackend()
      let failMeta = true
      let failClear = false
      const backend: StorageBackend = {
        async get(k, s) { return base.get(k, s) },
        async set(k, v, s) {
          if (failMeta && k.endsWith('::__meta__')) throw new Error('meta-500')
          return base.set(k, v, s)
        },
        async del(k, s) { return base.del(k, s) },
        async scan(p, cb, s) { return base.scan(p, cb, s) },
        async clearPrefix(p, s) {
          if (failClear) throw new Error('clear-500')
          return base.clearPrefix(p, s)
        },
      }
      const events: StorageEvent[] = []
      const store = createSessionStoreWithBackendRaw(backend, 'sec152-e3', 5000, { debounceMs: 0 })
      store.onEvent((e) => events.push(e))
      await store.ready
      let sid = ''
      let threw = false
      try { sid = await store.createSession('ag') } catch { threw = true }
      assert(!threw && !!sid, '✓ createSession meta 写失败不 reject(返回 id)')
      assert(events.some((e) => e.type === 'write_failed' && e.kind === '__meta__'), '✓ createSession 失败 → write_failed kind __meta__')
      failMeta = false
      const sid2 = await store.createSession('ag', 'old title', 'ok1')
      await store.updateTitle('ag', sid2, 'new title')
      await sleep(5)
      const list = await store.listSessions('ag')
      assert(list.some((m) => m.sessionId === sid2 && m.title === 'new title'), '✓ updateTitle 成功路径正常(列表标题更新)')
      failClear = true
      let delThrew = false
      try { await store.deleteSession('ag', sid2) } catch { delThrew = true }
      assert(!delThrew, '✓ deleteSession clearPrefix 失败不 reject')
      assert(events.some((e) => e.type === 'write_failed' && e.kind === '__session__'), '✓ deleteSession 失败 → write_failed kind __session__')
      store.dispose()
    }

    // E4 StorageStatus:backend/custom/degraded/type;O(1) 不触后端
    {
      const base = countingBackend()
      const backed = { ...base, meta: { type: 'local' as const } }
      // 用 backend 对象 + meta.type 驱动 backendKind/默认配额
      const store = createSessionStore({ backend: backed as StorageBackend, dbName: 'sec152-e4', debounceMs: 0 })
      await store.ready
      base.reset()
      const st1 = store.getStatus!()
      const st2 = store.getStatus!()
      assert(st1.backend === 'local' && st1.sync === false && st1.degraded === false && st1.pendingSync === 0, '✓ status: meta.type=local / sync=false / degraded=false / pendingSync=0')
      assert(st2.backend === 'local', '✓ status 多次读取')
      assert(base.stats.get === 0 && base.stats.scan === 0 && base.stats.set === 0, '✓ getStatus O(1) 零后端调用')
      store.dispose()

      const customStore = createSessionStore({ backend: countingBackend() as StorageBackend, dbName: 'sec152-e4b' })
      await customStore.ready
      assert(customStore.getStatus!().backend === 'custom', '✓ 无 meta 自定义后端 → backend=custom(非恒 indexed)')
      customStore.dispose()

      const memStore = createSessionStore({ backend: 'memory' })
      await memStore.ready
      assert(memStore.getStatus!().degraded === false && memStore.getStatus!().backend === 'memory', '✓ 显式 memory → degraded=false(非降级)')
      memStore.dispose()
    }
  }

  console.log('[sec-152] F 组合后端 createSyncedBackend')
  {
    // F1 本地优先写 + 后台 mirror + 队列元数据不存 value
    {
      const primary = createMemoryBackend()
      const mirror = countingBackend()
      const composite = createSyncedBackend({ primary, mirror, dbName: 'sec152-f1', mirrorTimeoutMs: 500 })
      const store = createSessionStore({ backend: composite, dbName: 'sec152-f1', maxBytes: Infinity, debounceMs: 0 })
      await store.ready
      const sid = await store.createSession('ag')
      const t0 = now()
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'BIG_MSG_VALUE', timestamp: 1 }] as any, memory: 'M1' })
      await store.flush(1000)
      const elapsed = now() - t0
      assert(elapsed < 100, `✓ 本地写/flush 不等 mirror(elapsed ${elapsed}ms)`)
      await drainSessionStoreSync(store, 500)
      await sleep(10)
      const mirrorMsg = await mirror.get(encodeKey('sec152-f1', 'ag', sid, 'messages'))
      assert((mirrorMsg as any)?.[0]?.content === 'BIG_MSG_VALUE', '✓ mirror 后台同步 messages 成功')
      const st = store.getStatus!()
      assert(st.sync === true && st.pendingSync === 0 && typeof st.lastSyncAt === 'number', '✓ status: sync=true, pendingSync=0, lastSyncAt 更新')
      const state = await primary.get('v:1::__pg_sync__::sec152-f1::state') as { ops?: unknown[] } | undefined
      const stateStr = JSON.stringify(state ?? {})
      assert(!stateStr.includes('BIG_MSG_VALUE'), '✓ 队列持久化只存元数据,不含完整 value')
      assert(Array.isArray(state?.ops) && state!.ops!.length === 0, '✓ 同步成功后队列清空')
      store.dispose()
    }

    // F2 本地有数据 load 全程不触网
    {
      const primary = createMemoryBackend()
      const mirrorBase = createMemoryBackend()
      const mirrorCount = countingBackend(mirrorBase)
      const c1 = createSyncedBackend({ primary, mirror: mirrorBase, dbName: 'sec152-f2', mirrorTimeoutMs: 500 })
      const s1 = createSessionStore({ backend: c1, dbName: 'sec152-f2', maxBytes: Infinity, debounceMs: 0 })
      await s1.ready
      const sid = await s1.createSession('ag')
      await s1.save('ag', sid, { memory: 'LOCAL', messages: [{ role: 'user', content: 'hi', timestamp: 1 }] as any })
      await s1.flush(500)
      await drainSessionStoreSync(s1, 500)
      s1.dispose()
      const c2 = createSyncedBackend({ primary, mirror: mirrorCount, dbName: 'sec152-f2', mirrorTimeoutMs: 500 })
      const s2 = createSessionStore({ backend: c2, dbName: 'sec152-f2', maxBytes: Infinity, debounceMs: 0 })
      await s2.ready
      mirrorCount.reset()
      const snap = await s2.load('ag', sid)
      assert(snap?.memory === 'LOCAL' && (snap?.messages as any)?.[0]?.content === 'hi', '✓ 本地有快照 → load 读回')
      assert(mirrorCount.stats.get === 0 && mirrorCount.stats.scan === 0 && mirrorCount.stats.set === 0, '✓ 本地有数据 load 全程 zero mirror 调用(meta touch primary-only)')
      const list = await s2.listSessions('ag')
      assert(list.length === 1 && mirrorCount.stats.scan === 0, '✓ listSessions 只读本地,不触网')
      s2.dispose()
    }

    // F3 本地缺失按会话回退读 + primary-only 写回(meta bytes 正确)
    {
      const primary = createMemoryBackend()
      const mirror = createMemoryBackend()
      const agentId = 'ag', sid = 'remote1'
      const msgs = [{ role: 'user', content: 'FROM_REMOTE', timestamp: 1 }]
      await mirror.set(encodeKey('chat-sdk', agentId, sid, '__meta__'), { agentId, sessionId: sid, createdAt: 111, lastAccessed: 222, bytes: 0, title: 'remote-title' })
      await mirror.set(encodeKey('chat-sdk', agentId, sid, 'messages'), msgs)
      await mirror.set(encodeKey('chat-sdk', agentId, sid, 'memory'), 'REMOTE_MEM')
      const mirrorSpy = countingBackend(mirror)
      const composite = createSyncedBackend({ primary, mirror: mirrorSpy, mirrorTimeoutMs: 500 })
      const store = createSessionStore({ backend: composite, dbName: 'chat-sdk', maxBytes: Infinity, debounceMs: 0 })
      await store.ready
      mirrorSpy.reset()
      const snap = await store.load(agentId, sid)
      assert((snap?.messages as any)?.[0]?.content === 'FROM_REMOTE' && snap?.memory === 'REMOTE_MEM', '✓ 本地缺失 → fallback 从 mirror 读回含 memory 的快照')
      const localMeta = await primary.get(encodeKey('chat-sdk', agentId, sid, '__meta__')) as any
      const localMsgs = await primary.get(encodeKey('chat-sdk', agentId, sid, 'messages'))
      assert(localMsgs && localMeta && localMeta.bytes > 0, `✓ 回退命中 → primary-only 写回(meta.bytes=${localMeta?.bytes ?? 'none'})`)
      assert(mirrorSpy.stats.set === 0, '✓ 回退写回不镜像(mirror set 0 次)')
      store.dispose()
    }

    // F4 本地 meta 损坏 → 抛错不 fallback
    {
      const memStore = new Map<string, string>()
      const rawStorage = {
        getItem: (k: string) => (memStore.has(k) ? (memStore.get(k) as string) : null),
        setItem: (k: string, v: string) => { memStore.set(k, v) },
        removeItem: (k: string) => { memStore.delete(k) },
        clear: () => memStore.clear(),
        key: (i: number) => Array.from(memStore.keys())[i] ?? null,
        get length() { return memStore.size },
      } as unknown as Storage
      const primary = createWebStorageBackend(rawStorage)
      const mirror = createMemoryBackend()
      const sid = 'corrupt1'
      memStore.set(encodeKey('chat-sdk', 'ag', sid, '__meta__'), '{invalid json')
      await mirror.set(encodeKey('chat-sdk', 'ag', sid, '__meta__'), { agentId: 'ag', sessionId: sid, createdAt: 1, lastAccessed: 1, bytes: 0 })
      await mirror.set(encodeKey('chat-sdk', 'ag', sid, 'messages'), [{ role: 'user', content: 'MIRROR_OLD', timestamp: 1 }])
      const mirrorSpy = countingBackend(mirror)
      const composite = createSyncedBackend({ primary, mirror: mirrorSpy, mirrorTimeoutMs: 500 })
      const store = createSessionStore({ backend: composite, dbName: 'chat-sdk', maxBytes: Infinity })
      await store.ready
      let err: any
      try { await store.load('ag', sid) } catch (e) { err = e }
      assert(err?.name === 'CorruptRecordError', '✓ 本地损坏 strict read 抛 CorruptRecordError')
      assert(mirrorSpy.stats.get === 0, '✓ 本地损坏不 fallback mirror(不用旧远端值掩盖)')
      store.dispose()
    }

    // F5 mirror 失败事件(去重/恢复/超时) + 恢复后补同步
    {
      const primary = createMemoryBackend()
      const mirrorMem = createMemoryBackend()
      let mirrorFail = true
      let hangMirror = false
      const mirror: StorageBackend = {
        async get(k, s) { if (hangMirror) return new Promise<undefined>(() => {}); return mirrorMem.get(k, s) },
        async set(k, v, s) { if (mirrorFail) throw new Error('HTTP 500'); return mirrorMem.set(k, v, s) },
        async del(k, s) { if (mirrorFail) throw new Error('HTTP 500'); return mirrorMem.del(k, s) },
        async scan(p, cb, s) { return mirrorMem.scan(p, cb, s) },
        async clearPrefix(p, s) { if (mirrorFail) throw new Error('HTTP 500'); return mirrorMem.clearPrefix(p, s) },
      }
      const composite = createSyncedBackend({ primary, mirror, dbName: 'sec152-f5', mirrorTimeoutMs: 200 })
      const events: StorageEvent[] = []
      const store = createSessionStore({ backend: composite, dbName: 'sec152-f5', maxBytes: Infinity, debounceMs: 0 })
      store.onEvent((e) => events.push(e))
      await store.ready
      const sid = await store.createSession('ag')
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'v1', timestamp: 1 }] as any })
      await store.flush(500)
      await sleep(30)
      const syncFails1 = events.filter((e) => e.type === 'write_failed' && e.target === 'sync' && e.kind === 'messages')
      assert(syncFails1.length === 1, '✓ mirror 失败 → write_failed{target:sync,kind:messages}')
      assert(store.getStatus!().pendingSync >= 1 && store.getStatus!().sync === true, '✓ 失败保留 pending 元数据(pendingSync≥1)')
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'v2', timestamp: 1 }] as any })
      await store.flush(500)
      await sleep(30)
      assert(events.filter((e) => e.type === 'write_failed' && e.target === 'sync' && e.kind === 'messages').length === 1, '✓ 同 key 连续 sync 失败去重只 1 条')
      mirrorFail = false
      await drainSessionStoreSync(store, 500)
      const mirrorMsg = await mirrorMem.get(encodeKey('sec152-f5', 'ag', sid, 'messages'))
      assert((mirrorMsg as any)?.[0]?.content === 'v2', '✓ 远端恢复后 drainSync 从 primary 读当前值补同步(v2)')
      assert(store.getStatus!().pendingSync === 0 && typeof store.getStatus!().lastSyncAt === 'number', '✓ 同步成功后 pendingSync=0 / lastSyncAt 更新')
      mirrorFail = true
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'v3', timestamp: 1 }] as any })
      await store.flush(500)
      await sleep(30)
      assert(events.filter((e) => e.type === 'write_failed' && e.target === 'sync' && e.kind === 'messages').length === 2, '✓ sync 成功后再次失败重新 emit')

      // 非阻塞:mirror 挂起时 flush/save 不等待 mirrorTimeout
      const primary2 = createMemoryBackend()
      const hangingMirror: StorageBackend = {
        async get() { return new Promise<undefined>(() => {}) },
        async set() { return new Promise<void>(() => {}) },
        async del() { return new Promise<void>(() => {}) },
        async scan() {},
        async clearPrefix() { return new Promise<void>(() => {}) },
      }
      const c2 = createSyncedBackend({ primary: primary2, mirror: hangingMirror, dbName: 'sec152-f5b', mirrorTimeoutMs: 40 })
      const events2: StorageEvent[] = []
      const s2 = createSessionStore({ backend: c2, dbName: 'sec152-f5b', maxBytes: Infinity, debounceMs: 0 })
      s2.onEvent((e) => events2.push(e))
      await s2.ready
      const sid2 = await s2.createSession('ag')
      const t0 = now()
      await s2.save('ag', sid2, { memory: 'HANG' })
      await s2.flush(500)
      const elapsed = now() - t0
      assert(elapsed < 60, `✓ mirror 挂起不拖慢本地 save/flush(elapsed ${elapsed}ms)`)
      await sleep(220)
      assert(s2.getStatus!().pendingSync >= 1, '✓ 挂起 mirror 超时后保留 pending')
      assert(events2.some((e) => e.type === 'write_failed' && e.target === 'sync' && e.timeout === true), '✓ mirror 超时写 write_failed{timeout:true}')
      s2.dispose()
      store.dispose()
    }

    // F6 队列/墓碑持久化与刷新恢复
    {
      const primary = createMemoryBackend()
      const failMirror: StorageBackend = {
        async get() { return undefined },
        async set() { throw new Error('offline') },
        async del() { throw new Error('offline') },
        async scan() {},
        async clearPrefix() { throw new Error('offline') },
      }
      const c1 = createSyncedBackend({ primary, mirror: failMirror, dbName: 'queuedb', mirrorTimeoutMs: 200 })
      const s1 = createSessionStore({ backend: c1, dbName: 'queuedb', maxBytes: Infinity, debounceMs: 0 })
      await s1.ready
      const sid = await s1.createSession('ag')
      await s1.save('ag', sid, { memory: 'QUEUE_VALUE' })
      await s1.flush(500)
      await sleep(40)
      const st1 = s1.getStatus!()
      assert(st1.pendingSync >= 1, `✓ mirror 离线 → pendingSync=${st1.pendingSync}`)
      const state = await primary.get('v:1::__pg_sync__::queuedb::state') as any
      assert(!!state && Array.isArray(state.ops) && state.ops.length >= 1, '✓ 队列持久化到保留前缀')
      assert(!JSON.stringify(state).includes('QUEUE_VALUE'), '✓ 持久化队列不存完整 value')
      s1.dispose()
      const recoveredMirror = createMemoryBackend()
      const c2 = createSyncedBackend({ primary, mirror: recoveredMirror, dbName: 'queuedb', mirrorTimeoutMs: 200 })
      const s2 = createSessionStore({ backend: c2, dbName: 'queuedb', maxBytes: Infinity, debounceMs: 0 })
      await s2.ready
      assert(s2.getStatus!().pendingSync >= 1, '✓ 新实例从保留键恢复 pending 队列')
      await drainSessionStoreSync(s2, 500)
      const got = await recoveredMirror.get(encodeKey('queuedb', 'ag', sid, 'memory'))
      assert(got === 'QUEUE_VALUE', '✓ 恢复队列后补同步成功(drainSync)')
      assert(s2.getStatus!().pendingSync === 0, '✓ 恢复补同步后 pendingSync=0')
      s2.dispose()
    }

    // F7 显式删除:墓碑阻止 fallback 复活 + 镜像删除后清墓碑;LRU 淘汰只清本地保留远端备份
    {
      const primary = createMemoryBackend()
      const mirrorMem = createMemoryBackend()
      let mirrorDelFail = false
      const mirror: StorageBackend = {
        async get(k, s) { return mirrorMem.get(k, s) },
        async set(k, v, s) { return mirrorMem.set(k, v, s) },
        async del(k, s) { return mirrorMem.del(k, s) },
        async scan(p, cb, s) { return mirrorMem.scan(p, cb, s) },
        async clearPrefix(p, s) {
          if (mirrorDelFail) throw new Error('mirror delete offline')
          return mirrorMem.clearPrefix(p, s)
        },
      }
      const c1 = createSyncedBackend({ primary, mirror, dbName: 'sec152-f7', mirrorTimeoutMs: 200 })
      const s1 = createSessionStore({ backend: c1, dbName: 'sec152-f7', maxBytes: Infinity, debounceMs: 0 })
      await s1.ready
      const sid = await s1.createSession('ag')
      await s1.save('ag', sid, { memory: 'TO_DELETE' })
      await s1.flush(500)
      await drainSessionStoreSync(s1, 500)
      await sleep(10)
      mirrorDelFail = true
      await s1.deleteSession('ag', sid)
      await sleep(40) // 等队列/墓碑持久化
      const state = await primary.get('v:1::__pg_sync__::sec152-f7::state') as any
      assert(Array.isArray(state?.tombstones) && state.tombstones.length === 1, '✓ 显式删除镜像失败 → 墓碑持久化')
      s1.dispose()
      // 新实例(镜像仍有旧数据):fallback 必须被墓碑拦截
      const c2 = createSyncedBackend({ primary, mirror, dbName: 'sec152-f7', mirrorTimeoutMs: 200 })
      const s2 = createSessionStore({ backend: c2, dbName: 'sec152-f7', maxBytes: Infinity, debounceMs: 0 })
      await s2.ready
      const beforeLoad = await mirrorMem.get(encodeKey('sec152-f7', 'ag', sid, 'memory'))
      assert(beforeLoad === 'TO_DELETE', '前置:镜像仍有旧数据')
      const loadedBlocked = await s2.load('ag', sid)
      assert(loadedBlocked === undefined, '✓ 墓碑存在 → load 不 fallback 恢复已删会话')
      mirrorDelFail = false
      await drainSessionStoreSync(s2, 500)
      const afterDel = await mirrorMem.get(encodeKey('sec152-f7', 'ag', sid, 'memory'))
      assert(afterDel === undefined, '✓ 远端恢复后 drain 执行镜像 clearPrefix')
      assert((await s2.load('ag', sid)) === undefined, '✓ 镜像删除后 load 仍 undefined')
      s2.dispose()
    }

    // F8 LRU 淘汰只清 primary,保留 mirror 备份,显式 by-id load 可恢复
    {
      const primary = createMemoryBackend()
      const mirrorMem = createMemoryBackend()
      const mirror: StorageBackend = {
        async get(k, s) { return mirrorMem.get(k, s) },
        async set(k, v, s) { return mirrorMem.set(k, v, s) },
        async del(k, s) { return mirrorMem.del(k, s) },
        async scan(p, cb, s) { return mirrorMem.scan(p, cb, s) },
        async clearPrefix(p, s) { return mirrorMem.clearPrefix(p, s) },
      }
      const composite = createSyncedBackend({ primary, mirror, dbName: 'sec152-f8', mirrorTimeoutMs: 500 })
      const store = createSessionStore({ backend: composite, dbName: 'sec152-f8', maxBytes: 300, maxBytesPerSession: 1000, debounceMs: 0 })
      await store.ready
      const a = await store.createSession('ag', undefined, 'sA')
      await store.save('ag', a, { memory: 'A'.repeat(150) })
      await store.flush(500)
      await drainSessionStoreSync(store, 500)
      await sleep(10)
      const b = await store.createSession('ag', undefined, 'sB')
      await store.save('ag', b, { memory: 'B'.repeat(150) })
      await store.flush(500)
      await drainSessionStoreSync(store, 500)
      await sleep(10)
      const c = await store.createSession('ag', undefined, 'sC')
      await store.save('ag', c, { memory: 'C'.repeat(150) })
      await store.flush(500)
      await drainSessionStoreSync(store, 500)
      await sleep(100) // 等 maybeEvict 完成
      const localA = await primary.get(encodeKey('sec152-f8', 'ag', a, '__meta__'))
      const mirrorA = await mirrorMem.get(encodeKey('sec152-f8', 'ag', a, 'memory'))
      const list = await store.listSessions('ag')
      assert(localA === undefined, '✓ LRU 淘汰清了最旧会话 A 的本地数据')
      assert(mirrorA === 'A'.repeat(150), '✓ 淘汰不删镜像(保留远端备份)')
      assert(!list.some((m) => m.sessionId === a), '✓ listSessions 不列出已淘汰会话(不触网)')
      assert(store.getStatus!().pendingSync === 0, '✓ 淘汰不产生 sync pending')
      const restoredA = await store.load('ag', a)
      assert(restoredA?.memory === 'A'.repeat(150), '✓ 显式 load(A) 从远端恢复被淘汰会话')
      store.dispose()
    }

    // F9 fallback 超时按 miss 返回,不拖死启动;不记录为 sync write_failed
    {
      const primary = createMemoryBackend()
      const hangingMirror: StorageBackend = {
        async get() { return new Promise<undefined>(() => {}) },
        async set() {},
        async del() {},
        async scan() {},
        async clearPrefix() {},
      }
      const composite = createSyncedBackend({ primary, mirror: hangingMirror, dbName: 'sec152-f9', fallbackTimeoutMs: 30, mirrorTimeoutMs: 200 })
      const store = createSessionStore({ backend: composite, dbName: 'sec152-f9', maxBytes: Infinity })
      await store.ready
      const t0 = now()
      const res = await store.load('ag', 'missing')
      const elapsed = now() - t0
      assert(res === undefined, '✓ fallback mirror 挂起 → 按 miss 返回 undefined(不抛)')
      assert(elapsed < 150, `✓ fallbackTimeoutMs 生效(elapsed ${elapsed}ms)`)
      assert(/远端回退读失败/.test(store.getStatus!().lastError ?? ''), '✓ fallback 超时 status.lastError 留痕')
      store.dispose()
    }

    // F10 fallback 超配额:返回快照但不写回 primary
    {
      const primary = createMemoryBackend()
      const mirror = createMemoryBackend()
      const sid = 'quota-remote'
      await mirror.set(encodeKey('chat-sdk', 'ag', sid, '__meta__'), { agentId: 'ag', sessionId: sid, createdAt: 1, lastAccessed: 1, bytes: 0 })
      await mirror.set(encodeKey('chat-sdk', 'ag', sid, 'messages'), [{ role: 'user', content: 'Q'.repeat(500), timestamp: 1 }])
      const composite = createSyncedBackend({ primary, mirror, mirrorTimeoutMs: 200 })
      const store = createSessionStore({ backend: composite, dbName: 'chat-sdk', maxBytes: Infinity, maxBytesPerSession: 50, debounceMs: 0 })
      await store.ready
      const snap = await store.load('ag', sid)
      assert((snap?.messages as any)?.[0]?.content?.startsWith('Q'), '✓ 远端快照超配额仍返回内存快照')
      const localMeta = await primary.get(encodeKey('chat-sdk', 'ag', sid, '__meta__'))
      assert(localMeta === undefined, '✓ 超配额跳过 primary 写回')
      assert(/超过单会话上限/.test(store.getStatus!().lastError ?? ''), '✓ 超配额跳过写回留痕 status.lastError')
      store.dispose()
    }

    // F11 组合后端 primary 配额降级只降 primary,保留 mirror/队列
    {
      const real = createMemoryBackend()
      let quotaOnce = true
      const primary: StorageBackend = {
        async get(k, s) { return real.get(k, s) },
        async set(k, v, s) {
          if (quotaOnce && k.endsWith('::messages')) {
            quotaOnce = false
            const err = new Error('quota full')
            ;(err as Error & { name: string }).name = 'QuotaExceededError'
            throw err
          }
          return real.set(k, v, s)
        },
        async del(k, s) { return real.del(k, s) },
        async scan(p, cb, s) { return real.scan(p, cb, s) },
        async clearPrefix(p, s) { return real.clearPrefix(p, s) },
      }
      const mirror = createMemoryBackend()
      const composite = createSyncedBackend({ primary, mirror, dbName: 'sec152-f11', mirrorTimeoutMs: 200 })
      const events: StorageEvent[] = []
      const store = createSessionStore({ backend: composite, dbName: 'sec152-f11', maxBytes: Infinity, debounceMs: 0 })
      store.onEvent((e) => events.push(e))
      await store.ready
      const sid = await store.createSession('ag')
      await store.save('ag', sid, { messages: [{ role: 'user', content: 'quota-degrade', timestamp: 1 }] as any })
      await store.flush(500)
      await drainSessionStoreSync(store, 500)
      await sleep(10)
      const st = store.getStatus!()
      assert(st.degraded === true && st.sync === true, '✓ primary 配额降级 → degraded=true 且 sync 保留')
      assert(events.some((e) => e.type === 'degraded'), '✓ 配额降级发 degraded 事件')
      const localMsg = await composite.get(encodeKey('sec152-f11', 'ag', sid, 'messages'))
      const mirrorMsg = await mirror.get(encodeKey('sec152-f11', 'ag', sid, 'messages'))
      assert((localMsg as any)?.[0]?.content === 'quota-degrade', '✓ 降级内存重写数据不丢(primary 读可回)')
      assert((mirrorMsg as any)?.[0]?.content === 'quota-degrade', '✓ 降级后 mirror 队列仍工作(数据已镜像)')
      store.dispose()
    }

    // F13 同 key 连续写 v1/v2:顺序保证最终镜像为 v2(旧完成不覆盖)
    {
      const primary = createMemoryBackend()
      const mirrorMem = createMemoryBackend()
      const written: unknown[] = []
      let first = true
      const slowMirror: StorageBackend = {
        async get(k, s) { return mirrorMem.get(k, s) },
        async set(k, v, s) {
          if (first) { first = false; await sleep(30) }
          if (k.endsWith('::memory')) written.push(v)
          return mirrorMem.set(k, v, s)
        },
        async del(k, s) { return mirrorMem.del(k, s) },
        async scan(p, cb, s) { return mirrorMem.scan(p, cb, s) },
        async clearPrefix(p, s) { return mirrorMem.clearPrefix(p, s) },
      }
      const composite = createSyncedBackend({ primary, mirror: slowMirror, dbName: 'sec152-f13', mirrorTimeoutMs: 500 })
      const store = createSessionStore({ backend: composite, dbName: 'sec152-f13', maxBytes: Infinity, debounceMs: 0 })
      await store.ready
      const sid = await store.createSession('ag')
      await store.save('ag', sid, { memory: 'v1' })
      await store.flush(500)
      await sleep(10)
      await store.save('ag', sid, { memory: 'v2' })
      await store.flush(500)
      await drainSessionStoreSync(store, 500)
      const got = await mirrorMem.get(encodeKey('sec152-f13', 'ag', sid, 'memory'))
      assert(got === 'v2', '✓ 同 key v1/v2 顺序镜像,最终值 v2(旧写不覆盖新写)')
      assert(written[written.length - 1] === 'v2', '✓ 最后一次 memory mirror 写为 v2')
      store.dispose()
    }

    // F12 异步 primary ready 门控 + dbName 不一致报错
    {
      const mem = createMemoryBackend()
      let releaseReady!: (ok: boolean) => void
      const readyP = new Promise<boolean>((r) => { releaseReady = r })
      const primary: StorageBackend = {
        ready: readyP,
        async get(k, s) { return mem.get(k, s) },
        async set(k, v, s) { return mem.set(k, v, s) },
        async del(k, s) { return mem.del(k, s) },
        async scan(p, cb, s) { return mem.scan(p, cb, s) },
        async clearPrefix(p, s) { return mem.clearPrefix(p, s) },
      }
      const composite = createSyncedBackend({ primary, mirror: createMemoryBackend(), dbName: 'my-app' })
      let mismatchThrew = false
      try { createSessionStore({ dbName: 'other-db', backend: composite }) } catch (e) { mismatchThrew = String(e).includes('不一致') }
      assert(mismatchThrew, '✓ StorageConfig.dbName 与组合 dbName 不一致 → 构造 throw')
      const store = createSessionStore({ dbName: 'my-app', backend: composite, maxBytes: Infinity })
      let pendingRejected = false
      try { await store.load('ag', 's1') } catch (e) { pendingRejected = String(e).includes('尚未就绪') }
      assert(pendingRejected, '✓ async primary ready 未落定窗口 → load 明确拒绝(durablePending)')
      releaseReady(true)
      assert((await store.ready) === true, '✓ primary ready 落定后 store.ready=true')
      assert((await store.load('ag', 's1')) === undefined, '✓ ready 后 load 正常')
      store.dispose()
    }
  }
}

/** 内部小工具:以指定 backend 构造 store(复用公开 createSessionStoreWithBackend 语义) */
function createSessionStoreWithBackendRaw(backend: StorageBackend, dbName: string, opTimeoutMs: number, extra: Record<string, unknown> = {}) {
  return createSessionStoreWithBackend({ dbName, debounceMs: 0, opTimeoutMs, ...extra }, backend)
}
