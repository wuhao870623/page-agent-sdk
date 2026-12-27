/**
 * sec-146:fix-common-path-failures —— 常见场景直接坏 / 静默失效的 12 条(源码层回归)
 * - 1.1 非法 JSON 的工具参数回灌自纠(#44):全非法 → 回灌重发 / 耗尽报错收口 / 混合 → 合法照常执行 + 非法回结构化错误
 * - 1.2 Anthropic 实例整形探测兼容 'anthropic'(1.5.x)/ 'chat-anthropic'(旧版)(#45;真实 ChatAnthropic 类在 e2e llm-provider)
 * - 1.3 图片按视觉成本估 token(#41):三处估算口径 + 纯文本历史不变
 * - 1.4 轮次中途 restore_last_checkpoint 不丢本轮回复(#43):只替换最近一条 user 消息之前的历史
 * - 2.1 safeStringify(undefined) / diff_data / history_data / query_data 对缺失值容错 + 差异快照侧过读取投影(#5)
 * - 2.2 摘要缓存跟随头部裁剪(#42)
 * - 3.1 createProxyLlm 相对 baseUrl 归一(#7)
 * - 4.1 排队保留图片与引用(#9)
 * 其余落点:3.2 skillStore → e2e storage;3.3 dom_edit 批内失败 → sec-128;4.2 SkillPanel / 4.3 lightbox → browser e2e。
 * 来源:2026-12 评审复现 local/review-2026-12-23/repro/。
 */
import { reactive, ref } from 'vue'
import { z } from 'zod'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessageChunk, SystemMessage, HumanMessage, ToolMessage } from '@langchain/core/messages'
import { ChatGenerationChunk } from '@langchain/core/outputs'
import { createAgent, trimContextIfNeededImpl } from '../../harness/createAgent'
import { defineTool } from '../../sdk/defineTool'
import { ensureAnthropicShaping } from '../../sdk/llmResolver'
import { estimateTokens, estimateContentTokens, DEFAULT_IMAGE_TOKENS } from '../../utils/modelCaps'
import { analyzeContext } from '../../utils/contextAnalysis'
import { createDataOps } from '../../tools/dataOps'
import { safeStringify } from '../../tools/jsonUtils'
import { useContextManager } from '../../composables/useContextManager'
import { trimMemoryMessagesImpl } from '../../utils/rounds'
import { createCheckpointManager, createCheckpointMiddleware } from '../../harness/checkpoint'
import { createProxyLlm } from '../../llm/proxyLlm'
import { useChat } from '../../composables/useChat'
import { createChatContext } from '../../composables/chatContext'
import type { TestCtx } from './_ctx'

/** 脚本化模型:每项 = { tool?: {name,args,id}[]; invalid?: {name,raw,id}[]; text? };越界复用最后一项 */
class ScriptedLLM extends BaseChatModel {
  idx = 0
  calls: any[][] = []
  constructor(private script: Array<{ tool?: Array<{ name: string; args?: Record<string, unknown>; id?: string }>; invalid?: Array<{ name: string; raw: string; id?: string }>; text?: string; finish?: string }>) { super({}) }
  _llmType(): string { return 'scripted' }
  bindTools(): this { return this }
  async *_streamResponseChunks(messages: any): AsyncGenerator<any> {
    this.calls.push(messages)
    const s = this.script[Math.min(this.idx, this.script.length - 1)]
    this.idx++
    if (s?.tool?.length) {
      const tcc = s.tool.map((tc, i) => ({ index: i, id: tc.id ?? `ok_${this.idx}_${i}`, type: 'tool_call_chunk', name: tc.name, args: JSON.stringify(tc.args ?? {}) }))
      yield new ChatGenerationChunk({ text: '', message: new AIMessageChunk({ content: '', tool_call_chunks: tcc as any }) })
    }
    if (s?.invalid?.length) {
      const base = s.tool?.length ?? 0
      const tcc = s.invalid.map((tc, i) => ({ index: base + i, id: tc.id ?? `bad_${this.idx}_${i}`, type: 'function', name: tc.name, args: tc.raw }))
      yield new ChatGenerationChunk({ text: '', message: new AIMessageChunk({ content: '', tool_call_chunks: tcc as any, ...(s.finish ? { response_metadata: { finish_reason: s.finish } } : {}) }) })
    }
    if (s?.text !== undefined) {
      yield new ChatGenerationChunk({ text: s.text, message: new AIMessageChunk({ content: s.text }) })
    }
  }
  async _generate(messages: any): Promise<any> {
    // 仅 coreModelCall 的 stream 路径被用;补一个合法实现防基类兜底抛错
    let agg: any = null
    for await (const c of this._streamResponseChunks(messages)) agg = agg ? agg.concat(c.message) : c.message
    return { generations: [{ text: '', message: agg ?? new AIMessageChunk({ content: '' }) }], llmOutput: {} }
  }
}

const user = (content: string) => [{ role: 'user' as const, content, timestamp: 1 }]

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx

  // ===== 1.1 非法 JSON 工具参数回灌自纠(#44) =====
  {
    const mk = (script: any[]) => {
      const ran: string[] = []
      const llm = new ScriptedLLM(script)
      const agent = createAgent({
        llm: llm as any,
        systemPrompt: '你是助手',
        tools: [defineTool({
          name: 'read', description: '读', schema: z.object({ jsonPath: z.string().optional(), hash: z.string().optional() }),
          handler: (a: any) => { ran.push(String(a?.jsonPath)); return `read:${a?.jsonPath}` },
        })],
        maxToolRounds: 4, maxRetries: 0,
      })
      return { llm, agent, ran }
    }
    // A. 全非法 → 回灌 → 第二次合法 → 执行 → 收口(不是空气泡)
    {
      const { llm, agent, ran } = mk([
        { invalid: [{ name: 'read', raw: '{"jsonPath": "title", hash: "abc"}', id: 'bad_1' }] },
        { tool: [{ name: 'read', args: { jsonPath: 'title' }, id: 'ok_1' }] },
        { text: '标题是 x。' },
      ])
      const ev: any[] = []
      const out = await agent.stream(user('标题是什么?'), (e: any) => ev.push(e))
      assert(out === '标题是 x。', `✓ 1.1 非法参数回灌后模型重发成功 → 正常收口(实际 ${JSON.stringify(out).slice(0, 40)})`)
      assert(ran.length === 1 && ran[0] === 'title', '✓ 1.1 工具只执行了重发后的合法调用(非法调用未执行)')
      assert(llm.calls.length === 3, `✓ 1.1 非法调用 → 回灌一次模型调用后正常收口(共 3 次;修前空气泡只 1 次)`)
      // 评审 P2-2:SDK 的回灌文案不是用户指令 —— 用户问句场景里自纠成功后,收口门禁应按真实问句豁免
      // (修前回灌被判成操作祈使 → 零工具门禁误触发 ×2 + 假 ZERO_TOOL_GATE_EXHAUSTED,多烧 2 次模型调用)
      const zg = agent.getGateStats()
      assert(zg.zero_tool_gate.retries === 0 && zg.zero_tool_gate.exhausted === 0, `✓ 1.1 自纠成功后收口门禁不误触发(zero_tool retries ${zg.zero_tool_gate.retries}/exhausted ${zg.zero_tool_gate.exhausted};修前 2/1)`)
      assert(!ev.some((e) => e.type === 'error'), `✓ 1.1 问句场景自纠成功后无假 *_EXHAUSTED 错误事件(实际 ${JSON.stringify(ev.filter((e) => e.type === 'error').map((e) => e.code))})`)
      const fb = llm.calls[1].map((m: any) => String(m.content)).find((c: string) => c.includes('出错的调用'))
      assert(!!fb && fb.includes('read') && fb.includes('不是合法 JSON'), '✓ 1.1 回灌文案指明哪个调用、参数哪里不合法')
      const aiAfter = llm.calls[1].find((m: any) => m._getType() === 'ai')
      assert(!!aiAfter && !JSON.stringify(aiAfter).includes('hash: \\"abc'), '✓ 1.1 历史里的 AI 消息已清洗(不回放原始非法参数,两种协议都不会悬空/空块)')
      assert(agent.getGateStats().format_retry.retries === 1, `✓ 1.1 inspect 口径计数 format_retry.retries=1(实际 ${agent.getGateStats().format_retry.retries})`)
      assert(agent.debugLogs.value.some((l: any) => l.data?.stage === 'format_retry' && l.data?.reason === 'invalid_tool_args'), '✓ 1.1 debugLogs 有 format_retry 留痕')
    }
    // B. 连续非法 → 预算耗尽 → 明确错误收口 + 留痕(不无限重试)
    {
      const { llm, agent } = mk([{ invalid: [{ name: 'read', raw: '{"jsonPath": "x", hash: "abc"}', id: 'bad_x' }] }])
      const ev: any[] = []
      const out = await agent.stream(user('标题是什么?'), (e: any) => ev.push(e))
      assert(llm.calls.length === 3, `✓ 1.1 回灌预算 2 次(1 初始 + 2 重试 = 3 次调用;实际 ${llm.calls.length})`)
      const err = ev.find((e) => e.type === 'error' && e.code === 'INVALID_TOOL_ARGS_EXHAUSTED')
      assert(!!err && String(out).includes('不是合法 JSON'), '✓ 1.1 耗尽 → observable 错误 + 明确的失败文案收口')
      assert(agent.debugLogs.value.some((l: any) => l.data?.stage === 'invalid_tool_args_exhausted'), '✓ 1.1 耗尽有 debugLogs 留痕')
      assert(agent.getGateStats().format_retry.exhausted === 1, '✓ 1.1 耗尽计数 format_retry.exhausted=1')
    }
    // C. 混合:合法 read + 非法 read 同一轮 → 合法照常执行、非法以该调用 id 回结构化错误
    {
      const { llm, agent, ran } = mk([
        { tool: [{ name: 'read', args: { jsonPath: 'title' }, id: 'ok_1' }], invalid: [{ name: 'read', raw: '{"jsonPath": "x", hash: "abc"}', id: 'bad_2' }] },
        { text: '收到错误,稍后重试。' },
      ])
      const ev: any[] = []
      const out = await agent.stream(user('标题是什么?'), (e: any) => ev.push(e))
      assert(out === '收到错误,稍后重试。', '✓ 1.1 混合形态 → 模型下一轮收到错误结果后正常收口')
      assert(ran.length === 1 && ran[0] === 'title', '✓ 1.1 混合形态 → 合法调用照常执行,非法调用不执行')
      const second = llm.calls[1]
      const ai = second.find((m: any) => m._getType() === 'ai')
      const tcs = (ai?.tool_calls ?? []).map((t: any) => t.id)
      assert(tcs.includes('ok_1') && tcs.includes('bad_2'), `✓ 1.1 混合形态 → 非法调用补成同 id 的 tool_call(防 ToolMessage 悬空;实际 ${JSON.stringify(tcs)})`)
      const badTool = second.find((m: any) => m instanceof ToolMessage && m.tool_call_id === 'bad_2')
      assert(!!badTool && String(badTool.content).startsWith('ERROR:') && String(badTool.content).includes('INVALID_TOOL_ARGS'), '✓ 1.1 混合形态 → 非法调用以该调用 id 回结构化错误结果')
      assert(agent.getGateStats().format_retry.retries === 1, '✓ 1.1 混合形态也计入 format_retry 计数')
      assert(ev.some((e) => e.type === 'tool_call' && e.id === 'bad_2'), '✓ 1.1 混合形态 → 非法调用也先发 tool_call 事件(UI 有可见步骤,结果按 id 归属;评审 P3-2)')
    }
    // D. 参数被截断(撞 max_tokens)→ 走截断回灌,但历史里的 AI 消息同样被清洗(评审 P3-3;修前原始 tool_calls 被回放悬空)
    {
      const { llm, agent, ran } = mk([
        // 单引号 + 被截断:partial-json 也解析不了 → 落 invalid_tool_calls;finish_reason 'length' → 走截断回灌
        { invalid: [{ name: 'read', raw: "{'jsonPath': 'title', 'value': 'aa", id: 'bad_t' }], finish: 'length' },
        { tool: [{ name: 'read', args: { jsonPath: 'title' }, id: 'ok_t' }] },
        { text: '分块写好了。' },
      ])
      const ev: any[] = []
      const out = await agent.stream(user('标题是什么?'), (e: any) => ev.push(e))
      assert(agent.debugLogs.value.some((l: any) => l.data?.stage === 'completion_truncated_retry'), '✓ 1.1 被截断的参数走截断回灌(分步写入指引)')
      const ai = llm.calls[1].find((m: any) => m._getType() === 'ai')
      assert(!!ai && !(ai as any).tool_calls?.length && !JSON.stringify(ai).includes('jsonPath') && String(ai.content).includes('未被系统执行'), `✓ 1.1 截断回灌前 AI 消息已清洗(无悬空 tool_calls;实际 ${JSON.stringify(ai).slice(0, 160)})`)
      assert(out === '分块写好了。' && ran.length === 1 && ran[0] === 'title', `✓ 1.1 截断回灌后模型重发合法调用并收口(工具执行 ${JSON.stringify(ran)})`)
    }
  }

  // ===== 1.2 Anthropic 实例整形探测(鸭子类型;#45;真实类在 e2e) =====
  {
    const mkFake = (type: string) => {
      const got: any[] = []
      const inst: any = {
        _llmType: () => type,
        invoke: async (input: any) => { got.push(input); return 'ok' },
        stream: async (input: any) => { got.push(input); return null },
      }
      return { inst, got }
    }
    const a = mkFake('anthropic') // @langchain/anthropic 1.5.x 实际返回值(_llmType() === 'anthropic')
    const ret = ensureAnthropicShaping(a.inst)
    assert(ret === a.inst && a.inst.__pgAnthropicShaped === true, '✓ 1.2 _llmType()==="anthropic"(1.5.x)→ 补丁打上(修前只认 chat-anthropic,永远打不上)')
    await a.inst.invoke([new SystemMessage('S'), new HumanMessage('u1'), new SystemMessage('MID')])
    const shaped = a.got[0][2]
    assert(shaped instanceof HumanMessage && String(shaped.content).includes('〔系统注记〕') && String(shaped.content).includes('MID'), '✓ 1.2 实例 invoke 的中部 system 被整形为带标记的 user')
    ensureAnthropicShaping(a.inst)
    await a.inst.invoke([new SystemMessage('S'), new HumanMessage('u1'), new SystemMessage('MID2')])
    assert(String(a.got[1][2].content) === '〔系统注记〕\nMID2', '✓ 1.2 幂等:二次调用不重复包装')
    const b = mkFake('chat-anthropic')
    ensureAnthropicShaping(b.inst)
    assert(b.inst.__pgAnthropicShaped === true, '✓ 1.2 旧版返回 chat-anthropic 仍兼容')
    const c = mkFake('chat-openai')
    ensureAnthropicShaping(c.inst)
    assert(c.inst.__pgAnthropicShaped === undefined, '✓ 1.2 非 Anthropic 实例不打补丁(零行为变化)')
    // 评审 P2-1:子 agent 自带的实例(subagents[i].llm / createHtmlSubagent({ llm }))不经 createChatSdk 的主模型路径 ——
    // 整形统一在 createAgent 入口做(构造与 setLlm 两处),覆盖主模型 / 预声明子 agent / spawn 全部路径
    const d = mkFake('anthropic')
    const bare = createAgent({ llm: d.inst as any, systemPrompt: 'x', tools: [] })
    assert(d.inst.__pgAnthropicShaped === true, '✓ 1.2 createAgent 入口对 Anthropic 实例整形(子 agent 自带实例的路径同样覆盖)')
    const e = mkFake('anthropic')
    bare.setLlm(e.inst as any)
    assert(e.inst.__pgAnthropicShaped === true, '✓ 1.2 agent.setLlm(实例)同样整形')
  }

  // ===== 1.3 图片按视觉成本估 token(#41) =====
  {
    const b64 = 'A'.repeat(666_667) // ≈500KB JPEG 的 base64
    const parts = [{ type: 'text', text: '看看这张图' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } }]
    assert(estimateContentTokens('看看这张图') === estimateTokens('看看这张图'), '✓ 1.3 字符串内容与 estimateTokens 同口径')
    const tok = estimateContentTokens(parts)
    assert(tok === estimateTokens('看看这张图') + DEFAULT_IMAGE_TOKENS, `✓ 1.3 图片段按固定视觉成本计(实际 ${tok},修前约 16.7 万)`)
    assert(DEFAULT_IMAGE_TOKENS === 1600, '✓ 1.3 默认每张 1600 token(评审实测 ~1~2K 量级)')
    const arrText = [{ type: 'text', text: 'aaaa' }, { type: 'text', text: '中文' }]
    assert(estimateContentTokens(arrText) === estimateTokens(JSON.stringify(arrText)), '✓ 1.3 无图片段的数组内容沿用旧口径(JSON 序列化后按字符)')
    assert(estimateContentTokens([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64 } }]) === DEFAULT_IMAGE_TOKENS, '✓ 1.3 Anthropic 形态 image 段同样按张计')
    assert(estimateContentTokens([{ type: 'image_url', image_url: { url: 'x', width: 1092, height: 1092 } }]) === 1590, '✓ 1.3 声明了尺寸 → 按面积档位((w*h)/750)')

    // 128K 窗口:有图不再把工具结果截成预览;纯文本历史的裁剪行为与此前相同
    const window = 128_000
    const budget = Math.round(window * 0.6)
    const build = (human: any) => [
      new SystemMessage('系统提示'.repeat(100)),
      human,
      new AIMessageChunk({ content: '' }),
      new ToolMessage({ tool_call_id: 'c1', content: JSON.stringify({ components: Array.from({ length: 40 }, (_, i) => ({ id: i, title: `组件${i}`, code: 'x'.repeat(20) })) }) }),
    ]
    const withImg = build(new HumanMessage({ content: parts as any }))
    const noImg = build(new HumanMessage('看看这张图'))
    const tWith = trimContextIfNeededImpl(withImg as any, budget)[3] as ToolMessage
    const tNo = trimContextIfNeededImpl(noImg as any, budget)[3] as ToolMessage
    assert(String(tWith.content).length === String(tNo.content).length && !String(tWith.content).startsWith('…[已自动压缩'), `✓ 1.3 128K 窗口带图:工具结果不被截(${String(tWith.content).length} 字符;修前 179)`)
    assert(!String(tNo.content).startsWith('…[已自动压缩'), '✓ 1.3 纯文本历史同样不触发裁剪(估算与此前一致)')
    // 纯文本超限时照旧截断(行为不变)
    const big = build(new HumanMessage('看看这张图'))
    big[3] = new ToolMessage({ tool_call_id: 'c1', content: 'DATA:' + 'y'.repeat(100_000) })
    const tBig = trimContextIfNeededImpl(big as any, 10_000)[3] as ToolMessage
    assert(String(tBig.content).startsWith('…[已自动压缩'), '✓ 1.3 纯文本超限仍照旧截断(裁剪逻辑本身未改)')
    // 占用分析口径一致
    const snapNo = analyzeContext(noImg as any, { contextWindow: 200000 })
    const snapWith = analyzeContext(withImg as any, { contextWindow: 200000 })
    assert(snapWith.totalTokens - snapNo.totalTokens === DEFAULT_IMAGE_TOKENS, `✓ 1.3 analyzeContext:有图比无图多 ${snapWith.totalTokens - snapNo.totalTokens}(=1600;修前 +12 万级)`)
  }

  // ===== 1.4 轮次中途回退不丢本轮回复(#43) =====
  {
    const runRound = async (midRound: boolean) => {
      const messages = reactive<any[]>([])
      const bind = reactive({ a: 1 })
      const vfsStore: any = { files: {}, consumeDirty: () => false }
      const mgr = createCheckpointManager({ getData: () => bind, consumeDataDirty: () => true, vfsStore, todosMw: { reset() {} } as any, getTodos: () => [], messages })
      const mw: any = createCheckpointMiddleware(mgr)
      await mw.beforeAgent?.()
      const fetchStream = async (_msgs: any[], onEvent: (e: any) => void) => {
        await mw.beforeModel?.() // 首次模型调用 → 存快照(此时 messages = [user, 流式占位])
        bind.a = 2 // 本轮 agent 改动
        onEvent({ type: 'tool_call', name: 'restore_last_checkpoint', args: {}, id: 't1' })
        const ok = mgr.restore()
        onEvent({ type: 'tool_result', name: 'restore_last_checkpoint', result: ok ? '已回退' : '失败', status: 'done', id: 't1' })
        onEvent({ type: 'text', delta: '已基于回退后的状态重新判断,结果是 42' })
        return '已基于回退后的状态重新判断,结果是 42'
      }
      let persisted: any[] = []
      const chat = useChat({ messages, fetchStream, onPersist: (m: any[]) => { persisted = m.map((x: any) => ({ role: x.role, content: String(x.content ?? '') })) } })
      await chat.sendMessage('把 a 改成 2')
      await mw.afterAgent?.()
      return { messages, persisted, bind }
    }
    // 轮次中途(中间件在途):保留本轮提问 + 占位 → 回复进消息集与落盘;数据回退
    const mid = await runRound(true)
    const midAsst = mid.messages.filter((m: any) => m.role === 'assistant' && m.content)
    assert(midAsst.length === 1 && String(midAsst[0].content).includes('结果是 42'), '✓ 1.4 轮次中途回退 → 本轮回复留在 messages(修前占位被 splice 出去,回复丢)')
    assert(mid.persisted.some((m: any) => m.role === 'assistant' && m.content.includes('结果是 42')), '✓ 1.4 轮次中途回退 → 落盘含本轮回复')
    assert(mid.bind.a === 1, '✓ 1.4 轮次中途回退 → 数据确实回退到检查点状态')
    assert(mid.messages.map((m: any) => m.role).join(',') === 'user,assistant', `✓ 1.4 轮次结束后恰好是「提问 + 回复」两条(快照尾部重复的 user 已去掉;修前整体替换后只剩 user:实际 ${mid.messages.map((m: any) => m.role).join(',')})`)
    // 对照:轮次结束后的回退(不在轮次中)→ 行为与现状一致(整体替换,去掉本轮回复)
    const msgs = reactive<any[]>([{ role: 'user', content: '问', timestamp: 1 }])
    const bind2 = reactive({ a: 1 })
    const mgr2 = createCheckpointManager({ getData: () => bind2, consumeDataDirty: () => true, vfsStore: { files: {}, consumeDirty: () => false } as any, todosMw: { reset() {} } as any, getTodos: () => [], messages: msgs })
    const mw2: any = createCheckpointMiddleware(mgr2)
    await mw2.beforeAgent?.(); await mw2.beforeModel?.()
    bind2.a = 9
    msgs.push({ role: 'assistant', content: '正常回复', timestamp: 2 })
    await mw2.afterAgent?.()
    mgr2.restore()
    assert(msgs.length === 1 && msgs[0].role === 'user' && bind2.a === 1, '✓ 1.4 不在轮次中回退 → 现状整体替换(回复去掉、数据回退)')
  }

  // ===== 2.1 diff_data / history_data / query_data 缺失值容错 + 差异快照侧投影(#5) =====
  {
    assert(safeStringify(undefined) === '(无)', '✓ 2.1 safeStringify(undefined) → "(无)"(修前抛 TypeError)')
    const schema = z.object({ title: z.string(), components: z.array(z.object({ type: z.string() })) })
    const bind: any = { title: 'p', components: [{ type: 'a' }, { type: 'b' }] }
    const t = ctx.byName(createDataOps({ schema, bind } as any))
    await t.write.invoke({ patch: { op: 'append', jsonPath: 'components', value: { type: 'c' } } })
    let d1 = ''
    let threw = false
    try { d1 = String(await t.diff_data.invoke({})) } catch { threw = true }
    assert(!threw && d1.includes('components.2: (无) → {"type":"c"}'), '✓ 2.1 数组新增元素后 diff_data 正常返回(修前 TypeError;缺失端显示 (无))')
    await t.write.invoke({ patch: { op: 'remove', jsonPath: 'components.2' } })
    const d2 = String(await t.diff_data.invoke({}))
    assert(d2.includes('components.2: {"type":"c"} → (无)'), '✓ 2.1 数组删除元素后 diff_data 正常返回')
    // 新增顶层 key
    const t2 = ctx.byName(createDataOps({ schema: z.object({ title: z.string(), meta: z.object({ x: z.number() }).optional() }), bind: { title: 'p' } } as any))
    await t2.write.invoke({ patch: { op: 'set', jsonPath: 'meta', value: { x: 1 } } })
    const d3 = String(await t2.diff_data.invoke({}))
    assert(d3.includes('meta: (无) → {"x":1}'), '✓ 2.1 新增顶层 key 的差异之前端显示为 (无)')
    // 快照侧过读取投影:diff 不泄露 __pgId
    const schema3 = z.object({ components: z.array(z.object({ type: z.string(), code: z.string() })) })
    const bind3: any = { components: [{ type: 'a', code: '<p>1</p>' }, { type: 'b', code: '<p>2</p>' }] }
    const t3 = ctx.byName(createDataOps({ schema: schema3, bind: bind3 } as any, { pgIdPaths: ['components'] }))
    await t3.write.invoke({ patch: { op: 'set', jsonPath: 'components.0.code', value: 'v2' } })
    await t3.write.invoke({ patch: { op: 'set', jsonPath: 'components.0.code', value: 'v3' } })
    const d4 = String(await t3.diff_data.invoke({}))
    assert(!d4.includes('__pgId') && d4.includes('components.0.code: "v2" → "v3"'), '✓ 2.1 差异输出不含 __pgId(快照侧过读取投影;修前泄露内部字段真值)')
    // history_data 指向快照里不存在的路径
    const t4 = ctx.byName(createDataOps({ schema: z.object({ components: z.array(z.object({ type: z.string() })) }), bind: { components: [{ type: 'a' }] } } as any))
    await t4.write.invoke({ patch: { op: 'set', jsonPath: 'components.0.type', value: 'b' } })
    let h = ''
    threw = false
    try { h = String(await t4.history_data.invoke({ jsonPath: 'components.5' })) } catch { threw = true }
    assert(!threw && h.includes('快照里没有这个路径'), '✓ 2.1 history_data 指向快照里不存在的路径 → 明确提示,不抛错')
    // query_data 命中值为 undefined
    const bind5: any = { items: [{ k: undefined, name: 'x' }] }
    const t5 = ctx.byName(createDataOps({ schema: z.object({ items: z.array(z.object({ k: z.any().optional(), name: z.string() })) }), bind: bind5 } as any))
    let q = ''
    threw = false
    try { q = String(await t5.query_data.invoke({ expr: '$.items[0].k' })) } catch { threw = true }
    assert(!threw && q.includes('"value":null'), '✓ 2.1 query_data 命中值为 undefined → 输出 null 不抛错(外层仍是合法 JSON)')
  }

  // ===== 2.2 摘要缓存跟随裁剪(#42) =====
  {
    type M = { role: 'user' | 'assistant' | 'system'; content: string; timestamp: number }
    const rnd = (n: number): M[] => [
      { role: 'user', content: `Q${n} ${'x'.repeat(40000)}`, timestamp: 1 },
      { role: 'assistant', content: `A${n} reply`, timestamp: 1 },
    ]
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const mkMgr = () => useContextManager({ contextWindow: 100000, enableLLMSummary: true, enableRecall: false, llmInvoke: async (p: string) => `LLMSUM[${(p.match(/[QA]\d+/g) || []).join(',')}]` })
    // 裁剪 + 通知(真实接线:createChatSdk.trimMemoryMessages 在 splice 后调 notifyHistoryTrimmed)
    {
      const cm = mkMgr()
      const messages: M[] = []
      for (let n = 1; n <= 8; n++) messages.push(...rnd(n))
      await cm.compress(messages as any)
      await sleep(30) // 后台 LLM 摘要落缓存(覆盖前 5 轮)
      const t = trimMemoryMessagesImpl(messages as any, 6)
      assert(t.trimmed && t.older.length === 2, '✓ 2.2 前置:trimMemoryMessagesImpl 裁掉 2 轮')
      messages.splice(t.deleteFrom, t.deleteCount, t.summary as M)
      cm.notifyHistoryTrimmed(t.older.length)
      messages.push(...rnd(9))
      const r2 = await cm.compress(messages as any)
      const out = r2.messages.map((m) => String(m.content)).join('\n')
      assert(out.includes('Q6'), `✓ 2.2 裁剪后第二次压缩:新滚入 older 的轮次(Q6)回到输出里(策略 ${r2.stats.strategy};修前 Q6 既不在摘要也不在近窗)`)
      assert(r2.stats.strategy.includes('prefix') || r2.stats.strategy.includes('index_tail'), '✓ 2.2 裁剪后缓存降为前缀缓存(只用于它确实覆盖的部分)')
    }
    // 对照:无裁剪时行为不变(缓存前缀命中)
    {
      const cm = mkMgr()
      const messages: M[] = []
      for (let n = 1; n <= 8; n++) messages.push(...rnd(n))
      await cm.compress(messages as any)
      await sleep(30)
      messages.push(...rnd(9))
      const r2 = await cm.compress(messages as any)
      assert(r2.stats.strategy.includes('llm_summary(prefix)') && r2.messages.map((m) => String(m.content)).join('\n').includes('Q6'), '✓ 2.2 无裁剪:缓存命中行为不变(前缀 + 索引增量)')
    }
    // 裁掉的轮数 ≥ 缓存覆盖数 → 缓存作废(不再当全覆盖)
    {
      const cm = mkMgr()
      const messages: M[] = []
      for (let n = 1; n <= 8; n++) messages.push(...rnd(n))
      await cm.compress(messages as any)
      await sleep(30)
      const t = trimMemoryMessagesImpl(messages as any, 2) // 裁掉 6 轮 ≥ 缓存覆盖 5
      messages.splice(t.deleteFrom, t.deleteCount, t.summary as M)
      cm.notifyHistoryTrimmed(t.older.length)
      // 补到重新满足触发条件(裁后只剩 2 轮,补 6 轮 → 8 轮)
      for (let n = 9; n <= 14; n++) messages.push(...rnd(n))
      const r2 = await cm.compress(messages as any)
      assert(!r2.stats.strategy.includes('cached') && !r2.stats.strategy.includes('llm_summary'), `✓ 2.2 裁掉 ≥ 覆盖轮数 → 缓存丢弃(策略 ${r2.stats.strategy},不再复用过期摘要)`)
    }
    // 竞态:后台摘要在裁剪之后才返回(启动于裁剪之前,基于旧轮次布局)→ 结果丢弃,不落缓存
    {
      let release: ((s: string) => void) | null = null
      let seen = ''
      const cm = useContextManager({
        contextWindow: 100000, enableLLMSummary: true, enableRecall: false,
        llmInvoke: (p: string) => { seen = p; return new Promise<string>((r) => { release = r }) },
      })
      const messages: M[] = []
      for (let n = 1; n <= 8; n++) messages.push(...rnd(n))
      await cm.compress(messages as any)                 // 触发压缩,后台摘要挂起未返回
      const firstPrompt = seen
      const t = trimMemoryMessagesImpl(messages as any, 6)
      messages.splice(t.deleteFrom, t.deleteCount, t.summary as M)
      cm.notifyHistoryTrimmed(t.older.length)            // 此刻裁剪(缓存还是 null)
      messages.push(...rnd(9))
      release!(`LLMSUM[${(firstPrompt.match(/[QA]\d+/g) || []).join(',')}]`)   // 旧布局的摘要这才回来
      await sleep(10)
      const r2 = await cm.compress(messages as any)
      const out2 = r2.messages.map((m) => String(m.content)).join('\n')
      assert(!r2.stats.strategy.includes('cached') && !r2.stats.strategy.includes('llm_summary'), `✓ 2.2 裁剪后才返回的后台摘要被丢弃(策略 ${r2.stats.strategy};修前落缓存并按旧轮数当全覆盖)`)
      assert(out2.includes('Q6') && out2.includes('Q7'), '✓ 2.2 竞态下新滚入的轮次(Q6/Q7)仍在压缩输出里')
    }
    // 评审 P2-3:历史被重排的路径不止头部裁剪 —— editAndResend 截断后重跑,旧时间线的 LLM 摘要不得复用
    // (修前 coveredCount 仍等于旧轮数 → 命中 cached,把被编辑掉的旧时间线摘要塞回上下文)
    {
      const cm = mkMgr()
      const nrnd = (n: number): M[] => [
        { role: 'user', content: `N${n} ${'y'.repeat(40000)}`, timestamp: 2 },
        { role: 'assistant', content: `NA${n} reply`, timestamp: 2 },
      ]
      const messages: M[] = []
      for (let n = 1; n <= 7; n++) messages.push(...rnd(n))
      await cm.compress(messages as any)
      await sleep(30) // 后台 LLM 摘要落缓存(覆盖旧时间线的前几轮)
      messages.splice(4)                        // 模拟编辑第 3 轮重跑:截掉第 3 轮及其后
      for (let n = 1; n <= 5; n++) messages.push(...nrnd(n))   // 换成新时间线
      const r2 = await cm.compress(messages as any)
      const out = r2.messages.map((m) => String(m.content)).join('\n')
      assert(!r2.stats.strategy.includes('cached') && !r2.stats.strategy.includes('llm_summary'), `✓ 2.2 编辑重跑后再压缩不复用旧时间线摘要(策略 ${r2.stats.strategy};修前 llm_summary(cached))`)
      assert(!out.includes('LLMSUM[') && out.includes('N3'), '✓ 2.2 新时间线的轮次在压缩输出里,旧时间线摘要不在')
    }
  }

  // ===== 3.1 createProxyLlm 相对 baseUrl 归一(#7) =====
  {
    const g = globalThis as any
    const prevLoc = g.location
    const prevFetch = g.fetch
    const urls: string[] = []
    g.location = { origin: 'https://portal.example', protocol: 'https:', hostname: 'portal.example' }
    g.fetch = async (input: any) => {
      urls.push(typeof input === 'string' ? input : (input?.url ?? String(input)))
      return new Response(JSON.stringify({ error: { message: 'stub', type: 'invalid_request_error' } }), { status: 400, headers: { 'content-type': 'application/json' } })
    }
    try {
      const proxy = createProxyLlm({ mode: 'proxy', baseUrl: '/api/llm', userToken: 'u-1', model: 'm' })
      await proxy.invoke('hi').catch(() => {})
      assert(urls.length === 1 && urls[0].startsWith('https://portal.example/api/llm/'), `✓ 3.1 proxy 模式相对 baseUrl → 补 origin 后发往归一地址(实际 ${urls[0]})`)
      const direct = createProxyLlm({ mode: 'direct', apiKey: 'sk-test', baseUrl: '/llm/v1', model: 'm' })
      await direct.invoke('hi').catch(() => {})
      assert(urls.length === 2 && urls[1].startsWith('https://portal.example/llm/v1/'), `✓ 3.1 direct 模式相对 baseUrl 同样归一(实际 ${urls[1]})`)
      const noBase = createProxyLlm({ mode: 'proxy', userToken: 'u-1', model: 'm' })
      await noBase.invoke('hi').catch(() => {})
      assert(urls.length === 3 && urls[2].startsWith('https://portal.example/'), `✓ 3.1 proxy 缺省 baseUrl 兜底 '/' 也补 origin(修前 Invalid URL;实际 ${urls[2]})`)
    } finally {
      if (prevLoc === undefined) delete g.location; else g.location = prevLoc
      if (prevFetch === undefined) delete g.fetch; else g.fetch = prevFetch
    }
  }

  // ===== 4.1 排队保留图片与引用(#9) =====
  {
    const events: string[] = []
    let calls = 0
    let release: (() => void) | null = null
    const pendingQuote = ref<{ text: string; source?: string } | null>(null)
    const ctxc = createChatContext({
      fetchStream: (async (_msgs: any[], onEvent: any, signal?: AbortSignal) => {
        calls++
        if (calls === 1) await new Promise<void>((r) => { release = r; signal?.addEventListener('abort', () => r(), { once: true }) })
        else await new Promise((r) => setTimeout(r, 5))
        onEvent({ type: 'text', delta: 'ok' })
        return 'ok'
      }) as any,
      pendingQuote: pendingQuote as any,
      onClearQuote: () => { events.push('clearQuote'); pendingQuote.value = null },
      getFocuses: () => [],
    } as any)
    const tick = () => new Promise((r) => setTimeout(r, 0))
    const img = (id: string) => ({ id, dataUri: 'data:image/png;base64,AAAA', mime: 'image/png', name: id + '.png', width: 1, height: 1 })
    const send = ctxc.send
    // 首轮:发送并卡在流中(loading=true)
    ctxc.inputText.value = '第一问'
    send()
    await tick()
    assert(ctxc.chat.state.loading === true, '✓ 4.1 前置:首轮在途(loading)')
    // 生成中:带图入队 → 图片随队保留(pendingImages 清空只是交给队列)
    ctxc.pendingImages.value = [img('img-B') as any]
    ctxc.inputText.value = '第二问(带图)'
    send()
    await tick()
    assert(ctxc.chat.queuedTasks.value.length === 1 && ctxc.chat.queuedTasks.value[0] === '第二问(带图)', '✓ 4.1 生成中带图发送 → 文本进入排队区')
    // 生成中:纯图(无文字)入队 → 纯图占位文本,不是空串
    ctxc.pendingImages.value = [img('img-C') as any]
    ctxc.inputText.value = ''
    send()
    await tick()
    assert(ctxc.chat.queuedTasks.value[1] === '[image]', `✓ 4.1 纯图入队 → 占位文本 "[image]"(不是空串;实际 ${JSON.stringify(ctxc.chat.queuedTasks.value[1])})`)
    // 生成中:引用 + 文字入队
    pendingQuote.value = { text: '被划选的原文', source: '某文档 · §2' }
    ctxc.inputText.value = '解释这段'
    send()
    await tick()
    assert(events.includes('clearQuote') && ctxc.chat.queuedTasks.value[2] === '解释这段', '✓ 4.1 带引用入队 → chip 清空(引用已交给队列)')
    // 放行 → 排队任务依次执行
    release?.()
    await new Promise((r) => setTimeout(r, 80))
    const userMsgs = (ctxc.chat.state.messages as any[]).filter((m) => m.role === 'user')
    assert(userMsgs.length === 4, `✓ 4.1 排队 3 条依次执行(共 4 条 user 消息;实际 ${userMsgs.length})`)
    assert(userMsgs[1]?.content === '第二问(带图)' && userMsgs[1]?.images?.length === 1, '✓ 4.1 带图排队项发出时带图(修前图片被清掉,图片数 0)')
    assert(userMsgs[2]?.content === '[image]' && userMsgs[2]?.images?.length === 1, '✓ 4.1 纯图排队项发出时带图,内容非空')
    assert(userMsgs[3]?.content === '解释这段' && userMsgs[3]?.quote?.text === '被划选的原文', '✓ 4.1 带引用排队项发出时带引用(修前被静默丢弃)')
  }
  // 排队附件与索引对齐:撤销带图排队项后,后续排队项不受影响
  {
    let release2: (() => void) | null = null
    let n2 = 0
    const ctxc2 = createChatContext({
      fetchStream: (async (_m: any[], onEvent: any, signal?: AbortSignal) => {
        n2++
        if (n2 === 1) await new Promise<void>((r) => { release2 = r; signal?.addEventListener('abort', () => r(), { once: true }) })
        else await new Promise((r) => setTimeout(r, 5))
        onEvent({ type: 'text', delta: 'ok' })
        return 'ok'
      }) as any,
      getFocuses: () => [],
    } as any)
    const img = (id: string) => ({ id, dataUri: 'data:image/png;base64,AAAA', mime: 'image/png', name: id + '.png', width: 1, height: 1 })
    ctxc2.inputText.value = 'A'
    ctxc2.send()
    await new Promise((r) => setTimeout(r, 0))
    ctxc2.pendingImages.value = [img('x') as any]
    ctxc2.inputText.value = 'B(带图)'
    ctxc2.send()
    await new Promise((r) => setTimeout(r, 0))
    ctxc2.pendingImages.value = [img('img-C') as any]
    ctxc2.inputText.value = 'C(也带图)'
    ctxc2.send()
    await new Promise((r) => setTimeout(r, 0))
    ctxc2.chat.removeQueuedTask(0) // 撤销 B(带图 img-B)
    release2?.()
    await new Promise((r) => setTimeout(r, 80))
    const um = (ctxc2.chat.state.messages as any[]).filter((m) => m.role === 'user')
    assert(um.length === 2 && um[1]?.content === 'C(也带图)' && um[1]?.images?.length === 1 && um[1]?.images?.[0]?.id === 'img-C', `✓ 4.1 撤销带图排队项后,下一条排队项带的是自己的图(附件与文本索引对齐;修前丢图,错位会拿到 img-B;实际 ${JSON.stringify(um[1]?.images?.map((i: any) => i.id))})`)
  }
  // 编辑排队项(✎):文本回填输入框时,图片与引用一并取回(评审 P3-1;修前附件随 removeQueuedTask 被丢掉)
  {
    let release3: (() => void) | null = null
    let n3 = 0
    const pq = ref<{ text: string; source?: string } | null>(null)
    const ctxc3 = createChatContext({
      fetchStream: (async (_m: any[], onEvent: any, signal?: AbortSignal) => {
        n3++
        if (n3 === 1) await new Promise<void>((r) => { release3 = r; signal?.addEventListener('abort', () => r(), { once: true }) })
        else await new Promise((r) => setTimeout(r, 5))
        onEvent({ type: 'text', delta: 'ok' })
        return 'ok'
      }) as any,
      pendingQuote: pq as any,
      onSetQuote: (q: any) => { pq.value = q },
      getFocuses: () => [],
    } as any)
    const tick = () => new Promise((r) => setTimeout(r, 0))
    const img = (id: string) => ({ id, dataUri: 'data:image/png;base64,AAAA', mime: 'image/png', name: id + '.png', width: 1, height: 1 })
    ctxc3.inputText.value = 'A'
    ctxc3.send()
    await tick()
    ctxc3.pendingImages.value = [img('img-D') as any]
    pq.value = { text: '引用原文', source: '§1' }
    ctxc3.inputText.value = '待编辑的提问'
    ctxc3.send()
    await tick()
    ctxc3.pendingImages.value = [img('img-E') as any]
    ctxc3.inputText.value = ''
    ctxc3.send()
    await tick()
    assert(ctxc3.chat.queuedTasks.value.length === 2, '✓ 4.1 前置:两条排队项(带图带引用 / 纯图)')
    ctxc3.editQueued(0)
    assert(ctxc3.chat.queuedTasks.value.length === 1 && ctxc3.inputText.value === '待编辑的提问' && ctxc3.pendingImages.value.length === 1 && (ctxc3.pendingImages.value[0] as any).id === 'img-D' && pq.value?.text === '引用原文', `✓ 4.1 编辑排队项 → 文本回填,图片与引用一并取回(修前附件丢失;图 ${ctxc3.pendingImages.value.length} 张,引用 ${JSON.stringify(pq.value)})`)
    ctxc3.send() // 重新入队(仍带图与引用)
    ctxc3.editQueued(0) // 纯图排队项(重新入队的那条排在它后面):输入框留空,不出现占位文本
    assert(ctxc3.chat.queuedTasks.value.length === 1 && ctxc3.inputText.value === '' && (ctxc3.pendingImages.value[0] as any)?.id === 'img-E', `✓ 4.1 编辑纯图排队项 → 图片取回、输入框不显示占位文本(实际 ${JSON.stringify(ctxc3.inputText.value)})`)
    release3?.()
    await new Promise((r) => setTimeout(r, 80))
    const um = (ctxc3.chat.state.messages as any[]).filter((m) => m.role === 'user')
    assert(um.length === 2 && um[1]?.content === '待编辑的提问' && um[1]?.images?.length === 1 && um[1]?.images?.[0]?.id === 'img-D' && um[1]?.quote?.text === '引用原文', '✓ 4.1 编辑后重新入队的消息发出时仍带图与引用')
  }
  // 非法参数重试耗尽:内置对话框里不再是「空轮」(评审 P2-4;修前说明文案只走 done 事件,占位 assistant 为空、气泡不渲染、空消息落盘)
  {
    const llm = new ScriptedLLM([{ invalid: [{ name: 'read', raw: '{"jsonPath": "x", hash: "abc"}', id: 'bad_z' }] }])
    const agent = createAgent({
      llm: llm as any, systemPrompt: '你是助手', maxToolRounds: 4, maxRetries: 0,
      tools: [defineTool({ name: 'read', description: '读', schema: z.object({}), handler: () => 'ok' })],
    })
    const messages = reactive<any[]>([])
    let persisted: any[] = []
    const chat = useChat({ messages, fetchStream: (m: any[], onEvent: any, signal?: AbortSignal) => agent.stream(m, onEvent, signal), onPersist: (m: any[]) => { persisted = m.map((x: any) => ({ role: x.role, content: String(x.content ?? '') })) } })
    await chat.sendMessage('把标题改成 x')
    const last = messages[messages.length - 1]
    assert(last?.role === 'assistant' && String(last.content).includes('不是合法 JSON'), `✓ 4.1 耗尽分支:对话框的助手消息带说明文案(修前 content 为空、气泡不渲染;实际 ${JSON.stringify(String(last?.content).slice(0, 40))})`)
    assert(persisted.length && String(persisted[persisted.length - 1].content).includes('不是合法 JSON'), '✓ 4.1 耗尽分支:落盘的末条消息非空')
  }
}
