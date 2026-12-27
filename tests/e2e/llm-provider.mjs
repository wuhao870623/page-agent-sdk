// LLM provider 配置(Anthropic 开箱):provider 字段 + constructLlm + setLlm 同步契约
import { setupEnv, createAssert, FAKE_LLM, MIN_CAPS, createChatSdk } from './_helpers.mjs'
import { stubModel } from './_stub-model.mjs'

export async function run() {
  setupEnv()
  const ctx = createAssert(); const { assert } = ctx

  console.log('[e2e:llm-provider] provider:anthropic → mount 成功(动态 import @langchain/anthropic,仅实例化不调真实 API)')
  {
    const sdk = createChatSdk({
      ui: false, id: 'e2e-anthropic', storage: 'memory',
      llm: { provider: 'anthropic', apiKey: 'sk-ant-fake', model: 'claude-sonnet-4-5-20250929', contextWindow: 200000 },
      capabilities: MIN_CAPS,
    })
    await sdk.mount()
    assert(sdk.inspect().model === 'claude-sonnet-4-5-20250929', 'provider:anthropic → mount 成功 + inspect().model 反映 claude')
    sdk.unmount()
  }

  console.log('[e2e:llm-provider] provider 缺省 → openai 分支(向后兼容,现状不变)')
  {
    const sdk = createChatSdk({
      ui: false, id: 'e2e-openai-default', storage: 'memory',
      llm: { apiKey: 'sk-fake', baseUrl: 'http://fake', model: 'gpt-4o', contextWindow: 200000 },
      capabilities: MIN_CAPS,
    })
    await sdk.mount()
    assert(sdk.inspect().model === 'gpt-4o', 'provider 缺省(undefined)→ openai 分支(向后兼容)')
    sdk.unmount()
  }

  console.log('[e2e:llm-provider] provider:openai 显式 → 等价缺省(openai 构造)')
  {
    const sdk = createChatSdk({
      ui: false, id: 'e2e-openai-explicit', storage: 'memory',
      llm: { provider: 'openai', apiKey: 'sk-fake', baseUrl: 'http://fake', model: 'gpt-4o', contextWindow: 200000 },
      capabilities: MIN_CAPS,
    })
    await sdk.mount()
    assert(sdk.inspect().model === 'gpt-4o', 'provider:openai 显式 → openai 构造(mount 成功)')
    sdk.unmount()
  }

  console.log('[e2e:llm-provider] setLlm provider:anthropic → throw(同步契约;动态 import 无法同步,提示传实例)')
  {
    const sdk = createChatSdk({ ui: false, id: 'e2e-setllm-anthropic', storage: 'memory', llm: FAKE_LLM, capabilities: MIN_CAPS })
    await sdk.mount()
    let threw = false
    try {
      sdk.setLlm({ provider: 'anthropic', apiKey: 'sk-ant', model: 'claude-sonnet-4-5-20250929', contextWindow: 200000 })
    } catch { threw = true }
    assert(threw, 'setLlm({ provider:anthropic }) → throw(同步契约保护,提示传 BaseChatModel 实例)')
    sdk.unmount()
  }

  console.log('[e2e:llm-provider] setLlm provider:openai(缺省)→ 同步构造不 throw + model 更新')
  {
    const sdk = createChatSdk({ ui: false, id: 'e2e-setllm-openai', storage: 'memory', llm: FAKE_LLM, capabilities: MIN_CAPS })
    await sdk.mount()
    let threw = false
    try {
      sdk.setLlm({ apiKey: 'sk-fake2', baseUrl: 'http://fake', model: 'gpt-4o-mini', contextWindow: 200000 })
    } catch { threw = true }
    assert(!threw, 'setLlm openai(缺省 provider)→ 同步 constructOpenLlmSync 不 throw')
    assert(sdk.inspect().model === 'gpt-4o-mini', 'setLlm openai → inspect().model 更新')
    sdk.unmount()
  }


  console.log('[e2e:llm-provider] low-caps-hint 装配提示(输出上限 <32K 基线 → console.warn)')
  {
    const { createChatSdk } = await import('../../dist/page-agent-sdk.js')
    const warnsOf = async (llm) => {
      const warns = []
      const orig = console.warn
      console.warn = (...a) => warns.push(a.join(' '))
      try {
        const sdk = createChatSdk({ ui: false, id: 'e2e-lowcaps', storage: false, llm, capabilities: { ...MIN_CAPS, subagent: false } })
        sdk.unmount()
      } finally { console.warn = orig }
      return warns.join('\n')
    }
    const w1 = await warnsOf({ apiKey: 'sk-fake', model: 'gateway-custom-x', contextWindow: 1048576 })
    assert(w1.includes('低于推荐基线') && w1.includes('输出上限 4K') && w1.includes('gateway-custom-x'),
      '✓ 未知网关模型 + 未配 maxTokens(表未兜 → 4K)→ 装配 warn 含模型名与输出维度')
    const w2 = await warnsOf({ apiKey: 'sk-fake', model: 'gateway-custom-x', contextWindow: 1048576, maxTokens: 65536 })
    assert(!w2.includes('低于推荐基线'), '✓ 显式 maxTokens 65536 达基线 → 不提示')
    const w3 = await warnsOf({ apiKey: 'sk-fake', model: 'deepseek-v4-flash' })
    assert(!w3.includes('低于推荐基线'), '✓ 表内大模型(deepseek-v4:1M/384K)→ 不提示')
  }

  console.log('[e2e:llm-provider] fix-common-path-failures 1.2:Anthropic 实例路径整形生效(实例直传 + setLlm)')
  {
    let ChatAnthropic = null
    try { ChatAnthropic = (await import('@langchain/anthropic')).ChatAnthropic } catch { /* optional peer 未装 → 跳过 */ }
    if (ChatAnthropic) {
      const { AIMessageChunk } = await import('@langchain/core/messages')
      const probe = async (label, make, after) => {
        const inst = new ChatAnthropic({ apiKey: 'k-anthropic', model: 'claude-x' })
        let captured = null
        inst._streamResponseChunks = async function* (msgs) { captured = msgs; yield { text: 'ok', message: new AIMessageChunk('ok') } }
        const sdk = make(inst)
        await sdk.mount()
        await after?.(sdk, inst)
        sdk.messages.push({ role: 'user', content: 'u1', timestamp: 1 }, { role: 'system', content: 'MID-SYSTEM' }, { role: 'user', content: 'u2', timestamp: 2 })
        try { await sdk.send('hi') } catch { /* 正常不抛 */ }
        const types = (captured ?? []).map((m) => (typeof m.getType === 'function' ? m.getType() : (m._getType?.() ?? m.type)))
        const midSys = types.filter((t, i) => i > 0 && t === 'system').length
        assert(inst.__pgAnthropicShaped === true, `✓ 1.2 ${label}:__pgAnthropicShaped 打上(修前恒 undefined,中部 system 直达 provider)`)
        assert(midSys === 0 && types[0] === 'system', `✓ 1.2 ${label}:中部 system 不再直达 provider(角色序列 ${types.join(',')})`)
        sdk.unmount()
      }
      await probe('实例直传', (inst) => createChatSdk({ ui: false, id: 'e2e-ant-shape-a', storage: false, llm: inst, contextWindow: 1_000_000, autoTitle: false, capabilities: MIN_CAPS }))
      // fix-common-path-failures 评审 P2-1:子 agent 自带的 Anthropic 实例(subagents[i].llm / createHtmlSubagent({ llm }))
      // 不经主模型路径 —— 整形统一在 createAgent 入口做,委派时对子栈模型实例生效
      {
        // 模型名取能力表内的:子 agent 的窗口校验读实例的 model,表外模型按 32K 判、会被 200K 下限拒绝
        const inst = new ChatAnthropic({ apiKey: 'k-anthropic', model: 'claude-sonnet-4-5-20250929' })
        let captured = null
        inst._streamResponseChunks = async function* (msgs) { captured = msgs; yield { text: 'sub ok', message: new AIMessageChunk('sub ok') } }
        const main = stubModel({ toolCalls: [{ name: 'use_probe', args: { task: '打个招呼' } }] }, { text: 'done' })
        const sdk = createChatSdk({
          ui: false, id: 'e2e-ant-shape-sub', storage: false, llm: main, contextWindow: 1_000_000, autoTitle: false,
          capabilities: { ...MIN_CAPS, subagent: true },
          subagents: [{ id: 'probe', description: '探针子 agent', llm: inst }],
        })
        await sdk.mount()
        await sdk.send('hi')
        assert(inst.__pgAnthropicShaped === true, '✓ P2-1 子 agent 自带的 Anthropic 实例在委派时被整形(修前恒 undefined:子栈压缩后中部 system 直达,该委派此后每次模型调用都被拒)')
        assert(!!captured, '✓ P2-1 委派完成,子 agent 请求到达模型实例')
        sdk.unmount()
      }
      await probe('setLlm 实例', (inst) => createChatSdk({ ui: false, id: 'e2e-ant-shape-b', storage: false, llm: stubModel({ text: 'stub' }), contextWindow: 1_000_000, autoTitle: false, capabilities: MIN_CAPS }), (sdk, inst) => { sdk.setLlm(inst) })
    } else {
      assert(true, '⚠ @langchain/anthropic 未安装 → 跳过真实类断言(鸭子类型探测在 selftest sec-146)')
    }
  }

  return { pass: ctx.pass, fail: ctx.fail }
}
