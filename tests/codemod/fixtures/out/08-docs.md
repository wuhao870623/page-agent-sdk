# 文档夹具

## 1) ts 代码块

```ts
import { createChatSdk } from 'page-agent-sdk'

createChatSdk({
  container: '#chat',                 // 对话框挂载点
  model: { apiKey: 'sk-...', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' },
  prompt: { system: '你是页面助手' },
  features: { approval: { rules: { write: 'ask' } }, checkpoint: true },     // 写操作前弹确认
  // 改坏了一键回退
}).mount()
```

## 2) html 代码块(内联 script)

```html
<script type="module">
  createChatSdk({
    id: 'plain-demo',                          // 稳定 id
    model: { apiKey: 'YOUR_API_KEY', model: 'x' },
    prompt: { system: '你是 JSON 操作助手。', appendWriteRules: true },
    ui: {
      title: '页面内 Agent(CDN)',
      theme: 'light',   // 浅色对话框
    },
  }).mount()
</script>
```

## 3) vue 代码块

```vue
<script setup lang="ts">
import { createChatSdk } from 'page-agent-sdk'
const sdk = createChatSdk({ model: llm, ui: false, session: { shareContext: true } })
sdk.on(() => {})
</script>
```

## 4) 无语言标注的代码块

```
createChatSdk({ model: cfg, memory: 'x' })
```

## 5) 不含 createChatSdk 调用的片段(注释里提到,不算)

```ts
// 以下都是 createChatSdk({...}) 的选项
tools: [
  defineTool({ name: 'get_order' }),
],
skills: [
  defineSkill({ name: 'order-rules' }),
],
```

## 6) 无法解析但含调用点的代码块 → 人工清单

```ts
createChatSdk({ llm, capabilities: {
```

## 7) 非代码块里的 createChatSdk(行内代码,不动)

CDN 零配置:`<script src="https://unpkg.com/page-agent-sdk"></script>` → `ChatSdk.createChatSdk({...})`。

```json
{ "note": "createChatSdk({ llm }) 只是字符串" }
```
