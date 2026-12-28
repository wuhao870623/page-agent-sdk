// model-text-i18n e2e:模型可见文本跟随 i18n.locale(装配层 + 门禁 + 子 agent 栈,真跑 ReAct 循环 stub 驱动)
//  - en-US 下全部内置工具 description 无 CJK(zh 缺省现状不变)
//  - en-US 下完结门禁回灌为英文
//  - en-US 下子 agent 栈继承 locale(子栈门禁回灌与工具描述同为英文)
import { setupEnv, createAssert, createChatSdk, z } from './_helpers.mjs'
import { stubModel } from './_stub-model.mjs'

const CJK = /[\u4e00-\u9fff]/

export async function run() {
  setupEnv()
  const ctx = createAssert(); const { assert } = ctx

  console.log('[e2e:model-text-i18n] en-US → 全部内置工具 description 无 CJK,zh 缺省仍为中文')
  {
    const data = {
      schema: z.object({ title: z.string(), components: z.array(z.object({ type: z.string(), code: z.string().optional() })) }),
      bind: { title: 't', components: [] },
      resources: [{ path: 'title', mode: 'freeze' }],
    }
    const mk = async (locale) => {
      const sdk = createChatSdk({
        ui: false, id: `e2e-i18n-${locale || 'zh'}`, storage: false, autoTitle: false, llm: stubModel({ text: 'ok' }),
        ...(locale ? { i18n: { locale } } : {}),
        data,
        capabilities: { domInspect: true, domEdit: true, draftWrite: true, planning: true, vfs: true, subagent: true, focus: true, skills: true, fetch: true, inspectEnv: true },
        checkpoint: true, images: { describe: async () => 'desc' },
        subagents: [{ id: 'worker', description: 'worker' }],
      })
      await sdk.mount()
      const tools = sdk.inspect().tools
      sdk.unmount()
      return tools
    }
    const zhTools = await mk(undefined)
    const enTools = await mk('en-US')
    const zhLeak = enTools.filter((t) => CJK.test(String(t.description)))
    assert(enTools.length > 30, `✓ en 装配工具面齐全(${enTools.length} 个)`)
    assert(zhLeak.length === 0, `✓ en-US 全部内置工具 description 无 CJK(泄漏:${zhLeak.map((t) => t.name).join(',') || '无'})`)
    assert(enTools.find((t) => t.name === 'write')?.description.startsWith('Write main data'), '✓ en 下 write 工具描述为英文目录值')
    assert(zhTools.find((t) => t.name === 'write')?.description.includes('写主数据'), '✓ zh 缺省工具描述仍为中文现状(未被 en 装配污染)')
  }

  console.log('[e2e:model-text-i18n] en-US → 完结门禁回灌为英文')
  {
    const model = stubModel(
      { toolCalls: [{ name: 'write_todos', args: { todos: [{ content: 'Task A', status: 'pending' }] } }] },
      { text: 'All done.' },
      { text: 'All done.' },
      { text: 'All done.' },
    )
    const sdk = createChatSdk({
      ui: false, id: 'e2e-i18n-gate', storage: false, autoTitle: false, llm: model,
      i18n: { locale: 'en-US' },
      capabilities: { fetch: false, skills: false, summarization: false, memory: false, vfs: false, subagent: false },
      data: { schema: z.object({ title: z.string() }), bind: { title: 't' } },
    })
    await sdk.mount()
    await sdk.send('Change the title')
    const allMsgs = (model.lastMessages ?? []).map((m) => String(m.content ?? ''))
    const feedback = allMsgs.find((c) => c.includes('Task incomplete'))
    assert(!!feedback, `✓ en-US 完结门禁回灌为英文(含 "Task incomplete";实得 ${JSON.stringify(allMsgs.filter((c) => c.includes('任务未完成') || c.includes('Task incomplete')).slice(0, 1))})`)
    assert(!!feedback && !CJK.test(feedback), '✓ 该英文回灌无中文(目录 en 值)')
    assert(sdk.inspect().gates?.completion_gate?.retries >= 1, '✓ completion_gate 计数已发生(门禁确被触发)')
    sdk.unmount()
  }

  console.log('[e2e:model-text-i18n] en-US → 子 agent 栈继承 locale(工具描述 + 门禁回灌同为英文)')
  {
    const child = stubModel(
      { toolCalls: [{ name: 'read', args: { jsonPath: 'title' } }] },
      { text: '我先看看' },
      { text: 'Final answer' },
    )
    const main = stubModel(
      { toolCalls: [{ name: 'use_worker', args: { task: 'Change the title' } }] },
      { text: 'Done.' },
    )
    const sdk = createChatSdk({
      ui: false, id: 'e2e-i18n-sub', storage: false, autoTitle: false, llm: main,
      i18n: { locale: 'en-US' },
      capabilities: { fetch: false, skills: false, planning: false, summarization: false, memory: false, vfs: false, focus: false },
      data: { schema: z.object({ title: z.string() }), bind: { title: 't' } },
      subagents: [{ id: 'worker', description: 'worker', writablePaths: ['title'], llm: child }],
    })
    await sdk.mount()
    const tools = sdk.inspect().tools
    const useWorker = tools.find((t) => t.name === 'use_worker')
    assert(!!useWorker && !CJK.test(String(useWorker.description)), `✓ en 下 use_worker 工具描述无 CJK(实得 ${JSON.stringify(String(useWorker?.description).slice(0, 60))})`)
    await sdk.send('帮我改标题')
    const childMsgs = (child.lastMessages ?? []).map((m) => String(m.content ?? ''))
    const childFeedback = childMsgs.find((c) => c.includes('plan/action narration'))
    assert(!!childFeedback && !CJK.test(childFeedback), '✓ en 子 agent 的过渡性收口门禁回灌为英文(子栈继承 locale)')
    assert(child.calls >= 3, `✓ 子 agent 经过渡门禁回灌后续跑收口(子模型调用 ${child.calls} 次)`)
    sdk.unmount()
  }

  return { pass: ctx.pass, fail: ctx.fail }
}
