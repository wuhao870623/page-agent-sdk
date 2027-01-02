<template>
  <div class="wrap">
    <!-- 模板里的 createChatSdk({ llm }) 只是文字 -->
    <p>createChatSdk({ llm: cfg })</p>
    <div ref="root" />
  </div>
</template>

<script setup lang="ts">
/**
 * 最简示例:createChatSdk({ llm }) 在块注释里,不是调用点
 */
import { onMounted, onUnmounted } from 'vue'
import { createChatSdk, type ChatSdk } from '../../src/core'

let agent: ChatSdk | null = null

onMounted(() => {
  agent = createChatSdk({
    container: '#chat-root',              // 挂载点
    id: 'demo',
    llm: {
      apiKey: import.meta.env.VITE_AI_API_KEY,
      baseUrl: import.meta.env.VITE_AI_BASE_URL,
      model: import.meta.env.VITE_AI_MODEL,
    },
    systemPrompt: '你是一个智能助手。',
    storage: 'memory',                    // 纯内存会话
    dialog: {
      title: '最简 AI 对话框',
      // 图标可以逐个替换
      icons: { header: '🦈', send: '🚀' },
      ...e2eFixtures(),
    },
    ui: true,
    capabilities: { fetch: false },
    approval: { tools: ['write'] },
    skills: [defineSkill()],
    checkpoint: true,
  })
  agent.mount()
  agent.hook((e) => console.log(e))
  agent.afterRound()
})

onUnmounted(() => { agent?.unmount() })
</script>

<style scoped>
.wrap { display: flex; }
/* createChatSdk({ llm }) 在 style 注释里 */
</style>

<script lang="ts">
// 普通 <script> 块也要处理
const helper = createChatSdk({ llm: cfg, streaming: false, maxToolRounds: 5 })
helper.flushStorage()
</script>
