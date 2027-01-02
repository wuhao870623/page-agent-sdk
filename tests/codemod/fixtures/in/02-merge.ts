import { createChatSdk } from 'page-agent-sdk'

// 目标对象已存在 → 并进去(data / session / model);多个旧键并进同一个新对象
createChatSdk({
  container: '#chat',
  llm: {
    apiKey: 'k',
    model: 'm',
  },
  contextWindow: 200000,
  maxOutputTokens: 8192,
  session: { id: 's1', autoResume: false },
  shareContext: true,
  autoTitle: false,
  titleLlm: { model: 'small' },
  data: {
    schema: undefined,
    bind: {},
    description: '页面配置',
  },
  schemaHint: { maxKeys: 10 },
  maxSnapshots: 30,
  conflictPolicy: 'overwrite',
  // 冲突监听字段白名单(前导注释随属性并入 data.conflict)
  conflictWatchFields: ['*'],
  onAudit: (entry) => console.log(entry),
  maxMemoryRounds: 40,
  contextOptions: { windowRatio: 0.7, recallTopK: 5 },
  contextPreset: 'conservative',
  summaryLlm: { model: 'cheap' },
  summaryTimeoutMs: 10000,
  vfs: { initialFiles: { a: '1' } },
  capabilities: { domInspect: true, domEdit: true },
  permissions: [],
  middleware: [],
  skillStorage: { backend: 'local' },
  subagent: { enabled: true, maxDepth: 2, llm: { model: 'sub' } },
}).mount()

// 单行写法:全部并成一行
createChatSdk({ llm: { apiKey: 'k', model: 'm' }, systemPrompt: 'a', augmentSystem: ({ state }) => `s:${state.messages.length}`, appendReliableWriteRules: true, streamStallMs: 1, streamMaxDurationMs: 2, permissions: [{ tool: 'write', allow: false }] })

// 方法简写作为属性值(augmentSystem(ctx) {})
createChatSdk({
  llm: { apiKey: 'k', model: 'm' },
  augmentSystem({ state }) { return `n=${state.messages.length}` },
  tokenBudget: 5000,
  timeBudgetMs: 60000,
  maxAutoRetries: 2,
  capabilities: { automation: true },
})

// 已有多层对象时递归并入:data.conflict 已存在
createChatSdk({
  llm: { apiKey: 'k', model: 'm' },
  data: { bind: {}, conflict: { policy: 'ask' } },
  conflictWatchFields: ['title'],
})
