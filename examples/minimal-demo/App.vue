<script setup lang="ts">
/**
 * 最简集成:只给页面加一个 AI 对话框,不操作页面数据。
 *
 * 核心就这几行(其余都是可选的外观定制):
 *
 *   import { createChatSdk } from 'page-agent-sdk'
 *
 *   createChatSdk({
 *     container: '#chat-root',
 *     llm: { apiKey, baseUrl, model },
 *     systemPrompt: '你是一个智能助手,简洁回答用户问题。',
 *   }).mount()
 *
 * 想让 AI 改页面数据?看 page-demo(/)或 nested-demo:多传一个 data: { schema, bind } 即可。
 */
import { onMounted, onUnmounted } from 'vue'
import { createChatSdk, type ChatSdk } from '../../src/core'
import DevNav from '../_shared/DevNav.vue'

let agent: ChatSdk | null = null

onMounted(() => {
  agent = createChatSdk({
    container: '#chat-root',
    id: 'minimal-demo',
    llm: {
      apiKey: import.meta.env.VITE_AI_API_KEY,     // 仓库示例从 .env 读;集成时直接写你的配置
      baseUrl: import.meta.env.VITE_AI_BASE_URL,
      model: import.meta.env.VITE_AI_MODEL,
    },
    systemPrompt: '你是一个智能助手,简洁回答用户问题。',
    storage: 'memory',                             // 纯内存会话,刷新不保留;要保留用 'indexed'
    dialog: {
      title: '最简 AI 对话框',
      placeholder: '问我任何问题...',
      // 图标可以逐个替换(emoji、文字,或以 '<' 开头的 HTML 片段);没写的用默认图标
      icons: {
        header: '🦈',
        empty: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" stroke="#7c6ff0" stroke-width="2"/><circle cx="9" cy="10" r="1.6" fill="#7c6ff0"/><circle cx="15" cy="10" r="1.6" fill="#7c6ff0"/><path d="M8 14c1.2 1.6 2.6 2.4 4 2.4s2.8-.8 4-2.4" stroke="#7c6ff0" stroke-width="2" stroke-linecap="round"/></svg>',
        assistantAvatar: '🛰️',
        userAvatar: '🙋',
        send: '🚀',
        newSession: '➕',
        sessionDelete: '🗑️',
      },
      ...e2eFixtures(),
    },
  })
  agent.mount()
})
onUnmounted(() => agent?.unmount())

// ===== 以下仅供仓库的浏览器自动化测试使用,与集成无关 =====
// 用网址参数开启:?quick=1 快捷指令 / ?drop=1 元素拖入 / ?transfer=1 会话导出导入 / ?xss=1 图标净化夹具
function e2eFixtures(): Record<string, unknown> {
  const params = new URLSearchParams(location.search)
  const on = (k: string) => params.get(k) === '1'
  return {
    ...(on('quick') ? {
      quickActions: [
        { label: '加一张卡片', prompt: '帮我加一张介绍优点的卡片' },
        { label: '换个主题', prompt: '把主题换成更明快的风格', icon: '🎨' },
        { label: '坏项(应被过滤)', prompt: '' },
      ],
    } : {}),
    ...(on('drop') ? { onDropElement: (el: Element) => { (window as unknown as Record<string, unknown>).__droppedTag = el.tagName } } : {}),
    ...(on('transfer') ? { sessionTransfer: true } : {}),
    // 带 onerror 的图标:验证 HTML 片段会被净化、脚本不执行(icons.spec)
    ...(on('xss') ? { icons: { queued: '<img src="data:image/svg+xml," width="12" height="12" alt="" onerror="window.__iconXss=1">' } } : {}),
  }
}
const dropOn = new URLSearchParams(location.search).get('drop') === '1'
</script>

<template>
  <DevNav />
  <div class="page">
    <h1>最简集成</h1>
    <p>只给页面加一个 AI 对话框:一个挂载点 + 模型配置,两步完成。</p>
    <p class="hint">
      下一步:想让 AI 改页面数据,看 <a href="/">page-demo</a>(声明 <code>data: {'{ schema, bind }'}</code>)或
      <a href="/examples/nested-demo/">nested-demo</a>(嵌套组件树 + 写前确认 + 回退)。
    </p>
    <!-- 元素拖入靶标(?drop=1,测试用):draggable 宿主元素,拖进聊天输入框触发 onDropElement -->
    <p v-if="dropOn" id="drag-source" draggable="true" style="display:inline-block;padding:4px 12px;border:1px dashed #7c6ff0;border-radius:8px;cursor:grab">拖我进聊天输入框 🖐</p>
    <section id="chat-root" class="chat-mount"></section>
  </div>
</template>

<style scoped>
.page {
  max-width: 800px;
  margin: 80px auto 0;
  padding: 0 20px;
  font-family: system-ui, sans-serif;
  color: var(--ark-fg);
}
h1 {
  font-size: 24px;
  margin-bottom: 12px;
}
p {
  line-height: 1.6;
  color: var(--ark-muted);
  margin-bottom: 8px;
}
.hint code {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.15);
}
.chat-mount {
  margin-top: 24px;
  height: 600px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 8px;
  overflow: hidden;
}
.chat-mount > :deep(.chat-dialog) {
  width: 100%;
  height: 100%;
}
</style>
