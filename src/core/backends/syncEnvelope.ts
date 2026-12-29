/**
 * server-backup-sync 版本信封纯函数(wire v1) —— 不依赖 DOM/浏览器。
 *
 * 信封: { __pgSync: 1, value?, version, updatedAt, writer, deleted? }
 *  - decodeEnvelope 严格校验:仅当 __pgSync===1 + 有限 version/updatedAt + 字符串 writer + 键集受限
 *    才认作信封;否则按 legacy 裸值 { value: raw, version: 0, updatedAt: 0, writer: 'legacy' }
 *    (防业务对象自身含 __pgSync:1 被误判)。
 *  - 比较: updatedAt → version → 墓碑优先 → writer 字典序。
 *  - 字段只增不改。
 */

export interface StorageEnvelope {
  __pgSync: 1
  value?: unknown
  version: number
  updatedAt: number
  writer: string
  deleted?: true
}

export interface VersionedResult {
  applied: boolean
  current?: StorageEnvelope
}

/** 内部默认常量(无公共配置项) */
export const SYNC_STARTUP_BUDGET_MS = 1200
export const SYNC_REMOTE_OP_TIMEOUT_MS = 10000
export const SYNC_PUSH_DEBOUNCE_MS = 80
export const SYNC_RETRY_BASE_MS = 2500
export const SYNC_RETRY_MAX_MS = 30000
export const SYNC_CACHE_HIGH_WATERMARK = 0.9
export const SYNC_CACHE_LOW_WATERMARK = 0.7
export const LEGACY_WRITER = 'legacy'

const ALLOWED_ENVELOPE_KEYS = new Set(['__pgSync', 'value', 'version', 'updatedAt', 'writer', 'deleted'])

/** 本地状态/删除水印保留键(不进业务 scan/get) */
export function syncStateKey(dbName: string): string {
  return `v:1::__pg_sync__::${dbName}::backup-state`
}
export function syncDeletionsKey(dbName: string): string {
  return `v:1::__pg_sync__::${dbName}::deletions`
}
export function isReservedSyncKey(key: string): boolean {
  return key.startsWith('v:1::__pg_sync__::')
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 严格判断原始对象是否就是合法信封(不转换) */
export function isStrictEnvelope(raw: unknown): raw is StorageEnvelope {
  if (!isPlainObject(raw)) return false
  if (raw.__pgSync !== 1) return false
  if (typeof raw.version !== 'number' || !Number.isFinite(raw.version) || raw.version < 0) return false
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return false
  if (typeof raw.writer !== 'string') return false
  if ('deleted' in raw && raw.deleted !== true) return false
  if ('value' in raw) {
    // value 任意,允许 undefined 键存在(JSON 序列化会丢 undefined,等价无 value)
  }
  for (const k of Object.keys(raw)) {
    if (!ALLOWED_ENVELOPE_KEYS.has(k)) return false
  }
  return true
}

/** 严格解包:合法信封原样返回;其余一律按 legacy 裸值 v0/0(writer='legacy') */
export function decodeEnvelope(raw: unknown): StorageEnvelope {
  if (isStrictEnvelope(raw)) return raw
  return { __pgSync: 1, value: raw, version: 0, updatedAt: 0, writer: LEGACY_WRITER }
}

/** 构造写入信封 */
export function encodeEnvelope(value: unknown, meta: { version: number; updatedAt: number; writer: string }): StorageEnvelope {
  return { __pgSync: 1, value, version: meta.version, updatedAt: meta.updatedAt, writer: meta.writer }
}

/** 构造墓碑信封(不携带 value) */
export function encodeTombstone(meta: { version: number; updatedAt: number; writer: string }): StorageEnvelope {
  return { __pgSync: 1, version: meta.version, updatedAt: meta.updatedAt, writer: meta.writer, deleted: true }
}

export function isDeletedEnvelope(env: StorageEnvelope): boolean {
  return env.deleted === true
}

/** a > b 返回正数;a 更新。顺序:updatedAt → version → 墓碑优先 → writer 字典序 */
export function compareEnvelope(a: StorageEnvelope, b: StorageEnvelope): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? 1 : -1
  if (a.version !== b.version) return a.version > b.version ? 1 : -1
  const at = a.deleted === true
  const bt = b.deleted === true
  if (at !== bt) return at ? 1 : -1
  if (a.writer !== b.writer) return a.writer > b.writer ? 1 : -1
  return 0
}

/** clientId 随机生成(非加密强度足够区分写入者) */
export function makeClientId(): string {
  const rand = Math.random().toString(36).slice(2, 10)
  return `c-${Date.now().toString(36)}-${rand}`
}
