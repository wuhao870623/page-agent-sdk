# page-agent-sdk Usage Guide

> **[English](./usage-guide.en.md)** · **[中文](./usage-guide.md)** · Overview and quick start: [README](../README.md)

Give your web page an **AI assistant that edits the page itself**. You declare the page data structure (a zod schema); the AI reads and writes it only through controlled tools — validated, incremental and undoable.

## How to read this guide

- **Chapters 1–5** cover what almost every integration needs: install → first steps → data operations → extending the AI → connecting a model. Read them in order, about 15 minutes.
- **From chapter 6 on**, look up by scenario.
- Sections marked *advanced* can be skipped on a first read.
- Design motivation, version history and internals are not covered here: see the [CHANGELOG](../CHANGELOG.md), [Architecture](./architecture.md) *(Chinese)* and [CLAUDE.md](../CLAUDE.md).

| Ch. | Topic | Read when |
|---|---|---|
| 1 | Install & import | Before starting |
| 2 | First five minutes | First time |
| 3 | Data operations: let the AI edit data safely | You use `data` |
| 4 | Extending the AI: tools / skills / memory / actions | You want the AI to do more |
| 5 | Connecting a model | Switching models, using a proxy |
| 6 | Sub-agents and parallelism | A task should be split across several AIs |
| 7 | Reading the page, quote-to-ask, screenshots, DOM edits | Page Q&A / docs sites |
| 8 | Human in the loop: approval, conflicts, rollback | Someone must sign off |
| 9 | Long conversations and context | Long chats / big JSON |
| 10 | Persistence and sessions | It must survive a reload |
| 11 | Unattended runs and batching | Running in the background |
| 12 | Image input | Let the AI see images |
| 13 | UI customization | Change the look, switch language |
| 14 | Runtime API reference | While coding |
| 15 | Events and debugging | Troubleshooting |
| 16 | Running in Node.js | Server-side use |
| 17 | Remote MCP | External tools |
| 18 | Full options reference | Looking up an option |
| 19 | Environment variables | Only for the repo's demos |
| 20 | FAQ | When stuck |
| 21 | Complete examples | Copy and paste |

---

## 1. Install & import

```bash
npm install page-agent-sdk zod @langchain/openai @langchain/core
```

`zod`, `@langchain/openai` and `@langchain/core` are required peer dependencies. Claude (`@langchain/anthropic`) and MCP (`@modelcontextprotocol/sdk`) are optional — install them when needed.

**Model requirement**: a context window of at least 200K (checked at startup). For models not in the SDK's built-in capability table, declare `llm.contextWindow` / `llm.maxTokens`.

### Four ways to import

| Way | How | Use when |
|---|---|---|
| npm (recommended) | `import { createChatSdk } from 'page-agent-sdk'` | Module-based projects |
| CDN · ESM | `import { createChatSdk } from 'https://esm.sh/page-agent-sdk'` | No build step |
| CDN · IIFE | `<script src="https://unpkg.com/page-agent-sdk"></script>` → `ChatSdk.createChatSdk({...})` | Zero config, single file |
| No-UI subpath | `import { createChatSdk } from 'page-agent-sdk/headless'` | Custom UI or Node, smallest bundle |

The **headless subpath** is a separately built lean bundle (`dist/page-agent-sdk.headless.js`, ESM ~990KB / gzip ~330KB vs main ESM ~1.5MB): it drops UI-only dependencies (markdown rendering, code highlighting, the chat dialog). The `createChatSdk` signature is identical to the main package — only the import source changes. Use it with `ui: false`.

The **legacy subpath** (for webpack ≤ 4 / vue-cli 2-3 projects): an es2017 fully-bundled artifact (`dist/page-agent-sdk.legacy.js`, ~3.4MB, lazy-loaded via `await import()` so it never enters your first-screen bundle). Write `const { createChatSdk } = await import('page-agent-sdk/legacy')`.

There are also layer-specific entry points: `page-agent-sdk/storage` (persistence), `page-agent-sdk/query` (pure JSON query functions), `page-agent-sdk/llm` (proxy connection).

---

## 2. First five minutes

### 2.1 Minimal working example

```ts
import { createChatSdk } from 'page-agent-sdk'
import { z } from 'zod'

const page = { title: 'New Arrivals', theme: 'light' }

createChatSdk({
  container: '#chat',
  id: 'page-editor',                                     // a stable id isolates data and survives reloads
  llm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },
  data: {
    schema: z.object({
      title: z.string().describe('Page title'),           // .describe() tells the AI what the field is
      theme: z.enum(['light', 'dark']).describe('Theme'),
    }),
    bind: page,                                          // the AI's edits land directly on this object
    description: 'Page config',
  },
}).mount()
```

The user says "set the title to Summer Sale and switch to dark". The AI calls the `write` tool to change those two fields by path; `page` updates and the page re-renders reactively.

### 2.2 What happens in one turn

1. **Build the prompt**: the AI's identity and rules (`systemPrompt`), your data description (the field descriptions in the schema) and tool usage are assembled into the system prompt.
2. **The AI decides which tools to call** — for example `read` the current state first, then `write`.
3. **Tools run**: `write` validates against the schema, writes only if valid, and takes a snapshot first.
4. **Results go back to the AI**, which sees success (or a structured error) and decides whether to continue or wrap up.
5. **Wrap-up checks**: claiming done while work remains, or asserting page content without having read it, gets caught and the AI is asked to finish or say so honestly.

### 2.3 Three core concepts

| Concept | What you provide | What it governs |
|---|---|---|
| **`data` (structure)** | zod schema + data object | Which fields can change, and what a valid value looks like |
| **`systemPrompt` (rules)** | A business description | Who the AI is and how changes should be made |
| **`tools` / `skills` / `memory` (capabilities)** | Tool functions, on-demand docs, standing notes | What else the AI can do or look up |

You don't teach built-in tool usage: the SDK injects it automatically based on enabled capabilities. So `systemPrompt` should contain only business knowledge: field meanings, workflows, caveats.

---

## 3. Data operations: let the AI edit data safely

### 3.1 Tool reference

Declaring `data` gives the AI these tools:

| Tool | Purpose |
|---|---|
| `read` | Read data: by path, multiple paths, field trimming, paging |
| `write` | Change data: `patch` for one change, `patches` for an atomic batch |
| `query_data` | JSONPath queries (filtering, recursive field lookup) |
| `search_data` | Text search |
| `schema_data` | Inspect field constraints at a path |
| `history_data` / `diff_data` | View snapshots, compare "what just changed" |
| `restore_data` | Roll back to a snapshot |
| `eval_script` | Run a JS snippet in a sandbox to query or bulk-edit |

### 3.2 How the AI writes

The AI sends incremental, path-based edits — never a full rewrite. Below is the argument shape when the `write` tool is called (initiated by the AI; to change data from your own code, just mutate `bind`):

```js
// One change
{ patch: { op: 'set', jsonPath: 'title', value: 'Summer Sale' } }

// Several changes at once: all succeed or none apply
{ patches: [
  { op: 'set',     jsonPath: 'theme',      value: 'dark' },
  { op: 'append',  jsonPath: 'components', value: { type: 'banner', title: 'Sale' } },
  { op: 'remove',  jsonPath: 'components.3' },
] }

// Preview only, nothing written
{ patch: { op: 'set', jsonPath: 'title', value: 'x' }, dryRun: true }
```

There are five ops: `set` (assign), `remove` (delete), `merge` (shallow object merge), `append` (array push, or string concatenation), `move` (move / reorder array elements).

### 3.3 Built-in safety (zero config)

| Mechanism | Effect |
|---|---|
| Schema allowlist | Fields not declared in the schema can't be read or written by the AI |
| Validate before write | Invalid values return a structured error and are not saved; the message is enough for the AI to correct itself |
| Local validation | Only the changed part is validated; stale data elsewhere never blocks this write |
| Auto snapshots | A snapshot is taken before every `write`; the AI can `restore_data` or compare with `diff_data` |
| Batch guarantees | In a batch that edits then removes / moves elements, the edited element is still the one you specified |

### 3.4 Protections you opt into

**Concurrent edits (optimistic locking)** — you and the AI may change the same data at the same time:

```ts
createChatSdk({
  // Watch only these fields, at any depth. ['*'] = watch everything
  conflictWatchFields: ['title', 'status'],
  conflictPolicy: 'ask',   // 'ask' (default: pause for a human) | 'overwrite' (AI wins) | 'keep_external' (external edit wins)
  // ...
})
```

When the AI reads data it gets a version marker. If a watched field was changed by someone else before the AI writes back, the write pauses. The built-in UI shows a conflict bar with keep / overwrite / revert; custom UIs read `sdk.pendingConflict` and call `sdk.resolveConflict('keep_external' | 'overwrite' | 'restore')`.

**Protecting key fields** — values the AI must not rewrite or corrupt (tracking IDs, rich-text source, …):

```ts
data: {
  schema, bind,
  resources: [
    { path: 'components.0.props.trackId', mode: 'freeze' },   // read-only: the AI sees a placeholder; writing it is rejected
    { path: 'doc.html', mode: 'verbatim' },                   // kept as-is when other fields change
  ],
}
```

**Path permissions** (*advanced*) — `permissions: [{ operations: ['read', 'write'], scopes: ['secrets.*'], mode: 'deny' }]` (`*` = one segment, `**` = any; first match wins). Rules apply to the **paths actually touched**:

- **Writes**: whole `write({value})` and `merge` enumerate the keys being written (plus ancestors) and reject on any match; `restore_data({ path })` is judged by that path; whenever a write-deny rule exists, whole `restore_data({})` and unenumerable whole writes are rejected (the error says what to do instead); `resource_update` is covered too.
- **Reads**: explicitly reading a denied path is rejected; in a whole read the denied subtree shows as `⟦denied:path⟧`; search / history / diff / query exclude its values.
- **Sub-agents** (predeclared and `spawn_agent`) are bound by the same rules.

### 3.5 Focus: narrow the AI's view

When the page is large, confine the AI's attention to one component — fewer tokens, fewer accidental edits:

```ts
sdk.setFocus({ path: 'components.3' })   // from now on the AI reads/writes within this subtree
sdk.addFocus({ path: 'components.5' })   // several focuses at once
sdk.clearFocus()                          // back to global
```

Focus does three things: the prompt highlights this data, the schema view narrows to the subtree, and writes outside it are rejected with the correct path hint. The AI can also adjust focus itself with the `set_focus` / `clear_focus` tools.

### 3.6 Querying large data

- `query_data`: JSONPath expressions like `$.components[?(@.type=="banner")]`; pass several `queries` at once.
- `search_data`: find by text when you don't remember the exact name. Regex mode has complexity limits: nested quantifiers (e.g. `(\w+\s?)+`) are rejected with a suggestion to use substring/fuzzy; each leaf is matched on its first 2000 characters only, and the whole search has a time budget.
- `eval_script`: when the two above aren't enough, run JS in a Web Worker sandbox. The sandbox is for data computation only: globals are an explicit allowlist (built-ins, console, timers, encoding, URL, etc.) and network / storage / dynamic code construction are unreachable; protected fields (freeze/verbatim) appear as placeholders and their real values never enter the sandbox. **Boundary**: this is defense-in-depth for model-generated scripts, not a hard security boundary against hostile scripts — for strong isolation pair it with a host CSP or disable `eval_script`.
- `fetch_document`: capped at 2MB and text types only (text/JSON/XML/Markdown); larger or binary responses are rejected; fetched content is wrapped in an untrusted fence with a per-call unique id, and body lines matching the fence markers are neutralized.
- `read` trims automatically: large arrays can be paged; large text (such as code fields) is summarized with a placeholder until the full content is requested.

### 3.7 Self-verification after writing (verify, optional)

"Done" from the AI doesn't mean it changed the right thing. With verification on, the data is read back and checked before the AI gives its final answer; if a write didn't take effect or violates the schema, the problem is fed back and the AI fixes it.

```ts
createChatSdk({
  verify: { maxAttempts: 2 },   // max self-correction rounds (default 2); passing verify turns it on
  // ...
})
```

The default check is "read back after writing": a path the AI wrote reads back empty → reported as not applied; the value violates the schema → reported; writes that were legitimately rejected don't count as failures. Pure Q&A with no writes passes automatically.

Write your own `check` to validate business rules:

```ts
verify: {
  check: async ({ messages, state }) => {
    const problem = validateBusinessRules(page)
    return problem ? { ok: false, feedback: problem } : { ok: true }   // feedback should be specific and actionable
  },
}
```

`verify.adversarial: true` adds a second opinion: once the check passes, a read-only sub-agent reviews the result from a refuting angle — for semantically complex, high-stakes changes (it costs one extra sub-agent run).

The cost is tokens and latency: leave it off for pure Q&A or when response time matters.

---

## 4. Extending the AI

### 4.1 Custom tools

```ts
import { defineTool } from 'page-agent-sdk'
import { z } from 'zod'

const searchProduct = defineTool({
  name: 'search_product',                      // the tool name the AI sees
  description: 'Search the product catalog by keyword',   // the AI decides when to use it from this
  schema: z.object({ keyword: z.string() }),   // arguments are validated
  handler: ({ keyword }) => fetch(`/api/search?q=${keyword}`).then((r) => r.json()),
})

createChatSdk({ tools: [searchProduct], /* ... */ })
```

`handler` returns a string or an object (objects are JSON-stringified). Invalid arguments and thrown errors both come back to the AI as structured errors, and it corrects itself. For tools that modify data, add `writeCapable: true` so mechanisms like write approval recognize them.

Change at runtime: `sdk.setTools([...])` / `sdk.addTool(tool)` / `sdk.removeTool(name)`.

### 4.2 Skills (on-demand manuals)

Put long business rules in a skill; the AI loads it when needed instead of keeping it in context:

```ts
import { defineSkill } from 'page-agent-sdk'

skills: [
  defineSkill({
    name: 'style-guide',
    description: 'Design rules: colors, spacing, component usage',   // the AI always sees name + description only
    getContent: () => styleGuideText,                                  // or doc: 'https://host/style.md'
  }),
]
```

| Field | Purpose |
|---|---|
| `name` / `description` | Required. Shown in the index; write `description` as "when to use this" |
| `getContent()` or `doc` | The body, one of the two. `doc` may be an http(s) URL or a `vfs://` path |
| `references` | Extra reference docs the AI can read piece by piece |
| `tools` | Tools injected together with the skill |

### 4.3 Memory (standing notes)

```ts
memory: 'Always reply in English; show prices with ¥; explain what you plan to change before changing it.'
```

Present in every turn — good for global constraints. Use a function to update it at runtime: `memory: () => rulesText`, together with `sdk.setMemory(source)`. Values set via `setMemory` persist with the session snapshot (restored across session switches / reloads); when `options.memory` is given it takes precedence, and `setMemory('')` clears it.

### 4.4 Host actions

Let the AI trigger operations on your page (save a draft, publish, …) that your code performs:

```ts
actions: {
  save_draft: {
    description: 'Save the current page as a draft',
    params: z.object({ silent: z.boolean().optional() }),   // argument schema (a `schema` field works too)
    run: async (args) => { await saveDraft(args); return { ok: true } },
  },
}
```

The SDK wraps each action as a tool of the same name. Two optional flags change how the AI treats it:

- `readsHostState: true`: the action depends on the current page state. Its old results become stale after the page changes, and they count as evidence for page assertions.
- `deferredWrite: true`: the action only submits and takes effect after a human confirms. The AI won't call it "done"; after the decision, call `sdk.resolveAction('save_draft', 'applied' | 'discarded')` to tell the AI the outcome.

If `run` throws, the AI gets a structured `ACTION_FAILED` error and it is recorded in the debug log.

### 4.5 Per-turn dynamic context (augmentSystem)

Use it to tell the AI about the *current* state, instead of changing `systemPrompt`:

```ts
augmentSystem: ({ state, data }) =>
  `Currently selected component: ${selectedId ?? 'none'}.`
```

**Note**: within one turn this function is called several times, and only the call that goes out with the request counts. It must be **idempotent**: don't advance state or consume one-shot flags inside it — those side effects would be swallowed by discarded calls.

### 4.6 Custom middleware (*advanced*)

Middleware can hook into every stage of the agent loop:

| Hook | When | Typical use |
|---|---|---|
| `beforeAgent` / `afterAgent` | Turn start / end | Initialize, clean up state |
| `wrapModelCall` | Around one model call | Rewrite messages, log requests |
| `beforeModel` / `afterModel` | Before / after a model call | Inject prompts, check output |
| `wrapToolCall` | Around one tool call | Intercept, adjust arguments, authorize |
| `beforeReturn` | Before the final answer | Self-check; returning a string feeds it back and the AI retries |
| `augmentPrompt` | When the prompt is assembled | Append a system section |
| `compressInput` | Before context compression | Custom trimming |

Ordering: `before` hooks run in registration order, `after` hooks in reverse, `wrap` hooks nest like an onion. Built-in capabilities (planning, skills, memory, …) are middleware themselves; custom ones come last.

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

## 5. Connecting a model

### 5.1 Three ways

```ts
// ① OpenAI-compatible endpoint (DeepSeek, gateways)
llm: { apiKey, baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' }

// ② Anthropic Claude (native protocol; install @langchain/anthropic)
llm: { provider: 'anthropic', apiKey, model: 'claude-sonnet-4-5' }

// ③ An existing model instance (custom headers or fetch)
import { ChatAnthropic } from '@langchain/anthropic'
llm: new ChatAnthropic({ apiKey, model: 'claude-sonnet-4-5' })
```

Common fields:

| Field | Meaning |
|---|---|
| `baseUrl` | Endpoint. May be relative (the page origin is prepended) |
| `temperature` | Sampling temperature. About 0.3 is recommended for data edits |
| `maxTokens` | Output limit per call. Defaults per model; raise it for big JSON |
| `contextWindow` / `maxOutputTokens` | Model window and output limit. Declare for models missing from the built-in table |
| `vision: true` | Declare that the model can see images |
| `thinkingMode: 'simple' \| 'deep'` | Thinking depth for reasoning models |
| `extraBody` / `extraConfig` | Extra request fields / client config passed through |

Switch at runtime with `sdk.setLlm(...)`. A model with a window below 200K is rejected.

### 5.2 Proxy mode: keep the apiKey out of the browser

```ts
import { createProxyLlm } from 'page-agent-sdk'

llm: createProxyLlm({
  mode: 'proxy',
  baseUrl: '/api/llm',                 // your backend proxy; may be relative
  userToken: getUserToken(),           // user session token, validated by your backend
  refreshToken: async () => fetch('/api/refresh').then((r) => r.json()).then((x) => x.token),  // optional
  headers: { 'X-Tenant': 'acme' },     // optional: extra headers
})
```

Your proxy does four things: validate `Authorization: Bearer <userToken>` → swap in the real apiKey → forward to the model service → stream the response back unchanged. The endpoint must be OpenAI Chat Completions compatible. When the token expires (401) the SDK calls `refreshToken` once and retries.

`mode: 'direct'` connects straight from the browser with the apiKey — local development only.

### 5.3 Cheaper models for summaries and titles

```ts
summaryLlm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },   // used for compression summaries
titleLlm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },     // used for session titles
```

Both fall back to the main model. Use `autoTitle: false` to skip automatic titles.

---

## 6. Sub-agents and parallelism

A sub-agent is an independent "small AI" with its own prompt, tools and context. When done, it hands only its conclusion back to the main AI, so the process doesn't use up the main conversation's context.

### 6.1 Declaring a sub-agent

```ts
createChatSdk({
  subagents: [{
    id: 'research',
    description: 'Research a topic and report conclusions',
    systemPrompt: 'You are a research assistant: retrieve first, then summarize.',
    tools: [searchWeb],
  }],
})
```

The main AI gains a `use_research` tool and delegates a task with instructions when needed. Common fields: `llm` (separate model), `skills`, `maxToolRounds`, `writablePaths` (data paths it may write; without it the sub-agent cannot change data), `allowedTools` (main tools it may call), `thinkingMode`.

### 6.2 HTML code components

When your data contains "code components", hand them to a dedicated HTML sub-agent for more reliable output:

```ts
import { createHtmlSubagent } from 'page-agent-sdk'

subagents: [createHtmlSubagent()]                                         // defaults are fine
subagents: [createHtmlSubagent({ llm: strongModel, thinkingMode: 'deep' })]  // a stronger model for code
```

It generates complete self-contained HTML, self-checks the format before writing and retries on failure; generating several components in parallel doesn't interfere. If the code field isn't named `code`, set `codeField` (e.g. `'props.html_code'`).

**Usually you don't write this**: when the schema has an "array whose elements contain a `code` string field" and you declare no HTML sub-agent, the SDK registers one automatically.

### 6.3 Retrieval-augmented generation (RAG)

```ts
import { createRagSubagent } from 'page-agent-sdk'

subagents: [createRagSubagent({
  retriever: async (query) => searchDocs(query),   // returns [{ content, source?, score? }]
})]
```

A read-only retrieval sub-agent: the main AI asks via `use_rag`, and it searches and reports conclusions with sources. For untrusted external material add `contentTrust: 'untrusted'`; results are then wrapped in a fence telling the model not to take them at face value: marker lines look like `--- BEGIN UNTRUSTED CONTENT #<id> ---` / `--- END UNTRUSTED CONTENT #<id> ---` with a per-call unique id, and body lines matching them are neutralized.

### 6.4 Ad-hoc delegation and parallelism

- The main AI can also spawn a sub-agent ad hoc with `spawn_agent`, or several at once with `spawn_agents`.
- `maxParallelTools: 2` (or more) lets several tool calls run in parallel in one turn, so several sub-agents can run at once.
- `subagent: { enabled: false }` turns it off; `maxDepth` (default 1) limits whether sub-agents may spawn their own; `timeoutMs` limits the total duration of one delegation.

Sub-agents cannot modify the main data by default (write tools are stripped); to allow writes, give `writablePaths` — data writes, `move` targets and vfs working-copy writes are then all confined to those path prefixes.

---

## 7. Reading the page, quote-to-ask, screenshots, DOM edits

Use this group when the content isn't in `data` but lives directly on the page (docs sites, content pages).

### 7.1 Reading page content

```ts
capabilities: { domInspect: true, pageContext: true }
```

The AI gets:

| Tool | Purpose |
|---|---|
| `read_page` | Read the page body (finds the main content area automatically); optional selector; long content is paged |
| `get_dom` | Read the rendered DOM structure |
| `dom_search` / `dom_info` | Search page text / inspect element attributes and styles (available after loading the `dom-inspect` skill) |

`pageContext: true` injects the current page title and URL into the prompt so the AI knows which page it is on.

### 7.2 Quote-to-ask

```ts
dialog: { autoQuote: true }     // selected page text becomes a quote attached to the next message
```

Or set it from code: `sdk.setQuote('selected text', 'Source title')`, `sdk.clearQuote()`. A quote is context for a question and is never sent on its own.

### 7.3 Screenshots

With `domInspect` on and a model that can see images (multimodal, or `images.describe` configured), the AI can use `take_screenshot` to capture an element, the viewport or the full page.

### 7.4 Editing page elements directly

```ts
capabilities: { domInspect: true, domEdit: true }
```

The AI can batch-edit page elements with `dom_edit` (text, attributes, styles, insert/remove/move, highlight) and undo the last batch with `dom_restore`.

**Limits**: edits are temporary for the session and disappear on reload; areas managed by a frontend framework are wiped on re-render. Data-driven pages should still change data, not the DOM.

**Danger gates**: HTML written by `set_html` and `insert` is sanitized with the same explicit allowlist used for model replies (inline event attributes, script tags, dangerous protocols, inline `style`, form controls etc. are stripped); URL attributes are protocol-checked the way browsers parse them (control-character/whitespace prefixes cannot bypass); `srcdoc` is rejected; `remove_attr` cannot strip host safety attributes (`sandbox` / `integrity` / `nonce` / `crossorigin` / `referrerpolicy`); `set_style` and the `style` attribute cannot set `position` / `z-index`; `set_html` / `remove` on an ancestor of the SDK dialog are rejected.

**Model replies are rendered** through the same kind of explicit allowlist: only document/typography tags and attributes pass; `<style>`, form controls, dialogs, iframes, embedded objects and inline `style` are stripped (read-only checkboxes of GFM task lists are kept).

### 7.5 Route changes in single-page apps

When the page is an SPA and content changes with the route:

```ts
hostWatch: true        // notify the SDK automatically when the URL changes
// or call it from your router hook:
sdk.notifyHostChange({ reason: 'route: /docs/intro' })
```

After the notification, previously read page content is marked stale and the AI re-reads before answering — so it won't answer this page's question with the previous page's content.

### 7.6 Content proposals: review before applying

For text that isn't structured data (e.g. an editor body) that the AI shouldn't change directly:

```ts
proposals: {
  read: () => ({ content: editor.getValue(), label: 'Article body' }),
  onProposal: (p) => { showDiffPanel(p); return 'Proposal submitted, waiting for the user.' },
}
```

The AI submits a change with `propose_content` (it can send only the incremental changes instead of the full text); the SDK computes the diff and hands it to your UI. When the user applies it, you write the text back and call `sdk.resolveProposal(id, 'applied' | 'discarded')`. The AI never has direct write access to the text.

---

## 8. Human in the loop

### 8.1 Approve before writing

```ts
approval: {
  tools: ['write'],          // tools needing approval; if approval is given without tools or confirm, every tool needs it
  remember: true,            // the approval bar offers "allow and don't ask again (this session)"
}
```

Alternatively decide per call with `confirm: (toolName, args) => boolean`. For unattended runs, turn approval off or tune `approval.timeoutMs`: with no one to click, a pending approval auto-rejects after 30 seconds by default.

### 8.2 The AI asks first

When unsure, facing several options, or about to do something risky, the AI can call `request_human_confirmation` to show options for the user to pick. On by default; `humanConfirm: false` turns it off.

### 8.3 Concurrent edits

See [3.4 Protections you opt into](#34-protections-you-opt-into).

### 8.4 Rolling back

```ts
checkpoint: true                        // a restore point (dialog + data + workspace) before every turn
```

- UI: the undo button in the input area.
- Code: `sdk.restoreLastCheckpoint()`, `sdk.listCheckpoints()`.
- The AI itself can call `restore_last_checkpoint` to return to the start of the turn and try again.

To undo only the latest data change, use the lighter snapshots: the AI calls `restore_data`, or inspects them with `history_data`.

---

## 9. Long conversations and context

The default strategy works for most cases with no configuration. It automatically: compresses early turns into a summary when history grows too long; stores very large tool results in the workspace and keeps only a reference in context; includes the written path in success receipts so the AI still knows what it changed after compression; and caps the number of turns kept in memory.

For very long chats or big JSON:

| Option | Effect |
|---|---|
| `contextPreset: 'complex'` | Preset for multi-step tasks / big JSON: keeps more, compresses later |
| `contextPreset: 'conservative'` / `'aggressive'` | Save cost / save even more context |
| `contextOptions` | Fine-tuning that overrides individual preset fields. Common: `enableLLMSummary` (model-written summaries), `enableRecall` + `recallTopK` (recall old turns relevant to the current question), `promptSoftCapTokens` (token cap that triggers compression), `preserveLastToolResults` (keep selected tool results when compressing) |
| `maxMemoryRounds` | Turns kept in memory, default 30; older ones are compressed |
| `summaryLlm` | Model used for summaries |
| `tokenBudget` / `roundTokenBudget` | Token budget per run / per turn; exceeds end gracefully |

To investigate context issues: `sdk.inspectContext()` shows the breakdown; with `debug: true` the debug drawer's "Context" tab visualizes it.

See [Context & compression](./context-management.en.md) for the detailed strategies.

---

## 10. Persistence and sessions

| `storage` value | Behavior |
|---|---|
| `'memory'` (default) | In-memory multi-session; not kept across reloads |
| `'indexed'` | IndexedDB; survives reloads (use with a stable `id`) |
| `'session'` / `'local'` | sessionStorage / localStorage |
| `false` | Off (single session, nothing persisted) |
| `{ backend, maxBytes, ... }` | Custom backend or capacity settings |

```ts
createChatSdk({
  id: 'page-editor',
  storage: 'indexed',
  session: { autoResume: true },     // resume the last session on open (default on); session.id picks a specific one
})
```

Common APIs:

```ts
await sdk.switchSession()            // create and switch to a new session; pass an id to switch to it
await sdk.listSessions()             // list sessions
await sdk.deleteSession(id)
await sdk.exportSession(id)          // export as JSON
await sdk.importSession(data)        // import (creates a copy; the original is untouched)
sdk.resetSession()                   // reset to a fresh session
```

**Data safety**: if stored content can't be read while restoring a session (storage not ready, corrupted record), the SDK continues under a *new* session id and leaves the original conversation untouched; once storage recovers, `switchSession(originalId)` switches back.

**Storage reliability (4.34+)**:

- Options: `storage: { backend, opTimeoutMs?, flushTimeoutMs?, maxBytes?, maxBytesPerSession?, debounceMs?, evictionWatermark? }`. `opTimeoutMs` bounds each logical operation (`commit`/`load`/`createSession`/`updateTitle`/`deleteSession`/`scan`; default 10000, 0 disables); `flushTimeoutMs` is the caller wait cap for flush (default 5000).
- Waiting for persistence: `await sdk.flushStorage({ timeoutMs?, sync?, syncTimeoutMs? })`. Default waits for local pending + in-flight commits (never re-submits, never rejects; timeouts are reported via events); `sync: true` uses a separate bounded budget to drain the composite backend's remote mirror queue (under server-sync the same budget runs local flush → pull-merge → push-drain, i.e. a full bidirectional sync). After headless `stream()`: `sdk.afterRound(); await sdk.flushStorage()`.
- Status and events: `sdk.inspect().storage` → `{ backend, sync, degraded, pendingSync, lastError?, lastErrorAt?, lastSyncAt? }` (O(1)); server-sync adds `remoteAvailable?/lastPullAt?/syncConflicts?/cacheBytes?/cacheLimit?`. `sdk.on(cb)`/`onEvent` receives `{ type: 'storage', event }` (`write_failed` / `degraded` / `evicted` / `quota`; high-frequency `flush` is not forwarded); `debugLogs` records `storage_*` stages (server-sync conflicts use `storage_sync_conflict`).
- Local-first with remote mirror: pass a composite backend as `storage.backend` (local stays primary and the mirror runs asynchronously; a missing local session is restored from the mirror only via explicit `session.id` / `switchSession(id)`; `listSessions` reads local only):

```ts
import { createChatSdk, createSyncedBackend } from 'page-agent-sdk'

createChatSdk({
  id: 'editor',
  storage: {
    dbName: 'my-app',
    backend: createSyncedBackend({
      primary: 'indexed',                 // built-in type or a custom StorageBackend
      mirror: myRemoteBackend,            // implements get/set/del/scan/clearPrefix
      dbName: 'my-app',
      fallbackTimeoutMs: 3000,
    }),
    opTimeoutMs: 10000,
  },
})
```

- **Server-backup sync (4.35+; local ≈ memory cache, server ≈ disk)**: writes land locally first and return immediately; startup/recovery merges with the server bidirectionally by version. With an empty local cache (new device / cleared cache), startup pulls the server into the local cache before reading (`listSessions`/`autoResume` can discover existing server sessions). When the server is unreachable, the local cache keeps working and pending writes queue up; on reconnect they sync automatically. The entry point has no strategy knobs (only `server`, optional `cache`/`dbName`):

```ts
import { createChatSdk, createServerSyncStorage, createHttpStorageBackend } from 'page-agent-sdk'

// 1) Local-first cache + server backup (cache defaults to 'indexed'; also 'local' | 'session' | 'memory' | custom StorageBackend)
createChatSdk({
  id: 'editor',
  storage: createServerSyncStorage({
    server: { baseUrl: '/api/server-memory' }, // or 'http://...' or a StorageBackend instance from your backend SDK
    dbName: 'my-app',
  }),
})

// 2) No local cache at all — direct to server (server is the only store; no queue/envelopes; failures use primary write_failed)
createChatSdk({
  id: 'editor',
  storage: { backend: createHttpStorageBackend({ baseUrl: '/api/server-memory' }) },
})
```

  - **Version guard / no resurrection**: every record is stored as `{__pgSync:1,value,version,updatedAt,writer,deleted?}`; comparison is `updatedAt > version > tombstone > writer`. An older server version never overwrites newer local memory; a newer server version is adopted (`lastPullAt` updates). `deleteSession`/`clearPrefix` write persistent deletion watermarks so deletions don't resurrect across offline/multiple clients. Local writes persist a pending queue and push in the background (80ms debounce + exponential backoff); retry recovery pulls + pushes.
  - **Cache capacity management**: the local cache is disposable, so it has a budget — `indexed` 50MB / `local` 4MB / `memory` unlimited by default. Above 90% it LRU-evicts the oldest idle complete sessions down to ≤70% based on `lastAccessed`; eviction only removes local cache (never server data, never writes a watermark). Sessions with pending writes, the most recently active session, and reserved keys are never evicted. Quota errors evict idle sessions and retry first; if still failing, errors are recorded without breaking startup. Oversized single sessions are not cached — loaded on demand online, with an explicit cache-miss error offline (never mistreated as an empty session). `localStorage` is only ~5MB; prefer the default `indexed`.
  - **flush and status**: `await sdk.flushStorage({ sync: true })` runs local flush → pull-merge → push-drain within `syncTimeoutMs` (default 5000, bounded and never rejects). When a pull adopts remote updates the live session middleware is not hot-updated — compare `inspect().storage.lastPullAt` before/after and reload or `switchSession` when it changes. Status adds `remoteAvailable/lastPullAt/syncConflicts/cacheBytes/cacheLimit`.
  - **Server file example**: `examples/node/server-file-storage.mjs` is a zero-dependency JSON-file server (`get/set/del/scan/clearPrefix` + atomic `ifNewer` conditional write); Vite dev mounts it at `/api/server-memory` (file `local/server-memory.json`). It can also run standalone with `node examples/node/server-file-storage.mjs` (default port 3100; `baseUrl: 'http://localhost:3100/api/server-memory'`). It is for local demos only: single-file serial write chain, CORS `*`, no auth. For production, replace it with a database conditional write (`UPDATE ... WHERE` / transaction) + auth. Legacy prototype `__memsync` cache data is incompatible — clear old cache when upgrading the demo.
  - **Trade-offs**: `cache:'memory'` keeps the cache only for the current page session (reload loses local cache and pending queue; the server refills it); direct no-cache mode has no offline queue or version merge; persistent cache + server backup is the recommended default. No CRDT/version vectors — extreme clock skew and no-CAS backends are best-effort.

**Several AIs on one page**: a different `id` per `createChatSdk` keeps them isolated (data, history, tools). To let several dialogs share one AI, use the same `id` plus `shareContext: true`.

**Skills created by the user in the dialog** are persisted separately (IndexedDB by default), independent of `storage`: `skillStorage: { id: 'shared' }` shares them across pages, `skillStorage: false` turns it off.

---

## 11. Unattended runs and batching

```ts
createChatSdk({
  capabilities: { automation: true },
  checkpoint: true,         // required: per-task checkpoints and rollback after a fatal error both depend on it
  tokenBudget: 200000,      // token cap per run
  timeBudgetMs: 10 * 60_000,
})

const results = await sdk.batch(['Clean up expired campaigns', 'Add default covers to articles'], (p) => console.log(p))
```

Batch tasks run one by one. With `checkpoint` enabled, a checkpoint is saved before each task; one failure doesn't affect the others. The automatic rollback-retry in `send()` also needs `checkpoint`; pass the retry count per call: `send(message, { maxAutoRetries: 2 })`. Without `checkpoint`, neither happens.

For unattended runs, turn off or automate everything that needs a click: write approval (`approval`), conflict handling (`conflictPolicy: 'overwrite'`), asking first (`humanConfirm: false`).

---

## 12. Image input

Users can pick images with 📎, drag them in, or paste screenshots. The SDK compresses them automatically (long edge up to 1568px, up to 4 per turn, over 20MB rejected).

| Your model | What to do |
|---|---|
| Multimodal (gpt-4o, Claude, qwen-vl, …) | Nothing to configure; images go straight to the model. For models missing from the built-in table declare `llm.vision: true` |
| Text-only | Configure `images.describe` so each image is turned into a text description first: `images: { describe: async (image, { text }) => describeImage(image) }` |
| Neither | Sending fails with a clear error; the image is never dropped silently |

`images.upload: async (dataUri) => uploadToOss(dataUri)`: upload images to your own storage in exchange for https URLs — useful when images must be referenced for a long time.

---

## 13. UI customization

| `dialog` field | Effect |
|---|---|
| `title` / `placeholder` | Dialog title, input placeholder |
| `theme` | `'dark'` (default) / `'light'` |
| `icons` | Replace icons individually (emoji, text or HTML snippets), e.g. `{ header: '🦈', assistantAvatar: '🛰️' }` |
| `drawer` | Drawer mode (floating panel, outside the page layout). Reopen with `sdk.show()` after closing — history is kept; `drawerWidth` sets the width (default 420) |
| `drawerHidden` | With `true` the dialog is hidden after mount and appears on `sdk.show()` (for "open on button click") |
| `quickActions` | Shortcut chips above the input: `[{ label: 'Add a card', prompt: 'Add a card' }]` |
| `autoQuote` / `selectionMenu` | Quote-to-ask (see 7.2) |
| `sessionTransfer` | Shows "export / import session" in the history panel |
| `headerLabels` | Text labels on buttons when wide enough (default on) |
| `sections` | Choose which sections are shown |

**Language and texts**:

```ts
i18n: {
  locale: 'en-US',                                   // 'zh-CN' (default) / 'en-US'
  messages: { statusDone: 'Done ✔' },                 // override built-in texts one by one
}
```

**`locale` also drives model-visible text**: besides UI strings, the default system prompt and autoTitle, built-in tool descriptions, capability usage hints (usageHints) and gate/feedback prompts follow `locale` — `'zh-CN'` (default) keeps the original text byte-for-byte, `'en-US'` switches them to English; `messages` only overrides UI strings.

**Fully custom UI**: with `ui: false`, drive it with `sdk.messages` and `sdk.send()` / `sdk.stream()`; or reuse the exported `ChatDialog`, `useChat`, `DebugDrawer` and other Vue components.

---

## 14. Runtime API reference

| Group | API |
|---|---|
| Lifecycle | `mount(container?)` · `unmount()` · `show()` · `hide()` |
| Sending | `send(text, options?)` · `stream(messages, onEvent, signal?)` · `batch(tasks, onProgress?)` |
| Reading state | `messages` (reactive array) · `sessionId` · `sessions` · `usage` · `pendingConflict` |
| Sessions | `switchSession(id?)` · `listSessions()` · `deleteSession(id)` · `resetSession()` · `exportSession(id)` · `importSession(data)` |
| Rollback | `restoreLastCheckpoint()` · `listCheckpoints()` |
| Data | `setData(config)` · `getData()` |
| Tools & capabilities | `setTools()` · `addTool()` · `removeTool()` · `setLlm()` · `setMemory()` · `setSkills()` · `setSubagents()` · `addSubagent()` · `removeSubagent()` |
| Focus | `setFocus()` · `addFocus()` · `removeFocus()` · `clearFocus()` · `getFocuses()` |
| Skills | `addSkill()` · `removeSkill()` · `listUserSkills()` · `getUserSkill()` |
| Page cooperation | `notifyHostChange()` · `setQuote()` · `clearQuote()` · `resolveProposal()` · `resolveAction()` · `resolveConflict()` |
| Observability | `hook(handler)` · `inspect()` · `inspectContext()` · `debugLogs` · `exportDiagnostics()` |

`stream()` does not persist automatically: in a custom UI using streaming, call `sdk.afterRound()` after each turn and `await sdk.flushStorage()` when you need confirmation (`send()` does it for you).

---

## 15. Events and debugging

### 15.1 Subscribing to events

```ts
createChatSdk({
  onEvent: (e) => {
    if (e.type === 'text') ui.append(e.delta)               // streaming text
    if (e.type === 'tool_result') console.log(e.name, e.status)
    if (e.type === 'error') showError(e.message, e.code)
  },
})

// Or subscribe at runtime; returns an unsubscribe function
const off = sdk.hook(handler)
off()
```

| Event | Meaning |
|---|---|
| `round_start` | A new model call round begins |
| `reasoning` / `text` | Streaming increments (`delta`) of reasoning / reply text |
| `tool_call` / `tool_result` | Tool call and result (`name`, `args`, `status`) |
| `subagent` | Sub-agent activity (reasoning, tool calls) |
| `done` | Turn finished (`content` is the full reply) |
| `data_change` | Data was modified |
| `message_update` | The message array changed |
| `usage` | Token usage |
| `error` | Something went wrong. `severity`: `recoverable` (fed back for self-correction) / `observable` (recorded only) / `fatal` (aborts); `code` is a machine-readable error code |
| `conflict` | Optimistic-lock conflict (including auto-resolved ones) |
| `context_trimmed` | In-memory history was trimmed; carries the dropped turns (archive them if you like) |
| `session_restored` | A previous session was restored |
| `proposal_*` / `action_resolved` / `approval_resolved` | Outcomes of proposals, actions and approvals |

Streaming increments such as `reasoning` and `text` only appear in streaming mode.

### 15.2 Debugging

```ts
createChatSdk({ debug: true /* , ... */ })     // adds the debug entry to the dialog
```

| Means | Purpose |
|---|---|
| Debug drawer | See the prompt sent each round, every tool call's arguments and results, context breakdown, sub-agent activity |
| `sdk.inspect()` | Current state in one object: tools, middleware, system prompt, compression config, counters |
| `sdk.debugLogs` | Log array; filter by `type` and `data.stage` yourself |
| `sdk.exportDiagnostics()` | Export a diagnostics report as JSON (redacted) to hand to someone else |

### 15.3 Regression check before upgrading: run your scenario against the real model

A green SDK test suite doesn't prove your business scenario survives an upgrade. Run a fixed scenario against the real model and compare tokens and tool calls:

```ts
import { createEvalHarness, diffReport } from 'page-agent-sdk'

const harness = createEvalHarness({ sdk })
await sdk.send('Make the main title red and add a promo card')
await harness.waitForIdle()                    // wait until the AI has really finished (logs quiet, no sub-agent running)
const report = harness.collectReport()         // { at, messageCount, toolCount, usage }
const verdict = diffReport(report.usage, baselineUsage)

if (verdict.status === 'worse') { /* suspected regression: tokens or tool calls grew noticeably — hold the upgrade */ }
```

`baselineUsage` is the `report.usage` you saved from the last satisfying run. Thresholds: tokens must exceed ±15% and ±2000, tool calls must differ by 3 or more, to count as a change (avoids false alarms on small numbers). Sending messages and asserting business results stay in your own test framework; this only waits, collects and compares. Runnable example: `examples/eval-demo`.

---

## 16. Running in Node.js

The same SDK can act as a backend agent on the server:

```ts
import { createChatSdk, defineTool, z } from 'page-agent-sdk/headless'

const add = defineTool({
  name: 'add', description: 'Add two numbers',
  schema: z.object({ a: z.number(), b: z.number() }),
  handler: ({ a, b }) => `${a + b}`,
})

const sdk = createChatSdk({
  ui: false,
  id: 'server-agent',
  storage: false,
  llm: { apiKey: process.env.AI_API_KEY, baseUrl: process.env.AI_BASE_URL, model: process.env.AI_MODEL },
  systemPrompt: 'You are a calculator assistant. Use the add tool.',
  tools: [add],
})
await sdk.mount()
console.log(await sdk.send('What is 3 plus 5?'))
```

Available on the server: custom tools, sub-agents, self-verification, workspace, context compression, MCP (http / sse / websocket). Not available: the dialog UI, `eval_script` (needs Web Worker), browser local storage (use memory or a custom backend).

---

## 17. Remote MCP

```ts
mcp: [{
  transport: 'http',                       // 'http' | 'sse' | 'websocket'
  url: 'https://your-mcp.example/mcp',
  name: 'knowledge',                        // optional, for identification
  requestInit: { headers: { Authorization: 'Bearer ...' } },
}]
```

Once connected, the server's tools join the AI's tool pool automatically. Servers connect independently — one failing doesn't affect the others. Handshake defaults to 15s and each tool call to 60s (`timeoutMs` / `callTimeoutMs`). Only remote transports are supported in the browser.

---

## 18. Full options reference

### `createChatSdk(options)`

| Option | Default | Meaning |
|---|---|---|
| `container` | — | Mount point (selector or element). May also be passed to `mount()` |
| `llm` | **required** | Model config or model instance |
| `id` | random | Instance id. Used for isolation and restore; pass a stable value |
| `ui` | `true` | `false` renders no built-in dialog |
| `systemPrompt` | built-in default | The AI's identity and business rules |
| `appendReliableWriteRules` | `true` | Whether to append write rules to a custom `systemPrompt` (not appended when data ops are off) |
| `augmentSystem` | — | Dynamic system text each turn (must be idempotent) |
| `data` | — | `{ schema, bind, description?, resources? }` |
| `tools` / `skills` / `memory` | `[]` / `[]` / — | Custom tools, skills, standing notes |
| `actions` | — | Host actions |
| `permissions` | — | Path read/write permission rules |
| `middleware` | `[]` | Custom middleware |
| `capabilities` | see below | Capability switches |
| `approval` / `humanConfirm` | — / `true` | Approve before writing / the AI asks first |
| `conflictWatchFields` / `conflictPolicy` | — / `'ask'` | Optimistic locking / conflict strategy |
| `checkpoint` | off | Session-level checkpoints |
| `proposals` / `images` | — | Content proposals / image input |
| `subagent` / `subagents` | — | Delegation settings / declared sub-agents |
| `mcp` | — | Remote MCP servers |
| `storage` / `session` / `skillStorage` | `'memory'` / — / IndexedDB by default | Persistence |
| `shareContext` | `false` | Instances with the same `id` share one AI |
| `contextWindow` / `maxOutputTokens` | per model | Model window and output limit |
| `contextPreset` / `contextOptions` | `'auto'` / — | Context compression preset and fine-tuning |
| `summaryLlm` / `titleLlm` / `autoTitle` | main model / main model / `true` | Summary model / title model / automatic titles |
| `maxToolRounds` | `30` | Max tool rounds per run |
| `maxParallelTools` | `1` | Tool calls executed in parallel per round |
| `maxSnapshots` | `20` | Data snapshots kept. Lower it for very large data (several hundred KB+) to save memory |
| `maxMemoryRounds` | `30` | Conversation turns kept in memory |
| `maxRetries` | `2` | Retries for failed model calls |
| `streamStallMs` / `streamMaxDurationMs` | `90000` / `1800000` | How long a stalled stream may idle / total limit for one generation |
| `toolTimeoutMs` | `120000` | Timeout for custom tools |
| `tokenBudget` / `roundTokenBudget` / `timeBudgetMs` / `maxAutoRetries` | — / — / — / `1` | Automation budgets and recovery |
| `vfs` | 8MB total | Workspace capacity: `{ initialFiles?, maxBytes?, poolBytes? }` |
| `schemaHint` | `{ maxKeys: 15, maxChars: 4000 }` | Thresholds above which a huge schema is shown as a top-level overview |
| `dialog` / `i18n` | — | UI config / language and texts |
| `hostWatch` / `screenshot` | — | Auto-notify on route change / screenshot rendering customization |
| `onEvent` / `onAudit` | — | Event callback / data-change audit callback |
| `streaming` | `true` | Stream output or not |
| `debug` | `false` | Enable debug logging and the debug drawer |

### `capabilities`

On by default: `dataOps` (data tools), `fetch` (fetch documents), `planning` (task planning), `skills`, `vfs`, `summarization` (compression), `memory`, `subagent`, `focus`, `workingMemory`, `missionAnchor`, `contextInspector`, `inspectEnv`.

Off by default, turn on when needed: `verify` (self-check after writing), `domInspect` (read the page), `domEdit` (edit page elements; requires `domInspect` too), `pageContext`, `automation` (unattended), `agentCompression`, `draftWrite` (build very large JSON in chunks).

Turning off unneeded capabilities saves tokens.

---

## 19. Environment variables

Only the repo's demo pages use them (`.env`, prefix `VITE_`). When integrating into your own project, pass everything explicitly to `createChatSdk({...})` — no environment variables are needed.

| Variable | Meaning |
|---|---|
| `VITE_AI_API_KEY` / `VITE_AI_BASE_URL` / `VITE_AI_MODEL` | Model key, endpoint, name |
| `VITE_AI_TEMPERATURE` / `VITE_AI_MAX_TOKENS` | Temperature, output limit |
| `VITE_AI_SYSTEM_PROMPT` | System prompt; must be a single line |

Keep credentials in your local `.env` only; never commit them.

---

## 20. FAQ

**The conversation is gone after a reload?**
Persistence is off. Pass `storage: 'indexed'` and a stable `id`.

**Startup error "context window below minimum"?**
The model's window is below 200K, or the model isn't in the built-in table and was treated as small-window. Use a larger-window model or declare `contextWindow` in `llm`.

**The AI can't change a field?**
Most likely the value fails schema validation. Check the `write` result in the debug drawer — the error names the field and what was expected. It could also be a `freeze` field, outside the focus, or not in the schema.

**AI output gets truncated on big JSON?**
Have the AI use incremental `patch` instead of resending everything; raise `llm.maxTokens`; set temperature around 0.3.

**The AI says it's done but the page didn't change?**
Check the tool calls in the debug drawer first: was the write rejected by validation, or did it land on another path? A pending write approval waiting for a click looks the same.

**The model returns 400 mentioning tool_call?**
If you build tool result messages yourself in custom middleware, use the snake_case field name `tool_call_id`.

**How do I turn off a built-in capability?**
`capabilities: { planning: false /* , ... */ }`. Note: with `vfs` off, large results are truncated instead of offloaded; with `summarization` off, long chats are not compressed.

**Want the dialog only after a button click?**
`dialog: { drawer: true, drawerHidden: true }` keeps it invisible after mount; call `sdk.show()` in the button handler.

**Do several AIs on one page mix up their data?**
No, as long as each has a different `id`.

---

## 21. Complete examples

### 21.1 Medium: data + custom tool + skill + persistence

```ts
import { createChatSdk, defineTool, defineSkill, z } from 'page-agent-sdk'

const searchProduct = defineTool({
  name: 'search_product',
  description: 'Search the product catalog, return matching products',
  schema: z.object({ keyword: z.string() }),
  handler: ({ keyword }) => fetch(`/api/search?q=${encodeURIComponent(keyword)}`).then((r) => r.json()),
})

const sdk = createChatSdk({
  container: '#chat',
  id: 'shop-editor',
  storage: 'indexed',
  llm: { apiKey, baseUrl, model: 'deepseek-v4-flash', temperature: 0.3 },
  systemPrompt: 'You are a shop page editor assistant. Field meanings are in the style-guide skill.',
  data: {
    schema: z.object({ components: z.array(z.any()) }),
    bind: { components: [] },
    description: 'Page component tree',
  },
  tools: [searchProduct],
  skills: [defineSkill({ name: 'style-guide', description: 'Design rules: colors, spacing, component usage', doc: 'https://host/style.md' })],
  memory: 'Reply in English; show prices with ¥.',
  approval: { tools: ['write'] },
  checkpoint: true,
})
await sdk.mount()
```

### 21.2 Full: sub-agent + separate summary model + self-check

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
    description: 'Page components',
  },
  subagents: [createHtmlSubagent()],                 // generate HTML components
  capabilities: { verify: true },                    // self-check before returning
  verify: { maxAttempts: 2 },
  summaryLlm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },
  contextPreset: 'complex',
  approval: { tools: ['write'] },
  checkpoint: true,
}).mount()
```

### 21.3 Custom UI

```ts
import { createChatSdk } from 'page-agent-sdk/headless'

const sdk = createChatSdk({ ui: false, id: 'my-agent', llm, data })
await sdk.mount()
await sdk.send('Add a submit button')

sdk.messages      // reactive array; render it directly in your UI
```

For streaming use `sdk.stream(messages, onEvent)`; you can also reuse the exported `ChatDialog` and `useChat`.
