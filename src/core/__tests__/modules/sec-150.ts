/**
 * sec-150:model-text-i18n —— 模型可见文本目录(工具描述 / usageHints / 门禁回灌)
 * - A 目录完整性:zh/en 键集一致、en 值无 CJK、内置工具全部有目录条目
 * - B 取值函数:缺键回退(回 key 本身不抛错)、未知插值占位保留、缺省 locale=zh-CN
 * - C zh 基线快照:usageHints(全量 + tier1)与工厂内置工具 description 与迁移前 fixture 逐字节一致
 * - D 工具描述本地化:en 下按工具名覆盖(Proxy 不改原对象,双实例 zh/en 互不污染)、zh 不触碰
 * - E usageHints / 门禁回填 en 值:en-US 下输出无 CJK;tokenBudgetHintText 两档英文
 * 真实装配(createAgent/createChatSdk en 子 agent 栈)在 e2e model-text-i18n。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import type { TestCtx } from './_ctx'
import { MODEL_TEXT, resolveModelText, resolveModelLocale, localizeToolDescriptions } from '../../harness/modelText'
import { createUsageHintsMiddleware, tokenBudgetHintText } from '../../harness/usageHints'
import { buildTurnFactSheet, buildZeroToolFeedback, buildStatusQueryFeedback, buildPageAssertionFeedback, type TurnToolUsage } from '../../harness/actionGate'
import { buildGateFeedback } from '../../harness/todos'
import { createDataOps } from '../../tools/dataOps'
import { createVfs, createVfsTools } from '../../backends/vfs'
import { getDomTool, readPageTool, domSearchTool, domInfoTool } from '../../tools/domTool'
import { createDomEditTools } from '../../tools/domEdit'
import { createScreenshotTool, createViewImageTool } from '../../tools/screenshot'
import { fetchDocTools } from '../../tools/fetchDoc'

const CJK_RE = /[\u4e00-\u9fff]/
const SNAP = JSON.parse(readFileSync(resolve(process.cwd(), 'src/core/__tests__/fixtures/model-text-zh.snapshot.json'), 'utf8')) as {
  usageHints: string
  usageHintsTier1: string
  tools: Record<string, string>
}

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  console.log('\n[sec-150] model-text-i18n:模型可见文本目录 + zh 快照锁 + en 覆盖')

  // ===== A. 目录完整性 =====
  {
    const keys = Object.keys(MODEL_TEXT)
    const missingZh = keys.filter((k) => !MODEL_TEXT[k].zh)
    const missingEn = keys.filter((k) => !MODEL_TEXT[k].en)
    assert(keys.length > 100, `✓ A1 目录条目已建立(${keys.length} 条:55 工具描述 + usageHints + 门禁)`)
    assert(missingZh.length === 0 && missingEn.length === 0, `✓ A2 每键 zh/en 两语齐备(缺 zh ${missingZh.length} / 缺 en ${missingEn.length})`)
    const cjkEn = keys.filter((k) => CJK_RE.test(MODEL_TEXT[k].en))
    assert(cjkEn.length === 0, `✓ A3 en 值无 CJK(泄漏键:${cjkEn.slice(0, 5).join(',') || '无'})`)
    // 迁移前 zh fixture 中每个内置工具在目录都有条目且 zh 值逐字与现状一致
    const missTool: string[] = []
    const diffTool: string[] = []
    for (const [name, desc] of Object.entries(SNAP.tools)) {
      const entry = MODEL_TEXT[`tool.${name}.desc`]
      if (!entry) missTool.push(name)
      else if (entry.zh !== desc) diffTool.push(name)
    }
    assert(missTool.length === 0, `✓ A4 fixture 全部 ${Object.keys(SNAP.tools).length} 个内置工具都有目录条目(缺:${missTool.join(',') || '无'})`)
    assert(diffTool.length === 0, `✓ A5 工具描述目录 zh 值 = 迁移前 fixture 原文(不一致:${diffTool.join(',') || '无'})`)
    // 装配期才注入/动态工具(不在工厂 fixture 内):目录条目覆盖核对
    const extraTools = ['write_todos', 'update_todo', 'load_skill', 'spawn_agent', 'spawn_agents', 'use_html', 'use_rag', 'validate_code', 'search_docs', 'load_doc', 'dom_search', 'dom_info', 'request_human_confirmation', 'restore_last_checkpoint', 'list_checkpoints', 'set_focus', 'clear_focus', 'add_focus', 'remove_focus']
    const missExtra = extraTools.filter((n) => !MODEL_TEXT[`tool.${n}.desc`]?.en || !MODEL_TEXT[`tool.${n}.desc`]?.zh)
    assert(missExtra.length === 0, `✓ A6 装配期/动态工具描述同样入目录(缺:${missExtra.join(',') || '无'})`)
  }

  // ===== B. 取值函数 =====
  {
    assert(resolveModelLocale(undefined) === 'zh-CN' && resolveModelLocale('zh-CN') === 'zh-CN' && resolveModelLocale('en-US') === 'en-US' && resolveModelLocale('fr-FR' as any) === 'zh-CN',
      '✓ B1 locale 归一:仅显式 en-US 切英文,其余 zh-CN')
    const zh = resolveModelText('zh-CN', 'tool.read.desc')
    const en = resolveModelText('en-US', 'tool.read.desc')
    assert(zh === SNAP.tools.read && en !== zh && !CJK_RE.test(en), '✓ B2 同键按 locale 取 zh/en(zh 与现状一致,en 无 CJK)')
    assert(resolveModelText('en-US', 'no.such.key') === 'no.such.key' && resolveModelText('zh-CN', 'no.such.key') === 'no.such.key',
      '✓ B3 缺键不抛错不输出空串(回 key 本身)')
    // 新增只有 zh 的模拟条目?用现有 template 带虚拟参数:未知占位保留、已知替换
    assert(resolveModelText('zh-CN', 'hint.token.tier1', { k: 6 }) === SNAP.usageHintsTier1.split('\n').find((l) => l.startsWith('⏳ 预算提示')),
      '✓ B4 模板插值 {k} 替换正确(zh 输出与现状逐字一致)')
    assert(resolveModelText('zh-CN', 'hint.token.tier1', { k: 6, unused: 'x' }).includes('6K') && !resolveModelText('zh-CN', 'hint.token.tier1', {}).includes('6K'),
      '✓ B5 未传参数时占位保留 {k} 原样;多余参数忽略')
    assert(resolveModelText('zh-CN', 'hint.domInspect.tpl', { loopTail: '', searchTail: '' }).endsWith('只读)。'), '✓ B6 空串参数正常替换(不留占位)')
  }

  // ===== C. zh 基线快照(迁移前 fixture 对照) =====
  {
    const caps: any = { planning: true, dataOps: true, subagent: true, humanConfirm: true, inspectEnv: true, domInspect: true, draftWrite: true, focus: true, skills: true, screenshot: true, domEdit: true, hasActions: true, hasProposals: true, viewImage: true, subagents: [{ id: 'plan', description: '规划', temperature: 0.8 }, { id: 'review', description: '审查', temperature: 0.2 }] }
    const st1: any = { loopProgress: { rounds: 1, maxToolRounds: 30, invokeUsage: { prompt_tokens: 9000, completion_tokens: 100, total_tokens: 9100 }, writeFailures: { title: 2 } } }
    const st2: any = { loopProgress: { rounds: 1, maxToolRounds: 30, invokeUsage: { prompt_tokens: 6000, completion_tokens: 100, total_tokens: 6100 }, writeFailures: {} } }
    const out1 = String(createUsageHintsMiddleware(caps, true, { promptSoftCap: 10000 }).augmentPrompt!(st1))
    const out2 = String(createUsageHintsMiddleware(caps, true, { promptSoftCap: 10000 }).augmentPrompt!(st2))
    assert(out1 === SNAP.usageHints, `✓ C1 zh 缺省 usageHints 全量输出与迁移前逐字节一致(len ${out1.length}/${SNAP.usageHints.length})`)
    assert(out2 === SNAP.usageHintsTier1, '✓ C2 zh 缺省 usageHints(tier1 半程档)与迁移前逐字节一致')

    const schema = z.object({ title: z.string(), secret: z.string(), components: z.array(z.object({ type: z.string(), code: z.string().optional() })) })
    const bind = { title: 't', secret: 's', components: [] as any[] }
    const dataTools = createDataOps({ schema, bind, description: 'd', resources: [{ path: 'secret', mode: 'freeze' }] } as any, { vfsStore: createVfs(), pgIdPaths: ['components'] } as any)
    const [domEditT, domRestoreT] = createDomEditTools({ getDocument: () => null })
    const all: any[] = [...dataTools, ...createVfsTools(createVfs()), ...fetchDocTools, getDomTool, readPageTool, domSearchTool, domInfoTool, domEditT, domRestoreT, createScreenshotTool({ getVision: () => true } as any), createViewImageTool({ getVision: () => false } as any)]
    const now: Record<string, string> = {}
    for (const t of all) now[t.name] = t.description
    const drift = Object.keys(SNAP.tools).filter((n) => now[n] !== SNAP.tools[n])
    assert(drift.length === 0, `✓ C3 zh 内置工具 description 与迁移前快照一致(漂移:${drift.join(',') || '无'})`)
  }

  // ===== D. 工具描述本地化(Proxy 覆盖,不改原对象) =====
  {
    const orig = { name: 'read', description: 'zh原文' }
    const tools: any[] = [orig]
    localizeToolDescriptions(tools, 'zh-CN')
    assert(tools[0] === orig && orig.description === 'zh原文', '✓ D1 zh 不触碰(同一对象零变化)')
    localizeToolDescriptions(tools, 'en-US')
    const enDesc = String(tools[0].description)
    assert(!CJK_RE.test(enDesc) && enDesc === MODEL_TEXT['tool.read.desc'].en, '✓ D2 en 下 description 覆盖为目录英文值')
    assert(orig.description === 'zh原文', '✓ D3 原工具对象未被修改(共享静态工具/双实例互不污染)')
    assert(tools[0].name === 'read' && tools[0].invoke === orig.invoke, '✓ D4 Proxy 其余属性透传(name/invoke 引用不变)')
    const unknown = { name: 'my_custom_tool', description: '中文自定义' }
    const list: any[] = [unknown]
    localizeToolDescriptions(list, 'en-US')
    assert(list[0] === unknown && list[0].description === '中文自定义', '✓ D5 未知/第三方工具无目录条目原样保留')
  }

  // ===== E. usageHints / 门禁回填 en =====
  {
    const caps: any = { planning: true, dataOps: true, subagent: true, humanConfirm: true, inspectEnv: true, domInspect: true, draftWrite: true, focus: true, skills: true, screenshot: true, domEdit: true, hasActions: true, hasProposals: true, viewImage: true, subagents: [{ id: 'plan', description: '规划', temperature: 0.8 }, { id: 'review', description: '审查', temperature: 0.2 }] }
    const st: any = { loopProgress: { rounds: 1, maxToolRounds: 30, invokeUsage: { prompt_tokens: 9000, completion_tokens: 100, total_tokens: 9100 }, writeFailures: { title: 2 } } }
    const enOut = String(createUsageHintsMiddleware(caps, true, { promptSoftCap: 10000 }, 'en-US').augmentPrompt!(st))
    assert(enOut.startsWith('## Capability usage hints') && !CJK_RE.test(enOut), `✓ E1 en 下 usageHints 全量英文无 CJK(行数 ${enOut.split('\n').length})`)
    // 分支:humanConfirm off
    const capsNoRhc = { ...caps, humanConfirm: false }
    const enNoRhc = String(createUsageHintsMiddleware(capsNoRhc as any, true, {}, 'en-US').augmentPrompt!({} as any))
    assert(!CJK_RE.test(enNoRhc) && enNoRhc.includes('do not decide alone'), '✓ E2 en 下无 humanConfirm 分支同样英文')
    assert(resolveModelText('zh-CN', 'hint.planning.rhcOff') === '  · 规划出多步方案若需用户拍板 → 以文字列出方案选项等用户回复,勿自行拍板。', '✓ E3 分支 zh 模板未变')
    // tokenBudgetHintText
    assert(tokenBudgetHintText(9000, 10000) === SNAP.usageHints.split('\n').find((l) => l.startsWith('⏳ 预算告急')), '✓ E4 tokenBudgetHintText 缺省 zh 与旧文案逐字一致')
    const enT2 = tokenBudgetHintText(9000, 10000, 'en-US')
    const enT1 = tokenBudgetHintText(6000, 10000, 'en-US')
    assert(enT2.startsWith('⏳ Budget critical') && enT2.includes('9K') && enT2.includes('85%') && !CJK_RE.test(enT2), '✓ E5 tokenBudgetHintText tier2 英文(含 k / pct 插值)')
    assert(enT1.startsWith('⏳ Budget notice') && enT1.includes('6K') && !CJK_RE.test(enT1), '✓ E6 tokenBudgetHintText tier1 英文')
    // 门禁回填
    const usage: TurnToolUsage = { counts: { read: 2, write: 0 }, writePaths: [], failures: 1, rejectedDelegations: { use_html: 1 }, deferredWriteTools: undefined } as any
    const usage2: TurnToolUsage = { counts: { read: 1, use_html: 2, propose_note_edit: 1 }, writePaths: ['components.1'], failures: 0, rejectedDelegations: { use_html: 1 } }
    const zhFact = buildTurnFactSheet(usage2, [{ status: 'pending' }, { status: 'completed' }], (n) => n === 'write', new Set(['propose_note_edit']))
    assert(zhFact === '本轮事实:工具调用 read×1, use_html×2(其中 1 次被拒未生效,如组件锁 COMPONENT_BUSY), propose_note_edit×1(提案类,待用户确认后才生效,尚未写入), write×0;成功写入路径:components.1;失败/回灌 0;todos:1/2 完成。',
      `✓ E7 factSheet zh 逐字不变(实际 ${zhFact})`)
    const enFact = buildTurnFactSheet(usage2, [{ status: 'pending' }, { status: 'completed' }], (n) => n === 'write', new Set(['propose_note_edit']), 'en-US')
    assert(enFact.startsWith('Facts this round:') && !CJK_RE.test(enFact) && enFact.includes('1 rejected') && enFact.includes('proposal-like'), `✓ E8 factSheet en 英文无 CJK(实际 ${enFact.slice(0, 80)})`)
    const zhZero = buildZeroToolFeedback(zhFact)
    const enZero = buildZeroToolFeedback(enFact, 'en-US')
    assert(zhZero.startsWith('⚠️ 这条指令看起来需要改动数据') && enZero.startsWith('⚠️ This instruction looks like') && !CJK_RE.test(enZero), '✓ E9 zeroToolFeedback zh 不变 / en 无 CJK')
    assert(buildStatusQueryFeedback(zhFact).startsWith('⚠️ 这是关于数据现状的询问') && !CJK_RE.test(buildStatusQueryFeedback(enFact, 'en-US')) && buildStatusQueryFeedback(enFact, 'en-US').startsWith('⚠️ This is a question'), '✓ E10 statusQueryFeedback zh/en')
    assert(buildPageAssertionFeedback(zhFact).startsWith('⚠️ 你的回复断言了页面') && !CJK_RE.test(buildPageAssertionFeedback(enFact, 'en-US')) && buildPageAssertionFeedback(enFact, 'en-US').startsWith('⚠️ Your reply asserts'), '✓ E11 pageAssertionFeedback zh/en')
    const zhComp = buildGateFeedback([{ id: 't-1', content: '任务一', status: 'pending' }] as any)
    const enComp = buildGateFeedback([{ id: 't-1', content: 'Task one', status: 'pending' }] as any, undefined, 'en-US')
    assert(zhComp.startsWith('⚠️ 任务未完成:待办清单还有 1 项未完成') && enComp.startsWith('⚠️ Task incomplete: the todo list still has 1 unfinished items') && !CJK_RE.test(enComp), '✓ E12 buildGateFeedback zh 不变 / en 无 CJK')
    const enCompRider = buildGateFeedback([{ id: 't-1', content: 'Task one', status: 'pending' }, { id: 't-2', content: 'done task', status: 'completed' }] as any, new Map(), 'en-US')
    assert(enCompRider.includes('empty evidence (#t-2)') && !CJK_RE.test(enCompRider), '✓ E13 完结门禁 en rider(空 evidence 列表)无 CJK')
    void usage
  }
}
