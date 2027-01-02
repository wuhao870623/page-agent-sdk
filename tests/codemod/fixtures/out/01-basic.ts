import { createChatSdk } from 'page-agent-sdk'

const page = { title: '新品专区', theme: 'light' }
const cfg = { apiKey: 'sk-...', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' }
const systemPrompt = '你是页面助手'

// 块注释里的 createChatSdk({ llm }) 不是调用点,不能动
/** createChatSdk({ llm: cfg }) */
createChatSdk({
  container: '#chat',                 // 对话框挂载点
  model: cfg,                           // 配置对象
  id: 'basic',
  // 简写属性 → prompt.system: systemPrompt
  prompt: {
    system: systemPrompt,
    // 默认 true:自定义 systemPrompt 末尾自动追加 reliableWriteRules;
    // 设 false 关闭(两行前导注释要跟着属性走)
    appendWriteRules: false,
  },
  storage: 'memory',
  session: { shareContext: true },
  skills: [],
  memory: 'AGENTS.md 风格指令',
  // 多个旧键并进 advanced.limits
  advanced: {
    limits: {
      /** 轮次上限(javadoc 风格前导注释) */
      maxToolRounds: 30,
      maxPlanRevisions: 5,
      maxRetries: 2,
      stream: { stallMs: 90_000, maxDurationMs: 1_800_000 },
      toolTimeoutMs: 120_000,
      roundTokenBudget: 0,
      maxParallelTools: 1,
    },
  },
  features: {
    staleReadInvalidation: true,
    images: { upload: async () => '' },
    dom: { screenshot: { focusSelector: (p) => `[data-path="${p}"]` } },
    checkpoint: true,
    mcp: [{ transport: 'http', url: 'https://mcp.example/mcp' }],
    hostWatch: true,
    proposals: { read: () => null, onProposal: () => 'ok' },
    actions: { save: { description: '保存', run: async () => 'saved' } },
  },
  debug: true,
}).mount()

// 简写 llm → model: llm;as any 实参只改内层对象
const llm = { apiKey: 'k', model: 'm' }
export const sdk = createChatSdk({ model: llm, ui: false, onEvent: (e) => console.log(e) } as any)

// 单引号字符串键 / 尾逗号 / 空对象
createChatSdk({ model: cfg, prompt: { system: 'x' }, })
createChatSdk({})
