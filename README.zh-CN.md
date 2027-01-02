# page-agent-sdk

> **[English](https://github.com/wuhao870623/page-agent-sdk/blob/master/README.md)** · **[中文](https://github.com/wuhao870623/page-agent-sdk/blob/master/README.zh-CN.md)**

**给网页一个会改页面的 AI 助手。** 一行代码挂载对话框;AI 通过工具按你声明的 schema 安全读写页面数据(增量 patch、校验、乐观锁、快照回退)—— 框架无关、纯浏览器运行。

[![npm](https://img.shields.io/npm/v/page-agent-sdk.svg)](https://www.npmjs.com/package/page-agent-sdk)
[![license](https://img.shields.io/badge/license-ISC-blue.svg)](https://github.com/wuhao870623/page-agent-sdk/blob/master/LICENSE)
[![tests](https://img.shields.io/badge/self%20tests-5285%20asserts-brightgreen.svg)](#自测)

---

## 它解决什么问题

想让 AI 帮用户改页面 —— 改配置、编辑组件树、填写表单定义、批量改内容 —— 但「让模型直接输出一段 JSON」不可控:字段写错、悄悄丢数据、并发覆盖、改坏回不去。

`page-agent-sdk` 的做法:**把页面数据结构(schema)声明给 Agent,它只通过受控工具读写**。

| 你得到什么 | 怎么做 |
|---|---|
| **只改该改的** | 用 zod schema 声明页面 data;未声明的字段读写都碰不到 |
| **改得对** | 写前校验,不合法返回结构化错误,不落盘 |
| **改得省** | 按 `jsonPath` 发增量 patch(支持批量原子 `patches`),不用重传整个大 JSON |
| **改坏能回** | 每次写自动存快照;另有会话级 checkpoint 一键回退 |
| **并发不打架** | 声明 `conflictWatchFields` 即启用乐观锁:外部改过就挂起,让人选保留/覆盖/回退 |
| **开箱是完整 Agent** | 规划、技能、记忆、子 agent、上下文压缩、MCP、人工确认、持久化全内置 |

**适合谁**:低代码 / 可视化搭建平台、表单与页面设计器、CMS、运维配置台 —— 凡「页面有结构化数据,想用自然语言驱动它变化」的场景,又不想自己写一套 agent harness。

**不适合**:只要无状态聊天挂件(用任意聊天 UI 库);要跨站自动化浏览器(用 Playwright);数据没有可声明的 schema。

## 30 秒上手

```bash
npm install page-agent-sdk zod @langchain/openai @langchain/core
```

```ts
import { createChatSdk } from 'page-agent-sdk'
import { z } from 'zod'

const page = { title: '新品专区', theme: 'light' }

createChatSdk({
  container: '#chat',                 // 对话框挂载点
  llm: { apiKey: 'sk-...', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' },
  data: {
    schema: z.object({                // 能改哪些字段、什么类型
      title: z.string().describe('页面标题'),
      theme: z.enum(['light', 'dark']).describe('主题'),
    }),
    bind: page,                       // 你的响应式数据(SDK 工具直接读写它)
    description: '页面配置',
  },
  approval: { tools: ['write'] },     // 写操作前弹确认
  checkpoint: true,                   // 改坏了一键回退
}).mount()
```

用户说「标题改成『夏日新品』、主题切深色」→ AI 调 `write` 按 `jsonPath` 增量改 → schema 校验 → 你点确认 → 页面随 `page` 响应式刷新。不满意?点回退按钮。

CDN 零配置:`<script src="https://unpkg.com/page-agent-sdk"></script>` → `ChatSdk.createChatSdk({...})`。框架无关集成示例见 `demo/plain.html`。

## 核心用法

### 1) 让 AI 改页面数据(schema + bind)

上面 30 秒上手就是这个。几条实用要点:

- **数据是普通对象**,SDK 直接读写你传入的 `bind`(Vue reactive / 普通对象都行)。
- **字段说明写 `.describe()`**:会自动注入给模型的「可操作数据」说明,模型据此知道每个字段什么意思。
- **批量改**:一次调 `write({ patches: [...] })` 原子生效 —— 要么全成,要么一个不改。
- **更强约束**:`data.resources` 可把关键字段设为 `freeze`(只读)或 `verbatim`(原样保留),模型只能改别的。

### 2) 自定义工具和 skill

```ts
import { defineTool, defineSkill } from 'page-agent-sdk'
import { z } from 'zod'

// 以下都是 createChatSdk({...}) 的选项
tools: [
  defineTool({
    name: 'get_order',
    description: '按订单号查订单详情',
    schema: z.object({ id: z.string() }),
    handler: async ({ id }) => JSON.stringify(await fetchOrder(id)),
  }),
],
skills: [
  defineSkill({
    name: 'order-rules',
    description: '订单处理规范(退款/改址流程)',
    getContent: () => '……',          // 模型需要时自己 load_skill 拉取,不常驻上下文
  }),
],
```

工具参数由 zod 校验、错误以结构化结果回给模型;`skills` 按需加载省 token。系统提示词只写业务规则即可 —— 内置工具用法由 SDK 自动注入。

### 3) 写 HTML 代码组件(AI 生成组件)

`data.components` 里含 `code` 字段时,SDK 会自动装配 HTML 子 agent:模型只负责提需求,子 agent 生成完整自包含 HTML(带样式/脚本),写前自检格式、失败自动重试。

```ts
subagents: [createHtmlSubagent()],   // 自动装配,可省略;要多模型/思考深度可显式传 { llm, thinkingMode }
```

### 4) 接入不同的 LLM

```ts
// OpenAI 兼容端点(DeepSeek / 任意兼容服务)
llm: { apiKey, baseUrl, model: 'deepseek-v4-flash' }

// Anthropic Claude(原生协议,需另装 @langchain/anthropic)
llm: { provider: 'anthropic', apiKey, model: 'claude-sonnet-4-5' }

// 代理模式:浏览器只拿 userToken,真实 apiKey 留在你的服务端
import { createProxyLlm } from 'page-agent-sdk'
llm: createProxyLlm({ mode: 'proxy', baseUrl: '/api/llm', userToken: getUserToken() })
```

`baseUrl` 可写相对路径(自动补当前页面 origin)。需要自定义请求头或 `fetch` 时,`llm` 也可直接传 LangChain `BaseChatModel` 实例。

### 5) 只挂对话 / 自建 UI / Node 运行

```ts
// 不要对话框(ui:false):用 sdk.messages + sdk.send 接你自己的 UI
const sdk = createChatSdk({ ui: false, llm, systemPrompt: '你是页面助手。' })
await sdk.mount()
const reply = await sdk.send('页面标题是什么?')
console.log(sdk.messages)

// 最精简的 Node / 无 UI 场景:从 headless 子路径引入(不含 UI 相关依赖)
import { createChatSdk } from 'page-agent-sdk/headless'
```

### 6) 连远程 MCP server

```ts
mcp: [{ transport: 'http', url: 'https://your-mcp.example/mcp' }]
```

连接成功后 MCP 工具自动注入池(逐 server 渐进注入;连接重试与调用超时都有闸)。

## 常用配置速查

| 配置 | 作用 |
|---|---|
| `container` | 对话框挂载点(选择器或元素) |
| `llm` | 模型:`LLMConfig` 或 `BaseChatModel` 实例 |
| `systemPrompt` | 业务身份与规则;不传按能力给默认身份 |
| `data` | `{ schema, bind, description?, resources? }` —— 可操作的数据 |
| `tools` / `skills` / `memory` | 自定义工具、按需加载技能、常驻背景知识 |
| `augmentSystem` | 每轮动态生成附加系统说明(能读到最新 `data` / 状态) |
| `capabilities` | 能力开关(数据操作 / 规划 / VFS / 子 agent / 压缩 / 记忆 /…);默认大多开启,可关掉省 token |
| `approval` | 写前确认(支持「允许并不再询问」);`humanConfirm` 默认开:AI 不确定时主动问你 |
| `checkpoint` | 会话级检查点:一键回退整轮(对话 + 数据 + 工作区) |
| `subagents` / `mcp` | 子 agent(如 `createHtmlSubagent` / `createRagSubagent`)、远程 MCP |
| `storage` / `session` | IndexedDB 持久化多会话、恢复上次会话 |
| `images` · `capabilities.domInspect` / `domEdit` | 图片输入;读页面内容并问答、直接改宿主 DOM(后两者是 `capabilities` 里的开关) |
| `hostWatch` / `proposals` / `actions` | 路由变化自动通知、内容提案评审、宿主动作确认 |
| `i18n` / `dialog` | 界面语言与文案、主题、图标定制 |

**运行时常用 API**:`sdk.send()` / `sdk.stream()` / `sdk.setTools()` / `sdk.setLlm()` / `sdk.resetSession()` / `sdk.restoreLastCheckpoint()` / `sdk.inspect()` / `sdk.debugLogs` / `sdk.usage` / `sdk.exportDiagnostics()` / `sdk.notifyHostChange()`。

> 逐项详细说明(取值、默认值与示例)见 **[使用手册](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/usage-guide.md)**。

## 它还能做什么

按场景挑着看,细节在对应文档:

| 场景 | 要点 | 怎么开 |
|---|---|---|
| **页面问答 / 文档站助手** | 读当前页正文(`read_page`)、划词引用提问、截图看图;路由变化自动失效旧内容 | `capabilities.domInspect`、`dialog.autoQuote`、`hostWatch` |
| **直接改宿主页面** | 批量改 DOM(文本/属性/结构/高亮)+ 撤销回滚 | `capabilities.domEdit` |
| **内容提案评审** | 数据槽之外的文本先出提案,用户看 diff 点应用 | `proposals` |
| **长对话 / 大 JSON** | 4 层上下文压缩、大结果外存工作区、跨刷新持久化 | 默认内置;`storage: 'indexed'` |
| **服务端备份同步** | 本地缓存(≈内存)+ 服务端(≈硬盘),版本防覆盖、离线队列、删除水印;可选 CAS HTTP 后端 | `storage: createServerSyncStorage({ server })` |
| **无人值守批处理** | 预算闸、致命错误自动回退重试、`sdk.batch` | `capabilities.automation` |
| **RAG 检索** | `createRagSubagent` 检索子 agent,或直接接 MCP 知识库 | `subagents` / `mcp` |
| **UI 定制 / 国际化** | 深色主题、图标、中英文切换与文案覆盖 | `dialog`、`i18n` |
| **子 agent 并行** | 同轮并行委派多个子任务,只回结论省 token | `maxParallelTools > 1` |
| **写后自检** | AI 说改完后自动读回核对,不通过让它修正 | `verify: { maxAttempts: 2 }` |
| **升级前回归** | 用真实模型跑你的固定场景,对比 token 与工具调用次数 | `createEvalHarness` |

## 示例(仓库内可运行)

`npm run dev` 后访问:

| 示例 | 入口 | 看什么 |
|---|---|---|
| minimal-demo | `/examples/minimal-demo/` | 最简集成:几行加对话框 |
| page-demo | `/` | 自举:左侧 JSON 驱动页面,右侧对话框改它 |
| nested-demo | `/examples/nested-demo/` | 嵌套组件树 + 人工确认 + 一键回退 |
| human-confirm-demo | `/examples/human-confirm-demo/` | AI 主动征询、多方案点选、写前确认 |
| subagent-demo | `/examples/subagent-demo/` | 子 agent 并行编排 |
| html-page-demo | `/examples/html-page-demo/` | HTML 代码组件生成(子 agent) |
| rag-demo | `/examples/rag-demo/` | RAG 四模式(memory / 检索子 agent / MCP) |
| docs-demo | `/examples/docs-demo/` | 文档站:划词引用提问 + 读当前页 + DOM 高亮 |
| images-demo | `/examples/images-demo/` | 图片输入与识图转述 |
| headless-demo | `/examples/headless-demo/` | 不用内置对话框,自建 UI |
| memory-sync-demo | `/examples/memory-sync-demo/` | 长期记忆经 `createServerSyncStorage` 同步到服务端 JSON 文件(本地缓存≈内存 + 服务端≈硬盘双向版本同步;空缓存回填/离线排队恢复/版本防覆盖/删除水印;服务端文件 `local/server-memory.json`) |
| proxy-demo | `/examples/proxy-demo/` | 代理模式接 LLM(不泄露 apiKey)+ Provider 切换 |
| multi-agent-demo | `/examples/multi-agent-demo/` | 多 Agent 共存 + 互斥切换 |

> 全部示例的索引与建议阅读顺序见 [`examples/README.md`](examples/README.md)。端到端可复制场景(低代码 / 表单设计器 / CMS / 运维台 / 调研等 12 例)在随包分发的 `skills/page-agent-sdk-integrate/references/use-cases.md`。

## 让 AI 编码工具帮你接入

仓库自带一个 Agent Skill(`skills/page-agent-sdk-integrate/`),教 Claude Code / Cursor 这类工具如何**在你的项目里**用本 SDK:选引入方式、声明数据、配模型、挂载、订阅事件、常见坑。直接对 AI 说「把 page-agent-sdk 加到这个页面」即可。

```bash
# 方式 A:从已安装的 npm 包复制到 AI 工具的 skills 目录
cp -R node_modules/page-agent-sdk/skills/page-agent-sdk-integrate ~/.claude/skills/

# 方式 B:不装包,直接克隆仓库后复制整个目录
cp -R <仓库路径>/skills/page-agent-sdk-integrate ~/.claude/skills/
```

目录里的 `references/` 是分主题的参考(快速上手 / API / 配置项 / 端到端场景 / 进阶 / 对接提示词模板),人也可以直接读。

## 文档

| 文档 | 内容 |
|---|---|
| [文档索引](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/README.md) | 全部文档导航 |
| [使用手册](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/usage-guide.md) | 安装、全部配置项、各能力详解、FAQ |
| [功能架构](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/architecture.md) | 分层、控制流、数据操作安全流 |
| [上下文与压缩](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/context-management.md) | 上下文组成与压缩策略 |
| [系统提示词](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/system-prompt.md) | `augmentSystem` 等注入约定 |
| [CLAUDE.md](https://github.com/wuhao870623/page-agent-sdk/blob/master/CLAUDE.md) | 维护者 / AI 编码代理必读:契约、约定与坑 |

## 体积与按需引入

| 产物 | 文件 | 适用场景 | 大小 |
|---|---|---|---|
| ESM(peer 外置) | `dist/page-agent-sdk.js` | npm 或 esm.sh `import`,模块化宿主推荐 | ~1.5 MB |
| UMD | `dist/page-agent-sdk.umd.cjs` | Node/老 bundler `require` | ~1.2 MB |
| IIFE(全量单文件) | `dist/page-agent-sdk.iife.js` | CDN `<script>` 直引,零配置 | ~2.4 MB |
| **headless ESM**(无 UI 层) | `dist/page-agent-sdk.headless.js` | `page-agent-sdk/headless` —— `ui:false` 自建 UI 纯核心 | **~990 KB** |
| **legacy ESM**(es2017 全量打包) | `dist/page-agent-sdk.legacy.js` | `page-agent-sdk/legacy` —— **webpack ≤4 / vue-cli 2-3 老构建链宿主**:`await import('page-agent-sdk/legacy')` 懒加载 chunk,零 transpile/零 peer | **~3.4 MB** |

子路径入口:

| subpath | 主要导出 | 场景 |
|---|---|---|
| `page-agent-sdk/headless` | `createChatSdk` + 全核心 API(不含 UI) | `ui:false` 自建 UI,最精简 bundle |
| `page-agent-sdk/storage` | `createSessionStore` / 后端实现 | 只要持久化层 |
| `page-agent-sdk/query` | `jpEval` / `searchJson` / 沙箱等纯函数 | 只要 JSON 查询与路径工具 |
| `page-agent-sdk/llm` | `createProxyLlm` | 只要代理 LLM 连接 |

- **headless(`ui:false`)**:不渲染内置对话框,自渲染 `agent.messages`。要最精简 bundle,从 **headless 子路径** 引入 —— `import { createChatSdk } from 'page-agent-sdk/headless'`(ESM ~990KB vs 主包 ~1.5MB;去掉运行时从不使用的 marked/highlight.js/overlayscrollbars/ChatDialog —— dompurify 保留给 dom_edit HTML 净化)。
- **关闭无用能力**:`capabilities:{ dataOps:false, fetch:false, planning:false, skills:false, vfs:false, summarization:false, memory:false, subagent:false }` —— 移除对应工具 schema 与中间件(省 token)。
- **CDN 用 esm.sh**:`import { createChatSdk } from 'https://esm.sh/page-agent-sdk'` —— peer 由 esm.sh 自动解析去重。
- **依赖说明**:`@langchain/openai`、`@langchain/core` 与 `zod` 为必需 peer;`@langchain/anthropic`、`@modelcontextprotocol/sdk` 仅在用到时动态加载。

## 自测

```bash
npm test             # 单元/集成自测(5285 断言,不依赖 LLM)
npm run test:e2e     # 集成层 e2e(node 跑构建产物 dist,1567 项)
npm run test:browser # 浏览器 E2E(Playwright + mock LLM,208 项)
```

## 开发

```bash
npm install
npm run dev      # 本地开发(默认 3000)
npm run build    # 构建 dist/(ESM + UMD + IIFE + legacy + headless + CSS)
```

维护者文档(架构细节、契约、发布流程)在 [`CLAUDE.md`](https://github.com/wuhao870623/page-agent-sdk/blob/master/CLAUDE.md) 与 [`doc/`](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/README.md)。

## 致谢

- 设计思路参考 [Deep Agents](https://github.com/langchain-ai/deepagents)(ReAct + 中间件 + 规划 + skills + memory + 上下文管理),harness 为自研实现,不引入 LangGraph。
- 内置 `design` skill 的样式配方部分取自 ConardLi 的 garden-skills `web-design-engineer`(MIT),详见 skill 文件与 `src/core/sdk/designSkill/`。

## License

ISC
