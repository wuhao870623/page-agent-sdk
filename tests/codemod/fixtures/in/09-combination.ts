import { createChatSdk } from 'page-agent-sdk'

// 组合优先级:capabilities.X:false 与 X 的对象 / 声明同传 → false 恒赢
createChatSdk({
  llm: cfg,
  capabilities: { verify: false, skills: false, memory: false, subagent: false, vfs: false },
  verify: { check: myCheck, maxAttempts: 2 },
  skills: [skillA],
  memory: '记忆',
  subagents: [{ id: 'html' }],
  vfs: { initialFiles: { a: '1' } },
  subagent: { maxDepth: 2 },
})

// verify.enabled:false 与 capabilities.verify:true 同传:enabled:false 赢
createChatSdk({ llm: cfg, capabilities: { verify: true }, verify: { enabled: false, check: myCheck } })

// capabilities.verify:true + verify 对象:对象赢(自检开、带配置)
createChatSdk({ llm: cfg, capabilities: { verify: true }, verify: { maxAttempts: 1 } })

// domInspect + domEdit + screenshot 并进 features.dom
createChatSdk({ llm: cfg, capabilities: { domInspect: true, domEdit: true }, screenshot: { renderer: r } })

// 已迁移形态(v5 键):零改动
createChatSdk({ model: cfg, features: { verify: false, dom: { inspect: true } }, skills: false, ui: { streaming: false }, context: { tuning: { maxMemoryRounds: 10 } } })
