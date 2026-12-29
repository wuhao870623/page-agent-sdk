/**
 * HTTP StorageBackend 客户端(server-backup-sync 约定契约,可用于无缓存直连或 createServerSyncStorage 内部)。
 *
 * 契约:
 *   GET    /kv?key=<key>          → { value } | 404
 *   PUT    /kv { key, value }     → { ok:true }
 *   PUT    /kv { key, value, ifNewer:true } → { ok:true, applied, current? }(候选必须为合法信封)
 *   DELETE /kv?key=<key>          → { ok:true }
 *   POST   /scan { prefix }       → { entries: [{ key, value }] }
 *   POST   /clear-prefix { prefix } → { ok:true, removed? }
 */
import type { StorageBackend } from './storage'
import type { StorageEnvelope, VersionedResult } from './syncEnvelope'

export interface HttpStorageBackendOptions {
  baseUrl: string
  headers?: Record<string, string>
  fetch?: typeof fetch
}

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

function headersWithJson(baseHeaders: Record<string, string> | undefined, hasBody: boolean): Record<string, string> {
  const out: Record<string, string> = { ...(baseHeaders ?? {}) }
  if (hasBody && !Object.keys(out).some((k) => k.toLowerCase() === 'content-type')) {
    out['Content-Type'] = 'application/json'
  }
  return out
}

async function parseError(res: Response): Promise<Error> {
  let body = ''
  try { body = (await res.text()).slice(0, 300) } catch { /* ignore */ }
  const err = new Error(`HTTP ${res.status}${body ? `: ${body}` : ''}`)
  ;(err as Error & { status?: number }).status = res.status
  return err
}

export function createHttpStorageBackend(opts: HttpStorageBackendOptions): StorageBackend {
  if (!opts || typeof opts.baseUrl !== 'string' || !opts.baseUrl.trim()) {
    throw new TypeError('createHttpStorageBackend 需要非空 baseUrl')
  }
  const base = trimBase(opts.baseUrl.trim())
  const fetchImpl: typeof fetch | undefined = opts.fetch ?? (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : undefined)
  if (!fetchImpl) throw new Error('createHttpStorageBackend:当前环境没有 fetch,请通过 options.fetch 注入')

  async function request(path: string, init: RequestInit): Promise<Response> {
    return fetchImpl!(base + path, init)
  }

  const backend: StorageBackend = {
    async get(key, signal) {
      const res = await request(`/kv?key=${encodeURIComponent(key)}`, {
        method: 'GET',
        headers: headersWithJson(opts.headers, false),
        ...(signal ? { signal } : {}),
      })
      if (res.status === 404) return undefined
      if (!res.ok) throw await parseError(res)
      const data = await res.json() as { value?: unknown }
      return data.value
    },
    async set(key, value, signal) {
      const res = await request('/kv', {
        method: 'PUT',
        headers: headersWithJson(opts.headers, true),
        body: JSON.stringify({ key, value }),
        ...(signal ? { signal } : {}),
      })
      if (!res.ok) throw await parseError(res)
    },
    async del(key, signal) {
      const res = await request(`/kv?key=${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: headersWithJson(opts.headers, false),
        ...(signal ? { signal } : {}),
      })
      if (!res.ok) throw await parseError(res)
    },
    async scan(prefix, cb, signal) {
      const res = await request('/scan', {
        method: 'POST',
        headers: headersWithJson(opts.headers, true),
        body: JSON.stringify({ prefix }),
        ...(signal ? { signal } : {}),
      })
      if (!res.ok) throw await parseError(res)
      const data = await res.json() as { entries?: Array<{ key: string; value: unknown }> }
      const entries = Array.isArray(data.entries) ? data.entries : []
      for (const e of entries) {
        if (!e || typeof e.key !== 'string') continue
        if (!e.key.startsWith(prefix)) continue
        if (cb(e.key, e.value) === false) return
      }
    },
    async clearPrefix(prefix, signal) {
      const res = await request('/clear-prefix', {
        method: 'POST',
        headers: headersWithJson(opts.headers, true),
        body: JSON.stringify({ prefix }),
        ...(signal ? { signal } : {}),
      })
      if (!res.ok) throw await parseError(res)
    },
    async putIfNewer(key, candidate, signal): Promise<VersionedResult> {
      const res = await request('/kv', {
        method: 'PUT',
        headers: headersWithJson(opts.headers, true),
        body: JSON.stringify({ key, value: candidate, ifNewer: true }),
        ...(signal ? { signal } : {}),
      })
      if (!res.ok) throw await parseError(res)
      const data = await res.json() as { applied?: unknown; current?: unknown }
      const out: VersionedResult = { applied: data.applied === true }
      if (data.current !== undefined) out.current = data.current as StorageEnvelope
      return out
    },
    meta: { type: 'custom' },
  }
  return backend
}
