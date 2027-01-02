# createChatSdk options — what each does & when to use

Full reference for `createChatSdk(options)`. Grouped by purpose. Required: `llm`. Everything else is optional with sane defaults.

## LLM & identity

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `llm` | `LLMConfig \| BaseChatModel` | — (required) | The model. `LLMConfig = { apiKey, baseUrl, model, temperature?, maxTokens? }` (OpenAI-compatible; DeepSeek default). Or pass any LangChain `BaseChatModel` (e.g. `ChatAnthropic`, install its peerDep). |
| `systemPrompt` | `string` | built-in default (JSON-operation assistant + reliable write rules) | Agent identity/instructions. Inject here, not hardcoded. Keep single-line in `.env` (`VITE_AI_SYSTEM_PROMPT`). If omitted, a built-in default is used (JSON-operation assistant + `systemPromptHelpers.reliableWriteRules`); passing your own fully overrides it. |
| `appendReliableWriteRules` | `boolean` | `true` | When `true` (default) and a custom `systemPrompt` is set, auto-append `systemPromptHelpers.reliableWriteRules` to it with a `---` separator (clearly distinguishes user content from SDK-appended write rules; avoids forgetting the write rules). Set `false` to disable. No effect when `systemPrompt` is omitted (default prompt already includes them). |
| `augmentSystem` | `(ctx:{state,data?}) => string \| undefined` | — | Dynamic system-prompt injection hook. Called each turn; return a string to inject as a segment, or `undefined` to skip. Callback errors degrade to skip (no crash). `ctx.data` is taken from `liveData()` each turn (auto-syncs after `setData`), so you can compute dynamic component descriptions / partial schema hints from current runtime state. Segment is placed after built-in segments (base/dataHint/usageHints/.../subagents) and before user `middleware`. Not set = current behavior (no segment). See `doc/system-prompt.md` §B6. |
| `id` | `string` | random + warn | Stable agent id for multi-agent isolation & persistence. **Must pass a stable value** if you use `storage` or run multiple agents on one page. |

## UI & mounting

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `container` | `string \| HTMLElement` | — | Where the built-in dialog mounts. Required when `ui !== false`. |
| `ui` | `boolean \| 'default'` | `true` | `false` = headless (no built-in dialog; you build UI from `sdk.messages` + `sdk.send`). `'default'` = built-in `ChatDialog`. |
| `streaming` | `boolean` | `true` | Stream tokens live. `false` = wait for full reply. Headless `sdk.send` always uses invoke (no stream events, but data/message/error still fire). |
| `dialog` | `DialogConfig` | — | Grouped dialog UI config (recommended form). See `DialogConfig` fields below. |

### `DialogConfig` fields

| Field | Type | Default | Purpose / when |
|---|---|---|---|
| `title` | `string` | — | Dialog title (cosmetic). |
| `placeholder` | `string` | — | Input placeholder (cosmetic). |
| `drawer` | `boolean` | `false` | Drawer mode: ChatDialog slides in from the right + mask + close button (replaces the collapse arrow). Default `false` (inline, fills container). |
| `drawerWidth` | `number \| string` | `420` | Drawer mode width (pixels or CSS string, e.g. `500` / `'500px'` / `'40vw'`). Only effective when `drawer: true`. Inline mode width is determined by `container`. |
| `drawerHidden` | `boolean` | `false` | Drawer mode hidden by default (not shown after `mount`; requires `sdk.show()` to display): for "click button to show chatbox" scenarios. Only effective when `drawer: true`. |
| `inputRows` | `number` | `2` | Input box rows (visible height). `1` = single row; `2` = 2-row initial height, auto-expands up to max-height:100px; `>2` = taller initial height. |
| `onClose` | `() => void` | — | Drawer mode close callback (called when mask/close button clicked). Default: `hide()` in drawer mode (keeps agent/history/in-flight generation), `unmount()` otherwise. Pass this to sync external mount state. |

## Data operation (the core)

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `data` | `DataConfig` | — | Declare the single main data object: `{ schema, bind, description? }`. `schema` = zod (write validation + field `.describe()` auto-injected into prompt + ZodObject top-level keys auto-whitelist); `bind` = reactive/plain object (tools read/write directly, no `window`); `description` = optional data purpose. **This is the key integration step.** |
| `maxSnapshots` | `number` | 20 | Snapshot stack depth for `restore_data` (per-path snapshots auto-stored before set/edit/delete). |
| `permissions` | `PermissionRule[]` | off | Scope whitelist (first-match-wins) for fine-grained per-jsonPath/tool rules. Default off (all schema-declared fields writable). |
| `toolMode` | `'simple' \| 'advanced' \| 'minimal'` | `simple` | `simple` = high-level `read`/`write` + query/search/eval/snapshot (hides low-level get/set/edit/delete); `advanced` = all tools; `minimal` = only `read`/`write`. |
| `interceptors` | `{ read?, write?, input?, output? }` | — | `read(value)` desensitize/derive (changes only what LLM sees); `write(payload, current)` transform/audit/reject (return `{error}`); `input`/`output` for message-level interception. |
| `autoLock` | `boolean` | `true` | Auto optimistic lock: `write` compares LLM's last `read` hash with current; mismatch → `VERSION_CONFLICT` (or human resolution via `onConflict`). |

`DataConfig = { schema: z.ZodType; bind: any; description?: string }`. `bind` is any object — reactive (Vue auto-refresh) or plain (use `onEvent('data_change')` to re-render). Field `.describe()` text on `schema` is auto-extracted and injected into the system prompt so the LLM knows each field's purpose.

## Tools, skills, memory

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `tools` | `Tool[]` | `[]` | Custom tools beyond built-ins. Use `defineTool({ name, description, schema, handler })`. |
| `skills` | `SkillSpec[]` | `[]` | Progressive-disclosure skills (`defineSkill({ name, description, prompt }`) loaded on demand by the agent. |
| `skillStorage` | `SkillStoreConfig \| false` | `{ backend: 'indexed' }` | **User-created skill independent persistence** (separate from `storage`). Default indexedDB (persists even when `storage: false`); `false` disables persistence (current session only). `id` manually specifies the same id to share skills across pages/agents; omit for per-agent isolation. |
| `memory` | `string` | — | AGENTS.md-style persistent instructions injected into every prompt (project conventions, hard rules). |
| `middleware` | `Middleware[]` | `[]` | Custom middleware appended after built-ins. 8 hooks: `beforeAgent`/`wrapModelCall`/`beforeModel`/`afterModel`/`wrapToolCall`/`afterAgent`/`beforeReturn` + `augmentPrompt`/`compressInput`/`tools`. For interception, instrumentation, prompt enhancement. |

## Capabilities (turn built-ins on/off)

`capabilities: { ... }` — default all `true` except `verify`. Set `false` to drop unused built-ins (saves tokens/size).

| Flag | Off when... |
|---|---|
| `dataOps` | Pure research agent, no data edits (also drops data tools from subagents). |
| `fetch` | No web fetching needed. ⚠️ turning off `dataOps` also strips subagent data tools. |
| `planning` | Don't want `write_todos` planning. |
| `skills` | Don't want progressive skill loading. |
| `vfs` | No in-memory workspace; ⚠️ large tool results then truncate instead of offloading. |
| `summarization` | No context compression; ⚠️ long sessions grow unbounded. |
| `memory` | No persistent instructions. |
| `subagent` | No `spawn_agent`/`spawn_agents` delegation. |
| `verify` (reverse) | **Off by default**; `true` enables write-back self-check before the agent returns (costs tokens). |

## Robustness & limits

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `maxRetries` | `number` | 2 | Model call retries on network/429/5xx (exponential backoff). 4xx & abort don't retry. |
| `maxParallelTools` | `number` | 1 | Same-round tool concurrency. `>1` is faster but watch stateful middleware (todos counts). |
| `maxToolRounds` | `number` | — | Cap agent tool rounds (safety against loops). |
| `maxMemoryRounds` | `number` | 30 | In-memory dialog rounds cap; oldest compressed to a summary system message (OOM guard). `0` disables. |
| `contextWindow` / `maxOutputTokens` | `number` | by model name | Override model context/output token limits (affects offload threshold & compression trigger). |
| `debug` | `boolean` | `false` | Verbose logging / DebugDrawer. |

## Context compression

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `contextPreset` | `'auto'\|'conservative'\|'aggressive'` | `auto` | `conservative` = save cost; `aggressive` = save context. `contextOptions` fine-tunes further. |
| `contextOptions` | `object` | — | Detailed compression params (overrides preset). `false` disables compression. Key fields: `windowRounds`, `summaryThresholdRounds`, `contextWindow`, `summaryThresholdRatio`, `windowRatio`, `enableRecall`, `recallTopK`, `enableLLMSummary`, `preserveLastToolResults` (default `['describe_data','read']` — keep these tools' result summaries in the compressed summary so field descriptions survive compression; set `[]` to disable). `getRegisteredData` is injected internally by the SDK (from `sdk.getData`) to embed a live data description in the summary — no need to set it manually. |
| `summaryLlm` | `BaseChatModel \| LLMConfig` | main `llm` | Use a cheaper/faster model for summarization. |
| `summaryTemperature` | `number` | 0.3 | Summary model temperature. |
| `summaryMaxTokens` | `number` | 2048 | Summary output cap. |
| `summaryTimeoutMs` | `number` | 15000 | On timeout, fall back to index-based summary (no failure). |

## Subagent (delegation)

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `subagent` | `object` | enabled | `{ enabled?, allowedTools?, systemPrompt?, temperature?, maxTokens?, skills?, llm?, maxDepth?, maxParallel? }`. `maxDepth` (1) physically cuts recursion. Subagents get a read-only tool subset (no spawn). |
| `subagents` | `SubagentConfig[]` | `[]` | Pre-declared named subagents → each auto-generates a `use_<id>({ task })` delegation tool (Claude-Code style). Fixed roles (research/review) vs ad-hoc `spawn_agent`. Pass `[]` (empty array) to enable the `SubagentsController` for runtime `addSubagent`/`removeSubagent`/`setSubagents` (initial no subagents, add dynamically later). |

## Verify (self-check before return)

`capabilities.verify: true` enables. `verify: { check?, maxAttempts?, adversarial? }`:
- `check` omitted → default `createWriteBackCheck()` (scans all writes, reads back from `data.bind` + schema-validates; skips legitimately-rejected writes). Read-back root auto-bound to `data.bind` (adapts to `sdk.setData` runtime swap).
- custom `check: async ({ messages, state }) => ({ ok, feedback? })` — return **actionable** feedback.
- `adversarial: true` → after check passes, spawn a read-only "refuter" subagent (costs extra rounds; for semantically complex cases).
- `maxAttempts` (default 2) caps self-correction loops.

## Approval (human-in-the-loop)

`approval: { tools?, confirm?, ... }` — human confirms before tool execution. Default off; passing `approval` enables. Headless integrators listen for `approval_request` (NOT forwarded via `onEvent`/`hook`) to build their own confirm UI.

## Checkpoint (session rollback)

`checkpoint: true \| { maxCheckpoints?, auto? }` — per-round snapshot of (messages + main data bind + vfs + todos). Read-back/restore auto-bound to `data.bind` via `getData` (adapts to `sdk.setData` runtime swap; in-place restore preserves reactive refs). `restoreLastCheckpoint()` / LLM tool `restore_last_checkpoint` / UI button. Distinct from dataOps per-path snapshots (checkpoint = whole-session rollback).

## Persistence (storage)

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `storage` | `'indexed'\|'session'\|'local'\|'memory'\| StorageConfig \| false` | `false` (off) | Off by default; assign to enable. Persists messages/vfs/todos/memory (NOT `bind` — it may contain non-serializable content; store & re-inject via `sdk.setData`). Auto-degrades to memory if backend unavailable (private mode / quota). |
| `session` | `SessionOptions` | — | Session control (resume by id, etc.). |
| `shareContext` | `boolean` | `false` | `true` → multiple `createChatSdk` with same `id` share one `AgentCore` (same agent, multiple dialog views on a page; shares `data.bind` too). |

**Storage sub-options & sync entry points (4.34/4.35+)**:

- `storage: { backend, dbName, maxBytes, maxBytesPerSession, debounceMs, opTimeoutMs, flushTimeoutMs, evictionWatermark }` — `opTimeoutMs` bounds each logical storage op (default 10000); `flushTimeoutMs` is the flush caller wait cap (default 5000).
- `sdk.flushStorage({ sync?, timeoutMs?, syncTimeoutMs? })` — waits for local pending + in-flight commits (never rejects). `sync: true` drains the remote side within `syncTimeoutMs` (default 5000): for `createSyncedBackend` it drains the mirror queue; for `createServerSyncStorage` it runs local flush → pull-merge → push-drain (bidirectional).
- `sdk.inspect().storage` → `{ backend, sync, degraded, pendingSync, lastError?, lastErrorAt?, lastSyncAt? }`; server-backup-sync also reports `remoteAvailable?/lastPullAt?/syncConflicts?/cacheBytes?/cacheLimit?`.
- `createSyncedBackend({ primary, mirror, dbName?, fallbackRead?, fallbackTimeoutMs?, mirrorTimeoutMs?, onEvent? })` — local-first composite: local primary is written first, mirror runs in the background with a lightweight queue/tombstones; explicit `session.id`/`switchSession(id)` can fall back to the mirror. Legacy/local-first semantics are unchanged in 4.35.
- `createServerSyncStorage({ server, cache?, dbName? })` — fixed-flow local-cache (≈ memory) + server-backup (≈ disk) bidirectional version sync for 4.35+: no strategy/timeout/retry options; `server` accepts a `StorageBackend`, a `baseUrl` string, or `{ baseUrl, headers?, fetch? }`; `cache` defaults to `'indexed'` (`'local'`/`'session'`/`'memory'`/custom backend); empty cache pulls the server before reading, writes go local first with a persisted pending queue and background retry, and `lastPullAt` changes after a pull that adopted remote updates (host decides to reload/switchSession). Local cache has capacity management (indexed 50MB / local 4MB / memory unlimited; LRU evicts idle sessions, protects pending/recent/reserved keys). Do **not** mix local-first and server-backup clients on the same server namespace; prototype `__memsync` local data is not compatible.
- No local cache at all: `storage: { backend: createHttpStorageBackend({ baseUrl }) }` talks directly to the HTTP KV contract (`GET/PUT/DELETE /kv`, `POST /scan`, `POST /clear-prefix`; `PUT /kv {ifNewer:true}` optional CAS); failures surface as primary `write_failed`, with no offline queue or version guard. `examples/node/server-file-storage.mjs` implements this contract for local demos only (single-file serial chain, CORS `*`, no auth; replace with DB conditional writes + auth in production).

## MCP (external tools)

`mcp: [{ transport: 'http'\|'sse'\|'websocket', url, name?, requestInit? }]` — connect remote MCP servers, dynamically inject their tools (`Promise.allSettled` fault-isolated). Browser only supports remote transports (no stdio). `@modelcontextprotocol/sdk` is an optional peerDep, dynamically imported only when used.

## Events

| Option | Type | Default | Purpose / when |
|---|---|---|---|
| `onEvent` | `(e: SdkEvent) => void` | — | Constructor-time event subscription (single). Replaces polling for host-page reactivity. See [api.md](api.md) for event types. |
| `onAudit` | `(entry) => void` | — | Structured audit callback for data writes (independent of `debug`). Fires on every `set`/`edit`/`delete`/`restore` with `{op, jsonPath, opDetail, timestamp, success, error?}`. For compliance audit / operation tracing. |

Runtime subscription via `sdk.hook(handler) => () => void` (multi-listener, cancellable) — see [api.md](api.md).

## Convenience APIs (export / import / usage / user skills)

| API | Purpose | Notes |
|---|---|---|
| `sdk.exportData()` | Deep copy of main data `bind` (backup/migration) | Returns `null` if dataOps off / no data; mutating return does not affect original bind |
| `sdk.importData(json, opts?)` | Replace `bind` entirely (in-place, preserves reactive ref) | Schema-validated by default → `{ok:false,error}` if invalid; `opts.validate:false` skips; `opts.emit:false` suppresses `data_change` |
| `sdk.usage` | Cumulative token usage `{prompt_tokens, completion_tokens, total_tokens}` | Accumulated per LLM call; per-round detail via `onEvent('usage')` |
| `sdk.addSkill(skill)` | Add a user-created skill at runtime | `skill: { name, description, prompt \| getContent \| doc }`. Auto-merges into the skill list, **persists via independent SkillStore** (default indexedDB, separate from `storage` option — even `storage:false` persists skills), and takes effect next round. Same-name overwrites. Requires `capabilities.skills` (default on) + `skillStorage` not `false` for persistence. |
| `sdk.removeSkill(name)` | Remove a user-created skill by name | Only removes user-created skills (not the ones passed via `skills` option at init). Removes from SkillStore. No-op if not found. |
| `sdk.listUserSkills()` | List names of user-created skills | Returns `string[]` (only user-created, not init-time skills). Useful for UI panels. |
| `sdk.getUserSkill(name)` | Read a user-created skill's detail | Returns `{ name, description, content }` or `undefined` if not found. Used by SkillPanel for editing. |

**User-created skills** are skills added at runtime via `sdk.addSkill` (or via the built-in `SkillPanel` UI component). They are persisted via an **independent SkillStore** (default indexedDB), **separate from the `storage` option** — even when `storage: false` (session persistence off), user skills still persist across refreshes. To **share the same set of user skills across pages/agents**, manually specify the same `skillStorage.id`:

```ts
// Page A
createChatSdk({ id: 'agent-a', skillStorage: { id: 'shared-skills' }, ... })
// Page B (different agent, same skill set)
createChatSdk({ id: 'agent-b', skillStorage: { id: 'shared-skills' }, ... })
```

Without `skillStorage.id`, skills default to per-agent isolation (`agent::{agentId}`). The built-in `ChatDialog` exposes a "Skill Management" button (header) that opens `SkillPanel` — supports create, **edit** (click a skill to load into the form), and delete. Integrators can also `import { SkillPanel }` directly for custom UIs.

## vfs (in-memory workspace)

`vfs: { initialFiles?, maxBytes? }` — `maxBytes` default 8MB; LRU-evicts oldest files on overflow. Tool results > 6000 chars auto-offload to vfs (only preview + `vfs_read`/`vfs_grep` reference kept). Disabling `capabilities.vfs` degrades to truncation.
