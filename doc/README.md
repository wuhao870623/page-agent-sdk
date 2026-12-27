# page-agent-sdk 文档

> **[English](./README.en.md)** · **[中文](./README.md)**

给网页装一个会改页面的 AI 助手:声明页面数据结构,AI 通过受控工具安全地读写它。

## 从哪开始

| 你是… | 建议顺序 |
|---|---|
| 第一次接触 | [README](../README.zh-CN.md)(5 分钟看全貌)→ [使用手册](./usage-guide.md)第 1–5 章 |
| 要接进自己的项目 | [使用手册](./usage-guide.md)对应场景的章节 + 仓库 `examples/` 里的可运行示例 |
| 用 AI 编码工具接入 | 仓库自带的集成 skill:`skills/page-agent-sdk-integrate/`(含 API、配置项、端到端场景参考) |
| 想了解内部实现 | [功能架构](./architecture.md)→ [上下文与压缩](./context-management.md)→ [系统提示词构成](./system-prompt.md) |
| 维护本仓库 | [CLAUDE.md](../CLAUDE.md)(契约、约定与坑) |

## 文档一览

| 文档 | 内容 |
|---|---|
| [使用手册](./usage-guide.md) · [EN](./usage-guide.en.md) | **入门首选**。按任务组织的 21 章:安装、入门、数据操作、扩展能力、接模型、子 agent、页面问答、人工介入、长对话、持久化、批处理、图片、界面定制、API 速查、事件与调试、Node、MCP、配置全表、FAQ、完整示例 |
| [功能架构](./architecture.md) | 内部实现全景:分层、ReAct 主循环、数据操作与乐观锁、冲突处理、上下文压缩、事件流、会话恢复、子 agent、MCP(多张流程图) |
| [上下文与压缩](./context-management.md) · [EN](./context-management.en.md) | 上下文由什么组成、外存与分层压缩的原理和参数、预设档位 |
| [系统提示词构成](./system-prompt.md) | 系统提示词怎么拼出来、各段顺序、`augmentSystem` 钩子的约定 |
| [持久化结构](./persistence-schema.md) · [上下文持久化](./context-persistence.md) | 会话快照的字段、落盘时机与恢复流程 |
| [真 LLM 回归方法论](./real-llm-regression.md) | 维护者用:如何跑真模型回归、判定空闲、对比基线 |
| [宿主升级采用包](./editor-upgrade-4.11.md) | 已集成方升级 4.11 的一页清单(破坏性变更速查、新功能采用点) |
| [与 page-agent 的架构对比](./page-agent-architecture-comparison.md) | 与阿里 `page-agent` 的源码级对比与借鉴 |
| [占位符读写设计](./placeholder-protected-rw.md) | 字段保护(freeze / verbatim)的设计文档 |

## 其他信息源

- **可运行示例**:[`../examples/`](../examples/),索引与建议阅读顺序见 [`../examples/README.md`](../examples/README.md);框架无关最小集成见 [`../demo/plain.html`](../demo/plain.html)
- **变更记录**:[`../CHANGELOG.md`](../CHANGELOG.md)
- **行为规格(需求真相源)**:[`../openspec/specs/`](../openspec/specs/);变更提案与设计在 [`../openspec/changes/archive/`](../openspec/changes/archive/)
- **历史文档**:一次性报告与已完成的演进设想归档在 [`./archive/`](./archive/)

## 常用命令

```bash
npm run dev      # 本地开发服务器,访问各示例
npm run build    # 构建 dist/
npm test         # 单元 / 集成自测(4241 断言,不依赖模型)
npm run test:e2e     # 集成层 e2e(1436 项)
npm run test:browser # 浏览器 e2e(198 项)
```

## 最小示例

```ts
import { createChatSdk } from 'page-agent-sdk'
import { z } from 'zod'

const page = { title: '新品专区', theme: 'light' }

createChatSdk({
  container: '#chat',
  llm: { apiKey, baseUrl, model: 'deepseek-v4-flash' },
  data: {
    schema: z.object({ title: z.string().describe('页面标题'), theme: z.enum(['light', 'dark']).describe('主题') }),
    bind: page,
  },
}).mount()
```
