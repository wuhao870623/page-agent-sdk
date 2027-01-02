// rewrite 类逐条:ui / streaming / dialog / storage / subagent / verify / approval / humanConfirm / capabilities / 预算 / contextOptions / contextWindow
import { createChatSdk } from '../../dist/page-agent-sdk.js'

// ui:true 与 'default' 去掉;streaming / dialog 并进 ui
createChatSdk({ model: llm, ui: { title: 'A', placeholder: 'p', streaming: false } })
createChatSdk({ model: llm, ui: { drawer: true } })
createChatSdk({ model: llm, ui: false, streaming: true })
createChatSdk({ model: llm, ui: { theme: 'light', streaming: false } })
createChatSdk({ model: llm, ui: { drawer: true, title: 'B', icons: { header: '🦈' }, streaming: false } })
createChatSdk({ model: llm })

// storage.enabled
createChatSdk({ model: llm, storage: false })
createChatSdk({ model: llm, storage: { backend: 'local', maxBytes: 1024 } })
createChatSdk({ model: llm, storage: 'indexed' })
createChatSdk({ model: llm, storage: { backend: custom, maxBytes: Infinity } })

// subagent → advanced.subagent
createChatSdk({ model: llm, advanced: { subagent: { spawn: false, maxDepth: 3, model: { model: 'sub' }, temperature: 0.2 } } })
createChatSdk({ model: llm, advanced: { subagent: { allowedTools: ['read'], model: llm } } })

// verify
createChatSdk({ model: llm, features: { verify: { check: myCheck, maxAttempts: 2 } } })
createChatSdk({ model: llm, features: { verify: false } })
createChatSdk({ model: llm })
createChatSdk({ model: llm })
createChatSdk({ model: llm, features: { verify: { maxAttempts: 3 } } })
createChatSdk({ model: llm, features: { verify: true } })
createChatSdk({ model: llm, features: { verify: { check: myCheck } } })

// approval
createChatSdk({ model: llm, features: { approval: { rules: { write: 'ask', patch: 'ask' }, remember: true } } })
createChatSdk({ model: llm, features: { approval: { confirm: (n) => n !== 'read' } } })
createChatSdk({ model: llm, features: { approval: { remember: true, rules: { '*': 'ask' } } } })
createChatSdk({ model: llm, features: { approval: { remember: false, timeoutMs: 5000 } } })
createChatSdk({ model: llm, features: { approval: { confirm: always } } })

// humanConfirm × approval.humanConfirmTool
createChatSdk({ model: llm, features: { humanConfirmation: false } })
createChatSdk({ model: llm })
createChatSdk({ model: llm, features: { humanConfirmation: false, approval: {} } })
createChatSdk({ model: llm, features: { humanConfirmation: false, approval: { rules: { write: 'ask' } } } })

// capabilities 拆分(默认开 / opt-in / contextInspector)
createChatSdk({ model: llm, features: { fetch: false, planning: false, vfs: false, summarization: false, dom: { inspect: true, edit: true }, pageContext: true, draftWrite: true, agentCompression: true }, skills: false, memory: false, subagents: false })
createChatSdk({ model: llm, capabilities: { contextInspector: false } })

// 预算三键 + decisionTimeoutMs:仅 automation / agentCompression 字面量 true 才迁
createChatSdk({ model: llm, features: { automation: { tokenBudget: 1000, timeBudgetMs: 60000, maxAutoRetries: 1 } } })
createChatSdk({ model: llm, tokenBudget: 1000 })
createChatSdk({ model: llm, tokenBudget: 1000, maxAutoRetries: 2 })
createChatSdk({ model: llm, features: { agentCompression: { timeoutMs: 6000 } } })
createChatSdk({ model: llm, decisionTimeoutMs: 6000 })

// contextOptions
createChatSdk({ model: llm, context: { tuning: { enableRecall: true } } })
createChatSdk({ model: llm })

// 顶层 contextWindow / maxOutputTokens
createChatSdk({ model: { apiKey: 'k', model: 'm', contextWindow: 100000, maxOutputTokens: 4000 } })
createChatSdk({ model: instance, contextWindow: 100000 })

// remove 类:保留 + 人工清单
createChatSdk({ model: llm, summaryTemperature: 0.1, summaryMaxTokens: 1024, decisionMaxTokens: 512, context: { summary: { model: { model: 'x' } } } })
