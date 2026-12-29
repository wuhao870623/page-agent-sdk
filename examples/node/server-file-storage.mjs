/**
 * 服务端文件存储示例(零依赖) —— 把 SDK 的 StorageBackend KV 接口落到一个本地 JSON 文件。
 *
 * 用途:
 *  - `npm run dev` 时由 vite.config.ts 挂载到同源 /api/server-memory/*(文件: local/server-memory.json)
 *  - 也可独立运行:`node examples/node/server-file-storage.mjs`(默认端口 3100,文件 local/server-memory.json)
 *    然后前端用 createServerSyncStorage({ server: { baseUrl: 'http://localhost:3100/api/server-memory' } })
 *    或 createHttpStorageBackend({ baseUrl: 'http://localhost:3100/api/server-memory' })(无本地缓存直连)。
 *
 * HTTP 契约(对应浏览器端 StorageBackend / createHttpStorageBackend):
 *  GET    /doc                         → { path, filePath, doc }
 *  GET    /kv?key=<key>                → { value } | 404
 *  PUT    /kv         { key, value }   → { ok:true }
 *  PUT    /kv         { key, value, ifNewer:true }
 *                                     → { ok:true, applied:true } |
 *                                       { ok:true, applied:false, current:<归一化信封> }
 *                                       (value 必须是 wire v1 信封,否则 400 invalid envelope;拒绝不写盘)
 *  DELETE /kv?key=<key>                → { ok:true }
 *  POST   /scan       { prefix }       → { entries: [{ key, value }] }(按 key 排序)
 *  POST   /clear-prefix { prefix }     → { ok:true, removed }
 *
 * 说明:单文件 JSON + 串行写链 + 临时文件原子替换(rename);仅用于本地/单实例演示。
 * CAS(ifNewer)在文件串行写链内完成「读取→比较→条件写」,单实例进程内原子;不支持多实例并发。
 * CORS 开放 `*` 且无鉴权,只适合本地开发演示;生产请替换为数据库条件写(UPDATE ... WHERE / 事务)
 * 并增加鉴权/多实例并发控制。
 */
import { createServer } from 'node:http'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * @param {string} filePath
 * @param {{ displayPath?: string }} [opts]
 */
export function createServerFileStorage(filePath, opts = {}) {
  const absPath = resolve(filePath)
  let chain = Promise.resolve()

  async function readDocFromDisk() {
    try {
      const raw = await readFile(absPath, 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch (err) {
      if (err && /** @type {any} */ (err).code === 'ENOENT') return {}
      throw err
    }
  }

  async function writeDocToDisk(doc) {
    await mkdir(dirname(absPath), { recursive: true })
    const tmp = `${absPath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify(doc, null, 2), 'utf8')
    await rename(tmp, absPath)
  }

  function mutate(fn) {
    const next = chain.then(async () => {
      const doc = await readDocFromDisk()
      const result = await fn(doc)
      await writeDocToDisk(doc)
      return result
    })
    chain = next.then(() => undefined, () => undefined)
    return next
  }

  /** 条件变更:fn 返回 { write, result };write=false 时不写盘(用于 CAS 拒绝) */
  function mutateConditional(fn) {
    const next = chain.then(async () => {
      const doc = await readDocFromDisk()
      const out = await fn(doc)
      if (out && out.write) await writeDocToDisk(doc)
      return out ? out.result : undefined
    })
    chain = next.then(() => undefined, () => undefined)
    return next
  }

  async function readDoc() {
    await chain
    return readDocFromDisk()
  }

  return {
    filePath: absPath,
    displayPath: opts.displayPath ?? absPath,
    readDoc,
    /** @param {string} key */
    async get(key) {
      await chain
      const doc = await readDocFromDisk()
      if (!Object.prototype.hasOwnProperty.call(doc, key)) return { exists: false, value: undefined }
      return { exists: true, value: doc[key] }
    },
    /** @param {string} key @param {unknown} value */
    set(key, value) {
      return mutate((doc) => { doc[key] = value })
    },
    /** @param {string} key */
    del(key) {
      return mutate((doc) => { if (key in doc) delete doc[key] })
    },
    /** @param {string} prefix */
    async scan(prefix) {
      await chain
      const doc = await readDocFromDisk()
      return Object.keys(doc)
        .filter((k) => k.startsWith(prefix))
        .sort()
        .map((k) => [k, doc[k]])
    },
    /** @param {string} prefix */
    clearPrefix(prefix) {
      return mutate((doc) => {
        let removed = 0
        for (const k of Object.keys(doc)) {
          if (k.startsWith(prefix)) {
            delete doc[k]
            removed += 1
          }
        }
        return removed
      })
    },
    /**
     * 原子条件写(文件串行写链内):仅当 candidate 比当前条目新(或不存在)才写入。
     * 拒绝时不写盘,返回归一化 current(legacy 裸值归一为 v0/0 writer='legacy')。
     * @param {string} key
     * @param {any} candidate
     */
    putIfNewer(key, candidate) {
      if (!isStrictEnvelope(candidate)) {
        throw Object.assign(new Error('invalid envelope'), { status: 400 })
      }
      return mutateConditional((doc) => {
        const exists = Object.prototype.hasOwnProperty.call(doc, key)
        if (!exists) {
          doc[key] = candidate
          return { write: true, result: { applied: true } }
        }
        const currentEnv = normalizeStoredEnvelope(doc[key])
        if (compareEnvelope(candidate, currentEnv) > 0) {
          doc[key] = candidate
          return { write: true, result: { applied: true } }
        }
        return { write: false, result: { applied: false, current: currentEnv } }
      })
    },
  }
}

// ===== wire v1 信封校验/比较(与 src/core/backends/syncEnvelope.ts 保持一致;跨端共享测试向量) =====
const ALLOWED_ENVELOPE_KEYS = new Set(['__pgSync', 'value', 'version', 'updatedAt', 'writer', 'deleted'])
function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
/** 严格信封校验:__pgSync===1 + 有限 version/updatedAt + 字符串 writer + deleted 仅 true + 键集受限 */
export function isStrictEnvelope(raw) {
  if (!isPlainObject(raw)) return false
  if (raw.__pgSync !== 1) return false
  if (typeof raw.version !== 'number' || !Number.isFinite(raw.version) || raw.version < 0) return false
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return false
  if (typeof raw.writer !== 'string') return false
  if ('deleted' in raw && raw.deleted !== true) return false
  for (const k of Object.keys(raw)) if (!ALLOWED_ENVELOPE_KEYS.has(k)) return false
  return true
}
/** 归一化当前条目为比较信封(legacy 裸值按 v0/0 writer='legacy') */
export function normalizeStoredEnvelope(raw) {
  if (isStrictEnvelope(raw)) return raw
  return { __pgSync: 1, value: raw, version: 0, updatedAt: 0, writer: 'legacy' }
}
/** a 比 b 新返回正数:updatedAt → version → 墓碑优先 → writer 字典序 */
export function compareEnvelope(a, b) {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? 1 : -1
  if (a.version !== b.version) return a.version > b.version ? 1 : -1
  const at = a.deleted === true
  const bt = b.deleted === true
  if (at !== bt) return at ? 1 : -1
  if (a.writer !== b.writer) return a.writer > b.writer ? 1 : -1
  return 0
}

/** @param {import('node:http').IncomingMessage} req @param {number} [limit] */
function readJsonBody(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    /** @type {Buffer[]} */
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolvePromise(raw ? JSON.parse(raw) : {})
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

/**
 * 生成 connect/Node http 通用请求处理器。匹配 prefix 之外调用 next()(若提供),否则 404。
 * @param {ReturnType<typeof createServerFileStorage>} store
 * @param {{ basePath?: string }} [opts]
 */
export function createServerStorageHandler(store, opts = {}) {
  const base = (opts.basePath ?? '/api/server-memory').replace(/\/+$/, '')

  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res @param {() => void} [next] */
  return async function handle(req, res, next) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== base && !url.pathname.startsWith(base + '/')) {
      if (next) next()
      else { res.statusCode = 404; res.end('not found') }
      return
    }
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,DELETE,POST,OPTIONS')
    if (req.method === 'OPTIONS') {
      res.statusCode = 204
      res.end()
      return
    }
    const sub = url.pathname.slice(base.length)
    const sendJson = (status, body) => {
      res.statusCode = status
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify(body))
    }
    try {
      if (req.method === 'GET' && sub === '/doc') {
        const doc = await store.readDoc()
        sendJson(200, { path: store.displayPath, filePath: store.filePath, doc })
        return
      }
      if (req.method === 'GET' && sub === '/kv') {
        const key = url.searchParams.get('key') ?? ''
        const result = await store.get(key)
        if (!result.exists) { sendJson(404, { error: 'not found' }); return }
        sendJson(200, { value: result.value })
        return
      }
      if (req.method === 'PUT' && sub === '/kv') {
        const body = await readJsonBody(req)
        if (typeof body.key !== 'string' || !('value' in body)) {
          sendJson(400, { error: '缺少 key/value' })
          return
        }
        if (body.ifNewer === true) {
          if (!isStrictEnvelope(body.value)) {
            sendJson(400, { error: 'invalid envelope' })
            return
          }
          const result = await store.putIfNewer(body.key, body.value)
          sendJson(200, {
            ok: true,
            applied: result?.applied === true,
            ...(result && result.current !== undefined ? { current: result.current } : {}),
          })
          return
        }
        await store.set(body.key, body.value)
        sendJson(200, { ok: true })
        return
      }
      if (req.method === 'DELETE' && sub === '/kv') {
        const key = url.searchParams.get('key') ?? ''
        await store.del(key)
        sendJson(200, { ok: true })
        return
      }
      if (req.method === 'POST' && sub === '/scan') {
        const body = await readJsonBody(req)
        const prefix = typeof body.prefix === 'string' ? body.prefix : ''
        const entries = (await store.scan(prefix)).map(([key, value]) => ({ key, value }))
        sendJson(200, { entries })
        return
      }
      if (req.method === 'POST' && sub === '/clear-prefix') {
        const body = await readJsonBody(req)
        const prefix = typeof body.prefix === 'string' ? body.prefix : ''
        const removed = await store.clearPrefix(prefix)
        sendJson(200, { ok: true, removed })
        return
      }
      sendJson(404, { error: 'unknown endpoint' })
    } catch (err) {
      const status = /** @type {any} */ (err)?.status ?? 500
      sendJson(status, { error: err instanceof Error ? err.message : String(err) })
    }
  }
}

/**
 * 启动独立 HTTP 服务(本地测试/示例用)。
 * @param {{ filePath?: string, port?: number, host?: string, basePath?: string, displayPath?: string }} [opts]
 */
export function startServerFileStorage(opts = {}) {
  const cwd = process.cwd()
  const filePath = opts.filePath ?? resolve(cwd, 'local/server-memory.json')
  const displayPath = opts.displayPath ?? (isAbsolute(opts.filePath ?? '') ? opts.filePath : 'local/server-memory.json')
  const store = createServerFileStorage(filePath, { displayPath })
  const handler = createServerStorageHandler(store, { basePath: opts.basePath ?? '/api/server-memory' })
  const port = opts.port ?? (Number(process.env.PORT) || 3100)
  const host = opts.host ?? '127.0.0.1'
  const server = createServer((req, res) => { void handler(req, res) })
  server.listen(port, host, () => {
    const addr = server.address()
    const actualPort = addr && typeof addr === 'object' ? addr.port : port
    console.log(`[server-file-storage] listening http://${host}:${actualPort}${opts.basePath ?? '/api/server-memory'} → ${store.filePath}`)
  })
  return { server, store, handler }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly || process.argv[1] === fileURLToPath(import.meta.url)) {
  startServerFileStorage()
}
