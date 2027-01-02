import { createChatSdk } from 'page-agent-sdk'

// 前导注释在「改写」路径上也要跟着属性走(普通搬家路径早就带了):
// approval / verify / capabilities / contextOptions / subagent 的注释此前随原属性被删,新位置却没有渲染出来
createChatSdk({
  llm: cfg,
  // 被动确认:写操作前弹确认条
  approval: {
    tools: ['write'],
    remember: true,
  },
  // 自检:传了 check 即开启
  verify: { check: myCheck, maxAttempts: 1 },
  // 能力开关:关掉抓取,开启页面读取(注释只应出现一次)
  capabilities: { fetch: false, domInspect: true },
  // 上下文细调
  contextOptions: { recallTopK: 2 },
  // 自由 spawn 的调参
  subagent: { enabled: false, maxDepth: 2 },
  // 摘要用更便宜的小模型
  summaryLlm: { apiKey: 'k', model: 'small' },
  // 决策超时(agentCompression 未开 → 原样保留,注释也该留着)
  decisionTimeoutMs: 3000,
})
