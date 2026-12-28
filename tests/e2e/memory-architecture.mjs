// memory-architecture-fixes:agent 长短期记忆链路数据完整性(顶层运行时集成)
// - memory 持久化闭环(setMemory 切会话往返 / 刷新恢复 / 空串清空 / options.memory 优先)
// - workingMemory 失效:setData / importData 整体替换清空;checkpoint restore 清 lastHashes
// - memory 段属于系统段 PIN(超预算不 drop)
import { setupEnv, createAssert, FAKE_LLM, MIN_CAPS, createChatSdk, z } from './_helpers.mjs'
import { stubModel } from './_stub-model.mjs'

function mkBackend() {
  const map = new Map()
  return {
    map,
    async get(k) { return map.has(k) ? map.get(k) : undefined },
    async set(k, v) { map.set(k, v) },
    async del(k) { map.delete(k) },
    async scan(prefix, cb) { for (const [k, v] of Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b))) { if (k.startsWith(prefix)) { if (cb(k, v) === false) break } } },
    async clearPrefix(prefix) { for (const k of Array.from(map.keys())) if (k.startsWith(prefix)) map.delete(k) },
  }
}

const DATA = () => ({ schema: z.object({ title: z.string() }), bind: { title: 't' } })

export async function run() {
  setupEnv()
  const ctx = createAssert(); const { assert } = ctx

  console.log('[e2e:memory-architecture] memory 持久化闭环(setMemory → 切会话往返 / 刷新恢复 / 清空 / options 优先)')
  {
    const backend = mkBackend()
    const storage = { backend, maxBytes: Infinity, debounceMs: 1 }
    const capsMem = { ...MIN_CAPS, memory: true }
    const sdk1 = createChatSdk({ ui: false, id: 'e2e-mem-persist', storage, llm: FAKE_LLM, autoTitle: false, capabilities: capsMem })
    await sdk1.mount()
    const idA = sdk1.sessionId
    assert(sdk1.inspect().memory === '', '初始(无 options.memory)memory 为空')
    sdk1.setMemory('LTM_X')
    assert(sdk1.inspect().memory === 'LTM_X', 'setMemory 后 inspect().memory 反映')
    await sdk1.switchSession()
    assert(sdk1.inspect().memory === '', '切到新会话 → memory 空(新会话无值)')
    await sdk1.switchSession(idA)
    assert(sdk1.inspect().memory === 'LTM_X', '切回 A → memory 恢复(有持久化往返;修前为空)')
    sdk1.setMemory('')
    await sdk1.switchSession() // 切走前落盘 A 的 memory '' 并 flush(此刻在 B)
    {
      // 刷新恢复空串(清空落盘覆盖旧值,不是靠切会话预清)
      const sdkEmpty = createChatSdk({ ui: false, id: 'e2e-mem-persist', storage: { backend, maxBytes: Infinity, debounceMs: 1 }, llm: FAKE_LLM, autoTitle: false, capabilities: capsMem, session: { id: idA } })
      await sdkEmpty.mount()
      assert(sdkEmpty.inspect().memory === '', "setMemory('') 清空后新实例恢复仍为空串(空值落盘覆盖)")
      sdkEmpty.unmount()
    }
    await sdk1.switchSession(idA)
    assert(sdk1.inspect().memory === '', "setMemory('') 清空后往返仍为空串")
    sdk1.setMemory('LTM_Y')
    await sdk1.switchSession() // 切走前落盘 A 的 memory 并 flush
    sdk1.unmount()

    const sdk2 = createChatSdk({ ui: false, id: 'e2e-mem-persist', storage: { backend, maxBytes: Infinity, debounceMs: 1 }, llm: FAKE_LLM, autoTitle: false, capabilities: capsMem, session: { id: idA } })
    await sdk2.mount()
    assert(sdk2.inspect().memory === 'LTM_Y', '新实例按 session.id 恢复 A 的 memory(刷新恢复)')
    sdk2.unmount()

    const sdk3 = createChatSdk({ ui: false, id: 'e2e-mem-persist', storage: { backend, maxBytes: Infinity, debounceMs: 1 }, llm: FAKE_LLM, autoTitle: false, capabilities: capsMem, session: { id: idA } })
    await sdk3.mount()
    const before = sdk3.inspect().memory
    sdk3.unmount()
    const sdk4 = createChatSdk({ ui: false, id: 'e2e-mem-persist', storage: { backend, maxBytes: Infinity, debounceMs: 1 }, llm: FAKE_LLM, autoTitle: false, capabilities: capsMem, session: { id: idA }, memory: 'OPT_MEM' })
    await sdk4.mount()
    assert(before === 'LTM_Y' && sdk4.inspect().memory === 'OPT_MEM', 'options.memory 存在时优先于快照值')
    sdk4.unmount()
  }

  console.log('[e2e:memory-architecture] memory 异步 source 解析后落盘 / refreshMemory 落盘')
  {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const backend = mkBackend()
    const storage = { backend, maxBytes: Infinity, debounceMs: 1 }
    let dyn = 'DYN_1'
    const sdk = createChatSdk({ ui: false, id: 'e2e-mem-async', storage, llm: FAKE_LLM, autoTitle: false, capabilities: { ...MIN_CAPS, memory: true } })
    await sdk.mount()
    const readMemKind = () => { let v; for (const [k, val] of backend.map) if (k.endsWith('::memory')) v = val; return v }
    sdk.setMemory(async () => dyn)
    assert((await sdk.refreshMemory()) === 'DYN_1', 'async memory source 求值返回 DYN_1')
    await sleep(40)
    assert(readMemKind() === 'DYN_1', 'setMemory(async) 解析完成后落盘 memory kind')
    dyn = 'DYN_2'
    const refreshed = await sdk.refreshMemory()
    assert(refreshed === 'DYN_2' && sdk.inspect().memory === 'DYN_2', 'refreshMemory 重新求值并反映最新文本')
    await sleep(40)
    assert(readMemKind() === 'DYN_2', 'refreshMemory 后落盘最新文本')
    sdk.unmount()
  }

  console.log('[e2e:memory-architecture] workingMemory 失效:setData / importData 整体替换清空(含空标记落盘)')
  {
    const sdk = createChatSdk({ ui: false, id: 'e2e-mem-wm-setdata', storage: 'memory', llm: stubModel({ toolCalls: [{ name: 'read', args: {} }] }, { text: 'done' }), autoTitle: false, capabilities: MIN_CAPS, data: DATA() })
    await sdk.mount()
    const id0 = sdk.sessionId
    await sdk.send('读一下')
    const wmBefore = sdk.inspect().workingMemory
    assert(!!wmBefore && wmBefore.locatedPaths.includes('(root)') && Object.keys(wmBefore.lastHashes).length >= 1, '前置:read 后工作记忆有定位路径与 hash')
    sdk.setData({ schema: z.object({ title: z.string() }), bind: { title: 'new' } })
    assert(sdk.inspect().workingMemory === undefined, 'setData 整体替换 → 工作记忆清空(旧路径/hash 失效)')
    await sdk.switchSession()
    await sdk.switchSession(id0)
    assert(sdk.inspect().workingMemory === undefined, 'setData 清空后切走切回不复活(空标记覆写旧快照)')
    sdk.unmount()

    const sdk2 = createChatSdk({ ui: false, id: 'e2e-mem-wm-import', storage: 'memory', llm: stubModel({ toolCalls: [{ name: 'read', args: {} }] }, { text: 'done' }), autoTitle: false, capabilities: MIN_CAPS, data: DATA() })
    await sdk2.mount()
    const id2 = sdk2.sessionId
    await sdk2.send('读一下')
    assert(!!sdk2.inspect().workingMemory?.lastHashes && Object.keys(sdk2.inspect().workingMemory.lastHashes).length >= 1, '前置(importData):工作记忆有 hash')
    const imp = sdk2.importData({ title: 'imported' })
    assert(imp.ok === true && sdk2.inspect().workingMemory === undefined, 'importData 整体替换 → 工作记忆清空')
    await sdk2.switchSession()
    await sdk2.switchSession(id2)
    assert(sdk2.inspect().workingMemory === undefined, 'importData 清空后切走切回不复活(空标记覆写旧快照)')
    sdk2.unmount()
  }

  console.log('[e2e:memory-architecture] checkpoint restore → 清 workingMemory lastHashes(保留定位)')
  {
    const sdk = createChatSdk({ ui: false, id: 'e2e-mem-wm-ckpt', storage: 'memory', llm: stubModel({ toolCalls: [{ name: 'read', args: {} }] }, { text: 'done' }), autoTitle: false, capabilities: MIN_CAPS, checkpoint: true, data: DATA() })
    await sdk.mount()
    await sdk.send('读一下')
    const before = sdk.inspect().workingMemory
    assert(!!before && Object.keys(before.lastHashes).length >= 1, '前置:checkpoint 场景工作记忆有 hash')
    const ok = sdk.restoreLastCheckpoint()
    assert(ok === true, 'restoreLastCheckpoint 成功')
    const after = sdk.inspect().workingMemory
    assert(!!after && Object.keys(after.lastHashes).length === 0 && after.locatedPaths.includes('(root)'), 'checkpoint 回退后 lastHashes 清空、locatedPaths 保留')
    sdk.unmount()
  }

  console.log('[e2e:memory-architecture] memory 段属于系统段 PIN(超预算不 drop)')
  {
    const sdk = createChatSdk({
      ui: false, id: 'e2e-mem-pin', storage: 'memory', llm: stubModel({ text: 'ok' }), autoTitle: false,
      capabilities: { ...MIN_CAPS, memory: true },
      memory: 'M'.repeat(400000),
      middleware: [{ name: 'customBig', augmentPrompt: () => 'C'.repeat(40000) }],
    })
    await sdk.mount()
    await sdk.send('hi') // memory 中间件 beforeAgent 才把选项文本写入 state.memory(首轮后 inspect 可见段构成)
    const info = sdk.inspect()
    assert(info.systemPrompt.includes('M'.repeat(1000)), 'memory 段超预算仍保留(修前会被当非 pin 段 drop)')
    const segs = info.systemSegments || []
    assert(segs.find((s) => s.name === 'memory')?.dropped === false, 'systemSegments: memory dropped=false')
    assert(segs.find((s) => s.name === 'customBig')?.dropped === true, 'systemSegments: 非 pin 自定义段照常 drop')
    sdk.unmount()
  }

  return { pass: ctx.pass, fail: ctx.fail }
}
