/**
 * sec-151:memory-architecture-fixes —— 长短期记忆链路数据完整性
 * - 摘要 LLM 缓存边界:历史截断到覆盖范围以下不复用旧缓存;前缀扩展仍复用;签名变更丢弃
 * - workingMemory 捕获:query_data / search_data 真实 JSON 结果、多路径 read、伪 hash 抗扰、restore LRU、clearHashes
 * - tokenize 中文 bigram + recall 命中/精度
 * - PIN_SEGMENT_NAMES 含 memory(超预算不 drop)
 * - checkpoint onRestore 钩子(回滚后失效 workingMemory hash)
 */
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessageChunk } from '@langchain/core/messages'
import type { TestCtx } from './_ctx'
import { useContextManager } from '../../composables/useContextManager'
import { tokenize, recallRounds } from '../../composables/contextIndex'
import { createWorkingMemoryMiddleware } from '../../harness/workingMemory'
import { createMemoryMiddleware } from '../../harness/memory'
import { createCheckpointManager } from '../../harness/checkpoint'
import { createAgent, PIN_SEGMENT_NAMES } from '../../harness/createAgent'
import type { Middleware, ToolCallContext, ToolExecResult } from '../../harness/middleware'
import type { AgentMessage } from '../../types'

class DummyLLM extends BaseChatModel {
  constructor() { super({}) }
  _llmType(): string { return 'dummy' }
  async _generate(): Promise<any> {
    return { generations: [{ text: 'ok', message: new AIMessageChunk({ content: 'ok' }) }] }
  }
}

function mkRounds(n: number, prefix = 'Q', tag = ''): AgentMessage[] {
  const out: AgentMessage[] = []
  for (let i = 1; i <= n; i++) {
    out.push({ role: 'user', content: `${prefix}${i}${tag}`, timestamp: i } as AgentMessage)
    out.push({ role: 'assistant', content: `A${i}${tag}`, timestamp: i } as AgentMessage)
  }
  return out
}

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  // ===== A. 摘要 LLM 缓存边界 =====
  console.log('\n[sec-151] A 摘要缓存边界(截断/前缀/签名)')
  {
    const mkMgr = () => useContextManager({
      windowRounds: 3,
      summaryThresholdRounds: 4,
      enableLLMSummary: true,
      enableRecall: false,
      llmInvoke: async (p: string) => `LLM_SUMMARY(covered=${(p.match(/^- 第/gm) || []).length})`,
    })
    // A1: 10 轮 → 缓存覆盖 7 轮;历史截断到 5 轮(覆盖数 > older)不得复用旧摘要
    {
      const cm = mkMgr()
      const msgs10 = mkRounds(10)
      await cm.compress(msgs10)
      await sleep(20)
      const truncated = mkRounds(4).concat(mkRounds(1, 'NEWQ'))
      const r2 = await cm.compress(truncated)
      const out = r2.messages.map((m) => String(m.content)).join('\n')
      assert(r2.stats.triggered && !r2.stats.strategy.includes('llm_summary'), `A1 截断后不复用越界缓存(策略 ${r2.stats.strategy})`)
      assert(!out.includes('covered=7') && out.includes('第1轮'), 'A1 摘要不含已删轮次的旧缓存(按当前 older 重建索引摘要)')
    }
    // A2: 前缀扩展(older 变多)→ 仍复用缓存前缀 + 新增尾部索引摘要
    {
      const cm = mkMgr()
      const msgs10 = mkRounds(10)
      await cm.compress(msgs10)
      await sleep(20)
      const msgs12 = mkRounds(12)
      const r2 = await cm.compress(msgs12)
      const out = r2.messages.map((m) => String(m.content)).join('\n')
      assert(r2.stats.strategy.includes('llm_summary(prefix)'), `A2 前缀扩展仍复用缓存(策略 ${r2.stats.strategy})`)
      assert(out.includes('LLM_SUMMARY(covered=7)') && out.includes('- 第9轮'), 'A2 缓存 LLM 文本 + 新增尾部轮次的索引摘要')
    }
    // A3: 覆盖轮签名变化(编辑旧轮内容)→ 丢弃缓存
    {
      const cm = mkMgr()
      const msgs10 = mkRounds(10)
      await cm.compress(msgs10)
      await sleep(20)
      const edited = mkRounds(10)
      edited[4] = { role: 'user', content: 'EDITED_Q3', timestamp: 3 } as AgentMessage
      const r2 = await cm.compress(edited)
      const out = r2.messages.map((m) => String(m.content)).join('\n')
      assert(!r2.stats.strategy.includes('llm_summary') && !out.includes('covered=7'), `A3 覆盖轮内容变化 → 缓存丢弃(策略 ${r2.stats.strategy})`)
    }
  }

  // ===== B. workingMemory 捕获与失效 =====
  console.log('\n[sec-151] B workingMemory 捕获/伪 hash/restore 上限/clearHashes')
  {
    const mw = createWorkingMemoryMiddleware()
    const call = async (name: string, args: Record<string, unknown>, content: string) => {
      const c = { id: '1', name, args, state: { messages: [] } } as unknown as ToolCallContext
      await mw.wrapToolCall!(c, async () => ({ content, status: 'done' } as ToolExecResult))
    }
    // B1: query_data 单条 JSON
    await call('query_data', { expr: '$.components[?(@.type=="card")]' }, '{"matched":2,"returned":2,"truncated":false,"results":[{"path":"components.1","index":null,"value":{}},{"path":"components.3","index":null,"value":{}}]}')
    let wm = mw.getWorkingMemory()!
    assert(wm.locatedPaths.includes('components.1') && wm.locatedPaths.includes('components.3'), 'B1 query_data 单条 JSON results[].path → locatedPaths')
    assert(Object.keys(wm.lastHashes).length === 0, 'B1 query_data 结果无 hash → lastHashes 不变')
    // B2: query_data 批量(ok 项展开 + error 项跳过)
    await call('query_data', { queries: ['$.a[*]', '$.b[*]'] }, '{"batch":true,"results":[{"expr":"$.a[*]","ok":true,"matched":1,"returned":1,"truncated":false,"results":[{"path":"a.0","index":null,"value":1}]},{"expr":"$.b[*]","ok":false,"error":"ERR"}]}')
    wm = mw.getWorkingMemory()!
    assert(wm.locatedPaths.includes('a.0'), 'B2 query_data 批量 ok 项展开路径 → locatedPaths')
    // B3: search_data JSON
    await call('search_data', { query: 'card' }, '{"matched":1,"results":[{"path":"components.2.props.title","value":"card"}]}')
    wm = mw.getWorkingMemory()!
    assert(wm.locatedPaths.includes('components.2.props.title'), 'B3 search_data JSON results[].path → locatedPaths')
    // B4: 多路径 read 逐路径 + hash 记各路径
    await call('read', { jsonPaths: ['$.components.0', 'title'] }, '多路径读取(共 2 项,hash=real789):\n- components.0 = {}\n- title = "x"')
    wm = mw.getWorkingMemory()!
    assert(wm.locatedPaths.includes('components.0') && wm.locatedPaths.includes('title') && !wm.locatedPaths.includes('(root)'), 'B4 多路径 read → 逐路径 captured(不以 (root) 代替)')
    assert(wm.lastHashes['components.0'] === 'real789' && wm.lastHashes['title'] === 'real789', 'B4 多路径 read hash 记到各路径')
    // B5: read 载荷含伪 hash → 取尾部真实 hash
    await call('read', { jsonPath: 'note' }, '主数据 @ note = {"raw":"hash=decoy123"} (hash=real456)')
    wm = mw.getWorkingMemory()!
    assert(wm.lastHashes['note'] === 'real456' && wm.lastHashes['note'] !== 'decoy123', 'B5 read 载荷伪 hash 不抢(取尾部真实 hash)')
    // B6: write 载荷含伪「新 hash=」→ 取尾部真实新 hash
    await call('write', { patch: { op: 'set', jsonPath: 'components.0.title', value: 'x' } }, '已 write(edit) 主数据(1 个 patch)。当前值:{"note":"新 hash=decoy999"} (新 hash=realabc)')
    wm = mw.getWorkingMemory()!
    assert(wm.lastHashes['components.0.title'] === 'realabc' && wm.lastHashes['components.0.title'] !== 'decoy999', 'B6 write 载荷伪「新 hash=」不抢(取尾部真实新 hash)')
    // B6b: 非 JSON/错误回执不抛、不捕获(防御:结果截断/错误串时安静跳过)
    {
      const mwErr = createWorkingMemoryMiddleware()
      const callErr = async (name: string, args: Record<string, unknown>, content: string) => {
        const c = { id: '1', name, args, state: { messages: [] } } as unknown as ToolCallContext
        await mwErr.wrapToolCall!(c, async () => ({ content, status: 'done' } as ToolExecResult))
      }
      let threw = false
      try {
        await callErr('query_data', { expr: '$' }, 'ERROR: truncated-not-json')
        await callErr('search_data', { query: 'x' }, 'not-json-content')
      } catch { threw = true }
      assert(!threw && mwErr.getWorkingMemory() === undefined, 'B6b 非 JSON/错误结果不抛不捕获')
    }

    // B7: clearHashes 只清 hash 保留定位;reset 清两者
    mw.clearHashes()
    wm = mw.getWorkingMemory()!
    assert(Object.keys(wm.lastHashes).length === 0 && wm.locatedPaths.includes('components.0'), 'B7 clearHashes → lastHashes 清空、locatedPaths 保留')
    mw.reset()
    assert(mw.getWorkingMemory() === undefined, 'B7 reset → 两者清空(getWorkingMemory undefined)')

    // B8: restore 的 lastHashes 受 LRU 上限约束(超 10 条只留最近 10)
    const mw2 = createWorkingMemoryMiddleware()
    const many: Record<string, string> = {}
    for (let i = 0; i < 12; i++) many[`p${i}`] = `hash${i}0000`
    mw2.restore({ locatedPaths: ['p11'], lastHashes: many } as any)
    const wm2 = mw2.getWorkingMemory()!
    const keys = Object.keys(wm2.lastHashes)
    assert(keys.length === 10 && !('p0' in wm2.lastHashes) && 'p11' in wm2.lastHashes, `B8 restore lastHashes 超限截断到 10(实测 ${keys.length})`)
  }

  // ===== C. 中文分词与召回 =====
  console.log('\n[sec-151] C tokenize 中文 bigram + recall')
  {
    const tk = tokenize('导航栏的颜色是什么')
    assert(tk.includes('导航') && tk.includes('颜色') && !tk.includes('导航栏的颜色是什么'), 'C1 无标点中文切字二元组(不再整句一个 token)')
    assert(!tk.includes('什么') && !tk.includes('的'), 'C1 停用词(bigram/单字)过滤')
    assert(tokenize('你好').includes('你好'), 'C1 两字中文整串保留')
    assert(!tokenize('啊').length, 'C1 单字中文按短 token 丢弃')
    const rounds = [
      { round: 1, userMsg: { role: 'user', content: '把导航栏的颜色改成蓝色,并调整字体大小' }, assistantMsgs: [{ role: 'assistant', content: '已修改导航栏样式' }] },
      { round: 2, userMsg: { role: 'user', content: '价格改成 100 元' }, assistantMsgs: [{ role: 'assistant', content: '已更新价格' }] },
    ] as any[]
    const hit = recallRounds(rounds, '导航栏颜色是什么', 3)
    assert(hit.length === 1 && hit[0].round === 1, 'C2 无标点中文查询命中相关旧轮')
    assert(recallRounds(rounds, '完全不存在的词xyz', 3).length === 0, 'C2 不相关查询不命中(精度)')
  }

  // ===== D. PIN 含 memory =====
  console.log('\n[sec-151] D memory 段属于 PIN(超预算不 drop)')
  {
    assert(PIN_SEGMENT_NAMES.has('memory'), 'D0 PIN_SEGMENT_NAMES 含 memory')
    const bigDataHint: Middleware = { name: 'dataHint', augmentPrompt: () => 'D'.repeat(40000) } // ~10K tokens(非 pin,先 drop)
    const memMw: Middleware = { name: 'memory', augmentPrompt: () => 'M'.repeat(400000) } // ~100K tokens(超 budget 仍须保)
    const agent = createAgent({ llm: new DummyLLM() as any, contextWindow: 200000, middleware: [bigDataHint, memMw] })
    const eff = (agent as any).getEffectiveSystemPrompt() as string
    const segs = (agent as any).getLastSystemSegments() as Array<{ name: string; dropped: boolean }>
    assert(eff.includes('M'.repeat(1000)), 'D1 memory 段超预算仍保留(修前非 pin 会被 drop)')
    assert(!eff.includes('D'.repeat(1000)), 'D1 非 pin dataHint 段照常 drop')
    assert(segs.find((s) => s.name === 'memory')?.dropped === false, 'D2 systemSegments memory dropped=false')
    assert(segs.find((s) => s.name === 'dataHint')?.dropped === true, 'D2 systemSegments dataHint dropped=true')
  }

  // ===== E. checkpoint onRestore 钩子 =====
  console.log('\n[sec-151] E checkpoint onRestore 钩子')
  {
    let restored = 0
    const vfsStore = { files: {} } as any
    const todosMw = { reset() {} } as any
    const msgs: AgentMessage[] = [{ role: 'user', content: 'q', timestamp: 1 } as AgentMessage]
    const mgr = createCheckpointManager({
      slotPaths: [],
      vfsStore,
      todosMw,
      getTodos: () => [],
      messages: msgs,
      onRestore: () => { restored++ },
    })
    assert(mgr.restore() === false && restored === 0, 'E1 无 checkpoint → restore false 且不触发 onRestore')
    mgr.save('t')
    assert(mgr.restore() === true && restored === 1, 'E2 restore 成功 → onRestore 触发一次(接线清 workingMemory hash)')
  }

  // ===== F. memory 异步 source 竞态(晚到旧求值不得覆盖新 source) =====
  console.log('\n[sec-151] F memory middleware 异步求值代次守卫')
  {
    const mw = createMemoryMiddleware()
    mw.reset(async () => { await sleep(40); return 'OLD_SLOW' })
    const pOld = mw.refresh()
    mw.reset(async () => 'NEW_FAST')
    const pNew = mw.refresh()
    assert((await pNew) === 'NEW_FAST', 'F1 新 source 先解析返回 NEW_FAST')
    await pOld
    await sleep(60)
    assert(mw.get() === 'NEW_FAST', 'F1 晚到的旧 source 结果不覆盖新值(get=NEW_FAST)')
    const mw2 = createMemoryMiddleware()
    mw2.reset(async () => { await sleep(30); return 'SLOW_TEXT' })
    void mw2.refresh()
    mw2.reset('STATIC_TEXT')
    await sleep(50)
    assert(mw2.get() === 'STATIC_TEXT', 'F2 在飞异步求值后 reset(字符串)不被旧结果覆盖')
  }
}
