import { createChatSdk, presets } from '../../dist/page-agent-sdk.js'

// spread 预设 → createChatSdk(presets.x({...}))
createChatSdk(presets.pageBuilder({ model: llm, container }))
createChatSdk(presets.minimal({ ui: false, id: 'p', storage: 'memory', model: FAKE_LLM, prompt: { system: 'x' } }))
createChatSdk(presets.researcher({ ui: false, model: llm, prompt: { system: 'y' } }))
createChatSdk(presets.pageBuilder({}))
createChatSdk(presets.minimal({ model: llm }))
createChatSdk({ ...presets.pageBuilder, ...presets.minimal, model: llm })

// 非预设成员的 spread:原样 + 人工清单
for (const [key, preset] of Object.entries(presets)) {
  const sdk = createChatSdk({ ui: false, id: `e2e-preset-${key}`, storage: 'memory', model: FAKE_LLM, ...preset })
  sdk.unmount()
}

// 已迁移形态:下钻内层对象
createChatSdk(presets.minimal({ model: x, prompt: { system: 'z' } }))
