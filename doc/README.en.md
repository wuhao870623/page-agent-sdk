# page-agent-sdk Docs

> **[English](./README.en.md)** · **[中文](./README.md)**

Give your web page an AI assistant that edits the page itself: declare the page data structure, and the AI reads and writes it safely through controlled tools.

## Where to start

| You are… | Suggested order |
|---|---|
| New here | [README](../README.md) (5 minutes for the big picture) → [Usage Guide](./usage-guide.en.md), chapters 1–5 |
| Integrating into a project | The matching chapter of the [Usage Guide](./usage-guide.en.md) + a runnable example under `examples/` |
| Integrating with an AI coding tool | The bundled integration skill: `skills/page-agent-sdk-integrate/` (API, options, end-to-end scenarios) |
| Curious about internals | [Architecture](./architecture.md) *(Chinese)* → [Context & compression](./context-management.en.md) → [System prompt composition](./system-prompt.md) *(Chinese)* |
| Maintaining this repo | [CLAUDE.md](../CLAUDE.md) (contracts, conventions, pitfalls) |

## Documentation

| Doc | Contents |
|---|---|
| [Usage Guide](./usage-guide.md) · [EN](./usage-guide.en.md) | **Start here.** 21 task-oriented chapters: install, first steps, data operations, extending the AI, connecting a model, sub-agents, page Q&A, human in the loop, long conversations, persistence, batching, images, UI customization, API reference, events & debugging, Node, MCP, full options, FAQ, complete examples |
| [Architecture](./architecture.md) *(Chinese)* | Internals: layering, ReAct loop, data operations and optimistic locking, conflict handling, context compression, event flow, session restore, sub-agents, MCP (many diagrams) |
| [Context & Compression](./context-management.md) · [EN](./context-management.en.md) | What the context is made of, how offloading and layered compression work, presets |
| [System Prompt Composition](./system-prompt.md) *(Chinese)* | How the system prompt is assembled, segment order, `augmentSystem` hook conventions |
| [Persistence Schema](./persistence-schema.md) · [Context Persistence](./context-persistence.md) *(Chinese)* | Session snapshot fields, when data is written, restore flow |
| [Real-LLM Regression Methodology](./real-llm-regression.md) *(Chinese)* | For maintainers: running real-model regression, idle detection, baseline diffing |
| [Host Upgrade Pack](./editor-upgrade-4.11.md) *(Chinese)* | One-page checklist for integrated hosts upgrading to 4.11 (breaking changes, adoption points) |
| [Comparison with page-agent](./page-agent-architecture-comparison.md) *(Chinese)* | Source-level comparison with Alibaba's `page-agent` and takeaways |
| [Placeholder Protected Read/Write](./placeholder-protected-rw.md) *(Chinese)* | Design doc for field protection (freeze / verbatim) |

## Other sources

- **Runnable examples**: [`../examples/`](../examples/); an index with a suggested reading order is in [`../examples/README.md`](../examples/README.md) *(Chinese)*; minimal framework-agnostic integration in [`../demo/plain.html`](../demo/plain.html)
- **Changelog**: [`../CHANGELOG.md`](../CHANGELOG.md)
- **Behavior specs (source of truth for requirements)**: [`../openspec/specs/`](../openspec/specs/); change proposals and designs in [`../openspec/changes/archive/`](../openspec/changes/archive/)
- **Historical docs**: one-off reports and completed roadmaps are archived under [`./archive/`](./archive/)

## Common commands

```bash
npm run dev      # local dev server; browse the examples
npm run build    # build dist/
npm test         # unit / integration self-tests (4241 assertions, no model needed)
npm run test:e2e     # integration e2e (1436 assertions)
npm run test:browser # browser e2e (198 tests)
```

## Minimal example

```ts
import { createChatSdk } from 'page-agent-sdk'
import { z } from 'zod'

const page = { title: 'New Arrivals', theme: 'light' }

createChatSdk({
  container: '#chat',
  llm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },
  data: {
    schema: z.object({ title: z.string().describe('Page title'), theme: z.enum(['light', 'dark']).describe('Theme') }),
    bind: page,
  },
}).mount()
```
