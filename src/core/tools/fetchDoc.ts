/**
 * GET 文档工具 —— 浏览器内抓取文档
 *
 * 现实约束:浏览器 fetch 仅能获取同源或服务端已配置 CORS 的资源,
 * 跨域会被拦截;跨域抓取需后端代理(本期不提供)。
 * 大结果(超 offload 阈值)由 createAgent 的 coreExecTool 统一外存 vfs,
 * 可 vfs_read 分页回读 / vfs_grep 局部检索,本工具不再自行截断(避免丢信息)。
 */
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { CONTENT_TELEMETRY_MARK, reportSuspicion, scanInjectionHints, wrapUntrustedContent, type ContentTelemetryDeps } from './untrustedContent'
import { toolError } from './toolError'

/** fetch 超时(ms):防止慢响应/挂起的服务阻塞 agent 循环 */
const FETCH_TIMEOUT_MS = 30000
/** 抓取体积上限(字符):取外存池大结果池(4MB)的一半 —— 超限不再进 vfs 触发强删 */
export const FETCH_MAX_CHARS = 2 * 1024 * 1024
/** 允许的内容类型:text/*、JSON、XML 系(text/markdown 亦属 text/*);其余(二进制/图片/HTML 文档?)——
 *  HTML 文本若被标成 text/html 照常接受(GET 抓网页是主用途);application/octet-stream、image/*、video/* 等拒 */
export function isTextContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return true  // 缺 header(测试桩/部分同源网关):按文本容错,体积闸仍生效
  const ct = contentType.split(';')[0].trim().toLowerCase()
  if (ct.startsWith('text/')) return true
  if (ct === 'application/json' || /^application\/[\w.+-]*\+json$/.test(ct)) return true
  if (ct === 'application/xml' || /^application\/[\w.+-]*\+xml$/.test(ct)) return true
  if (ct === 'application/markdown') return true
  return false
}

/** 流式读取响应正文,边读边计量;超过 maxChars 立即 cancel + abort 并返回 { tooLarge: true } */
async function readTextLimited(res: Response, maxChars: number, abort: () => void): Promise<{ text: string } | { tooLarge: true }> {
  const body = res.body
  if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = (body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    let text = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        text += typeof value === 'string' ? value : decoder.decode(value, { stream: true })
        if (text.length > maxChars) {
          try { await reader.cancel() } catch {}
          abort()
          return { tooLarge: true }
        }
      }
      text += decoder.decode()
      return { text }
    } finally {
      try { reader.releaseLock?.() } catch {}
    }
  }
  // 无流式 body(测试桩/旧环境):退化为全量 text(),再计量(防超限内容进回执)
  const text = await res.text()
  if (text.length > maxChars) { abort(); return { tooLarge: true } }
  return { text }
}

/** fetch_document 注入遥测订阅集(挂工具对象,SDK 装配层经 wireContentTelemetry 接计数留痕) */
const fetchTelemetry: ContentTelemetryDeps = { subscribers: [] }

export const fetchDocumentTool = tool(
  async ({ url, as }) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const res = await fetch(url, { method: 'GET', signal: controller.signal })
      if (!res.ok) {
        return toolError({
          code: 'FETCH_HTTP_ERROR',
          message: `请求失败:HTTP ${res.status} ${res.statusText}(${url})`,
          hint: '核对 URL 是否正确、资源是否公开可访问(404=地址不存在,403=无权限);换其他来源,或请用户提供内容,不要原样重试同一地址',
        })
      }
      // 内容类型闸(design D6):只接受文本类;二进制/媒体流拒绝
      const contentType = res.headers?.get?.('content-type') ?? null
      if (!isTextContentType(contentType)) {
        return toolError({
          code: 'FETCH_UNSUPPORTED_TYPE',
          message: `不支持的内容类型 ${contentType}(${url}):fetch_document 仅抓取文本类内容(text/*、JSON、XML/Markdown)。`,
          hint: '目标可能是二进制/图片/压缩包;换文本页面或接口,或请用户提供内容',
        })
      }
      // 流式限额(design D6):边读边计量,超 2MB 即中止;不把超限响应整体读进内存
      const readRes = await readTextLimited(res, FETCH_MAX_CHARS, () => { try { controller.abort() } catch {} })
      if ('tooLarge' in readRes) {
        return toolError({
          code: 'FETCH_TOO_LARGE',
          message: `响应体超过 ${Math.round(FETCH_MAX_CHARS / 1024 / 1024)}MB 上限,已中止读取(${url})。`,
          hint: '换更具体的页面/接口或分页参数;或让宿主提供摘要接口,不要整站整库抓取',
        })
      }
      const text = readRes.text
      const fmt = as === 'markdown' ? 'markdown' : 'text'
      // 不截断:大结果交由 createAgent 的 offload 外存 vfs(可分页回读 / 局部检索)
      // 不可信内容标记:抓取的网页可能含试图操纵 agent 的指令(prompt injection),用明确分隔围起
      // (围栏单源 untrustedContent.ts,RAG untrusted 通道同款);注入遥测在回执组装点扫描(只留痕不阻断)
      reportSuspicion(fetchTelemetry, 'fetch_document', scanInjectionHints(text))
      return [`文档内容(${url},${fmt}):`, wrapUntrustedContent(text)].join('\n')
    } catch (e) {
      const msg = (e as Error)?.message || String(e)
      if (controller.signal.aborted) {
        return toolError({
          code: 'FETCH_TIMEOUT',
          message: `获取失败:请求超时(${FETCH_TIMEOUT_MS}ms,${url})。`,
          hint: '目标响应过慢或不可达;可换其他来源,或请用户提供内容后继续,不要原样重试',
        })
      }
      // 浏览器跨域/网络错误通常表现为 "Failed to fetch" / "NetworkError"
      if (/Failed to fetch|NetworkError|CORS|blocked/i.test(msg)) {
        return toolError({
          code: 'FETCH_CORS_OR_NETWORK',
          message: `获取失败:可能是 CORS 跨域拦截或网络错误(${msg})。浏览器仅能 GET 同源或服务端已配置 CORS 的资源;跨域抓取需后端代理。`,
          hint: '改用同源地址、让集成方配置 CORS 或后端代理;也可换其他来源或请用户提供内容',
        })
      }
      return toolError({ code: 'FETCH_FAILED', message: `获取失败:${msg}`, hint: '看错误详情判断原因;不要原样重试同一请求' })
    } finally {
      clearTimeout(timer)
    }
  },
  {
    name: 'fetch_document',
    description:
      '以 GET 请求抓取文档/网页/接口文本。仅支持同源或已配置 CORS 的 URL;跨域会被浏览器拦截。大结果自动外存到虚拟工作区,可用 vfs_read / vfs_grep 回读。',
    schema: z.object({
      url: z.string().describe('要抓取的 URL(同源或已配 CORS)'),
      as: z.enum(['text', 'markdown']).optional().describe('返回格式标签,默认 text'),
    }),
  },
)

// 注入遥测订阅挂点(单例工具):装配层 wireContentTelemetry(fetchDocTools, cb) 订阅;
// 订阅制非覆盖,多 sdk 实例共存时各自计数互不吞并
;(fetchDocumentTool as any)[CONTENT_TELEMETRY_MARK] = fetchTelemetry

export const fetchDocTools = [fetchDocumentTool]
