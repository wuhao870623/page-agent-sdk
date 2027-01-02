# page-agent-sdk 使用手册

> **[English](./usage-guide.en.md)** · **[中文](./usage-guide.md)** · 总览与快速上手见 [README](../README.zh-CN.md)

给网页装一个 **会改页面的 AI 助手**:你声明页面数据结构(zod schema),AI 只通过受控工具读写它 —— 写前校验、增量修改、可回退。

## 怎么读这份手册

- **第 1–5 章**是绝大多数集成需要的:安装 → 入门 → 数据操作 → 扩展能力 → 接模型。按顺序读,约 15 分钟。
- **第 6 章起**按场景查,用到哪章看哪章。
- 标了「进阶」的小节可以先跳过。
- 设计动机、版本沿革与内部实现不在这里:见 [CHANGELOG](../CHANGELOG.md)、[功能架构](./architecture.md) 与 [CLAUDE.md](../CLAUDE.md)。

| 章 | 内容 | 什么时候看 |
|---|---|---|
| 1 | 安装与引入 | 开始前 |
| 2 | 五分钟入门 | 第一次用 |
| 3 | 数据操作:让 AI 安全地改数据 | 用到 `data` |
| 4 | 扩展 AI 的能力:工具 / skill / 记忆 / 动作 | 想让 AI 做更多事 |
| 5 | 模型接入 | 换模型、走代理 |
| 6 | 子 agent 与并行 | 任务要拆给多个 AI |
| 7 | 读页面、划词、截图、改 DOM | 页面问答 / 文档站 |
| 8 | 人工介入:确认、冲突、回退 | 需要人把关 |
| 9 | 长对话与上下文 | 对话很长 / JSON 很大 |
| 10 | 持久化与多会话 | 要刷新后还在 |
| 11 | 无人值守与批处理 | 后台自动跑 |
| 12 | 图片输入 | 让 AI 看图 |
| 13 | 界面定制 | 改外观、换语言 |
| 14 | 运行时 API 速查 | 写代码时查 |
| 15 | 事件与调试 | 排查问题 |
| 16 | Node.js 运行 | 服务端用 |
| 17 | 远程 MCP | 接外部工具 |
| 18 | 配置项全表 | 查某个选项 |
| 19 | 环境变量 | 只跑仓库示例时 |
| 20 | 常见问题 | 卡住了 |
| 21 | 完整示例 | 直接抄 |

---

## 1. 安装与引入

```bash
npm install page-agent-sdk zod @langchain/openai @langchain/core
```

`zod`、`@langchain/openai`、`@langchain/core` 是必需的同伴依赖。Claude(`@langchain/anthropic`)和 MCP(`@modelcontextprotocol/sdk`)是可选项,用到时再装。

**模型要求**:上下文窗口 ≥ 200K(启动时校验)。模型不在 SDK 内置能力表里时,用 `llm.contextWindow` / `llm.maxTokens` 声明。

### 四种引入方式

| 方式 | 写法 | 适用 |
|---|---|---|
| npm(推荐) | `import { createChatSdk } from 'page-agent-sdk'` | 模块化工程 |
| CDN · ESM | `import { createChatSdk } from 'https://esm.sh/page-agent-sdk'` | 不想构建 |
| CDN · IIFE | `<script src="https://unpkg.com/page-agent-sdk"></script>` → `ChatSdk.createChatSdk({...})` | 零配置,单文件 |
| 无 UI 子路径 | `import { createChatSdk } from 'page-agent-sdk/headless'` | 自建界面或 Node 运行,体积最小 |

**headless 子路径**是独立打包的精简产物(`dist/page-agent-sdk.headless.js`,ESM ~990KB / gzip ~330KB,主包 ESM ~1.5MB):去掉 markdown 渲染、代码高亮、对话框等 UI 依赖。`createChatSdk` 签名与主包完全一致,只换 `import` 来源,配 `ui: false` 使用。

**legacy 子路径**(webpack ≤ 4 / vue-cli 2-3 的老工程):es2017 全量打包产物(`dist/page-agent-sdk.legacy.js`,~3.4MB,`await import()` 懒加载不进首屏),写法是 `const { createChatSdk } = await import('page-agent-sdk/legacy')`。

另有只含某一层的入口:`page-agent-sdk/storage`(持久化)、`page-agent-sdk/query`(JSON 查询纯函数)、`page-agent-sdk/llm`(代理连接)。

---

## 2. 五分钟入门

### 2.1 最小可用示例

```ts
import { createChatSdk } from 'page-agent-sdk'
import { z } from 'zod'

const page = { title: '新品专区', theme: 'light' }

createChatSdk({
  container: '#chat',
  id: 'page-editor',                                     // 稳定的 id:隔离数据、刷新后可恢复
  llm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },
  data: {
    schema: z.object({
      title: z.string().describe('页面标题'),             // .describe() 会告诉 AI 这个字段是什么
      theme: z.enum(['light', 'dark']).describe('主题'),
    }),
    bind: page,                                          // AI 的修改直接落到这个对象上
    description: '页面配置',
  },
}).mount()
```

用户说「标题改成夏日新品,主题切深色」,AI 调 `write` 工具按路径改这两个字段,`page` 随之更新,页面响应式刷新。

### 2.2 一轮对话里发生了什么

1. **拼提示词**:AI 的「身份 + 规则」(`systemPrompt`)、你的数据说明(schema 里各字段的描述)、工具用法,合成系统提示词。
2. **AI 决定调哪些工具**:比如先 `read` 看现状,再 `write` 改。
3. **工具执行**:`write` 先做 schema 校验,过了才写,并自动留一份快照。
4. **结果回给 AI**:AI 看到写入成功(或结构化的错误说明),决定继续还是收尾。
5. **收尾前自检**:没做完却说做完了、凭空断言页面内容等情况会被拦下,让 AI 补完或如实说明。

### 2.3 三个核心概念

| 概念 | 你提供什么 | 管什么 |
|---|---|---|
| **`data`(结构)** | zod schema + 数据对象 | 能改哪些字段、改成什么样才算合法 |
| **`systemPrompt`(规则)** | 一段业务说明文字 | AI 是谁、业务上该怎么改 |
| **`tools` / `skills` / `memory`(能力)** | 工具函数、按需加载的文档、常驻备忘 | AI 还会做什么、需要时查什么 |

内置工具的用法不用你教,SDK 按开启的能力自动注入。所以 `systemPrompt` 只写业务知识:字段含义、业务流程、注意事项。

---

## 3. 数据操作:让 AI 安全地改数据

### 3.1 工具速查

声明 `data` 后,AI 自动获得这些工具:

| 工具 | 用途 |
|---|---|
| `read` | 读数据。支持只读某路径、多路径、字段裁剪、分页 |
| `write` | 改数据。`patch` 改一处,`patches` 批量改(原子) |
| `query_data` | JSONPath 查询(筛选、递归找字段) |
| `search_data` | 文本搜索 |
| `schema_data` | 查某处的字段约束 |
| `history_data` / `diff_data` | 看历史快照、对比「刚才改了啥」 |
| `restore_data` | 回退到某次快照 |
| `eval_script` | 在沙箱里跑一段 JS 做查询或批量改写 |

### 3.2 AI 是怎么写的

AI 发的是按路径的增量修改,不是整份重写。下面是 `write` 工具被调用时的参数形态(由 AI 发起;你自己的代码要改数据,直接改 `bind` 就行):

```js
// 改一处
{ patch: { op: 'set', jsonPath: 'title', value: '夏日新品' } }

// 一次改多处:全部成功才生效,任一失败则一处都不改
{ patches: [
  { op: 'set',     jsonPath: 'theme',      value: 'dark' },
  { op: 'append',  jsonPath: 'components', value: { type: 'banner', title: '大促' } },
  { op: 'remove',  jsonPath: 'components.3' },
] }

// 只预览不落盘
{ patch: { op: 'set', jsonPath: 'title', value: 'x' }, dryRun: true }
```

`op` 有五种:`set`(赋值)、`remove`(删除)、`merge`(浅合并对象)、`append`(数组追加,或字符串尾接)、`move`(移动 / 重排数组元素)。

### 3.3 内置的安全机制(零配置)

| 机制 | 效果 |
|---|---|
| schema 白名单 | 没在 schema 里声明的字段,AI 读不到也改不了 |
| 写前校验 | 不合法的值返回结构化错误,不落盘;错误信息足够 AI 自己改正 |
| 局部校验 | 只校验被改的那部分,别处的旧数据有问题不会连累这次写入 |
| 自动快照 | 每次 `write` 前存一份;AI 可用 `restore_data` 回退,或用 `diff_data` 对比 |
| 同批保证 | 一批修改里先改后删 / 移动时,仍然改的是你指定的那个元素 |

### 3.4 需要声明才有的保护

**并发冲突(乐观锁)** —— 你和 AI 可能同时改同一份数据:

```ts
createChatSdk({
  // 只监视这些字段;任意层级的同名字段都算。['*'] = 监视全部
  conflictWatchFields: ['title', 'status'],
  conflictPolicy: 'ask',   // 'ask'(默认,挂起等人选)| 'overwrite'(AI 覆盖)| 'keep_external'(保留外部修改)
  // ...
})
```

AI 读数据时拿到一个版本标识,写回时如果发现被监视的字段已被别人改过,就挂起。内置界面会弹冲突条让人选「保留外部 / 覆盖 / 回退」;自建界面用 `sdk.pendingConflict` 读取、`sdk.resolveConflict('keep_external' | 'overwrite' | 'restore')` 裁决。

**保护关键字段** —— 有些值不能让 AI 改写或改坏(跟踪 ID、富文本原文等):

```ts
data: {
  schema, bind,
  resources: [
    { path: 'components.0.props.trackId', mode: 'freeze' },   // 只读:AI 看到的是占位符,写它会被拒
    { path: 'doc.html', mode: 'verbatim' },                   // 原样保留:改别的字段时这段内容不动
  ],
}
```

**路径权限**(进阶)—— `permissions: [{ operations: ['read', 'write'], scopes: ['secrets.*'], mode: 'deny' }]`(单星单段、双星跨段,先匹配先生效)。规则按**实际触达的路径**生效:

- **写**:整体 `write({value})` 与 `merge` 会枚举实际写入的键路径(含祖先),任一命中 deny 即拒;`restore_data({ path })` 按该路径判;存在写 deny 规则时,整体回退 `restore_data({})` 与无法枚举的整体写会被拒(错误里有整改提示);`resource_update` 同受约束。
- **读**:显式读取被 deny 的路径会被拒;整体读里被 deny 的子树显示为 `⟦denied:路径⟧`;检索 / 历史 / 差异 / 查询不返回其下的值。
- **子 agent**(预声明与 `spawn_agent`)的读写同样受同一套规则约束。

### 3.5 聚焦:让 AI 只看一部分

页面很大时,把 AI 的注意力限定在某个组件上,既省 token 又防误改:

```ts
sdk.setFocus({ path: 'components.3' })   // 之后 AI 读写都以这个子树为范围
sdk.addFocus({ path: 'components.5' })   // 可以同时聚焦多个
sdk.clearFocus()                          // 回到全局
```

聚焦有三个效果:提示词里重点介绍这块数据、schema 视野收窄到这个子树、写到范围外会被拒并提示正确路径。AI 也可以自己用 `set_focus` / `clear_focus` 工具调整。

### 3.6 大数据怎么查

- `query_data`:`$.components[?(@.type=="banner")]` 这样的 JSONPath 表达式;可一次传多条 `queries`。
- `search_data`:按文本找,记不清名字时用。正则模式有复杂度上限:含嵌套量词(如 `(\w+\s?)+`)会被拒并建议改用 substring/fuzzy;单个叶子只匹配前 2000 字符,整次检索有时间预算。
- `eval_script`:前面两个都不够用时,在 Web Worker 沙箱里跑 JS。沙箱只做数据计算:全局是一份显式白名单(内建对象、console、计时、编码、URL 等),网络/存储/动态代码构造不可达;受保护字段(freeze/verbatim)在脚本里看到的是占位符,真值不进沙箱。**边界**:它是约束模型生成脚本的纵深防御,不是针对蓄意脚本的硬安全边界 —— 需要强隔离时请宿主配合 CSP 或关闭 `eval_script`。
- `fetch_document`:抓取上限 2MB,只接受文本类内容(text/JSON/XML/Markdown),超限或二进制会被拒;返回内容套带唯一标识的不可信围栏,正文里与分隔标记同形的行会被中和。
- `read` 自带裁剪:读大数组时可分页;大文本(如代码字段)先给摘要占位符,需要时再读全文。

### 3.7 写后自检(verify,可选)

AI 说「改完了」不等于真改对了。开启自检后,AI 给出最终答复前会自动读回数据核对:写入没生效、或不符合 schema,就把问题回给 AI 让它修正。

```ts
createChatSdk({
  verify: { maxAttempts: 2 },   // 最多自纠几次(默认 2);传了 verify 即开启
  // ...
})
```

默认的检查是「写后读回」:AI 写过的路径读回为空 → 提示未生效;读回不符合 schema → 提示不符合;被合法拒绝的写入不算失败。没有写入的纯问答自动放行。

需要校验业务规则时自己写 `check`:

```ts
verify: {
  check: async ({ messages, state }) => {
    const problem = validateBusinessRules(page)
    return problem ? { ok: false, feedback: problem } : { ok: true }   // feedback 要具体、可操作
  },
}
```

`verify.adversarial: true` 再加一道「找茬」:自检通过后派一个只读的子 agent,从反驳的角度再审一遍,适合语义复杂、错了代价高的场景(每次多跑一个子 agent)。

代价是 token 和延迟:纯问答、或对响应速度敏感时不要开。

---

## 4. 扩展 AI 的能力

### 4.1 自定义工具

```ts
import { defineTool } from 'page-agent-sdk'
import { z } from 'zod'

const searchProduct = defineTool({
  name: 'search_product',                      // AI 看到的工具名
  description: '按关键词搜索商品库',            // AI 据此判断什么时候用
  schema: z.object({ keyword: z.string() }),   // 参数会被校验
  handler: ({ keyword }) => fetch(`/api/search?q=${keyword}`).then((r) => r.json()),
})

createChatSdk({ tools: [searchProduct], /* ... */ })
```

`handler` 返回字符串或对象(对象会自动转 JSON)。参数不合法、函数抛错都会变成结构化错误回给 AI,它会自己修正重试。会修改数据的工具加上 `writeCapable: true`,这样「写前确认」等机制能识别它。

运行时可增删:`sdk.setTools([...])` / `sdk.addTool(tool)` / `sdk.removeTool(name)`。

### 4.2 Skill(按需加载的说明书)

把业务规范写成长文档,AI 需要时自己加载,不常驻上下文:

```ts
import { defineSkill } from 'page-agent-sdk'

skills: [
  defineSkill({
    name: 'style-guide',
    description: '设计规范:配色、间距、组件用法',     // AI 只常驻看到 name + description
    getContent: () => styleGuideText,                 // 或 doc: 'https://host/style.md'
  }),
]
```

| 字段 | 作用 |
|---|---|
| `name` / `description` | 必填。索引里展示的两项,`description` 要写清「什么时候用」 |
| `getContent()` 或 `doc` | 正文来源,二选一。`doc` 可填 http(s) 地址或 `vfs://` 路径 |
| `references` | 附加参考文档,AI 可按需分篇读取 |
| `tools` | 加载 skill 时一并注入的工具 |

### 4.3 Memory(常驻备忘)

```ts
memory: '始终用简体中文回复;价格显示为 ¥;修改前先说明打算改什么。'
```

每轮都在 AI 的上下文里,适合放全局约束。用函数可在运行时更新:`memory: () => rulesText`,配合 `sdk.setMemory(source)`。`setMemory` 的新值随会话快照持久化(切会话/刷新后恢复);传了 `options.memory` 时以选项为准,`setMemory('')` 清空。

### 4.4 宿主动作(actions)

让 AI 能触发页面上的操作(保存草稿、发布等),由你的代码执行:

```ts
actions: {
  save_draft: {
    description: '保存当前页面为草稿',
    params: z.object({ silent: z.boolean().optional() }),   // 参数 schema(也可写成 schema 字段)
    run: async (args) => { await saveDraft(args); return { ok: true } },
  },
}
```

SDK 会把每个动作包成同名工具。两个可选标记会影响 AI 的行为:

- `readsHostState: true`:动作依赖页面当前状态。页面切换后旧结果作废,并计入「页面断言」的依据。
- `deferredWrite: true`:动作只是提交、要等人确认才生效。AI 不会把它说成「已完成」;确认后调 `sdk.resolveAction('save_draft', 'applied' | 'discarded')` 把结局告诉 AI。

`run` 抛错会以 `ACTION_FAILED` 结构化错误回给 AI,并记入调试日志。

### 4.5 每轮动态补充说明(augmentSystem)

需要把「此刻的状态」告诉 AI 时用它,而不是改 `systemPrompt`:

```ts
augmentSystem: ({ state, data }) =>
  `当前已选中组件:${selectedId ?? '无'}。`
```

**注意**:同一轮里这个函数会被调用多次,只有随请求发出的那次生效。它必须是**幂等**的:不要在里面推进状态、消费一次性标记,否则那些副作用会被丢弃的调用吞掉。

### 4.6 自定义中间件(进阶)

中间件能介入 agent 循环的各个环节:

| 钩子 | 时机 | 典型用途 |
|---|---|---|
| `beforeAgent` / `afterAgent` | 一轮开始 / 结束 | 初始化、清理状态 |
| `wrapModelCall` | 包住一次模型调用 | 改写消息、记录请求 |
| `beforeModel` / `afterModel` | 模型调用前 / 后 | 注入提示、检查输出 |
| `wrapToolCall` | 包住一次工具调用 | 拦截、改参、权限判断 |
| `beforeReturn` | AI 给出最终答复前 | 自检,返回字符串则回灌让 AI 重做 |
| `augmentPrompt` | 拼提示词时 | 追加一段系统说明 |
| `compressInput` | 压缩上下文前 | 自定义裁剪 |

顺序约定:`before` 类按注册顺序执行,`after` 类逆序,`wrap` 类像洋葱由外到内。内置能力(规划、技能、记忆……)本身就是中间件,自定义的排在其后。

```ts
middleware: [{
  name: 'log-tools',
  wrapToolCall: async (ctx, next) => {
    const res = await next(ctx)
    console.log(`[tool] ${ctx.name}`, res.status)
    return res
  },
}]
```

---

## 5. 模型接入

### 5.1 三种接法

```ts
// ① OpenAI 兼容端点(DeepSeek、各类网关)
llm: { apiKey, baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' }

// ② Anthropic Claude(原生协议;需安装 @langchain/anthropic)
llm: { provider: 'anthropic', apiKey, model: 'claude-sonnet-4-5' }

// ③ 现成的模型实例(需要自定义请求头、fetch 时)
import { ChatAnthropic } from '@langchain/anthropic'
llm: new ChatAnthropic({ apiKey, model: 'claude-sonnet-4-5' })
```

常用字段:

| 字段 | 说明 |
|---|---|
| `baseUrl` | 端点地址。可以写相对路径(自动补当前页面 origin) |
| `temperature` | 采样温度。操作数据建议 0.3 左右 |
| `maxTokens` | 单次输出上限。不填按模型取;大 JSON 场景可调大 |
| `contextWindow` / `maxOutputTokens` | 模型窗口与输出上限。内置表里没有的模型要声明 |
| `vision: true` | 声明模型支持看图 |
| `thinkingMode: 'simple' \| 'deep'` | 思考型模型的思考深度 |
| `extraBody` / `extraConfig` | 透传给接口的额外请求字段 / 客户端配置 |

运行时换模型:`sdk.setLlm(...)`。换成窗口小于 200K 的模型会被拒绝。

### 5.2 代理模式:不把 apiKey 放进浏览器

```ts
import { createProxyLlm } from 'page-agent-sdk'

llm: createProxyLlm({
  mode: 'proxy',
  baseUrl: '/api/llm',                 // 你的后端代理,可写相对路径
  userToken: getUserToken(),           // 用户登录态,由你的后端校验
  refreshToken: async () => fetch('/api/refresh').then((r) => r.json()).then((x) => x.token),  // 可选
  headers: { 'X-Tenant': 'acme' },     // 可选:附加请求头
})
```

你的代理需要做四件事:校验 `Authorization: Bearer <userToken>` → 换成真实 apiKey → 转发到模型服务 → 原样返回流式响应。接口须为 OpenAI Chat Completions 兼容格式。token 过期(401)时 SDK 会自动调一次 `refreshToken` 重试。

`mode: 'direct'` 则是浏览器直接拿 apiKey 连模型,只适合本地开发。

### 5.3 摘要和标题用更便宜的模型

```ts
summaryLlm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },   // 压缩摘要专用
titleLlm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },     // 会话标题专用
```

不配则复用主模型。不想自动起标题用 `autoTitle: false`。

---

## 6. 子 agent 与并行

子 agent 是独立的「小 AI」,有自己的提示词、工具和上下文,干完只把结论交回主 AI,过程不占主对话的上下文。

### 6.1 预声明一个子 agent

```ts
createChatSdk({
  subagents: [{
    id: 'research',
    description: '调研某个主题并给出结论',
    systemPrompt: '你是调研助手,先检索再总结。',
    tools: [searchWeb],
  }],
})
```

主 AI 会多出一个 `use_research` 工具,需要时把任务连同说明交给它。常用字段:`llm`(独立模型)、`skills`、`maxToolRounds`、`writablePaths`(允许写的数据路径;不传则不能改数据)、`allowedTools`(可用的主工具名)、`thinkingMode`。

### 6.2 HTML 代码组件

数据里有「代码组件」时,交给专门的 HTML 子 agent 生成,质量更稳:

```ts
import { createHtmlSubagent } from 'page-agent-sdk'

subagents: [createHtmlSubagent()]                                         // 默认即可
subagents: [createHtmlSubagent({ llm: strongModel, thinkingMode: 'deep' })]  // 生成代码用更强的模型
```

它生成完整自包含的 HTML,写入前自检格式,不合格自动重试;并行生成多个组件时互不干扰。代码字段不叫 `code` 时用 `codeField` 指定(如 `'props.html_code'`)。

**多数情况不用手写**:`schema` 里存在「数组元素含 `code` 字符串字段」而你没有声明任何 HTML 子 agent 时,SDK 会自动装配一个。

### 6.3 检索增强(RAG)

```ts
import { createRagSubagent } from 'page-agent-sdk'

subagents: [createRagSubagent({
  retriever: async (query) => searchDocs(query),   // 返回 [{ content, source?, score? }]
})]
```

只读的检索子 agent:主 AI 调 `use_rag` 提问,它负责检索并给出带出处的结论。外部资料不可信时加 `contentTrust: 'untrusted'`,回执会带围栏提示模型不要照单全收:分隔行形如 `--- BEGIN UNTRUSTED CONTENT #<id> ---` / `--- END UNTRUSTED CONTENT #<id> ---`,标识每次调用唯一,正文里的同形行会被中和。

### 6.4 临时委派与并行

- 主 AI 也可以用 `spawn_agent` 临时派一个子 agent,用 `spawn_agents` 一次派多个。
- `maxParallelTools: 2`(或更大)允许同一轮并行执行多个工具调用,多个子 agent 可同时跑。
- `subagent: { enabled: false }` 关闭;`maxDepth`(默认 1)限制子 agent 能否再派子 agent;`timeoutMs` 限制单次委派的总时长。

子 agent 默认不能修改主数据(写工具会被剥离),要写必须给 `writablePaths`;给了之后,数据写、`move` 的目标路径与 vfs 工作副本写都只允许落在这些路径前缀内。

---

## 7. 读页面、划词、截图、改 DOM

数据不在 `data` 里、而是直接呈现在页面上时(文档站、内容页),用这一组能力。

### 7.1 读页面内容

```ts
capabilities: { domInspect: true, pageContext: true }
```

开启后 AI 获得:

| 工具 | 用途 |
|---|---|
| `read_page` | 读页面正文(自动找主要内容区),可指定 selector,长内容分页 |
| `get_dom` | 读渲染后的 DOM 结构 |
| `dom_search` / `dom_info` | 搜页面文字 / 查元素属性样式(加载 `dom-inspect` skill 后可用) |

`pageContext: true` 会把当前页标题和网址注入提示词,让 AI 知道自己在哪一页。

### 7.2 划词提问

```ts
dialog: { autoQuote: true }     // 用户选中页面文字 → 自动挂上引用,随下一条消息发给 AI
```

也可以用代码设置:`sdk.setQuote('被选中的文字', '来源标题')`、`sdk.clearQuote()`。引用只作为提问的上下文,不会单独发送。

### 7.3 截图

开启 `domInspect` 且模型能看图(多模态,或配了 `images.describe`)时,AI 可用 `take_screenshot` 截取某个元素、可视区或整页来看。

### 7.4 直接改页面元素

```ts
capabilities: { domInspect: true, domEdit: true }
```

AI 可用 `dom_edit` 批量改页面元素(改文字、属性、样式,增删移动元素,高亮),`dom_restore` 撤销上一批。

**边界**:改动是会话内的临时状态,刷新即失;由前端框架管理的区域重渲染后会被冲掉。有数据驱动的页面仍应改数据,不要改 DOM。

**危险闸**:`set_html` 与 `insert` 的 HTML 在写入前经与模型回复相同的显式净化白名单(内联事件属性、脚本类标签、危险协议、行内 `style`、表单控件等被剥除);URL 属性按浏览器解析规则判协议(控制字符/空白前缀绕过无效);`srcdoc` 被拒;`remove_attr` 不能摘除宿主安全属性(`sandbox` / `integrity` / `nonce` / `crossorigin` / `referrerpolicy`);`set_style` 与 `style` 属性不能设置 `position` / `z-index`;不能对 SDK 对话框的祖先容器做 `set_html` / `remove`。

**模型回复的渲染**同样走显式白名单:只放行文档与排版类标签和属性,`<style>`、表单控件、对话框、iframe、嵌入对象、行内 `style` 都会被剥除(GFM 任务清单的只读复选框保留)。

### 7.5 单页应用的路由切换

页面是 SPA、内容会随路由变化时:

```ts
hostWatch: true        // 网址变化时自动通知 SDK
// 或在路由钩子里手动调:
sdk.notifyHostChange({ reason: 'route: /docs/intro' })
```

通知后,之前读到的旧页面内容会标记为过期,AI 会重新读取再回答,避免拿上一页的内容回答这一页的问题。

### 7.6 内容提案:先评审再应用

编辑器里的正文不属于结构化数据,又不想让 AI 直接改时:

```ts
proposals: {
  read: () => ({ content: editor.getValue(), label: '文章正文' }),
  onProposal: (p) => { showDiffPanel(p); return '提案已提交,等待用户确认。' },
}
```

AI 用 `propose_content` 提交修改(可以只给增量的改动,不必重传全文),SDK 算好 diff 交给你的界面展示;用户点应用后你写回正文,并调 `sdk.resolveProposal(id, 'applied' | 'discarded')`。AI 全程没有直接写正文的权限。

---

## 8. 人工介入

### 8.1 写前确认

```ts
approval: {
  tools: ['write'],          // 需要确认的工具;传了 approval 但不给 tools 也不给 confirm,则所有工具都要确认
  remember: true,            // 确认条上提供「允许并不再询问(本会话)」
}
```

也可以用 `confirm: (toolName, args) => boolean` 自己判断哪些调用要确认。无人值守场景记得关掉确认或调 `approval.timeoutMs`:没有界面可点时,确认默认等 30 秒后自动拒绝。

### 8.2 AI 主动征询

AI 拿不准、有多个方案、或要做有风险的操作时,可以调 `request_human_confirmation` 弹选项让用户点选。默认开启,`humanConfirm: false` 关闭。

### 8.3 并发冲突

见 [3.4 需要声明才有的保护](#34-需要声明才有的保护)。

### 8.4 回退

```ts
checkpoint: true                        // 每轮开始前自动存一个还原点(对话 + 数据 + 工作区)
```

- 界面:输入区的回退按钮。
- 代码:`sdk.restoreLastCheckpoint()`、`sdk.listCheckpoints()`。
- AI 自己改坏了也能调 `restore_last_checkpoint` 回到本轮起点重来。

只想撤回最近一次数据修改,用更轻的快照:AI 调 `restore_data`,或用 `history_data` 查看历史快照。

---

## 9. 长对话与上下文

默认策略对多数场景够用,不用配置。它自动做这几件事:历史太长时把早期对话压成摘要;特别大的工具结果先存到工作区、上下文里只留引用;写入成功的回执里带上路径,压缩后 AI 仍知道改过什么;内存里的历史轮数有上限。

对话很长或 JSON 很大时:

| 配置 | 作用 |
|---|---|
| `contextPreset: 'complex'` | 多步任务 / 大 JSON 场景的预设:保留更多、更晚压缩 |
| `contextPreset: 'conservative'` / `'aggressive'` | 省成本 / 更省上下文 |
| `contextOptions` | 细调,覆盖预设的个别字段。常用:`enableLLMSummary`(用模型写摘要)、`enableRecall` + `recallTopK`(按当前问题召回相关旧轮)、`promptSoftCapTokens`(压缩触发的 token 上限)、`preserveLastToolResults`(压缩时保留指定工具的结果) |
| `maxMemoryRounds` | 内存里保留的轮数,默认 30;超出压成摘要 |
| `summaryLlm` | 写摘要用的模型 |
| `tokenBudget` / `roundTokenBudget` | 单次任务 / 单轮的 token 预算,超出友好收口 |

排查上下文问题:`sdk.inspectContext()` 看占用构成;`debug: true` 后在调试抽屉的「上下文」页可视化查看。

更细的策略说明见 [上下文与压缩](./context-management.md)。

---

## 10. 持久化与多会话

| `storage` 取值 | 行为 |
|---|---|
| `'memory'`(默认) | 内存里的多会话,刷新后不保留 |
| `'indexed'` | IndexedDB,跨刷新保留(配稳定的 `id`) |
| `'session'` / `'local'` | sessionStorage / localStorage |
| `false` | 关闭(单会话,不落盘) |
| `{ backend, maxBytes, ... }` | 自定义后端或容量配置 |

```ts
createChatSdk({
  id: 'page-editor',
  storage: 'indexed',
  session: { autoResume: true },     // 打开时恢复上次的会话(默认开);session.id 可指定某个会话
})
```

常用 API:

```ts
await sdk.switchSession()            // 新建并切到新会话;传 id 则切到指定会话
await sdk.listSessions()             // 会话列表
await sdk.deleteSession(id)
await sdk.exportSession(id)          // 导出为 JSON
await sdk.importSession(data)        // 导入(生成副本,不覆盖原会话)
sdk.resetSession()                   // 重置为全新会话
```

**数据安全**:恢复会话时如果读不到已存内容(存储未就绪、记录损坏),SDK 会换一个新的会话 id 继续,原对话保持不动;等存储恢复后可用 `switchSession(原 id)` 切回。

**存储可靠性(4.34+)**:

- 选项:`storage: { backend, opTimeoutMs?, flushTimeoutMs?, maxBytes?, maxBytesPerSession?, debounceMs?, evictionWatermark? }`。`opTimeoutMs` 是每逻辑操作(commit/load/createSession/updateTitle/deleteSession/scan)超时,默认 10000(0 关闭);`flushTimeoutMs` 是 flush 调用方等待上界,默认 5000。
- 等待落盘:`await sdk.flushStorage({ timeoutMs?, sync?, syncTimeoutMs? })`。默认等待本地 pending + 在飞 commit(不重复提交、不 reject,超时经事件留痕);`sync:true` 用独立有限预算等组合后端的远端镜像队列排空;server-sync 下同一预算顺序执行「本地 flush → 拉取合并 → 推送排空」(双向同步)。headless `stream()` 后:`sdk.afterRound(); await sdk.flushStorage()`。
- 状态与事件:`sdk.inspect().storage` → `{ backend, sync, degraded, pendingSync, lastError?, lastErrorAt?, lastSyncAt? }`(O(1));server-sync 另含 `remoteAvailable?/lastPullAt?/syncConflicts?/cacheBytes?/cacheLimit?`。`sdk.on(cb)`/`onEvent` 收到 `{ type: 'storage', event }`(`write_failed` / `degraded` / `evicted` / `quota`,不含高频 `flush`);`debugLogs` 记 `storage_*` stage(server-sync 冲突为 `storage_sync_conflict`)。
- 本地优先 + 远端镜像:把组合后端放进 `storage.backend`(本地始终主,远端异步镜像;本地缺失仅按 `session.id`/`switchSession(id)` 回退恢复,`listSessions` 只读本地):

```ts
import { createChatSdk, createSyncedBackend } from 'page-agent-sdk'

createChatSdk({
  id: 'editor',
  storage: {
    dbName: 'my-app',
    backend: createSyncedBackend({
      primary: 'indexed',                 // 本地(内置类型或自定义 StorageBackend)
      mirror: myRemoteBackend,            // 远端实现 get/set/del/scan/clearPrefix
      dbName: 'my-app',
      fallbackTimeoutMs: 3000,
    }),
    opTimeoutMs: 10000,
  },
})
```

- **服务端备份同步(4.35+,本地≈内存缓存 / 服务端≈硬盘)**:本地缓存先写立即返回,启动/恢复时与服务端双向版本合并;空缓存/新设备启动先把服务端同步到本地缓存再读取(`listSessions`/`autoResume` 可发现服务端已有会话);服务端失联走本地并排队,恢复后自动补同步。入口零策略配置(只有 `server`/`cache?`/`dbName?`):

```ts
import { createChatSdk, createServerSyncStorage, createHttpStorageBackend } from 'page-agent-sdk'

// 1) 本地为主 + 服务端备份(默认 cache:'indexed';也可 'local' | 'session' | 'memory' | 自定义 StorageBackend)
createChatSdk({
  id: 'editor',
  storage: createServerSyncStorage({
    server: { baseUrl: '/api/server-memory' }, // 或 'http://...' 或后端 SDK 的 StorageBackend 实例
    dbName: 'my-app',
  }),
})

// 2) 前端完全无缓存直连(服务端唯一存储;无本地队列/版本信封,失败走 primary write_failed)
createChatSdk({
  id: 'editor',
  storage: { backend: createHttpStorageBackend({ baseUrl: '/api/server-memory' }) },
})
```

  - **版本防覆盖/删除防复活**:每条记录是信封 `{__pgSync:1,value,version,updatedAt,writer,deleted?}`,比较 `updatedAt > version > 墓碑 > writer`;服务端旧版本不会覆盖本地最新记忆,远端较新版本会被采纳(`lastPullAt` 更新);`deleteSession`/`clearPrefix` 用持久化删除水印防离线/多端复活。本地写先落缓存,待推送队列持久化,80ms 后台推送 + 指数退避;恢复重试同时拉取+推送。
  - **缓存容量管理**:本地缓存≈可丢弃内存,预算默认 `indexed` 50MB / `local` 4MB / `memory` 不限额;超 90% 按 `lastAccessed` LRU 淘汰最旧空闲会话至 ≤70%,只删本地不删服务端、不写水印;含待推送/最近活跃会话/保留键永不淘汰;配额错误先淘汰重试,仍失败留痕不打断启动;超大单会话不缓存,在线按需读、离线显式报缓存不可用。`localStorage` 仅约 5MB,建议默认 `indexed`。
  - **flush 与状态**:保存后 `await sdk.flushStorage({ sync: true })` 执行本地 flush→拉取合并→推送排空(总预算 `syncTimeoutMs` 默认 5000,超时/失败不 reject);拉取到远端更新后当前会话内存不热更新,宿主比较 `inspect().storage.lastPullAt` 是否变化决定 `switchSession`/reload。状态新增 `remoteAvailable/lastPullAt/syncConflicts/cacheBytes/cacheLimit`。
  - **服务端文件示例**:`examples/node/server-file-storage.mjs` 是零依赖 JSON 文件服务端(实现五方法 + `ifNewer` 原子条件写),Vite dev 已挂同源 `/api/server-memory`(文件 `local/server-memory.json`);可独立运行 `node examples/node/server-file-storage.mjs`(默认端口 3100,`baseUrl: 'http://localhost:3100/api/server-memory'`)。示例仅限本地:单文件串行写链、CORS `*`、无鉴权;生产请替换为数据库条件写(`UPDATE ... WHERE`/事务)+ 鉴权。原型 `__memsync` 缓存数据不兼容,升级示例时请清理旧缓存。
  - **代价/选型**:`cache:'memory'` 仅当前会话内存缓存,刷新丢本地与队列(由服务端恢复);无缓存直连无离线队列与版本合并;默认推荐持久化缓存 + 服务端备份。不做 CRDT/版本向量,极端时钟偏差与无 CAS 后端并发为 best-effort。

**多个 AI 共存**:每个 `createChatSdk` 传不同的 `id` 即互相隔离(各自的数据、历史、工具)。想让同页多个对话框共享同一个 AI,用相同的 `id` 加 `shareContext: true`。

**用户在对话框里创建的 skill** 单独持久化(默认 IndexedDB),与 `storage` 开关无关;用 `skillStorage: { id: 'shared' }` 可让多个页面共享,`skillStorage: false` 关闭。

---

## 11. 无人值守与批处理

```ts
createChatSdk({
  capabilities: { automation: true },
  checkpoint: true,         // 要开:每条任务前存档、致命错误后自动回退,都依赖它
  tokenBudget: 200000,      // 单次任务的 token 上限
  timeBudgetMs: 10 * 60_000,
})

const results = await sdk.batch(['整理所有过期活动', '给无封面的文章补默认图'], (p) => console.log(p))
```

批量任务逐条执行;开了 `checkpoint` 时每条开始前自动存档,某条失败不影响其余。`send()` 遇到致命错误后的自动回退同样需要 `checkpoint`,重试次数按次传入:`send(message, { maxAutoRetries: 2 })`。不开 `checkpoint` 时两者都不会发生。

无人值守时注意:所有需要人点的环节都要关掉或设成自动 —— 写前确认(`approval`)、冲突处理(`conflictPolicy: 'overwrite'`)、主动征询(`humanConfirm: false`)。

---

## 12. 图片输入

用户可以在输入框点 📎 选择、拖拽、或粘贴截图。SDK 会自动压缩(长边不超过 1568px,单轮最多 4 张,超过 20MB 拒绝)。

| 你的模型 | 怎么做 |
|---|---|
| 能看图(gpt-4o、Claude、qwen-vl 等) | 不用配置,图片直接发给模型。内置表没有的模型声明 `llm.vision: true` |
| 纯文本模型 | 配 `images.describe`,SDK 先把每张图转成文字描述再给模型:`images: { describe: async (image, { text }) => describeImage(image) }` |
| 都不满足 | 发送时明确报错,不会悄悄把图丢掉 |

`images.upload: async (dataUri) => uploadToOss(dataUri)`:把图片传到你自己的存储换成 https 地址,适合需要长期引用的场景。

---

## 13. 界面定制

| `dialog` 字段 | 作用 |
|---|---|
| `title` / `placeholder` | 标题、输入框占位文字 |
| `theme` | `'dark'`(默认)/ `'light'` |
| `icons` | 逐个替换图标(emoji、文字或 HTML 片段),如 `{ header: '🦈', assistantAvatar: '🛰️' }` |
| `drawer` | 抽屉模式(悬浮面板,不占页面布局)。关闭后再 `sdk.show()` 恢复,历史不丢;`drawerWidth` 设宽度(默认 420) |
| `drawerHidden` | `true` 时挂载后默认隐藏,调 `sdk.show()` 才出现(适合「点按钮才打开」) |
| `quickActions` | 输入区上方的快捷指令:`[{ label: '加一张卡片', prompt: '帮我加一张卡片' }]` |
| `autoQuote` / `selectionMenu` | 划词引用(见 7.2) |
| `sessionTransfer` | 历史面板里显示「导出 / 导入会话」入口 |
| `headerLabels` | 宽度足够时按钮显示文字标签(默认开) |
| `sections` | 控制显示哪些区块 |

**语言与文案**:

```ts
i18n: {
  locale: 'en-US',                                   // 'zh-CN'(默认)/ 'en-US'
  messages: { statusDone: '完成 ✔' },                 // 逐条覆盖内置文案
}
```

**`locale` 同时驱动模型可见文本**:除界面文案、默认 systemPrompt 与 autoTitle 外,内置工具 description、能力使用提示(usageHints)与收口门禁的回灌文案也跟随 `locale` —— `'zh-CN'`(默认)与原有文本逐字一致,`'en-US'` 下这些文本切英文;`messages` 只覆盖界面文案。

**完全自建界面**:`ui: false` 后用 `sdk.messages` 和 `sdk.send()` / `sdk.stream()` 驱动;也可以复用导出的 `ChatDialog`、`useChat`、`DebugDrawer` 等 Vue 组件。

---

## 14. 运行时 API 速查

| 分类 | API |
|---|---|
| 生命周期 | `mount(container?)` · `unmount()` · `show()` · `hide()` |
| 发消息 | `send(text, options?)` · `stream(messages, onEvent, signal?)` · `batch(tasks, onProgress?)` |
| 读取状态 | `messages`(响应式数组)· `sessionId` · `sessions` · `usage` · `pendingConflict` |
| 会话 | `switchSession(id?)` · `listSessions()` · `deleteSession(id)` · `resetSession()` · `exportSession(id)` · `importSession(data)` |
| 回退 | `restoreLastCheckpoint()` · `listCheckpoints()` |
| 数据 | `setData(config)` · `getData()` |
| 工具与能力 | `setTools()` · `addTool()` · `removeTool()` · `setLlm()` · `setMemory()` · `setSkills()` · `setSubagents()` · `addSubagent()` · `removeSubagent()` |
| 聚焦 | `setFocus()` · `addFocus()` · `removeFocus()` · `clearFocus()` · `getFocuses()` |
| skill | `addSkill()` · `removeSkill()` · `listUserSkills()` · `getUserSkill()` |
| 页面协作 | `notifyHostChange()` · `setQuote()` · `clearQuote()` · `resolveProposal()` · `resolveAction()` · `resolveConflict()` |
| 观测调试 | `hook(handler)` · `inspect()` · `inspectContext()` · `debugLogs` · `exportDiagnostics()` |

`stream()` 不自动落盘:自建界面用流式时,每轮结束后调一次 `sdk.afterRound()`,需要确认落盘时再 `await sdk.flushStorage()`(`send()` 会自动调)。

---

## 15. 事件与调试

### 15.1 订阅事件

```ts
createChatSdk({
  onEvent: (e) => {
    if (e.type === 'text') ui.append(e.delta)               // 流式文字
    if (e.type === 'tool_result') console.log(e.name, e.status)
    if (e.type === 'error') showError(e.message, e.code)
  },
})

// 或运行时订阅,返回取消函数
const off = sdk.hook(handler)
off()
```

| 事件 | 含义 |
|---|---|
| `round_start` | 新的一轮模型调用开始 |
| `reasoning` / `text` | 思考过程 / 回复文字的增量(`delta`) |
| `tool_call` / `tool_result` | 工具调用与结果(`name`、`args`、`status`) |
| `subagent` | 子 agent 的过程(思考、工具调用) |
| `done` | 本轮结束(`content` 为完整回复) |
| `data_change` | 数据被修改 |
| `message_update` | 消息数组有更新 |
| `usage` | token 用量 |
| `error` | 出错。`severity`: `recoverable`(已回灌自纠)/ `observable`(仅记录)/ `fatal`(中断);`code` 为机器可读的错误码 |
| `conflict` | 乐观锁冲突(含自动裁决结果) |
| `context_trimmed` | 内存历史被裁剪,附被裁掉的轮次(可自行归档) |
| `session_restored` | 恢复了历史会话 |
| `proposal_*` / `action_resolved` / `approval_resolved` | 提案、动作、确认的结局 |

`reasoning`、`text` 等流式增量只在流式模式下出现。

### 15.2 调试

```ts
createChatSdk({ debug: true /* , ... */ })     // 对话框里出现调试入口
```

| 手段 | 用途 |
|---|---|
| 调试抽屉 | 看每轮发给模型的提示词、每次工具调用的参数和结果、上下文构成、子 agent 过程 |
| `sdk.inspect()` | 一次性拿到当前状态:工具清单、中间件、系统提示词、压缩配置、各类计数 |
| `sdk.debugLogs` | 日志数组,可自己过滤 `type` 与 `data.stage` |
| `sdk.exportDiagnostics()` | 导出一份诊断报告 JSON(已脱敏),交给别人排查 |

### 15.3 升级前回归:用真实模型跑你的场景

SDK 的测试全绿,不等于你的业务场景升级后不回归。用真模型跑一遍固定场景,对比 token 和工具调用次数:

```ts
import { createEvalHarness, diffReport } from 'page-agent-sdk'

const harness = createEvalHarness({ sdk })
await sdk.send('把主标题改成红色,加一张促销卡片')
await harness.waitForIdle()                    // 等 AI 真正跑完(日志静默、且没有在跑的子 agent)
const report = harness.collectReport()         // { at, messageCount, toolCount, usage }
const verdict = diffReport(report.usage, baselineUsage)

if (verdict.status === 'worse') { /* 疑似回归:token 或工具调用次数明显变多,先别升级 */ }
```

`baselineUsage` 是上一次满意运行时存下的 `report.usage`。判定阈值:token 超出 ±15% 且 ±2000、工具调用次数相差 3 次以上才算变化(避免小基数误报)。怎么发消息、怎么断言业务结果由你的测试框架负责,它只负责「等跑完、采数据、做对比」。可运行示例见 `examples/eval-demo`。

---

## 16. Node.js 运行

同一套 SDK 可在服务端当后端 agent 用:

```ts
import { createChatSdk, defineTool, z } from 'page-agent-sdk/headless'

const add = defineTool({
  name: 'add', description: '两数相加',
  schema: z.object({ a: z.number(), b: z.number() }),
  handler: ({ a, b }) => `${a + b}`,
})

const sdk = createChatSdk({
  ui: false,
  id: 'server-agent',
  storage: false,
  llm: { apiKey: process.env.AI_API_KEY, baseUrl: process.env.AI_BASE_URL, model: process.env.AI_MODEL },
  systemPrompt: '你是计算助手,用 add 工具做加法。',
  tools: [add],
})
await sdk.mount()
console.log(await sdk.send('3 加 5 等于多少?'))
```

服务端可用:自定义工具、子 agent、自检、工作区、上下文压缩、MCP(http / sse / websocket)。不可用:对话框界面、依赖 Web Worker 的 `eval_script`、浏览器本地存储(用内存或自定义后端)。

---

## 17. 远程 MCP

```ts
mcp: [{
  transport: 'http',                       // 'http' | 'sse' | 'websocket'
  url: 'https://your-mcp.example/mcp',
  name: 'knowledge',                        // 可选,便于识别
  requestInit: { headers: { Authorization: 'Bearer ...' } },
}]
```

连接成功后,该 server 的工具自动加入 AI 的工具池;多个 server 各连各的,一个连不上不影响其它。握手默认 15 秒、单次工具调用默认 60 秒超时(`timeoutMs` / `callTimeoutMs` 可调)。浏览器里只支持远程 transport。

---

## 18. 配置项全表

### `createChatSdk(options)`

| 选项 | 默认 | 说明 |
|---|---|---|
| `container` | — | 挂载点(选择器或元素)。`mount()` 时再传也可以 |
| `llm` | **必填** | 模型配置或模型实例 |
| `id` | 随机 | 实例标识。用于隔离与恢复,建议传稳定值 |
| `ui` | `true` | `false` 不渲染内置对话框 |
| `systemPrompt` | 内置默认 | AI 的身份与业务规则 |
| `appendReliableWriteRules` | `true` | 自定义 `systemPrompt` 时是否自动追加写入规则(没有数据操作时不追加) |
| `augmentSystem` | — | 每轮动态补充系统说明(须幂等) |
| `data` | — | `{ schema, bind, description?, resources? }` |
| `tools` / `skills` / `memory` | `[]` / `[]` / — | 自定义工具、skill、常驻备忘 |
| `actions` | — | 宿主动作 |
| `permissions` | — | 路径读写权限规则 |
| `middleware` | `[]` | 自定义中间件 |
| `capabilities` | 见下 | 能力开关 |
| `approval` / `humanConfirm` | — / `true` | 写前确认 / AI 主动征询 |
| `conflictWatchFields` / `conflictPolicy` | — / `'ask'` | 乐观锁 / 冲突处理策略 |
| `checkpoint` | 关 | 会话级检查点 |
| `proposals` / `images` | — | 内容提案 / 图片输入 |
| `subagent` / `subagents` | — | 委派总配置 / 预声明子 agent |
| `mcp` | — | 远程 MCP server 列表 |
| `storage` / `session` / `skillStorage` | `'memory'` / — / 默认 IndexedDB | 持久化 |
| `shareContext` | `false` | 同 `id` 的多个实例共享同一个 AI |
| `contextWindow` / `maxOutputTokens` | 按模型 | 模型窗口与输出上限 |
| `contextPreset` / `contextOptions` | `'auto'` / — | 上下文压缩预设与细参 |
| `summaryLlm` / `titleLlm` / `autoTitle` | 主模型 / 主模型 / `true` | 摘要模型 / 标题模型 / 自动起标题 |
| `maxToolRounds` | `30` | 单次任务最多几轮工具调用 |
| `maxParallelTools` | `1` | 同一轮并行执行的工具数 |
| `maxSnapshots` | `20` | 数据快照保留数。数据很大(几百 KB 以上)时调低省内存 |
| `maxMemoryRounds` | `30` | 内存保留的对话轮数 |
| `maxRetries` | `2` | 模型调用失败重试次数 |
| `streamStallMs` / `streamMaxDurationMs` | `90000` / `1800000` | 流式输出停顿多久算卡死 / 单次生成的总时长上限 |
| `toolTimeoutMs` | `120000` | 自定义工具执行超时 |
| `tokenBudget` / `roundTokenBudget` / `timeBudgetMs` / `maxAutoRetries` | — / — / — / `1` | 自动化预算与恢复 |
| `vfs` | 总上限 8MB | 虚拟工作区容量:`{ initialFiles?, maxBytes?, poolBytes? }` |
| `schemaHint` | `{ maxKeys: 15, maxChars: 4000 }` | schema 很大时只给顶层概览的阈值 |
| `dialog` / `i18n` | — | 界面配置 / 语言与文案 |
| `hostWatch` / `screenshot` | — | 路由变化自动通知 / 截图渲染定制 |
| `onEvent` / `onAudit` | — | 事件回调 / 数据变更审计回调 |
| `streaming` | `true` | 是否流式输出 |
| `debug` | `false` | 开启调试日志与调试抽屉 |

### `capabilities`

默认开启:`dataOps`(数据工具)、`fetch`(抓取文档)、`planning`(任务规划)、`skills`、`vfs`、`summarization`(压缩)、`memory`、`subagent`、`focus`(聚焦)、`workingMemory`、`missionAnchor`、`contextInspector`、`inspectEnv`。

默认关闭,需要时开启:`verify`(写后自检)、`domInspect`(读页面)、`domEdit`(改页面元素,需同时开 `domInspect`)、`pageContext`、`automation`(无人值守)、`agentCompression`、`draftWrite`(分块构建超大 JSON)。

关掉不用的能力可以省 token。

---

## 19. 环境变量

仅仓库里的示例 demo 使用(`.env`,前缀 `VITE_`);集成到自己的项目时通过 `createChatSdk({...})` 显式传参,不依赖环境变量。

| 变量 | 说明 |
|---|---|
| `VITE_AI_API_KEY` / `VITE_AI_BASE_URL` / `VITE_AI_MODEL` | 模型的 key、端点、名称 |
| `VITE_AI_TEMPERATURE` / `VITE_AI_MAX_TOKENS` | 温度、输出上限 |
| `VITE_AI_SYSTEM_PROMPT` | 系统提示词,必须写成一行 |

凭据只放在本地 `.env`,不要提交到仓库。

---

## 20. 常见问题

**刷新后对话没了?**
没开持久化。传 `storage: 'indexed'` 并给一个稳定的 `id`。

**启动时报「上下文窗口小于最小支持」?**
模型的窗口小于 200K,或模型不在内置能力表里被按小窗口处理。换大窗口模型,或在 `llm` 里声明 `contextWindow`。

**AI 改不了某个字段?**
多半是值不符合 schema,被校验拦下了。看调试抽屉里 `write` 的返回,错误信息会指出哪个字段、期望什么。也可能是该字段被设为 `freeze`、在聚焦范围之外,或不在 schema 里。

**操作大 JSON 时 AI 输出被截断?**
让 AI 用 `patch` 增量改而不是整份重传;调大 `llm.maxTokens`;温度设到 0.3 左右。

**AI 说完成了但页面没变?**
先看调试抽屉里的工具调用记录:写入是被校验拒绝了,还是写到了别的路径。写前确认挂着没点也会这样。

**模型报 400、提示 tool_call 相关?**
如果你在自定义中间件里自己构造工具结果消息,字段名要用 snake_case 的 `tool_call_id`。

**怎么关掉某个内置能力?**
`capabilities: { planning: false /* , ... */ }`。注意:关掉 `vfs` 后大结果不再外存而是截断;关掉 `summarization` 后长对话不压缩。

**想点按钮才出现对话框?**
`dialog: { drawer: true, drawerHidden: true }`,挂载后不可见,在按钮点击里调 `sdk.show()`。

**多个 AI 同页会串数据吗?**
不会,只要 `id` 不同。

---

## 21. 完整示例

### 21.1 中等:数据 + 自定义工具 + skill + 持久化

```ts
import { createChatSdk, defineTool, defineSkill, z } from 'page-agent-sdk'

const searchProduct = defineTool({
  name: 'search_product',
  description: '搜索商品库,返回匹配的商品',
  schema: z.object({ keyword: z.string() }),
  handler: ({ keyword }) => fetch(`/api/search?q=${encodeURIComponent(keyword)}`).then((r) => r.json()),
})

const sdk = createChatSdk({
  container: '#chat',
  id: 'shop-editor',
  storage: 'indexed',
  llm: { apiKey, baseUrl, model: 'deepseek-v4-flash', temperature: 0.3 },
  systemPrompt: '你是商品页编辑助手。字段含义见 style-guide skill。',
  data: {
    schema: z.object({ components: z.array(z.any()) }),
    bind: { components: [] },
    description: '页面组件树',
  },
  tools: [searchProduct],
  skills: [defineSkill({ name: 'style-guide', description: '设计规范:配色、间距、组件用法', doc: 'https://host/style.md' })],
  memory: '用简体中文;价格显示为 ¥。',
  approval: { tools: ['write'] },
  checkpoint: true,
})
await sdk.mount()
```

### 21.2 完整:子 agent + 独立摘要模型 + 自检

```ts
import { createChatSdk, createHtmlSubagent, z } from 'page-agent-sdk'

createChatSdk({
  container: '#chat',
  id: 'page-builder',
  storage: 'indexed',
  llm: { apiKey, baseUrl, model: 'deepseek-v4-flash', temperature: 0.3 },
  data: {
    schema: z.object({ components: z.array(z.object({ type: z.string(), name: z.string(), code: z.string() })) }),
    bind: { components: [] },
    description: '页面组件',
  },
  subagents: [createHtmlSubagent()],                 // 生成 HTML 组件
  capabilities: { verify: true },                    // 返回前自检
  verify: { maxAttempts: 2 },
  summaryLlm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },
  contextPreset: 'complex',
  approval: { tools: ['write'] },
  checkpoint: true,
}).mount()
```

### 21.3 自建界面

```ts
import { createChatSdk } from 'page-agent-sdk/headless'

const sdk = createChatSdk({ ui: false, id: 'my-agent', llm, data })
await sdk.mount()
await sdk.send('加一个提交按钮')

sdk.messages      // 响应式数组,你的界面直接渲染它
```

需要流式输出时用 `sdk.stream(messages, onEvent)`;也可以直接复用导出的 `ChatDialog`、`useChat`。
