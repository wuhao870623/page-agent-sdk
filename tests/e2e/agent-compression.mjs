// agent-driven-compression:capabilities.agentCompression 开关 + requires summarization + 导出可用 + 装配不崩
import { setupEnv, createAssert, FAKE_LLM, MIN_CAPS, createChatSdk } from './_helpers.mjs'
import { stubModel } from './_stub-model.mjs'
import { CompressDecisionSchema, shouldTriggerCompression, resolveCapabilities } from '../../dist/page-agent-sdk.js'

export async function run() {
  setupEnv()
  const ctx = createAssert(); const { assert } = ctx
  console.log('[e2e:agent-compression] capabilities.agentCompression 开关 + requires summarization + 导出可用')

  // resolveCapabilities:默认关(opt-in)/ 开启 / requires summarization
  assert(resolveCapabilities({}).agentCompression === false, '✓ resolveCapabilities 默认 → agentCompression 关(opt-in)')
  assert(resolveCapabilities({ agentCompression: true }).agentCompression === true, '✓ resolveCapabilities agentCompression:true → 开')
  assert(resolveCapabilities({ agentCompression: true, summarization: false }).agentCompression === false, '✓ requires summarization → summarization 关则 agentCompression 强制关')

  // createChatSdk 开启 agentCompression + summaryLlm → 不崩 + summarization 中间件装载
  const sdk = createChatSdk({
    ui: false, id: 'e2e-agentcomp', storage: 'memory', llm: FAKE_LLM, summaryLlm: FAKE_LLM,
    capabilities: { ...MIN_CAPS, summarization: true, agentCompression: true },
  })
  await sdk.mount()
  assert(sdk.inspect().middleware.includes('summarization'), '✓ agentCompression 开 + summaryLlm → summarization 中间件装载(不崩)')
  // lastCompression 初始 undefined(未触发压缩);有 summaryLlm 时 useAgentCompression 应已装配 decideInvoke(内部,不暴露)
  assert(sdk.inspect().lastCompression === undefined, '✓ 初始 lastCompression undefined(未触发压缩)')
  sdk.unmount()

  // agentCompression 开但 summarization 关 → 强制关,summarization 不装载
  const sdk2 = createChatSdk({
    ui: false, id: 'e2e-agentcomp2', storage: 'memory', llm: FAKE_LLM,
    capabilities: { ...MIN_CAPS, summarization: false, agentCompression: true },
  })
  await sdk2.mount()
  assert(!sdk2.inspect().middleware.includes('summarization'), '✓ agentCompression 开但 summarization 关 → 强制关,summarization 不装载')
  sdk2.unmount()

  // 4.36.0 缺陷修复:contextOptions:false —— 文档承诺「关闭 summarization 中间件」(doc/context-management.md、集成 skill 选项表),
  // 修前构造期抛 TypeError(false is not iterable):能力位不受影响,而 trimPreserve 取到 false
  const sdkFalse = createChatSdk({ ui: false, id: 'e2e-ctx-false', storage: 'memory', llm: FAKE_LLM, contextOptions: false })
  await sdkFalse.mount()
  assert(true, '✓ contextOptions:false → 构造不抛错(4.36.0 前:TypeError false is not iterable)')
  assert(!sdkFalse.inspect().middleware.includes('summarization'), '✓ contextOptions:false → 按文档关闭 summarization 中间件')
  assert(sdkFalse.inspect().middleware.includes('memory') && sdkFalse.inspect().middleware.includes('usageHints'), '✓ contextOptions:false → 其余默认中间件照常装载')
  assert(sdkFalse.inspect().contextPreset === 'auto', '✓ contextOptions:false → contextPreset 反射仍为 auto')
  sdkFalse.unmount()
  // 显式 capabilities.summarization:true 压不过 contextOptions:false
  const sdkFalse2 = createChatSdk({ ui: false, id: 'e2e-ctx-false-2', storage: 'memory', llm: FAKE_LLM, contextOptions: false, capabilities: { summarization: true } })
  await sdkFalse2.mount()
  assert(!sdkFalse2.inspect().middleware.includes('summarization'), '✓ contextOptions:false + capabilities.summarization:true → false 优先,仍不装载')
  sdkFalse2.unmount()
  // 对照:不传时默认装载
  const sdkDefault = createChatSdk({ ui: false, id: 'e2e-ctx-default', storage: 'memory', llm: FAKE_LLM })
  await sdkDefault.mount()
  assert(sdkDefault.inspect().middleware.includes('summarization'), '✓ 对照:不传 contextOptions → summarization 中间件默认装载')
  sdkDefault.unmount()
  // 轮数裁剪(maxMemoryRounds,OOM 防线)不受影响:3 轮后消息数少于未裁剪的 6 条,且三轮都正常返回
  const trimStub = stubModel(...Array.from({ length: 8 }, () => ({ text: 'ok' })))
  const sdkTrim = createChatSdk({ ui: false, id: 'e2e-ctx-false-trim', storage: false, llm: trimStub, contextOptions: false, maxMemoryRounds: 1, autoTitle: false })
  await sdkTrim.mount()
  const replies = [await sdkTrim.send('一'), await sdkTrim.send('二'), await sdkTrim.send('三')]
  assert(replies.every((r) => r === 'ok'), `✓ contextOptions:false → 三轮对话正常返回(${replies.join('/')})`)
  assert(sdkTrim.messages.length < 6, `✓ contextOptions:false → 轮数裁剪(maxMemoryRounds:1)照常生效,3 轮后剩 ${sdkTrim.messages.length} 条消息(未裁剪是 6 条)`)
  sdkTrim.unmount()

  // 导出可用 + schema 校验
  assert(typeof CompressDecisionSchema.safeParse === 'function', '✓ 导出 CompressDecisionSchema(zod)')
  assert(typeof shouldTriggerCompression === 'function', '✓ 导出 shouldTriggerCompression')
  assert(CompressDecisionSchema.safeParse({ keepRounds: 3, summarize: { mode: 'llm' } }).success === true, '✓ CompressDecisionSchema.safeParse 合法通过')
  assert(CompressDecisionSchema.safeParse({ summarize: { mode: 'llm' } }).success === false, '✓ CompressDecisionSchema.safeParse 两字段空拒(refine)')
  // shouldTriggerCompression 纯函数可用
  assert(shouldTriggerCompression([], { summaryThresholdRounds: 3 }) === false, '✓ shouldTriggerCompression 空轮次 → 不触发')

  return { pass: ctx.pass, fail: ctx.fail }
}
