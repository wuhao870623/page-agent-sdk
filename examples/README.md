# 示例(index)

> English version: see the table in the root [README.md](../README.md#examples-runnable-in-the-repo).

每个目录是一个可直接运行的独立页面,演示一项能力。复制 `.env.example` 为 `.env` 并填入模型配置后:

```bash
npm install
cp .env.example .env      # 填 VITE_AI_API_KEY / VITE_AI_BASE_URL / VITE_AI_MODEL
npm run dev               # 打开 http://localhost:3000,顶部有示例导航
```

## 建议阅读顺序

**入门(先看这三个)**

| 示例 | 地址 | 学到什么 | 看哪里 |
|---|---|---|---|
| minimal-demo | `/examples/minimal-demo/` | 最小集成:一个挂载点 + 模型配置 | `App.vue`(开头的注释里有最小写法;其余是外观定制与测试夹具) |
| page-demo | `/` | 让 AI 改页面数据:`data: { schema, bind }` + 持久化 | `App.vue`、`useAgentConfig.ts`、`pageSchema.ts` |
| nested-demo | `/examples/nested-demo/` | 嵌套组件树 + 写前确认 + 会话回退 | `App.vue` |

**常用能力**

| 示例 | 地址 | 演示 | 关键配置 |
|---|---|---|---|
| human-confirm-demo | `/examples/human-confirm-demo/` | AI 主动征询(多方案点选)与写前确认 | `approval` |
| subagent-demo | `/examples/subagent-demo/` | 把子任务交给子 agent,并行执行 | `subagents` |
| html-page-demo | `/examples/html-page-demo/` | AI 生成自包含 HTML 页面 | `createHtmlSubagent` |
| docs-demo | `/examples/docs-demo/` | 文档站:划词提问、读当前页、高亮标注 | `capabilities.domInspect` / `domEdit`、`dialog.autoQuote`、`hostWatch` |
| images-demo | `/examples/images-demo/` | 贴图提问;纯文本模型用识图转述 | `images.describe` |
| headless-demo | `/examples/headless-demo/` | 不用内置对话框,自建界面 | `ui: false` |
| memory-sync-demo | `/examples/memory-sync-demo/` | 长期记忆同步到服务端 JSON 文件(`createServerSyncStorage`:本地缓存≈内存 + 服务端≈硬盘双向版本同步;空缓存先服务端回填/离线排队恢复/版本防覆盖/删除水印;dev 写 `local/server-memory.json`) | `createServerSyncStorage`、`createHttpStorageBackend`、`setMemory`、`flushStorage({sync:true})` |
| proxy-demo | `/examples/proxy-demo/` | 代理模式接模型(不暴露 apiKey)、切换模型服务商 | `createProxyLlm` |

**进阶**

| 示例 | 地址 | 演示 | 关键配置 |
|---|---|---|---|
| complex-demo | `/examples/complex-demo/` | 综合大示例:页面搭建、代码组件、截图、技能、动作 | `subagents`、`actions`、`skills`、`middleware` |
| actions-demo | `/examples/actions-demo/` | AI 触发页面操作,并把确认结果回传 | `actions`、`sdk.resolveAction` |
| proposals-demo | `/examples/proposals-demo/` | 正文修改先出提案,评审后应用 | `proposals` |
| quick-ask-demo | `/examples/quick-ask-demo/` | 选区一次性问答(无历史) | `ui: false` + `capabilities.domInspect` |
| rag-demo | `/examples/rag-demo/` | 知识库检索的四种接法 | `createRagSubagent`、`mcp` |
| multi-agent-demo | `/examples/multi-agent-demo/` | 同页多个独立 AI,互斥切换 | 不同的 `id`、`dialog.drawer` |
| dynamic-demo | `/examples/dynamic-demo/` | 运行时替换数据结构 | `sdk.setData` |
| planner-demo | `/examples/planner-demo/` | 规划、反思、执行三段式 | `subagents` |
| customize-demo | `/examples/customize-demo/` | 完全自定义界面主题与插槽 | `ui: false` + 复用导出组件 |
| i18n-demo | `/examples/i18n-demo/` | 界面切换语言、覆盖文案 | `i18n` |
| animation-demo | `/examples/animation-demo/` | 对话框入场动画、抽屉显隐 | `dialog.drawer` |
| toolsets-demo | `/examples/toolsets-demo/` | 按需裁剪工具面 | `capabilities` |
| eval-demo | `/examples/eval-demo/` | 升级前跑自己的场景回归 | `createEvalHarness` |

`examples/node/` 是 Node.js 服务端脚本(`npm run test:node-real`),不是网页。

## 示例约定

- **模型配置**统一从仓库根的 `.env` 读取(`VITE_AI_*`);集成到自己的项目时直接写在 `createChatSdk({ llm })` 里。
- **调试入口**:部分示例(page-demo、complex-demo、docs-demo 等)把 SDK 实例挂在 `window.__sdk`,浏览器控制台里可以 `__sdk.inspect()`、看 `__sdk.debugLogs`。
- **网址参数是测试开关**:带 `?quick=1`、`?shot=1` 这类参数才出现的配置,是给仓库的自动化测试用的,与集成无关,照抄示例时可以忽略。
- 不依赖任何构建工具的最小集成见仓库根的 [`demo/plain.html`](../demo/plain.html)。
