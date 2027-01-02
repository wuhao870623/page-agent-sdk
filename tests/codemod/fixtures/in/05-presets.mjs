import { createChatSdk, presets } from '../../dist/page-agent-sdk.js'

// spread 预设 → createChatSdk(presets.x({...}))
createChatSdk({ ...presets.pageBuilder, llm, container })
createChatSdk({ ...presets.minimal, ui: false, id: 'p', storage: 'memory', llm: FAKE_LLM, systemPrompt: 'x' })
createChatSdk({ ui: false, llm, systemPrompt: 'y', ...presets.researcher })
createChatSdk({ ...presets.pageBuilder })
createChatSdk({ ...presets['minimal'], llm })
createChatSdk({ ...presets.pageBuilder, ...presets.minimal, llm })

// 非预设成员的 spread:原样 + 人工清单
for (const [key, preset] of Object.entries(presets)) {
  const sdk = createChatSdk({ ui: false, id: `e2e-preset-${key}`, storage: 'memory', llm: FAKE_LLM, ...preset })
  sdk.unmount()
}

// 已迁移形态:下钻内层对象
createChatSdk(presets.minimal({ llm: x, systemPrompt: 'z', ui: true }))
