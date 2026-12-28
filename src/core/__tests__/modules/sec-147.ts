/**
 * sec-147:structure-tool-outcomes —— 工具结果的结构化成败元数据
 * - A 派生规则与上报形态:deriveToolOutcome / outcomeCodeOf / ensureToolOutcome / outcomeOf / withToolOutcome / toolErrorText
 * - B 归一点(中间件洋葱):短路返回同样补 outcome、外层中间件读 next() 时已派生、显式 outcome 不被覆盖
 * - C 执行器产生点:ERROR 结构串派生、抛错 TOOL_ERROR、超时 TOOL_TIMEOUT、工具不存在 TOOL_NOT_FOUND;status 语义不变
 * - D 机械等价基线(2.1):旧嗅探判定 vs 新 outcome 判定在既有样本上逐一相同 + 纠偏样本(含「未写入」数据)
 * - E 产出侧文本冻结(3.1/3.2):screenshot / domEdit / domTool 迁移前 16 条回执逐字不变
 * - F 产出侧带码(3.3):fetch_document / proposals / MCP 工具错误
 * - G 纠偏 4.1(#49 连续写失败计入业务失败)
 * - H 纠偏 4.2(#46 数据含「未写入」不再误判)+ I written 口径(dataOps 写返回点)
 * - J 纠偏 4.4(verify 写后读回读 outcome,不再靠 13 词关键词)
 * - K 纠偏 4.3(spawn_agents 全失败 → ERROR 结构 → 不计等效写 → 零工具门禁回灌;部分成功保持原文本)
 * 来源:openspec/changes/structure-tool-outcomes;评审报告 #46 #49 与 spawn_agents 条。
 */
import { z } from 'zod'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessageChunk } from '@langchain/core/messages'
import { ChatGenerationChunk } from '@langchain/core/outputs'
import type { TestCtx } from './_ctx'
import {
  TOOL_OUTCOME_KEY, deriveToolOutcome, ensureToolOutcome, outcomeOf, outcomeCodeOf,
  withToolOutcome, toolErrorText,
} from '../../tools/toolError'
import { composeToolCall, type ToolExecResult } from '../../harness/middleware'
import { createAgent } from '../../harness/createAgent'
import { createSubagentMiddleware } from '../../harness/subagent'
import { createUsageHintsMiddleware } from '../../harness/usageHints'
import { isSuccessfulWriteResult } from '../../harness/writeGate'
import { createWriteBackCheck } from '../../harness/verify'
import { createInitialState } from '../../harness/state'
import { createDataOps } from '../../tools/dataOps'
import { defineTool } from '../../sdk/defineTool'
import { STALE_PLACEHOLDER_MARK } from '../../harness/readInvalidation'
import { createScreenshotTool, createViewImageTool } from '../../tools/screenshot'
import { createDomEditTools } from '../../tools/domEdit'
import { getDomTool, readPageTool, readPageSelectorFeedback } from '../../tools/domTool'
import { fetchDocumentTool } from '../../tools/fetchDoc'
import { createProposalChannel } from '../../sdk/proposals'
import { hashContent } from '../../tools/proposalOps'
import { extractText } from '../../mcp/client'

/** 脚本化假模型:toolCalls / text / throw(400 非重试);队列耗尽回落到「完成」 */
type ScriptRes = { toolCalls?: Array<{ name: string; args?: Record<string, unknown>; id?: string }>; text?: string; throw?: string }
class ScriptedLLM extends BaseChatModel {
  idx = 0
  calls: any[][] = []
  systemTexts: string[] = []
  /** 子 agent 装配校验要求 ≥200K 窗口(stubModel 同款声明;缺省 32K 会被最小窗口校验拦在调模型之前) */
  contextWindow = 200000
  constructor(private script: ScriptRes[]) { super({}) }
  _llmType(): string { return 'scripted' }
  bindTools(): this { return this }
  private next(): ScriptRes {
    const r = this.script[this.idx]
    this.idx++
    return r ?? { text: '完成' }
  }
  async *_streamResponseChunks(messages: any): AsyncGenerator<any> {
    this.calls.push(messages)
    const sys = messages[0]?.content
    this.systemTexts.push(
      typeof sys === 'string' ? sys
        : Array.isArray(sys) ? sys.map((p: any) => (typeof p === 'string' ? p : p?.text ?? '')).join('')
        : '',
    )
    const r = this.next()
    if (r.throw) {
      const e: any = new Error(r.throw)
      e.status = 400
      throw e
    }
    const msg = new AIMessageChunk({
      content: r.text ?? '',
      ...(r.toolCalls?.length ? {
        tool_call_chunks: r.toolCalls.map((tc, i) => ({
          index: i, id: tc.id ?? `call_sec147_${this.idx}_${i}`, type: 'tool_call_chunk', name: tc.name, args: JSON.stringify(tc.args ?? {}),
        })),
      } : {}),
    })
    yield new ChatGenerationChunk({ text: r.text ?? '', message: msg })
  }
  async _generate(messages: any): Promise<any> {
    let agg: any = null
    for await (const c of this._streamResponseChunks(messages)) agg = agg ? agg.concat(c.message) : c.message
    return { generations: [{ text: '', message: agg ?? new AIMessageChunk({ content: '' }) }], llmOutput: {} }
  }
}

/** 解析 `ERROR: {json}` 结构体;非该形态返回 null */
const parseErr = (content: string): Record<string, any> | null => {
  if (!content.startsWith('ERROR: ')) return null
  try { return JSON.parse(content.slice('ERROR: '.length)) as Record<string, any> } catch { return null }
}

/** 取消息列表里的 ToolMessage(正文 + 随消息带下去的 outcome) */
const toolMsgsOf = (msgs: any[] = []) => msgs
  .filter((m) => (m.getType?.() ?? m._getType?.()) === 'tool')
  .map((m) => ({ content: String(m.content), outcome: m.additional_kwargs?.__pgOutcome as { ok?: boolean; code?: string; written?: boolean } | undefined }))

const CFG_MAIN = { configurable: { __pgDataScope: '' } }

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  console.log('\n[sec-147] structure-tool-outcomes:结构化成败元数据 + 文本冻结 + 三处纠偏')

  // ===== A. 派生规则与上报形态(D1 / D2 / D5 裸文案出口)=====
  {
    const d1 = deriveToolOutcome('ERROR: {"error":"SCHEMA_INVALID","message":"…"}', 'done')
    assert(d1.ok === false && d1.code === 'SCHEMA_INVALID', '✓ A1 ERROR 结构串 → {ok:false, code:SCHEMA_INVALID}')
    const d2 = deriveToolOutcome('已写入 title', 'done')
    assert(d2.ok === true && d2.code === undefined && d2.written === undefined, '✓ A2 普通回执 → {ok:true}(无 code/written)')
    const d3 = deriveToolOutcome('ERROR: 纯文本失败', 'done')
    assert(d3.ok === false && d3.code === undefined, '✓ A3 ERROR: 后非 JSON → ok:false 且 code 省略')
    const d4 = deriveToolOutcome('普通文本', 'error')
    assert(d4.ok === false, '✓ A4 status=error 短路 → ok:false')
    const d5 = deriveToolOutcome('ERROR: {"error":"X","message":"m"}\n第二行', 'done')
    assert(d5.ok === false && d5.code === 'X', '✓ A5 多行 ERROR 回执仍取到错误码')
    const d6 = deriveToolOutcome({ a: 1 } as any, 'done')
    assert(d6.ok === true, '✓ A6 非字符串 content 也不抛错(按文本化后判前缀)')
    assert(outcomeCodeOf('ERROR: {"error":"A"}') === 'A', '✓ A7 outcomeCodeOf 取 JSON error 字段')
    assert(outcomeCodeOf('普通') === undefined && outcomeCodeOf('ERROR: 裸文案') === undefined, '✓ A8 outcomeCodeOf 非 ERROR / 非 JSON → undefined')

    const e1 = ensureToolOutcome({ content: 'ERROR: {"error":"E"}', status: 'done' as const })
    assert(e1.outcome?.ok === false && e1.outcome?.code === 'E' && e1.content === 'ERROR: {"error":"E"}' && e1.status === 'done',
      '✓ A9 ensureToolOutcome 补全派生 outcome 且 content/status 原样')
    const explicit = { ok: true, written: false }
    const e2 = ensureToolOutcome({ content: 'x', status: 'done' as const, outcome: explicit })
    assert(e2.outcome === explicit, '✓ A10 已有 outcome 原样保留(不重新派生)')

    const raw = { content: 'ok-text', status: 'done' as const }
    const o1 = outcomeOf(raw)
    assert(o1.ok === true && !('outcome' in raw), '✓ A11 outcomeOf 缺省派生且不修改入参')

    const rep = withToolOutcome('已 write(edit) 主数据', { ok: true, written: true })
    assert(typeof rep === 'object' && rep instanceof String && String(rep) === '已 write(edit) 主数据', '✓ A12 withToolOutcome 返回 String 对象且正文等值')
    assert(rep.includes('write(edit)') && rep.slice(0, 2) === '已 ' && JSON.parse(JSON.stringify(rep)) === '已 write(edit) 主数据',
      '✓ A13 String 对象用法照常(includes/slice/JSON.stringify)')
    assert(rep[TOOL_OUTCOME_KEY]?.ok === true && rep[TOOL_OUTCOME_KEY]?.written === true, '✓ A14 outcome 挂在返回对象键上(TOOL_OUTCOME_KEY)')
    assert(toolErrorText('文案') === 'ERROR: 文案', '✓ A15 toolErrorText 只包前缀不包 JSON(裸文案出口)')
  }

  // ===== B. 归一点:中间件洋葱(composeToolCall)=====
  {
    const st = createInitialState()
    // 1. 中间件短路(不调 next)→ 仍补 outcome
    const mw = { name: 'perm', wrapToolCall: async () => ({ content: '权限拒绝:禁止写入', status: 'error' as const }) }
    const exec = composeToolCall([mw] as any, async () => ({ content: '不会到这里', status: 'done' as const }))
    const r = await exec({ id: 'c1', name: 'write', args: {}, state: st } as any)
    assert(r.outcome?.ok === false && r.content === '权限拒绝:禁止写入' && r.status === 'error',
      '✓ B1 中间件短路返回 → 补 outcome{ok:false},content/status 不变')

    // 2. 外层中间件读内层 next() 结果时 outcome 已派生(每层中间件返回前补全);ERROR 回执 status 仍 done
    let seen: ToolExecResult | null = null
    const outer = { name: 'outer', wrapToolCall: async (c: any, next: any) => { seen = await next(c); return seen } }
    const passthrough = { name: 'inner', wrapToolCall: async (c: any, next: any) => next(c) }
    const core = async () => ({ content: 'ERROR: {"error":"SCHEMA_INVALID","message":"x"}', status: 'done' as const })
    const exec2 = composeToolCall([outer, passthrough] as any, core)
    const r2 = await exec2({ id: 'c2', name: 'write', args: {}, state: st } as any)
    assert((seen as any)?.outcome?.ok === false && (seen as any)?.outcome?.code === 'SCHEMA_INVALID',
      '✓ B2 外层中间件读 next() 结果时 outcome 已派生')
    assert(r2.outcome?.ok === false && r2.status === 'done' && r2.content.startsWith('ERROR:'),
      '✓ B3 归一点不改 status/content(ERROR 回执 status 仍 done)')

    // 3. 显式 outcome 不被覆盖
    const mw3 = { name: 'reporter', wrapToolCall: async () => ({ content: 'dryRun…', status: 'done' as const, outcome: { ok: true, written: false } }) }
    const exec3 = composeToolCall([mw3] as any, async () => ({ content: 'x', status: 'done' as const }))
    const r3 = await exec3({ id: 'c3', name: 'write', args: {}, state: st } as any)
    assert(r3.outcome?.ok === true && r3.outcome?.written === false, '✓ B4 中间件显式给出的 outcome 不被覆盖')
  }

  // ===== C. 执行器产生点(createAgent)=====
  {
    // 1. 工具返回 ERROR: 结构串(status done)
    const errTool = defineTool({ name: 'echo_err', description: 'd', schema: z.object({}), handler: () => 'ERROR: {"error":"SCHEMA_INVALID","message":"bad"}' })
    const llm = new ScriptedLLM([{ toolCalls: [{ name: 'echo_err', args: {} }] }, { text: '好的' }])
    const agent = createAgent({ llm: llm as any, systemPrompt: 's', tools: [errTool] as any })
    const ev: any[] = []
    await agent.stream([{ role: 'user', content: '你好', timestamp: 1 }] as any, (e: any) => ev.push(e))
    const tm = toolMsgsOf(llm.calls[1])[0]
    assert(tm?.outcome?.ok === false && tm?.outcome?.code === 'SCHEMA_INVALID',
      '✓ C1 ERROR 结构串经执行器 → ToolMessage outcome {ok:false,code:SCHEMA_INVALID}')
    const tre = ev.find((e) => e.type === 'tool_result')
    assert(tre?.status === 'done' && String(tre?.result).startsWith('ERROR:'), '✓ C2 status 语义不变(ERROR 回执仍 status=done,content 原样)')

    // 2. 抛错 → TOOL_ERROR
    const boom = defineTool({ name: 'boom', description: 'd', schema: z.object({}), handler: () => { throw new Error('炸了') } })
    const llm2 = new ScriptedLLM([{ toolCalls: [{ name: 'boom', args: {} }] }, { text: '好的' }])
    const agent2 = createAgent({ llm: llm2 as any, systemPrompt: 's', tools: [boom] as any })
    await agent2.stream([{ role: 'user', content: '你好', timestamp: 1 }] as any, () => {})
    const tm2 = toolMsgsOf(llm2.calls[1])[0]
    assert(tm2?.outcome?.ok === false && tm2?.outcome?.code === 'TOOL_ERROR', '✓ C3 工具抛错 → outcome {ok:false,code:TOOL_ERROR}')

    // 3. 工具不存在 → TOOL_NOT_FOUND
    const llm3 = new ScriptedLLM([{ toolCalls: [{ name: 'ghost_tool', args: {} }] }, { text: '好的' }])
    const agent3 = createAgent({ llm: llm3 as any, systemPrompt: 's', tools: [errTool] as any })
    await agent3.stream([{ role: 'user', content: '你好', timestamp: 1 }] as any, () => {})
    const tm3 = toolMsgsOf(llm3.calls[1])[0]
    assert(tm3?.outcome?.ok === false && tm3?.outcome?.code === 'TOOL_NOT_FOUND' && tm3?.content.includes('不存在'),
      '✓ C4 工具不存在 → outcome {ok:false,code:TOOL_NOT_FOUND}(回执含可用工具清单)')

    // 4. 看门狗超时 → TOOL_TIMEOUT
    const hang = defineTool({ name: 'hang_probe', description: 'd', schema: z.object({}), handler: () => new Promise(() => {}) })
    const llm4 = new ScriptedLLM([{ toolCalls: [{ name: 'hang_probe', args: {} }] }, { text: '好的' }])
    const agent4 = createAgent({ llm: llm4 as any, systemPrompt: 's', tools: [hang] as any, toolTimeoutMs: 30, maxRetries: 0 })
    await agent4.stream([{ role: 'user', content: '你好', timestamp: 1 }] as any, () => {})
    const tm4 = toolMsgsOf(llm4.calls[1])[0]
    assert(tm4?.outcome?.ok === false && tm4?.outcome?.code === 'TOOL_TIMEOUT', '✓ C5 看门狗超时 → outcome {ok:false,code:TOOL_TIMEOUT}')
  }

  // ===== D. 机械等价基线:旧嗅探判定 vs 新 outcome 判定(每一步等同)=====
  {
    // 旧 writeGate 判定(迁移前实现,内联作对照基线)
    const oldIsWrite = (tool: any, args: any, result: any): boolean => {
      if (!tool || !result) return false
      if (result.status === 'error') return false
      if (args && args.dryRun === true) return false
      const wc = (tool as { writeCapable?: unknown }).writeCapable
      const capable = typeof wc === 'function' ? (wc as (a: unknown) => boolean)(args ?? {}) : wc === true
      if (!capable) return false
      const content = String(result.content || '')
      if (content.startsWith('ERROR:')) return false
      if (content.includes('未写入') || content.includes('无需删除')) return false
      return true
    }
    const writeTool = { name: 'write', writeCapable: true }
    const readTool = { name: 'read', writeCapable: false }
    const norm = (content: string, status: 'done' | 'error', reported?: any) => ({ content, status, ...(reported ? { outcome: reported } : {}) })
    const samples: Array<{ label: string; tool: any; args: any; content: string; status: 'done' | 'error'; reported?: any; expect: boolean }> = [
      { label: 'ERROR: 结构串', tool: writeTool, args: {}, content: 'ERROR: {"error":"SCHEMA_INVALID","message":"x"}', status: 'done', expect: false },
      { label: '普通成功回执', tool: writeTool, args: {}, content: '已 write(edit) 主数据(1 个 patch)。当前值:{"a":1}', status: 'done', expect: true },
      { label: 'dryRun 回执', tool: writeTool, args: { dryRun: true }, content: 'dryRun(edit): 1 个 patch 预检通过。未实际写入、未入快照。', status: 'done', reported: { ok: true, written: false }, expect: false },
      { label: '冲突保留外部回执', tool: writeTool, args: {}, content: '已保留外部修改(未写入)。当前值:{}', status: 'done', reported: { ok: true, written: false }, expect: false },
      { label: 'no-op 删除回执', tool: writeTool, args: {}, content: '主数据 @ x 不存在(无需删除)', status: 'done', reported: { ok: true, written: false }, expect: false },
      { label: 'status:error 短路', tool: writeTool, args: {}, content: '权限拒绝:禁止写入', status: 'error', expect: false },
      { label: '集成方工具普通文本', tool: { name: 'custom_write', writeCapable: true }, args: {}, content: '已更新字段', status: 'done', expect: true },
      { label: '非写工具', tool: readTool, args: {}, content: '值', status: 'done', expect: false },
    ]
    for (const s of samples) {
      const oldV = oldIsWrite(s.tool, s.args, { content: s.content, status: s.status })
      const newV = isSuccessfulWriteResult(s.tool as any, s.args, norm(s.content, s.status, s.reported))
      assert(oldV === s.expect && newV === s.expect && oldV === newV,
        `✓ D 等价基线「${s.label}」:旧 ${oldV} = 新 ${newV} = 期望 ${s.expect}`)
    }
    // 纠偏差异样本:数据含「未写入」的成功写 —— 旧判 false(误判)、新判 true
    const oldWrong = oldIsWrite(writeTool, {}, { content: '已 write(set) 主数据 = {"note":"状态:未写入(待补)"}', status: 'done' })
    const newRight = isSuccessfulWriteResult(writeTool as any, {}, norm('已 write(set) 主数据 = {"note":"状态:未写入(待补)"}', 'done', { ok: true, written: true }))
    assert(oldWrong === false && newRight === true, '✓ D9 纠偏差异样本:数据含「未写入」的成功写,旧判 false → 新判 true')
    // 显式上报 written 优先于 ok 推定;未上报的写工具按 ok 推定
    assert(isSuccessfulWriteResult(writeTool as any, {}, norm('x', 'done', { ok: true, written: false })) === false,
      '✓ D10 显式 written:false 覆盖 ok 推定(成功但没写不算写)')
    assert(isSuccessfulWriteResult(writeTool as any, {}, norm('x', 'done', { ok: true })) === true,
      '✓ D11 未上报 written 的写工具按 ok 推定(成功即已写)')
    assert(isSuccessfulWriteResult(writeTool as any, {}, norm('x', 'done', { ok: false })) === false,
      '✓ D12 outcome.ok:false → 不算写')
  }

  // ===== E. 产出侧文本冻结(迁移前 16 条回执逐字不变)=====
  {
    const inv = async (t: any, a: any) => String(await t.invoke(a))
    const g = globalThis as any
    const hadDoc = 'document' in g
    const prevDoc = g.document
    const got: Record<string, string> = {}

    got.shotNode = await inv(createScreenshotTool({ getVision: () => true }), {})
    const fakeEl = { tagName: 'DIV', outerHTML: '<div></div>' }
    g.document = { querySelector: () => null, documentElement: { scrollHeight: 100 }, body: { scrollHeight: 100 } }
    got.shotMissingSelector = await inv(createScreenshotTool({ getVision: () => true }), { selector: '#no-such' })
    g.document.documentElement.scrollHeight = 40000
    got.shotFullTooTall = await inv(createScreenshotTool({ getVision: () => true }), { fullPage: true })
    g.document.documentElement.scrollHeight = 100
    got.shotRenderFail = await inv(createScreenshotTool({ getVision: () => true, render: async () => { throw new Error('boom') }, getRootEl: () => fakeEl }), {})
    // 还原全局 document(前序模块可能留下值为 undefined 的 document 属性 —— 按值还原,勿按 in 判断)
    if (hadDoc) g.document = prevDoc
    else delete g.document

    got.viewBadUrl = await inv(createViewImageTool({ getVision: () => false }), { url: 'ftp://x/y.png' })
    got.viewNoConsumer = await inv(createViewImageTool({ getVision: () => false }), { url: 'https://example.com/a.png' })
    got.viewDescribeFail = await inv(createViewImageTool({ getVision: () => false, describe: async () => { throw new Error('boom') } }), { url: 'https://example.com/a.png' })

    const [noDocEdit, noDocRestore] = createDomEditTools({ getDocument: () => null })
    got.editNode = await inv(noDocEdit, { patches: [{ op: 'set_text', selector: '.a', text: 'x' }] })
    got.restoreNode = await inv(noDocRestore, {})
    const [editEmpty] = createDomEditTools({ getDocument: () => ({}) as any })
    got.editValidation = await inv(editEmpty, {
      patches: [
        { op: 'insert', anchor: '.a', position: 'append', tag: 'script', text: 'x' },
        { op: 'set_attr', selector: '.a', name: 'onclick', value: 'x' },
        { op: 'insert', anchor: '.a', position: 'append', tag: 'a', attrs: { href: 'javascript:alert(1)' }, text: 'x' },
        { op: 'set_html', selector: '.a', html: '<script>x</script>' },
      ],
    })
    const fakeDocMiss = { querySelectorAll: () => [], createElement: () => ({}) }
    const [editProbe] = createDomEditTools({ getDocument: () => fakeDocMiss as any })
    got.editProbeMiss = await inv(editProbe, { patches: [{ op: 'set_text', selector: '.a', text: 'x' }] })
    const fakeDocMulti = { querySelectorAll: () => [{}, {}], createElement: () => ({}) }
    const [editMulti] = createDomEditTools({ getDocument: () => fakeDocMulti as any })
    got.editProbeMulti = await inv(editMulti, { patches: [{ op: 'set_text', selector: '.a', text: 'x' }] })
    got.getDomNode = await inv(getDomTool, {})
    got.readPageNode = await inv(readPageTool, {})
    got.readPageSelInvalid = readPageSelectorFeedback('a:has(> b)', 'invalid')
    got.readPageSelMiss = readPageSelectorFeedback('#x', 'miss')

    const EXPECT: Record<string, string> = {
      shotNode: 'ERROR: take_screenshot 仅在浏览器环境可用(当前运行在 node/服务端,无 DOM)。',
      shotMissingSelector: 'ERROR: 未找到匹配元素:selector="#no-such"(可先用 dom_search 定位)',
      shotFullTooTall: 'ERROR: 整页高度 40000px 超上限 32768(超长文档渲染会卡死页面)。请改用 selector 分段截取关键区域。',
      shotRenderFail: 'ERROR: 截图渲染失败(boom).常见原因:宿主页面 CSP 禁止 SVG data URL / 跨域图片污染画布 / 元素含无法克隆的内容。建议:① 改用 selector 缩小到目标区域;② 结构验证可改用 get_dom / dom_info(rect+styles);③ 宿主可配 screenshot.renderer 自定义渲染器绕过。',
      viewBadUrl: 'ERROR: view_image 只接受 http(s) 图片 URL(如 read 到的 props.image / slides[n].image)。本地文件/base64 不收(用户贴图走输入通道);要看渲染后的组件用 take_screenshot。',
      viewNoConsumer: 'ERROR: 主模型不支持图片(vision=false)且未配置 images.describe,无法查看图片。请换多模态模型 / llm.vision:true / 配置 images.describe。',
      viewDescribeFail: 'ERROR: 图片转述失败(boom);可换 take_screenshot 看渲染区域。',
      editNode: 'ERROR: dom_edit 仅在浏览器环境可用(当前运行在 node/服务端,无 DOM)。改数据请用 write 工具。',
      restoreNode: 'ERROR: dom_restore 仅在浏览器环境可用。',
      editValidation: 'ERROR: 校验失败(整批拒绝,零改动):\n- patches[0](insert): 标签 <script> 被拒(可执行/页面行为面;文档标注场景请用常规内容标签)\n- patches[1](set_attr): 事件属性 onclick 被拒(on* 内联脚本防误执行)\n- patches[2](insert): href 的 javascript:/vbscript: 协议被拒',
      editProbeMiss: 'ERROR: patches[0](set_text) selector: 未命中任何元素(selector=".a")。先用 get_dom/dom_search 定位,再写更精确的 selector\n(整批拒绝,零改动)',
      editProbeMulti: 'ERROR: patches[0](set_text) selector: selector 命中 2 个元素,写操作要求唯一匹配。加层级/属性约束收窄(如 ".a:first-child" 不行就用索引路径或唯一 class)\n(整批拒绝,零改动)',
      getDomNode: 'ERROR: get_dom 仅在浏览器环境可用(当前运行在 node/服务端,无 DOM)。请改用数据工具(read/schema_data)排查结构。',
      readPageNode: 'ERROR: read_page 仅在浏览器环境可用(当前运行在 node/服务端,无 DOM)。请基于用户消息中的引用原文回答。',
      readPageSelInvalid: 'ERROR: selector 非法 "a:has(> b)"。不要手编复杂选择器 —— 先 dom_search 关键词定位,复用命中结果的 selector 原文。',
      readPageSelMiss: '未找到匹配元素:selector="#x"(若不确定元素定位,先 dom_search 关键词取其 selector 再复用)',
    }
    for (const k of Object.keys(EXPECT)) {
      assert(got[k] === EXPECT[k], `✓ E 冻结快照[${k}] 逐字不变${got[k] === EXPECT[k] ? '' : `(实得:${JSON.stringify(got[k])})`}`)
    }
  }

  // ===== F. 产出侧带码 fetch_document / proposals / MCP =====
  {
    const origFetch = globalThis.fetch
    try {
      globalThis.fetch = (async () => ({ ok: false, status: 404, statusText: 'Not Found', text: async () => '' })) as any
      const r1 = String(await fetchDocumentTool.invoke({ url: 'https://example.com/x' }))
      const b1 = parseErr(r1)
      assert(b1?.error === 'FETCH_HTTP_ERROR' && String(b1?.message).includes('HTTP 404') && !!b1?.hint,
        '✓ F1 fetch_document HTTP 404 → ERROR: {json} 带 FETCH_HTTP_ERROR + hint')
      globalThis.fetch = (async () => { throw new TypeError('Failed to fetch') }) as any
      const r2 = String(await fetchDocumentTool.invoke({ url: 'https://example.com/x' }))
      assert(parseErr(r2)?.error === 'FETCH_CORS_OR_NETWORK', '✓ F2 fetch_document 网络/CORS 错 → FETCH_CORS_OR_NETWORK')
      globalThis.fetch = (async () => { throw new Error('boom') }) as any
      const r3 = String(await fetchDocumentTool.invoke({ url: 'https://example.com/x' }))
      assert(parseErr(r3)?.error === 'FETCH_FAILED' && String(parseErr(r3)?.message).includes('获取失败:boom'), '✓ F3 fetch_document 其他异常 → FETCH_FAILED(原文案保留)')
      globalThis.fetch = (async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => 'hello doc' })) as any
      const r4 = String(await fetchDocumentTool.invoke({ url: 'https://example.com/x' }))
      assert(!r4.startsWith('ERROR:') && r4.startsWith('文档内容(') && r4.includes('hello doc') && r4.includes('外部网页内容'),
        '✓ F4 fetch_document 成功路径仍是正文 + 不可信围栏(非 ERROR)')
    } finally {
      globalThis.fetch = origFetch
    }

    const base = '第一行\n第二行'
    const mkProp = (over: Record<string, unknown> = {}) => {
      const channel = createProposalChannel(
        { read: () => ({ content: base }), onProposal: () => '已送达', ...over } as any,
        { emit: () => {}, log: () => {} },
      )
      return Object.fromEntries(channel.tools.map((t) => [t.name, t])) as Record<string, any>
    }
    const p = mkProp()
    const goodHash = hashContent(base)
    const p1 = parseErr(String(await p.propose_content.invoke({ summary: 's', baseHash: 'stale', content: 'x' })))
    assert(p1?.error === 'BASE_HASH_MISMATCH' && String(p1?.message).includes('基底已变') && !!p1?.hint,
      '✓ F5 propose_content 基底漂移 → BASE_HASH_MISMATCH(原文案保留 + hint)')
    const p2 = parseErr(String(await p.propose_content.invoke({ summary: 's', baseHash: goodHash, ops: [{ op: 'replace', find: '不存在的锚', with: 'x' }] })))
    assert(p2?.error === 'PROPOSAL_OPS_INVALID' && String(p2?.message).includes('提案被拒') && !!p2?.hint,
      '✓ F6 propose_content ops 锚点无效 → PROPOSAL_OPS_INVALID')
    const p3 = mkProp({ onProposal: () => { throw new Error('panel boom') }, read: () => ({ content: '第一行\n第二行' }) })
    const r3p = parseErr(String(await p3.propose_content.invoke({ summary: 's', baseHash: hashContent('第一行\n第二行'), content: '新内容' })))
    assert(r3p?.error === 'PROPOSAL_PANEL_ERROR' && String(r3p?.message).includes('panel boom') && !!r3p?.hint,
      '✓ F7 评审面板回调抛错 → PROPOSAL_PANEL_ERROR')

    const m1 = extractText({ content: [{ type: 'text', text: 'oops' }], isError: true } as any)
    const m1b = parseErr(m1)
    assert(m1b?.error === 'MCP_TOOL_ERROR' && String(m1b?.message).includes('工具错误:oops') && !!m1b?.hint,
      '✓ F8 MCP isError 回执 → MCP_TOOL_ERROR(保留「工具错误」字样)')
    assert(extractText({ content: [{ type: 'text', text: 'ok' }] } as any) === 'ok', '✓ F9 MCP 成功回执逐字不变')
  }

  // ===== G. 纠偏 4.1(#49):连续写失败计入业务失败(ERROR: 字符串、status done)=====
  {
    const llm = new ScriptedLLM([
      { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'title', value: 1 } } }] },
      { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'title', value: 2 } } }] },
      { text: '已完成。' }, { text: '已完成。' }, { text: '已完成。' },
    ])
    const writeTool = defineTool({
      name: 'write', description: '写',
      schema: z.object({ patch: z.object({ op: z.string(), jsonPath: z.string(), value: z.any() }).optional() }),
      handler: () => 'ERROR: {"error":"SCHEMA_INVALID","message":"校验失败,未写入"}',
    })
    const agent = createAgent({ llm: llm as any, systemPrompt: '你是助手', tools: [writeTool] as any, middleware: [createUsageHintsMiddleware({}, true)] })
    await agent.stream([{ role: 'user', content: '把标题改成 2', timestamp: 1 }] as any, () => {})
    assert(!llm.systemTexts[0]?.includes('已连续写失败') && !llm.systemTexts[1]?.includes('已连续写失败'),
      '✓ G1 前两次模型调用 system 无「连续写失败」提醒')
    assert((llm.systemTexts[2] ?? '').includes('以下路径已连续写失败') && (llm.systemTexts[2] ?? '').includes('title×2'),
      '✓ G2 同一路径连续两次业务失败 → 下一次请求 system 出现「以下路径已连续写失败」(title×2)')
  }

  // ===== H. 纠偏 4.2(#46):数据含「未写入」不再误判 =====
  {
    const schema = z.object({ note: z.string(), other: z.string() })
    const bind: any = { note: 'init', other: 'x' }
    const tools = createDataOps({ schema, bind, description: 'd' })
    const llm = new ScriptedLLM([
      { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'note', value: '状态:未写入(待补)' } } }] },
      { toolCalls: [{ name: 'read', args: { jsonPath: 'other' } }] },
      { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'other', value: 'again' } } }] },
      { text: '改完了。' }, { text: '改完了。' },
    ])
    const agent: any = createAgent({ llm: llm as any, systemPrompt: '你是助手', tools: tools as any })
    await agent.stream([{ role: 'user', content: '把 note 改成未写入,然后把 other 改成 again', timestamp: 1 }] as any, () => {})
    assert(bind.note === '状态:未写入(待补)' && bind.other === 'again', '✓ H1 数据含「未写入」字段的写入成功落地(note/other)')
    assert(agent.getStaleReadsInvalidated() === 1,
      `✓ H2 含「未写入」数据时,另一路径的成功写仍计为写 → 写后读失效触发 1 次(实际 ${agent.getStaleReadsInvalidated()})`)
    assert(llm.calls.some((msgs) => toolMsgsOf(msgs).some((m) => m.content.startsWith(STALE_PLACEHOLDER_MARK))),
      '✓ H3 后续模型请求里 read 的旧结果已被替换为过期占位(写后读失效落地)')
  }

  // ===== I. written 口径:dataOps 写返回点显式上报 =====
  {
    const schema = z.object({ title: z.string(), opt: z.string().optional() })
    const bind: any = { title: 'old', opt: 'x' }
    const t: any = Object.fromEntries(createDataOps({ schema, bind, description: 'd' }).map((x: any) => [x.name, x]))
    const r1 = await t.write.invoke({ patch: { op: 'set', jsonPath: 'title', value: 'new' } }, CFG_MAIN) as any
    assert(r1?.[TOOL_OUTCOME_KEY]?.ok === true && r1[TOOL_OUTCOME_KEY]?.written === true && bind.title === 'new',
      '✓ I1 dataOps 成功写上报 {ok:true,written:true}')
    const r2 = await t.write.invoke({ patch: { op: 'set', jsonPath: 'title', value: 'x' }, dryRun: true }, CFG_MAIN) as any
    assert(r2?.[TOOL_OUTCOME_KEY]?.ok === true && r2[TOOL_OUTCOME_KEY]?.written === false && bind.title === 'new',
      '✓ I2 dryRun 上报 {ok:true,written:false}(数据未动)')
    const r3 = await t.write.invoke({ patch: { jsonPath: 'opt' }, del: true }, CFG_MAIN) as any
    assert(r3?.[TOOL_OUTCOME_KEY]?.ok === true && r3[TOOL_OUTCOME_KEY]?.written === true && bind.opt === undefined,
      '✓ I3 删除已存在路径上报 {ok:true,written:true}')
    const r4 = await t.write.invoke({ patch: { jsonPath: 'opt' }, del: true }, CFG_MAIN) as any
    assert(r4?.[TOOL_OUTCOME_KEY]?.ok === true && r4[TOOL_OUTCOME_KEY]?.written === false && String(r4).includes('无需删除'),
      '✓ I4 删除不存在路径(no-op)上报 {ok:true,written:false},回执文本不变')

    const bind2: any = { title: 'orig', opt: 'x' }
    const t2: any = Object.fromEntries(createDataOps({ schema, bind: bind2, description: 'd' }, {
      conflictWatchFields: ['*'], onConflict: async () => ({ action: 'keep_external' as const }),
    }).map((x: any) => [x.name, x]))
    await t2.read.invoke({}, CFG_MAIN)
    bind2.title = 'ext'
    const r5 = await t2.write.invoke({ patch: { op: 'set', jsonPath: 'title', value: 'mine' } }, CFG_MAIN) as any
    assert(r5?.[TOOL_OUTCOME_KEY]?.ok === true && r5[TOOL_OUTCOME_KEY]?.written === false && bind2.title === 'ext' && String(r5).includes('已保留外部修改(未写入)'),
      '✓ I5 冲突保留外部值 → {ok:true,written:false} 且回执文本不变')
  }

  // ===== J. 纠偏 4.4:verify 写后读回读 outcome(旧 13 词关键词退场)=====
  {
    const schemas = { '': z.object({ theme: z.enum(['light', 'dark']) }) }
    const mkAi = (toolCalls: any[]) => ({ tool_calls: toolCalls, content: '' }) as any
    const mkTool = (id: string, content: string, outcome?: { ok: boolean }) => ({ tool_call_id: id, content, ...(outcome ? { additional_kwargs: { __pgOutcome: outcome } } : {}) }) as any
    const check = createWriteBackCheck({ window: { theme: undefined }, schemas })
    const writeCall = mkAi([{ id: 'c1', name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])
    const r1 = await check({
      messages: [writeCall, mkTool('c1', '已 write(edit) 主数据(1 个 patch)。当前值:{"theme":"不存在"}', { ok: true }), mkAi([])],
      state: createInitialState(),
    })
    assert(r1.ok === false && /读回与预期不符/.test(r1.feedback ?? ''), '✓ J1 回执含「不存在」但调用成功(ok:true)→ 不再被关键词误放行,读回校验照常触发')
    const r2 = await check({
      messages: [writeCall, mkTool('c1', '已 write(edit) 主数据(1 个 patch)。当前值:{"theme":"不存在"}'), mkAi([])],
      state: createInitialState(),
    })
    assert(r2.ok === false, '✓ J2 无 outcome 的消息按 ERROR: 前缀派生成功 → 同样触发读回校验(关键词正则已退场)')
    const r3 = await check({
      messages: [writeCall, mkTool('c1', '权限不足:该路径被宿主策略禁止', { ok: false }), mkAi([])],
      state: createInitialState(),
    })
    assert(r3.ok === true, '✓ J3 被拒写(outcome ok:false,文案无旧关键词)→ 跳过读回,不误报')
    const r4 = await check({
      messages: [writeCall, mkTool('c1', '已 write(edit) 主数据(1 个 patch)。当前值:{"theme":"dark"}', { ok: false }), mkAi([])],
      state: createInitialState(),
    })
    assert(r4.ok === true, '✓ J4 ToolMessage 带 outcome ok:false → 以 outcome 为准(不嗅探 content)')
  }

  // ===== K. 纠偏 4.3:spawn_agents 全部子任务失败 → ERROR 结构 → 不计等效写 → 零工具门禁回灌 =====
  {
    const schema = z.object({ title: z.string() })
    const bind: any = { title: '旧标题' }
    const tools = createDataOps({ schema, bind, description: 'd' })
    const badSub = new ScriptedLLM([{ throw: 'sub model down' }, { throw: 'sub model down' }])
    const subMw = createSubagentMiddleware({ llm: badSub as any, allTools: tools as any })
    const llm = new ScriptedLLM([
      { toolCalls: [{ name: 'spawn_agents', args: { tasks: [{ prompt: '改标题A' }, { prompt: '改标题B' }] } }] },
      { text: '已经完成修改。' }, { text: '已经完成修改。' }, { text: '已经完成修改。' },
    ])
    const agent: any = createAgent({ llm: llm as any, systemPrompt: '你是 JSON 操作助手', tools: tools as any, middleware: [subMw] as any })
    const ev: any[] = []
    await agent.stream([{ role: 'user', content: '把标题改成新标题', timestamp: 1 }] as any, (e: any) => ev.push(e))
    const tr = ev.find((e) => e.type === 'tool_result' && e.name === 'spawn_agents')
    const body = parseErr(String(tr?.result ?? ''))
    assert(body?.error === 'SPAWN_ALL_FAILED' && String(body?.message).includes('全部 2 个子任务失败') && !!body?.hint,
      '✓ K1 spawn_agents 全部子任务失败 → ERROR: {json} 带 SPAWN_ALL_FAILED + hint')
    const g = agent.getGateStats()
    assert((g.zero_tool_gate?.retries ?? 0) >= 1 && g.zero_tool_gate?.exhausted === 1,
      `✓ K2 全失败委派不计等效写 → 零工具门禁回灌(retries=${g.zero_tool_gate?.retries}, exhausted=${g.zero_tool_gate?.exhausted})`)
    assert(llm.calls.length === 4, `✓ K3 门禁回灌耗尽后收口(模型共 4 次调用,实际 ${llm.calls.length})`)
  }
  {
    // 部分成功:保持原聚合文本(不套 ERROR: 结构)
    const schema = z.object({ title: z.string() })
    const bind: any = { title: '旧标题' }
    const tools = createDataOps({ schema, bind, description: 'd' })
    const mixSub = new ScriptedLLM([{ text: '子任务完成' }, { throw: 'sub model down' }])
    const subMw = createSubagentMiddleware({ llm: mixSub as any, allTools: tools as any })
    const llm = new ScriptedLLM([
      { toolCalls: [{ name: 'spawn_agents', args: { tasks: [{ prompt: '调研A' }, { prompt: '调研B' }] } }] },
      { text: '汇总完毕。' },
    ])
    const agent: any = createAgent({ llm: llm as any, systemPrompt: '你是助手', tools: tools as any, middleware: [subMw] as any })
    const ev: any[] = []
    await agent.stream([{ role: 'user', content: '了解一下情况', timestamp: 1 }] as any, (e: any) => ev.push(e))
    const tr = ev.find((e) => e.type === 'tool_result' && e.name === 'spawn_agents')
    const txt = String(tr?.result ?? '')
    assert(!txt.startsWith('ERROR:') && txt.includes('✓') && txt.includes('✗ 失败'),
      '✓ K4 部分成功 → 保持原聚合文本(带 ✓ 与 ✗ 失败,不套 ERROR: 结构)')
  }
}
