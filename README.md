# page-agent-sdk

> **[English](https://github.com/wuhao870623/page-agent-sdk/blob/master/README.md)** · **[中文](https://github.com/wuhao870623/page-agent-sdk/blob/master/README.zh-CN.md)**

**Give your web page an AI assistant that edits the page itself.** Mount a chat dialog in one line; the AI reads and writes your page data only through schema-validated tools (incremental patches, validation, optimistic locking, snapshot rollback). Framework-agnostic, runs entirely in the browser.

[![npm](https://img.shields.io/npm/v/page-agent-sdk.svg)](https://www.npmjs.com/package/page-agent-sdk)
[![license](https://img.shields.io/badge/license-ISC-blue.svg)](https://github.com/wuhao870623/page-agent-sdk/blob/master/LICENSE)
[![tests](https://img.shields.io/badge/self%20tests-4883%20asserts-brightgreen.svg)](#self-tests)

---

## What problem it solves

You want an AI to edit the page for your users — change config, edit a component tree, fill in form definitions, bulk-edit content — but "let the model output a JSON blob" is unreliable: wrong fields, silently lost data, concurrent overwrites, no way back.

`page-agent-sdk` takes a different route: **declare your page data structure (schema) to the agent; it reads and writes only through controlled tools.**

| What you get | How |
|---|---|
| **Only touches what it should** | Declare page data with a zod schema; undeclared fields can't be read or written |
| **Writes are valid** | Validated before writing; invalid values return a structured error and are not saved |
| **Writes are small** | Incremental patches by `jsonPath` (atomic batch `patches` supported) — no re-sending a huge JSON |
| **Mistakes are undoable** | Every write takes a snapshot; session-level checkpoints roll back a whole turn |
| **No concurrent clashes** | Declare `conflictWatchFields` to enable optimistic locking: external edits pause the agent for a keep/overwrite/revert choice |
| **A complete agent out of the box** | Planning, skills, memory, sub-agents, context compression, MCP, human approval and persistence are built in |

**Good fit**: low-code / visual builders, form & page designers, CMS, ops consoles — anywhere the page has structured data and you want natural language to drive it, without writing an agent harness yourself.

**Not a fit**: a stateless chat widget only (use any chat UI library); cross-site browser automation (use Playwright); data with no declarable schema.

## 30-second quickstart

```bash
npm install page-agent-sdk zod @langchain/openai @langchain/core
```

```ts
import { createChatSdk } from 'page-agent-sdk'
import { z } from 'zod'

const page = { title: 'New Arrivals', theme: 'light' }

createChatSdk({
  container: '#chat',                 // where the dialog mounts
  llm: { apiKey: 'sk-...', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' },
  data: {
    schema: z.object({                // which fields exist, and their types
      title: z.string().describe('Page title'),
      theme: z.enum(['light', 'dark']).describe('Theme'),
    }),
    bind: page,                       // your reactive data (tools read/write it directly)
    description: 'Page config',
  },
  approval: { tools: ['write'] },     // ask before writing
  checkpoint: true,                   // one-click rollback
}).mount()
```

The user says "set the title to 'Summer Sale' and switch to dark" → the AI calls `write` with an incremental `jsonPath` patch → schema validation → the user confirms → the page re-renders as `page` changes. Don't like it? Hit the undo button.

Zero-config CDN: `<script src="https://unpkg.com/page-agent-sdk"></script>` → `ChatSdk.createChatSdk({...})`. Framework-agnostic integration sample: `demo/plain.html`.

## Core usage

### 1) Let the AI edit page data (schema + bind)

That's the quickstart above. A few practical notes:

- **Data is a plain object.** Tools read and write the `bind` you pass in (Vue reactive or plain objects both work).
- **Describe fields with `.describe()`** — the text is injected into the agent's "operable data" section, so the model knows what each field means.
- **Batch edits**: `write({ patches: [...] })` is atomic — all or nothing.
- **Stronger guarantees**: `data.resources` marks key fields as `freeze` (read-only) or `verbatim` (kept as-is); the model can only change the rest.

### 2) Custom tools and skills

```ts
import { defineTool, defineSkill } from 'page-agent-sdk'
import { z } from 'zod'

// All of the following are createChatSdk({...}) options
tools: [
  defineTool({
    name: 'get_order',
    description: 'Look up an order by id',
    schema: z.object({ id: z.string() }),
    handler: async ({ id }) => JSON.stringify(await fetchOrder(id)),
  }),
],
skills: [
  defineSkill({
    name: 'order-rules',
    description: 'Order handling rules (refunds / address changes)',
    getContent: () => '…',            // the model load_skill's it on demand; not always in context
  }),
],
```

Tool arguments are validated with zod and errors go back to the model as structured results. Skills load on demand to save tokens. Your system prompt only needs business rules — built-in tool usage is injected by the SDK.

### 3) HTML code components (AI-generated components)

When `data.components` contains a `code` field, the SDK auto-registers an HTML sub-agent: the main model only states requirements; the sub-agent produces a complete self-contained HTML block (styles and scripts included), self-checks the format before writing and retries on failure.

```ts
subagents: [createHtmlSubagent()],   // auto-registered; pass { llm, thinkingMode } for a separate model / thinking depth
```

### 4) Connect a model

```ts
// OpenAI-compatible endpoint (DeepSeek / any compatible service)
llm: { apiKey, baseUrl, model: 'deepseek-v4-flash' }

// Anthropic Claude (native protocol; install @langchain/anthropic)
llm: { provider: 'anthropic', apiKey, model: 'claude-sonnet-4-5' }

// Proxy mode: the browser only holds a userToken; the real apiKey stays on your server
import { createProxyLlm } from 'page-agent-sdk'
llm: createProxyLlm({ mode: 'proxy', baseUrl: '/api/llm', userToken: getUserToken() })
```

`baseUrl` may be relative (the page origin is prepended automatically). For custom headers or `fetch`, pass a LangChain `BaseChatModel` instance as `llm`.

### 5) Headless, custom UI, or Node

```ts
// No dialog (ui:false): drive your own UI with sdk.messages + sdk.send
const sdk = createChatSdk({ ui: false, llm, systemPrompt: 'You are a page assistant.' })
await sdk.mount()
const reply = await sdk.send('What is the page title?')
console.log(sdk.messages)

// Leanest bundle for Node / no-UI use: import from the headless subpath (no UI dependencies)
import { createChatSdk } from 'page-agent-sdk/headless'
```

### 6) Remote MCP servers

```ts
mcp: [{ transport: 'http', url: 'https://your-mcp.example/mcp' }]
```

Tools are injected automatically once a server connects (server by server; connection retries and call timeouts are guarded).

## Options at a glance

| Option | What it does |
|---|---|
| `container` | Where the dialog mounts (selector or element) |
| `llm` | Model: an `LLMConfig` or a `BaseChatModel` instance |
| `systemPrompt` | Business identity and rules; defaults to a capability-based identity |
| `data` | `{ schema, bind, description?, resources? }` — the operable data |
| `tools` / `skills` / `memory` | Custom tools, on-demand skills, standing background knowledge |
| `augmentSystem` | Generate extra system text every turn (sees the latest `data` / state) |
| `capabilities` | Feature switches (data ops / planning / VFS / sub-agents / compression / memory / …); mostly on by default, turn off to save tokens |
| `approval` | Confirm before writing (with "allow and don't ask again"); `humanConfirm` is on by default: the AI asks you when unsure |
| `checkpoint` | Session-level checkpoints: roll back a whole turn (dialog + data + workspace) |
| `subagents` / `mcp` | Sub-agents (e.g. `createHtmlSubagent` / `createRagSubagent`), remote MCP |
| `storage` / `session` | IndexedDB multi-session persistence, resume the last session |
| `images` · `capabilities.domInspect` / `domEdit` | Image input; read-the-page Q&A and direct host-DOM edits (the latter two are `capabilities` switches) |
| `hostWatch` / `proposals` / `actions` | Auto-notify on route change, content proposals for review, host actions |
| `i18n` / `dialog` | UI language and texts, theme, icons |

**Common runtime APIs**: `sdk.send()` / `sdk.stream()` / `sdk.setTools()` / `sdk.setLlm()` / `sdk.resetSession()` / `sdk.restoreLastCheckpoint()` / `sdk.inspect()` / `sdk.debugLogs` / `sdk.usage` / `sdk.exportDiagnostics()` / `sdk.notifyHostChange()`.

> For every option (values, defaults, examples) see the **[usage guide](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/usage-guide.en.md)**.

## What else it can do

Pick by scenario; details are in the linked docs:

| Scenario | Highlights | How to enable |
|---|---|---|
| **Page Q&A / docs-site assistant** | Reads the current page (`read_page`), quote-to-ask, screenshots; stale page reads are invalidated on route change | `capabilities.domInspect`, `dialog.autoQuote`, `hostWatch` |
| **Edit the host page directly** | Batch DOM edits (text / attributes / structure / highlight) with undo | `capabilities.domEdit` |
| **Content proposals** | Text outside the data slot is proposed first; the user reviews a diff and applies | `proposals` |
| **Long chats / big JSON** | 4-layer context compression, offload workspace, persistence across reloads | Built in; `storage: 'indexed'` |
| **Server backup sync** | Local cache (≈ memory) + server (≈ disk) with version guard, offline queue and deletion watermarks; optional CAS HTTP backend | `storage: createServerSyncStorage({ server })` |
| **Unattended batch runs** | Budget gates, auto-rollback-and-retry on fatal errors, `sdk.batch` | `capabilities.automation` |
| **RAG retrieval** | `createRagSubagent` retrieval sub-agent, or an MCP knowledge base | `subagents` / `mcp` |
| **UI customization / i18n** | Dark theme, icons, Chinese/English switch and text overrides | `dialog`, `i18n` |
| **Parallel sub-agents** | Delegate several sub-tasks in one turn; only conclusions return to save tokens | `maxParallelTools > 1` |
| **Self-verification** | After the AI says it's done, read back and check automatically; feed problems back | `verify: { maxAttempts: 2 }` |
| **Regression check before upgrade** | Run your fixed scenario against the real model; compare tokens and tool calls | `createEvalHarness` |

## Examples (runnable in the repo)

Run `npm run dev`, then open:

| Example | Path | What to look at |
|---|---|---|
| minimal-demo | `/examples/minimal-demo/` | Minimal integration: a dialog in a few lines |
| page-demo | `/` | Self-hosting: JSON-driven page on the left, the dialog edits it on the right |
| nested-demo | `/examples/nested-demo/` | Nested component tree + human approval + one-click rollback |
| human-confirm-demo | `/examples/human-confirm-demo/` | The AI asks first, multi-option picks, confirm before writing |
| subagent-demo | `/examples/subagent-demo/` | Parallel sub-agent orchestration |
| html-page-demo | `/examples/html-page-demo/` | HTML code component generation (sub-agent) |
| rag-demo | `/examples/rag-demo/` | Four RAG modes (memory / retrieval sub-agent / MCP) |
| docs-demo | `/examples/docs-demo/` | Docs site: quote-to-ask + read the page + DOM highlight |
| images-demo | `/examples/images-demo/` | Image input and image description |
| headless-demo | `/examples/headless-demo/` | Custom UI without the built-in dialog |
| memory-sync-demo | `/examples/memory-sync-demo/` | Long-term memory synced to a server-side JSON file via `createServerSyncStorage` (local cache ≈ memory + server ≈ disk, bidirectional version sync, offline queue/recovery, deletion watermarks; server file `local/server-memory.json`) |
| proxy-demo | `/examples/proxy-demo/` | Proxy-mode LLM access (no apiKey leak) + provider switching |
| multi-agent-demo | `/examples/multi-agent-demo/` | Several agents on one page + exclusive switching |

> An index of all examples with a suggested reading order is in [`examples/README.md`](examples/README.md). Copy-paste end-to-end scenarios (low-code, form designer, CMS, ops console, research… 12 in total) ship with the package in `skills/page-agent-sdk-integrate/references/use-cases.md`.

## Let an AI coding tool do the integration

The repo ships an Agent Skill (`skills/page-agent-sdk-integrate/`) that teaches Claude Code / Cursor-style tools how to use the SDK **in your project**: choosing an import method, declaring data, configuring the model, mounting, subscribing to events, and common pitfalls. Just tell the AI "add page-agent-sdk to this page".

```bash
# Option A: copy from the installed npm package into your AI tool's skills directory
cp -R node_modules/page-agent-sdk/skills/page-agent-sdk-integrate ~/.claude/skills/

# Option B: clone the repo and copy the whole directory
cp -R <repo>/skills/page-agent-sdk-integrate ~/.claude/skills/
```

Its `references/` folder holds per-topic references (quickstart / API / options / end-to-end scenarios / advanced / integration prompt template) — readable by humans too.

## Documentation

| Doc | Contents |
|---|---|
| [Doc index](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/README.en.md) | Navigation for all docs |
| [Usage guide](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/usage-guide.en.md) | Install, every option, each capability in depth, FAQ |
| [Architecture](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/architecture.md) | Layers, control flow, data-operation safety flow |
| [Context & compression](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/context-management.md) | Context composition and compression strategies |
| [System prompt](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/system-prompt.md) | Injection conventions such as `augmentSystem` |
| [CLAUDE.md](https://github.com/wuhao870623/page-agent-sdk/blob/master/CLAUDE.md) | Must-read for maintainers / coding agents: contracts, conventions, pitfalls |

## Bundle size & tree-shaking

| Bundle | File | When to use | Size |
|---|---|---|---|
| ESM (bundled, peer external) | `dist/page-agent-sdk.js` | `import` via npm or esm.sh — recommended for module hosts | ~1.5 MB |
| UMD | `dist/page-agent-sdk.umd.cjs` | `require()` in Node/legacy bundlers | ~1.2 MB |
| IIFE (all-inlined, single file) | `dist/page-agent-sdk.iife.js` | `<script src>` CDN direct include, zero config | ~2.3 MB |
| **headless ESM** (no UI layer) | `dist/page-agent-sdk.headless.js` | `page-agent-sdk/headless` — pure core for `ui:false` custom UI | **~990 KB** |
| **legacy ESM** (es2017, all-inlined) | `dist/page-agent-sdk.legacy.js` | `page-agent-sdk/legacy` — **webpack ≤4 / vue-cli 2-3 hosts**: `await import('page-agent-sdk/legacy')` lazy chunk, zero transpile/peers | **~3.4 MB** |

Subpath entry points:

| subpath | Main exports | Use when |
|---|---|---|
| `page-agent-sdk/headless` | `createChatSdk` + full core API (no UI) | `ui:false` custom UI, leanest bundle |
| `page-agent-sdk/storage` | `createSessionStore` / backend implementations | Persistence layer only |
| `page-agent-sdk/query` | `jpEval` / `searchJson` / sandbox and other pure functions | JSON query and path utilities only |
| `page-agent-sdk/llm` | `createProxyLlm` | Proxy LLM connection only |

- **Headless (`ui:false`)**: skip the built-in dialog and render `agent.messages` yourself. For the leanest bundle, import from the **headless subpath** — `import { createChatSdk } from 'page-agent-sdk/headless'` (~990 KB ESM vs ~1.5 MB main; drops marked/highlight.js/overlayscrollbars/ChatDialog — dompurify stays for dom_edit HTML sanitization).
- **Turn off unused capabilities**: `capabilities:{ dataOps:false, fetch:false, planning:false, skills:false, vfs:false, summarization:false, memory:false, subagent:false }` — removes the matching tool schemas and middleware (saves tokens).
- **CDN via esm.sh**: `import { createChatSdk } from 'https://esm.sh/page-agent-sdk'` — peers are resolved and deduplicated by esm.sh.
- **Dependencies**: `@langchain/openai`, `@langchain/core` and `zod` are required peers; `@langchain/anthropic` and `@modelcontextprotocol/sdk` are loaded dynamically only when used.

## Self-tests

```bash
npm test             # unit/integration self-tests (4883 assertions, no LLM needed)
npm run test:e2e     # integration e2e (node, built dist; 1557 assertions)
npm run test:browser # browser e2e (Playwright + mock LLM; 208 tests)
```

## Development

```bash
npm install
npm run dev      # local dev server (port 3000)
npm run build    # build dist/ (ESM + UMD + IIFE + legacy + headless + CSS)
```

Maintainer docs (architecture details, contracts, release process) live in [`CLAUDE.md`](https://github.com/wuhao870623/page-agent-sdk/blob/master/CLAUDE.md) and [`doc/`](https://github.com/wuhao870623/page-agent-sdk/blob/master/doc/README.en.md).

## Acknowledgments

- The harness design borrows from [Deep Agents](https://github.com/langchain-ai/deepagents) (ReAct + middleware + planning + skills + memory + context management); it is implemented in-house without LangGraph.
- The style recipes of the built-in `design` skill are partly taken from ConardLi's garden-skills `web-design-engineer` (MIT); see the skill files and `src/core/sdk/designSkill/`.

## License

ISC
