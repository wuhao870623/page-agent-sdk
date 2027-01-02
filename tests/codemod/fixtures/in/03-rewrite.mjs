// rewrite 类逐条:ui / streaming / dialog / storage / subagent / verify / approval / humanConfirm / capabilities / 预算 / contextOptions / contextWindow
import { createChatSdk } from '../../dist/page-agent-sdk.js'

// ui:true 与 'default' 去掉;streaming / dialog 并进 ui
createChatSdk({ llm, ui: true, streaming: false, dialog: { title: 'A', placeholder: 'p' } })
createChatSdk({ llm, ui: 'default', dialog: { drawer: true } })
createChatSdk({ llm, ui: false, streaming: true })
createChatSdk({ llm, dialog: { theme: 'light' }, streaming: false })
createChatSdk({ llm, ui: { drawer: true }, dialog: { title: 'B', icons: { header: '🦈' } }, streaming: false })
createChatSdk({ llm, ui: true })

// storage.enabled
createChatSdk({ llm, storage: { enabled: false, backend: 'indexed' } })
createChatSdk({ llm, storage: { enabled: true, backend: 'local', maxBytes: 1024 } })
createChatSdk({ llm, storage: 'indexed' })
createChatSdk({ llm, storage: { backend: custom, maxBytes: Infinity } })

// subagent → advanced.subagent
createChatSdk({ llm, subagent: { enabled: false, maxDepth: 3, llm: { model: 'sub' }, temperature: 0.2 } })
createChatSdk({ llm, subagent: { allowedTools: ['read'], llm } })

// verify
createChatSdk({ llm, verify: { enabled: true, check: myCheck, maxAttempts: 2 } })
createChatSdk({ llm, verify: { enabled: false, check: myCheck } })
createChatSdk({ llm, verify: {} })
createChatSdk({ llm, verify: { enabled: true } })
createChatSdk({ llm, verify: { maxAttempts: 3 } })
createChatSdk({ llm, capabilities: { verify: true } })
createChatSdk({ llm, capabilities: { verify: true }, verify: { check: myCheck } })

// approval
createChatSdk({ llm, approval: { tools: ['write', 'patch'], remember: true } })
createChatSdk({ llm, approval: { tools: ['write'], confirm: (n) => n !== 'read' } })
createChatSdk({ llm, approval: { remember: true } })
createChatSdk({ llm, approval: { remember: false, timeoutMs: 5000 } })
createChatSdk({ llm, approval: { confirm: always } })

// humanConfirm × approval.humanConfirmTool
createChatSdk({ llm, humanConfirm: false })
createChatSdk({ llm, humanConfirm: true })
createChatSdk({ llm, approval: { humanConfirmTool: false } })
createChatSdk({ llm, humanConfirm: true, approval: { tools: ['write'], humanConfirmTool: false } })

// capabilities 拆分(默认开 / opt-in / contextInspector)
createChatSdk({ llm, capabilities: { fetch: false, planning: false, skills: false, vfs: false, summarization: false, memory: false, subagent: false, dataOps: true, domInspect: true, pageContext: true, domEdit: true, draftWrite: true, agentCompression: true, contextInspector: true } })
createChatSdk({ llm, capabilities: { contextInspector: false } })

// 预算三键 + decisionTimeoutMs:仅 automation / agentCompression 字面量 true 才迁
createChatSdk({ llm, capabilities: { automation: true }, tokenBudget: 1000, timeBudgetMs: 60000, maxAutoRetries: 1 })
createChatSdk({ llm, capabilities: { automation: false }, tokenBudget: 1000 })
createChatSdk({ llm, tokenBudget: 1000, maxAutoRetries: 2 })
createChatSdk({ llm, capabilities: { agentCompression: true }, decisionTimeoutMs: 6000 })
createChatSdk({ llm, decisionTimeoutMs: 6000 })

// contextOptions
createChatSdk({ llm, contextOptions: { enableRecall: true, toolResultMaxChars: 100, llmInvoke: () => {}, getRegisteredData: () => ({}), getRegisteredSlots: () => ({}) } })
createChatSdk({ llm, contextOptions: false })

// 顶层 contextWindow / maxOutputTokens
createChatSdk({ llm: { apiKey: 'k', model: 'm' }, contextWindow: 100000, maxOutputTokens: 4000 })
createChatSdk({ llm: instance, contextWindow: 100000 })

// remove 类:保留 + 人工清单
createChatSdk({ llm, summaryTemperature: 0.1, summaryMaxTokens: 1024, decisionMaxTokens: 512, summaryLlm: { model: 'x' } })
