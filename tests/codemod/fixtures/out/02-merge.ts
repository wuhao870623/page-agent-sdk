import { createChatSdk } from 'page-agent-sdk'

// 目标对象已存在 → 并进去(data / session / model);多个旧键并进同一个新对象
createChatSdk({
  container: '#chat',
  model: {
    apiKey: 'k',
    model: 'm',
    contextWindow: 200000,
    maxOutputTokens: 8192,
  },
  session: { id: 's1', autoResume: false, shareContext: true, autoTitle: false, titleModel: { model: 'small' } },
  data: {
    schema: undefined,
    bind: {},
    description: '页面配置',
    schemaHint: { maxKeys: 10 },
    maxSnapshots: 30,
    conflict: { policy: 'overwrite', watchFields: ['*'] },
    onAudit: (entry) => console.log(entry),
  },
  context: {
    tuning: { windowRatio: 0.7, recallTopK: 5, maxMemoryRounds: 40 },
    preset: 'conservative',
    summary: { model: { model: 'cheap' }, timeoutMs: 10000 },
  },
  features: { vfs: { initialFiles: { a: '1' } }, dom: { inspect: true, edit: true } },
  advanced: {
    permissions: [],
    middleware: [],
    skillStorage: { backend: 'local' },
    subagent: { spawn: true, maxDepth: 2, model: { model: 'sub' } },
  },
}).mount()

// 单行写法:全部并成一行
createChatSdk({ model: { apiKey: 'k', model: 'm' }, prompt: { system: 'a', augment: ({ state }) => `s:${state.messages.length}`, appendWriteRules: true }, advanced: { limits: { stream: { stallMs: 1, maxDurationMs: 2 } }, permissions: [{ tool: 'write', allow: false }] } })

// 方法简写作为属性值(augmentSystem(ctx) {})
createChatSdk({
  model: { apiKey: 'k', model: 'm' },
  prompt: { augment({ state }) { return `n=${state.messages.length}` } },
  features: { automation: { tokenBudget: 5000, timeBudgetMs: 60000, maxAutoRetries: 2 } },
})

// 已有多层对象时递归并入:data.conflict 已存在
createChatSdk({
  model: { apiKey: 'k', model: 'm' },
  data: { bind: {}, conflict: { policy: 'ask', watchFields: ['title'] } },
})
