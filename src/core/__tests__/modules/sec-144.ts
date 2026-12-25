/**
 * sec-144:fix-silent-data-loss ④ 并行委派互不干扰(parallel-delegation-isolation)
 * - 结构校验只扫本委派触达的文件(修前扫共享 vfs 全部 html/*,A 把 B 的半成品当自己的问题修 → #39)
 * - 旧代提交被跳过 → 组件名回流委派结果(修前只有 console.warn)
 * - 渲染检查的「bind 新建组件」分支只认本委派新建的(修前兄弟并行 append 的组件也进检查面)
 * - 新建组件改追加:append 回执给出实际下标(修前按下标 set,并行同写 components.N 后者替换前者,#40)
 * - 并行新建互不替换;read 投影仍隐藏 __pgId
 * - fix-silent-data-loss-followups ④(评审跟进):空触达集不回退全量 / 渲染检查的过滤对每次委派都生效 /
 *   提交跳过留 debugLogs / 新建写法全文一致 / 子栈中间件按委派实例化(#53)
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { AIMessageChunk } from '@langchain/core/messages'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { createDataOps } from '../../tools/dataOps'
import { createVfs } from '../../backends/vfs'
import { createCodeAssetMiddleware } from '../../sdk/codeAssetMiddleware'
import { buildHtmlFragmentSkill, createHtmlFormatCheck, createHtmlSubagent } from '../../sdk/htmlSubagent'
import { createHtmlRenderCheck } from '../../sdk/htmlRenderCheck'
import { createAgent } from '../../harness/createAgent'
import { createTodosMiddleware } from '../../harness/todos'
import { createSubagentsMiddleware, decorateSubagentResult } from '../../harness/subagent'
import type { TestCtx } from './_ctx'

const hr = (s: string) => console.log('\n[sec-144 · ' + s + ']')

function byName(tools: any[]) {
  return Object.fromEntries(tools.map((t) => [t.name, t])) as Record<string, any>
}

/** 按预设队列响应的桩模型(sec-53 同款;驱动真实的 use_<id> 委派) */
class MockLLM extends BaseChatModel {
  scripts: any[]
  idx = 0
  constructor(scripts: any[]) { super({}); this.scripts = scripts; (this as any).contextWindow = 200000; (this as any).maxTokens = 32768 }  // 声明窗口:子 agent 装配有「上下文 ≥200K」硬校验
  _llmType(): string { return 'mock' }
  async *_streamResponseChunks(_messages: any, _options: any): AsyncGenerator<any> {
    const s = this.scripts[this.idx++] ?? { content: '完成。' }
    const tcc = (s.toolCalls ?? []).map((tc: any, i: number) => ({ id: tc.id ?? `c${i}`, name: tc.name, args: JSON.stringify(tc.args ?? {}), index: i }))
    yield { text: s.content ?? '', message: new AIMessageChunk({ content: s.content ?? '', tool_call_chunks: tcc }), generationInfo: {} }
  }
}

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx

  hr('① 结构校验只扫本委派触达的文件(#39 修前半)')
  {
    const files = { 'html/pgA.html': { content: '<p>a</p>', updatedAt: 1 }, 'html/pgB.html': { content: '<div><span>broken</div>', updatedAt: 1 } }
    const fc = createHtmlFormatCheck({ vfsPrefix: 'html/' })
    const r = await fc({ state: { files, __pgTouched: new Set(['html/pgA.html']) } } as any)
    assert(r.ok === true, '✓ A 只 touch pgA:B 的半成品不进 A 的检查面(修前报 pgB 未闭合 → 诱导 A 修 B → 世代号吃掉 B 的终稿)')
    // 触达了自己有问题的文件 → 仍报(口径不弱化)
    const files2 = { 'html/pgA.html': { content: '<div><span>broken</div>', updatedAt: 1 }, 'html/pgB.html': { content: '<div><span>broken</div>', updatedAt: 1 } }
    const r2 = await fc({ state: { files: files2, __pgTouched: new Set(['html/pgA.html']) } } as any)
    assert(r2.ok === false && /pgA/.test(String((r2 as any).feedback)) && !/pgB/.test(String((r2 as any).feedback)), '✓ 自己 touch 的坏文件照报,且不含兄弟文件')
    // 兜底:无 touched 集(直接构造/旧流程)→ 回退全前缀扫描
    const r3 = await fc({ state: { files } } as any)
    assert(r3.ok === false && /pgB/.test(String((r3 as any).feedback)), '✓ 无 touched 集 → 回退全前缀扫描(防御)')
    // 触达集存在但为空(只新建组件的委派:零 vfs 触达)→ 只扫触达集,不回退全量
    // (评审跟进:新建改追加后零触达成常态,修前空集也回退全前缀扫描 —— 兄弟的半成品照样被报给本委派)
    const r0 = await fc({ state: { files, __pgTouched: new Set<string>() } } as any)
    assert(r0.ok === true, '✓ 零触达的委派不检查兄弟文件(修前空集回退全前缀扫描,B 的半成品被报给 A)', JSON.stringify(r0).slice(0, 120))
  }

  hr('② 世代跳过回流 + 提交跳过留 debugLogs(#39 修后半)')
  {
    const warns: string[] = []
    const ow = console.warn
    console.warn = (...a: any[]) => warns.push(a.map(String).join(' '))
    try {
      const logs: any[] = []
      const vfsStore = createVfs()
      const bind: any = { components: [{ name: 'A', code: '<p>a</p>', __pgId: 'pgA' }, { name: 'B', code: '<p>b</p>', __pgId: 'pgB' }] }
      const ctrl = { get: () => ({ bind }), markDataDirty() {}, recomputeBaseline() {} }
      const mkCa = () => createCodeAssetMiddleware({ writablePaths: ['components'], codeVfsPrefix: 'html/', ext: 'html', getController: () => ctrl as any, vfsStore: vfsStore as any, onLog: (e: any) => logs.push(e) }) as any
      const ca = mkCa()
      const next = async () => ({ content: 'ok', status: 'success' })
      const stB: any = ca.beforeAgent({} as any, {} as any)
      const stA: any = ca.beforeAgent({} as any, {} as any)
      vfsStore.files['html/pgA.html'] = { content: '<p>A-v2</p>', updatedAt: 2 }
      await ca.wrapToolCall({ name: 'vfs_edit', args: { path: 'html/pgA.html' }, state: stA } as any, next)
      // 模拟一次跨委派的旧代触达(A 收口后才发生的 B 世代推进,这里直接制造:A 触达 pgB 后 gen 被 bump 两次)
      await ca.wrapToolCall({ name: 'vfs_edit', args: { path: 'html/pgB.html' }, state: stB } as any, next)
      await ca.wrapToolCall({ name: 'vfs_edit', args: { path: 'html/pgB.html' }, state: stA } as any, next)
      ca.afterAgent(stA, {} as any)   // A 提交(含它触过的 pgB 的中间态)
      // B 完成终稿 → B 的 afterAgent:genSnapshot(pgB=1) ≠ touchGen(pgB>1) → 跳过
      vfsStore.files['html/pgB.html'] = { content: '<p>B-FINAL</p>', updatedAt: 4 }
      ca.afterAgent(stB, {} as any)
      const decorated = decorateSubagentResult('B 的结论文本', stB)
      assert(/B/.test(String(stB.__pgGenSuperseded ?? [])), '✓ 跳过时组件名写进 state.__pgGenSuperseded', JSON.stringify(stB.__pgGenSuperseded))
      assert(/未提交/.test(decorated) && /更新的委派接管/.test(decorated), '✓ 委派结果含「本次成果未提交(已被更新的委派接管)」', decorated.slice(-120))
      const supLog = logs.find((e) => e?.data?.stage === 'commit_superseded')
      assert(!!supLog && supLog.data.component === 'B' && e2HasCode(supLog), '✓ 世代跳过在 debugLogs 留痕(stage + 组件名;修前只有 console.warn)', JSON.stringify(supLog ?? logs.slice(-3)))
      assert(!warns.some((w) => /已有更新的委派接管/.test(w)), '✓ 世代跳过不再走 console.warn(改走日志回调)')

      // 正向对照:两次委派各改各的组件 → 两份终稿都进 data.code,没有跳过留痕
      const bind2: any = { components: [{ name: 'A', code: '<p>a</p>', __pgId: 'pgA' }, { name: 'B', code: '<p>b</p>', __pgId: 'pgB' }] }
      const ctrl2 = { get: () => ({ bind: bind2 }), markDataDirty() {}, recomputeBaseline() {} }
      const ca2: any = createCodeAssetMiddleware({ writablePaths: ['components'], codeVfsPrefix: 'html/', ext: 'html', getController: () => ctrl2 as any, vfsStore: vfsStore as any, onLog: (e: any) => logs.push(e) })
      const s2B: any = ca2.beforeAgent({} as any, {} as any)
      const s2A: any = ca2.beforeAgent({} as any, {} as any)
      vfsStore.files['html/pgA.html'] = { content: '<p>A-DONE</p>', updatedAt: 6 }
      vfsStore.files['html/pgB.html'] = { content: '<p>B-DONE</p>', updatedAt: 6 }
      await ca2.wrapToolCall({ name: 'vfs_edit', args: { path: 'html/pgA.html' }, state: s2A } as any, next)
      await ca2.wrapToolCall({ name: 'vfs_edit', args: { path: 'html/pgB.html' }, state: s2B } as any, next)
      ca2.afterAgent(s2A, {} as any)
      ca2.afterAgent(s2B, {} as any)
      assert(bind2.components[0].code === '<p>A-DONE</p>' && bind2.components[1].code === '<p>B-DONE</p>', '✓ 对照:各改各的组件,两份终稿都进入 data.code', JSON.stringify(bind2.components.map((c: any) => c.code)))

      // 半成品提交被跳过(中止/超时后没跑完 verify 的委派):代码不写进 data,debugLogs 留痕
      const bind3: any = { components: [{ name: 'C', code: '<p>c-old</p>', __pgId: 'pgC' }] }
      const ca3: any = createCodeAssetMiddleware({ writablePaths: ['components'], codeVfsPrefix: 'html/', ext: 'html', getController: () => ({ get: () => ({ bind: bind3 }), markDataDirty() {}, recomputeBaseline() {} }) as any, vfsStore: vfsStore as any, onLog: (e: any) => logs.push(e) })
      const st3: any = ca3.beforeAgent({} as any, {} as any)
      vfsStore.files['html/pgC.html'] = { content: '<div><span>半成品</div>', updatedAt: 8 }
      await ca3.wrapToolCall({ name: 'vfs_edit', args: { path: 'html/pgC.html' }, state: st3 } as any, next)
      ca3.afterAgent(st3, {} as any)
      assert(bind3.components[0].code === '<p>c-old</p>', '✓ 半成品提交被跳过:data.code 保持旧值')
      const invLog = logs.find((e) => e?.data?.stage === 'commit_skipped_invalid')
      assert(!!invLog && invLog.data.component === 'C', '✓ 半成品跳过在 debugLogs 留痕(修前只有 console.warn)', JSON.stringify(invLog ?? logs.slice(-2)))
    } finally {
      console.warn = ow
    }
  }

  hr('③ 渲染检查只覆盖本委派的文件与新建组件(#39 渲染路径;评审跟进:先接线再断言)')
  {
    const seen: string[] = []
    const rc = createHtmlRenderCheck({
      runner: async (html: string) => { seen.push(html); return { handshake: true, signals: [] } },
      writablePaths: ['components'], codeField: 'code',
    }) as any
    const bind: any = {
      components: [
        { name: 'A', code: '<p>A-own</p>', __pgId: 'pgA' },          // 本委派新建(touched vfs + __pgBindNew)
        { name: 'B', code: '<p>B-sibling</p>', __pgId: 'pgB' },      // 兄弟并行 append(vfs 未检出,不在 __pgBindNew)
      ],
    }
    // 渲染检查只从 setGetController 注入的闭包读 bind:先接线,被测分支才会执行(修前测试把它塞进 ctx,过滤行根本没跑)
    rc.setGetController(() => ({ get: () => ({ bind }) }))
    const files = { 'html/pgA.html': { content: '<p>A-own</p>', updatedAt: 1 } }

    seen.length = 0
    await rc.check({ state: { files, __pgTouched: new Set(['html/pgA.html']) }, log: () => {} } as any)
    assert(seen.some((h) => h.includes('B-sibling')), '✓ 对照:没有 __pgBindNew(直接构造/旧流程)→ 兄弟组件进检查面(回退全量)', JSON.stringify(seen))

    seen.length = 0
    await rc.check({ state: { files, __pgTouched: new Set(['html/pgA.html']), __pgBindNew: new Set(['pgA']) }, log: () => {} } as any)
    assert(seen.some((h) => h.includes('A-own')), '✓ 本委派新建的组件进检查面')
    assert(!seen.some((h) => h.includes('B-sibling')), '✓ 兄弟并行新建的组件不进本委派的渲染检查(修前会渲染 → 反馈诱导 A 改 B 的文件)', JSON.stringify(seen))

    seen.length = 0
    await rc.check({ state: { files, __pgTouched: new Set(['html/pgA.html']), __pgBindNew: new Set<string>() }, log: () => {} } as any)
    assert(seen.some((h) => h.includes('A-own')) && !seen.some((h) => h.includes('B-sibling')), '✓ 空的新建集:只查触达的工作副本,bind 里的兄弟组件一个都不进', JSON.stringify(seen))

    // 真实委派:只经 vfs_edit 改既有组件的委派(没调过 write)—— beforeAgent 给出的 state 就带空的新建集,过滤对它同样生效
    // (修前 __pgBindNew 只在调过 write 之后才创建 → 这类委派的检查面里仍会有兄弟新建的组件)
    const vfsStore = createVfs()
    const live: any = { components: [{ name: 'A', code: '<p>A</p>', __pgId: 'pgA' }] }
    rc.setGetController(() => ({ get: () => ({ bind: live }) }))
    const ca: any = createCodeAssetMiddleware({ writablePaths: ['components'], codeVfsPrefix: 'html/', ext: 'html', getController: () => ({ get: () => ({ bind: live }) }) as any, vfsStore: vfsStore as any })
    const stA: any = ca.beforeAgent({} as any, {} as any)
    assert(stA.__pgBindNew instanceof Set && stA.__pgBindNew.size === 0, '✓ 每次委派开始时新建集就存在且为空(修前只在调过 write 之后才创建)', Object.keys(stA).join(','))
    live.components.push({ name: 'B-new', code: '<p>B-half</p>', __pgId: 'pgB' })   // 兄弟委派并行新建,还没检出工作副本
    await ca.wrapToolCall({ name: 'vfs_edit', args: { path: 'html/pgA.html' }, state: stA } as any, async () => ({ content: 'ok', status: 'done' }))
    seen.length = 0
    await rc.check({ state: stA, log: () => {} } as any)
    assert(seen.length === 1 && !seen.some((h) => h.includes('B-half')), '✓ 只改既有组件的委派不渲染兄弟的新组件(修前会渲染 → 反馈指向 B → A 去 vfs_write B 的文件 → B 终稿被跳过)', JSON.stringify(seen))

    // 新建组件的委派(经 write 追加):自己的新组件进检查面
    const live2: any = { components: [{ name: 'A', code: '<p>A</p>', __pgId: 'pgA' }] }
    rc.setGetController(() => ({ get: () => ({ bind: live2 }) }))
    const ca2: any = createCodeAssetMiddleware({ writablePaths: ['components'], codeVfsPrefix: 'html/', ext: 'html', getController: () => ({ get: () => ({ bind: live2 }) }) as any, vfsStore: vfsStore as any })
    const stN: any = ca2.beforeAgent({} as any, {} as any)
    await ca2.wrapToolCall({ name: 'write', args: { patch: { op: 'append', jsonPath: 'components' } }, state: stN } as any, async () => {
      live2.components.push({ name: 'NEW', code: '<p>NEW-own</p>', __pgId: 'pgN' })
      return { content: 'ok', status: 'done' }
    })
    seen.length = 0
    await rc.check({ state: stN, log: () => {} } as any)
    assert(stN.__pgBindNew.has('pgN') && seen.some((h) => h.includes('NEW-own')), '✓ 新建组件的委派渲染自己的新组件', JSON.stringify(seen))

    // eval_script 也能新建组件(带 jsonPath 的 transform):同样计入新建集(修前只跟踪 write → 渲染检查漏检)
    await ca2.wrapToolCall({ name: 'eval_script', args: { jsonPath: 'components', code: '…' }, state: stN } as any, async () => {
      live2.components.push({ name: 'E-new', code: '<p>EVAL-new</p>', __pgId: 'pgE' })
      return { content: 'ok', status: 'done' }
    })
    seen.length = 0
    await rc.check({ state: stN, log: () => {} } as any)
    assert(seen.some((h) => h.includes('EVAL-new')), '✓ eval_script 新建的组件同样进本委派的渲染检查(修前不计入 → 漏检)', JSON.stringify(seen))
  }

  hr('④ append 回执给出实际下标与 __pgId(#40)')
  {
    const schema = z.object({ components: z.array(z.object({ name: z.string(), code: z.string() })) })
    const bind: any = { components: [{ name: 'c1', code: 'a' }, { name: 'c2', code: 'b' }, { name: 'c3', code: 'c' }] }
    const tools = byName(createDataOps({ schema, bind, description: 'd' }, { pgIdPaths: ['components'] }))
    const r = await tools.write.invoke({ patch: { op: 'append', jsonPath: 'components', value: { name: 'NEW-A', code: '<p>a</p>' } } })
    assert(/新增元素:components\[3\]/.test(r), '✓ append 回执给出实际下标(修前无)', r.slice(0, 120))
    assert(/pgId c_/.test(r), '✓ append 回执给出新元素 __pgId(真实格式 c_xxx)')
    assert(bind.components.length === 4 && bind.components[3]?.name === 'NEW-A' && typeof bind.components[3]?.__pgId === 'string' && /pgId /.test(r), '✓ 追加落地正确 + __pgId 已注入')
  }

  hr('⑤ 新建写法全文一致(#40 的修复在提示词,这里钉住提示词与随包文档)')
  {
    // 内置 html 子 agent 的 system prompt 与 skill 文档:新建 = append;不再教「N = 数组长度」
    const cfg: any = createHtmlSubagent({ writablePaths: ['components'] })
    assert(/op:'append',\s*jsonPath:'components'/.test(cfg.systemPrompt), "✓ html 子 agent system prompt:新建用 op:'append'")
    assert(!/N = 数组长度/.test(cfg.systemPrompt), '✓ html 子 agent system prompt:没有「N = 数组长度」的残留(修前同一段里既说追加不按下标、又说 N 取读到的长度)', cfg.systemPrompt.match(/.{0,30}N = 数组长度.{0,40}/)?.[0] ?? '')
    const skillDoc: string = buildHtmlFragmentSkill().getContent()
    assert(/op:'append',jsonPath:'components'/.test(skillDoc), "✓ 内置 skill 文档:新建用 op:'append'")
    // 随包分发与指南:凡写「新建组件」的地方不得出现按下标 set 的写法
    const files = ['skills/html-fragment/SKILL.md', 'doc/usage-guide.md', 'doc/usage-guide.en.md', 'README.md', 'README.zh-CN.md']
    const offenders: string[] = []
    for (const f of files) {
      const text = readFileSync(resolve(process.cwd(), f), 'utf8')
      const bad = text.match(/op:\s*'set'\s*,\s*jsonPath:\s*'components\.N'|N\s*=\s*数组长度|components\.<数组长度>|components\.<长度>/g)
      if (bad) offenders.push(`${f}:${[...new Set(bad)].join('、')}`)
    }
    assert(offenders.length === 0, '✓ 随包 skill 与使用指南:检索不到按下标新建的写法(修前 skills/html-fragment/SKILL.md 仍教 set components.N)', offenders.join(' | '))
    // append 语义本身:两次追加全部保留;配了 __pgId 注入时 read 投影仍隐藏 __pgId(修前这条断言没配注入,恒真)
    const schema = z.object({ components: z.array(z.object({ name: z.string(), code: z.string() })) })
    const bind: any = { components: [{ name: 'c1', code: 'a' }, { name: 'c2', code: 'b' }, { name: 'c3', code: 'c' }] }
    const tools = byName(createDataOps({ schema, bind, description: 'd' }, { pgIdPaths: ['components'] }))
    await tools.write.invoke({ patch: { op: 'append', jsonPath: 'components', value: { name: 'NEW-A', code: '<p>a</p>' } } })
    await tools.write.invoke({ patch: { op: 'append', jsonPath: 'components', value: { name: 'NEW-B', code: '<p>b</p>' } } })
    assert(bind.components.length === 5 && bind.components[3]?.name === 'NEW-A' && bind.components[4]?.name === 'NEW-B' && typeof bind.components[4]?.__pgId === 'string',
      '✓ 两次追加全部保留(数组长度 N+2),新元素带 __pgId', JSON.stringify(bind.components.map((c: any) => c.name)))
    const read = await tools.read.invoke({ jsonPath: 'components.4' })
    assert(!/__pgId/.test(read) && /NEW-B/.test(read), '✓ read 投影仍隐藏 __pgId(配了注入才是真考验)', read.slice(0, 100))
  }

  hr('⑥ 子栈中间件按委派实例化(#53:CHANGELOG 写了已修、代码没改)')
  {
    // html 子 agent 的 todos 条目是工厂;两次调用得到两个实例,清单与本轮计数互不相通
    const cfg: any = createHtmlSubagent({ writablePaths: ['components'] })
    const entry = (cfg.middleware ?? [])[0]
    assert(typeof entry === 'function', '✓ html 子 agent 的 todos 条目是工厂(修前:工厂期只建一个实例,跨委派共享)', typeof entry)
    const a: any = typeof entry === 'function' ? entry() : entry
    const b: any = typeof entry === 'function' ? entry() : entry
    assert(a !== b && a?.name === 'todos', '✓ 每次调用工厂得到新的 todos 中间件实例')
    const wa = a.tools.find((t: any) => t.name === 'write_todos')
    await wa.invoke({ todos: [{ id: 't-1', content: '第一次的任务', status: 'in_progress' }, { id: 't-2', content: '第一次遗留的未完成项', status: 'pending' }] })
    const started = b.beforeAgent({} as any, {} as any)
    const prompt = String(b.augmentPrompt?.({} as any, {} as any))
    assert(!JSON.stringify(started?.todos ?? []).includes('第一次') && !prompt.includes('第一次'), '✓ 先后两次委派:第二次的初始清单为空,提示词里不出现上一次的清单(修前带着上一会的未完成项)', prompt.slice(0, 120))
    // 并行:兄弟委派的轮次推进(它的 beforeModel)不该清掉本委派的同轮计数
    const x: any = typeof entry === 'function' ? entry() : createTodosMiddleware()
    const y: any = typeof entry === 'function' ? entry() : x
    x.beforeModel({} as any, {} as any)
    await x.wrapToolCall({ name: 'write_todos', args: { todos: [{ content: 'X 的清单', status: 'pending' }] } } as any, async () => ({ content: 'ok', status: 'done' }))
    y.beforeModel({} as any, {} as any)   // 并行兄弟进入下一轮:共享实例时会把 X 的本轮计数清零
    const second = await x.wrapToolCall({ name: 'write_todos', args: { todos: [{ content: 'X 的清单', status: 'pending' }] } } as any, async () => ({ content: 'second', status: 'done' }))
    assert(/不应在一轮中调用多次/.test(String(second?.content)), '✓ 并行委派互不干扰:本委派同轮第二次 write_todos 仍被拒(修前被兄弟的轮次推进放行)', String(second?.content).slice(0, 60))

    // 经真实的 use_<id> 委派:预声明子 agent 的工厂条目每次委派各建一个实例,实例内的闭包状态互不相通
    const created: any[] = []
    const factory = () => {
      const inst: any = { name: 'probe', runs: 0, beforeAgent: () => { inst.runs++; return {} } }
      created.push(inst)
      return inst
    }
    const subMw = createSubagentsMiddleware(
      [{ id: 'probe', description: '探针', maxToolRounds: 3, middleware: [factory] } as any],
      { llm: new MockLLM([{ content: '子完成' }]) as any, allTools: () => [] },
    )
    const agent = createAgent({
      llm: new MockLLM([
        { toolCalls: [{ name: 'use_probe', args: { task: '第一次' } }] },
        { toolCalls: [{ name: 'use_probe', args: { task: '第二次' } }] },
        { content: '完成' },
      ]) as any,
      middleware: [subMw], maxToolRounds: 4, maxRetries: 0,
    })
    let final = ''
    await agent.stream([{ role: 'user', content: '跑两趟', timestamp: Date.now() }], (e: any) => { if (e.type === 'done') final = e.content }, undefined)
    assert(created.length === 2 && created[0] !== created[1] && created.every((i) => i.runs === 1),
      `✓ 工厂条目按委派实例化:两次委派两个实例、各自的 beforeAgent 各跑一次(实例 ${created.length} 个;修前工厂条目不被识别)`, JSON.stringify(created.map((i) => i.runs)))
    assert(final === '完成', '✓ 主循环照常收口')
  }
}

/** debugLogs 条目的形状守卫:type 固定、data 带 stage(与 debugLogs 现有条目同构,可直接 push) */
function e2HasCode(entry: any): boolean {
  return entry?.type === 'middleware' && typeof entry.timestamp === 'number'
}
