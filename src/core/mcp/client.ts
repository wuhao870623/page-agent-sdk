/**
 * MCP(Model Context Protocol)client —— 连远程 MCP server,动态把其 tools 转为 page-agent-sdk 工具。
 *
 * - **动态 import**:仅 options.mcp 提供时加载 @modelcontextprotocol/sdk(不用 MCP 不拉 SDK,不强求所有用户装)。
 * - **浏览器仅远程 transport**:`http`(StreamableHTTP,fetch)/ `websocket`(原生 WebSocket)/ `sse`(需 eventsource,浏览器可能要 polyfill)。不支持 stdio(无 node:child_process)。
 * - **零转换**:MCP tool 的 inputSchema(标准 JSON Schema)直传 LangChain tool()(@langchain/core 原生支持 JSON Schema 作 schema),无需 JSON Schema→Zod。
 *
 * SDK 子路径说明(1.29):主入口 `.` 无 index,Client 从 `@modelcontextprotocol/sdk/client`,transport 从
 * `@modelcontextprotocol/sdk/client/<name>.js`(exports `./*` 通配)。
 */
import { tool } from '@langchain/core/tools'
import type { StructuredToolInterface } from '@langchain/core/tools'
import { toolError } from '../tools/toolError'
import type { Client } from '@modelcontextprotocol/sdk/client'

export type McpTransport = 'http' | 'sse' | 'websocket'

export interface McpServerConfig {
  transport: McpTransport
  /** MCP server 端点 URL(http=StreamableHTTP 端点 / sse=SSE 端点 / websocket=ws URL) */
  url: string
  /** 展示名(用于日志;默认取 url) */
  name?: string
  /** 透传给 transport 的请求 init(headers / 认证等;websocket 忽略) */
  requestInit?: RequestInit
  /** 握手超时 ms(fix-hang-and-feedback P1-2;默认 15s)。sse/websocket 握手裸等 onopen,黑洞端点会永挂拖死 initDone → 超时按连接失败降级(其余 server 与 SDK 启动不受影响) */
  timeoutMs?: number
  /** 单次工具调用超时 ms(默认 60s;独立于握手 15s —— 工具执行正当慢于握手)。超时该次调用作废(recoverable 回灌 LLM 自纠,不重试);连接不断,后续调用复用 */
  callTimeoutMs?: number
}

/** MCP 握手默认超时 15s:握手本应 <1s,宽容弱网;黑洞端点(防火墙吞 SYN)是最常见故障形态 */
export const DEFAULT_MCP_HANDSHAKE_MS = 15_000

/** MCP 工具调用默认超时 60s:RAG 检索/大计算类工具正当耗时可达数十秒,30s 误杀;再慢大概率 server 侧挂起 */
export const DEFAULT_MCP_CALL_TIMEOUT_MS = 60_000

export interface McpConnection {
  tools: StructuredToolInterface[]
  close: () => Promise<void>
}

/**
 * MCP callTool 结果 → 纯文本(text/image/resource 拼接;isError 标注)。
 * 纯函数,可单测。
 */
export function extractText(result: {
  content?: Array<{ type: string; text?: string; data?: string; resource?: { text?: string; blob?: string } }>
  isError?: boolean
}): string {
  const content = result?.content
  if (!Array.isArray(content) || !content.length) return ''
  const parts = content
    .map((c) => {
      if (c.type === 'text' && c.text) return c.text
      if (c.type === 'image' && c.data) return `[image:${String(c.data).slice(0, 32)}…]`
      if (c.type === 'audio' && c.data) return '[audio]'
      if (c.type === 'resource' && c.resource) return c.resource.text ?? c.resource.blob ?? ''
      return ''
    })
    .filter(Boolean)
  const text = parts.join('\n')
  return result?.isError ? toolError({
    code: 'MCP_TOOL_ERROR',
    message: `工具错误:${text}`,
    hint: '这是远程 MCP server 返回的错误;看 message 详情调整参数/换工具,或向用户如实说明,不要原样重试',
  }) : text
}

/** 按 config.transport 动态 import 对应 transport 并构造(按需加载,仅用到的 transport 入包) */
async function buildTransport(config: McpServerConfig): Promise<unknown> {
  const url = new URL(config.url)
  const requestInit = config.requestInit
  if (config.transport === 'http') {
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
    return new StreamableHTTPClientTransport(url, { requestInit })
  }
  if (config.transport === 'sse') {
    const { SSEClientTransport } = await import('@modelcontextprotocol/sdk/client/sse.js')
    return new SSEClientTransport(url, { requestInit })
  }
  const { WebSocketClientTransport } = await import('@modelcontextprotocol/sdk/client/websocket.js')
  return new WebSocketClientTransport(url) // websocket 构造仅接 url,忽略 requestInit
}

/**
 * 单次 MCP 工具调用超时闸(挂起收口三契约漏网项):server 收到请求后挂起(慢查询/死锁/网络半开)则该次调用永挂拖死 ReAct 轮。
 * 超时仅作废本次调用(recoverable 回灌 LLM 自纠,不重试);不 close 连接(StreamableHTTP 单连接复用,断连殃及后续调用)。
 * 纯函数(不触 MCP SDK,可单测):不挂起场景零额外开销(先完成即 clearTimeout)。
 */
export async function withCallTimeout<T>(p: Promise<T>, toolName: string, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`MCP 工具 ${toolName} 调用超时(${timeoutMs}ms)`)), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** MCP tool(标准 {name,description,inputSchema})→ LangChain 工具(JSON Schema 直传 schema) */
function toLangChainTool(
  t: { name: string; description?: string; inputSchema: Record<string, unknown> },
  client: Client,
  callTimeoutMs: number,
): StructuredToolInterface {
  return tool(
    async (args) => {
      const result = await withCallTimeout(
        client.callTool({ name: t.name, arguments: args as Record<string, unknown> }) as Promise<unknown>,
        t.name,
        callTimeoutMs,
      )
      return extractText(result as Parameters<typeof extractText>[0])
    },
    {
      name: t.name,
      description: t.description ?? `MCP tool: ${t.name}`,
      // JSON Schema 直传(@langchain/core 原生支持 JSON Schema 作工具 schema)
      schema: t.inputSchema as never,
    },
  ) as StructuredToolInterface
}

/**
 * 连接一个 MCP server → 返回其工具(转 LangChain)+ closer。
 * 失败抛错(由调用方 Promise.allSettled 隔离)。
 */
export async function connectMcp(config: McpServerConfig): Promise<McpConnection> {
  const { Client } = await import('@modelcontextprotocol/sdk/client')
  const transport = await buildTransport(config)
  const client = new Client({ name: 'page-agent-sdk', version: '1.0' }, { capabilities: {} })
  // P1-2(fix-hang-and-feedback):握手超时闸 —— sse/websocket 裸等 onopen,黑洞端点永挂 → initDone(allSettled)不 settle
  // → mount/send/switchSession/batch 全瘫零反馈。超时抛错 → 调用方 allSettled 按连接失败降级跳过该 server
  const timeoutMs = config.timeoutMs ?? DEFAULT_MCP_HANDSHAKE_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      client.connect(transport as Parameters<Client['connect']>[0]),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`MCP 握手超时(${timeoutMs}ms):${config.url}`)), timeoutMs)
      }),
    ])
  } catch (err) {
    try { await (transport as { close?: () => Promise<void> }).close?.() } catch { /* 清理失败忽略 */ }
    throw err
  } finally {
    clearTimeout(timer)
  }
  const { tools } = await client.listTools()
  const lcTools = tools.map((t) => toLangChainTool(t, client, config.callTimeoutMs ?? DEFAULT_MCP_CALL_TIMEOUT_MS))
  return { tools: lcTools, close: () => client.close() }
}
