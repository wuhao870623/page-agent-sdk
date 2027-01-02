import { createChatSdk } from 'page-agent-sdk'

// 组合优先级:capabilities.X:false 与 X 的对象 / 声明同传 → false 恒赢
createChatSdk({
  model: cfg,
  features: { vfs: false, verify: false },
  skills: false,
  memory: false,
  subagents: false,
  advanced: { subagent: { maxDepth: 2 } },
})

// verify.enabled:false 与 capabilities.verify:true 同传:enabled:false 赢
createChatSdk({ model: cfg, features: { verify: false } })

// capabilities.verify:true + verify 对象:对象赢(自检开、带配置)
createChatSdk({ model: cfg, features: { verify: { maxAttempts: 1 } } })

// domInspect + domEdit + screenshot 并进 features.dom
createChatSdk({ model: cfg, features: { dom: { inspect: true, edit: true, screenshot: { renderer: r } } } })

// 已迁移形态(v5 键):零改动
createChatSdk({ model: cfg, features: { verify: false, dom: { inspect: true } }, skills: false, ui: { streaming: false }, context: { tuning: { maxMemoryRounds: 10 } } })
