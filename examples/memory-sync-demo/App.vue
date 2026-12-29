<script setup lang="ts">
/**
 * 记忆同步 · 本地为主(≈内存缓存) + 服务端备份(≈硬盘)双向版本同步示例
 *
 * 使用 SDK 正式入口 `createServerSyncStorage({ server: { baseUrl:'/api/server-memory' }, dbName })`:
 *  - 启动空缓存/清缓存后先从服务端文件(local/server-memory.json)灌入本地缓存再读取;
 *  - 保存长期记忆先落本地立即返回,后台自动推送服务端;服务端失联进待推送队列,恢复后自动/立即补同步;
 *  - 版本信封/删除水印防旧覆盖与删除复活;本地缓存容量有限,按 LRU 淘汰空闲会话(服务端仍保留完整备份);
 *  - 节点/服务端文件由 Vite 插件挂载(/api/server-memory)或 `node examples/node/server-file-storage.mjs` 独立运行。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { createChatSdk, createHttpStorageBackend, createServerSyncStorage, type ChatSdk, type StorageBackend, type StorageStatus } from '../../src/core'
import DevNav from '../_shared/DevNav.vue'

const DB_NAME = 'memory-sync-demo'
const AGENT_ID = 'memory-sync-demo'
const SESSION_ID = 'memory-sync-demo-main'
const SERVER_BASE = '/api/server-memory'
const LEGACY_CACHE_PREFIX = 'page-agent-memory-sync-demo::'
const SYNC_CACHE_LOCAL_PREFIX = '__pg_sync_cache__::'

let agent: ChatSdk | null = null
let timer: ReturnType<typeof setInterval> | null = null
let unhook: (() => void) | null = null
const root = ref<HTMLElement>()

const sessionId = ref('')
const memoryNow = ref('')
const memoryDraft = ref('')
const draftEdited = ref(false)
const docText = ref('{}')
const docEntryCount = ref(0)
const docPath = ref('—')
const serverOffline = ref(false)
const events = ref<string[]>([])
const status = ref<StorageStatus>({
  backend: 'indexed',
  sync: true,
  degraded: false,
  pendingSync: 0,
})

const httpBackend = createHttpStorageBackend({ baseUrl: SERVER_BASE })
/** 薄离线包装:模拟服务端失联(所有网络方法抛错) */
const serverBackend: StorageBackend = {
  get(key, signal) {
    if (serverOffline.value) return Promise.reject(new Error('模拟服务端离线'))
    return httpBackend.get(key, signal)
  },
  set(key, value, signal) {
    if (serverOffline.value) return Promise.reject(new Error('模拟服务端离线'))
    return httpBackend.set(key, value, signal)
  },
  del(key, signal) {
    if (serverOffline.value) return Promise.reject(new Error('模拟服务端离线'))
    return httpBackend.del(key, signal)
  },
  scan(prefix, cb, signal) {
    if (serverOffline.value) return Promise.reject(new Error('模拟服务端离线'))
    return httpBackend.scan(prefix, cb, signal)
  },
  clearPrefix(prefix, signal) {
    if (serverOffline.value) return Promise.reject(new Error('模拟服务端离线'))
    return httpBackend.clearPrefix(prefix, signal)
  },
  putIfNewer(key, candidate, signal) {
    if (serverOffline.value) return Promise.reject(new Error('模拟服务端离线'))
    if (!httpBackend.putIfNewer) return Promise.reject(new Error('putIfNewer 不可用'))
    return httpBackend.putIfNewer(key, candidate, signal)
  },
}

const cacheLabel = computed(() => {
  const used = status.value.cacheBytes ?? 0
  const limit = status.value.cacheLimit
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)}MB`
  return limit ? `${mb(used)} / ${mb(limit)}` : mb(used)
})

function refresh(): void {
  if (!agent) return
  const info = agent.inspect()
  sessionId.value = agent.sessionId
  memoryNow.value = info.memory || ''
  if (!draftEdited.value) memoryDraft.value = memoryNow.value
  if (info.storage) status.value = info.storage
}

async function refreshMirrorDoc(): Promise<void> {
  if (serverOffline.value) return
  try {
    const res = await fetch(`${SERVER_BASE}/doc`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json() as { path?: string; doc?: Record<string, unknown> }
    const doc = data.doc && typeof data.doc === 'object' ? data.doc : {}
    docPath.value = data.path || 'local/server-memory.json'
    docText.value = JSON.stringify(doc, null, 2)
    docEntryCount.value = Object.keys(doc).length
  } catch { /* 离线:保留上次显示 */ }
}

function pushEvent(line: string): void {
  events.value = [line, ...events.value].slice(0, 12)
}

function fmtEvent(e: { type: string; [k: string]: unknown }): string {
  const t = new Date().toLocaleTimeString()
  if (e.type === 'write_failed') {
    return `${t} write_failed target=${e.target} kind=${e.kind}${e.timeout ? ' timeout' : ''} · ${String(e.error).slice(0, 60)}`
  }
  if (e.type === 'degraded') return `${t} degraded · ${String(e.reason).slice(0, 80)}`
  if (e.type === 'quota') return `${t} quota · ${e.sessionBytes}/${e.limit}`
  if (e.type === 'evicted') return `${t} evicted · ${e.agentId}/${e.sessionId}`
  return `${t} ${e.type}`
}

async function syncNow(): Promise<void> {
  if (!agent) return
  const before = agent.inspect().storage?.lastPullAt
  await agent.flushStorage({ sync: true, syncTimeoutMs: 3000 })
  const after = agent.inspect().storage?.lastPullAt
  await refreshMirrorDoc()
  refresh()
  if (after !== undefined && after !== before) {
    // 服务端有更新版本被采纳:刷新页面让当前会话中间件应用最新记忆
    location.reload()
  }
}

async function saveMemory(): Promise<void> {
  if (!agent) return
  agent.setMemory(memoryDraft.value)
  draftEdited.value = false
  await agent.flushStorage({ sync: true, syncTimeoutMs: 3000 })
  await refreshMirrorDoc()
  refresh()
}

function toggleOffline(): void {
  serverOffline.value = !serverOffline.value
  if (!serverOffline.value) {
    // 恢复连通:SDK 会自动退避重试;这里也立刻触发一次双向同步
    void syncNow()
  }
  refresh()
}

/** 清空本地同步缓存(保留服务端备份)→ 重载后启动合并先从服务端回填 */
async function clearLocalCacheAndReload(): Promise<void> {
  if (agent?.inspect().storage?.pendingSync) {
    if (!window.confirm('仍有待推送的本地改动,清缓存会丢失这些未同步改动。仍要清空本地缓存并重载吗?')) return
  }
  if (agent) {
    try { agent.unmount() } catch { /* ignore */ }
    agent = null
  }
  await new Promise<void>((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(); return }
      const req = indexedDB.deleteDatabase(`${DB_NAME}::sync-cache`)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => setTimeout(resolve, 400)
    } catch { resolve() }
  })
  try {
    const remove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k) continue
      if (k.startsWith(SYNC_CACHE_LOCAL_PREFIX) || k.startsWith(LEGACY_CACHE_PREFIX)) remove.push(k)
    }
    for (const k of remove) localStorage.removeItem(k)
  } catch { /* ignore */ }
  location.reload()
}

function downloadDoc(): void {
  const blob = new Blob([docText.value], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'page-agent-server-backup-document.json'
  a.click()
  URL.revokeObjectURL(url)
}

function onDraftInput(): void {
  draftEdited.value = true
}

onMounted(async () => {
  const storage = createServerSyncStorage({ server: serverBackend, dbName: DB_NAME })
  agent = createChatSdk({
    container: root.value!,
    id: AGENT_ID,
    session: { id: SESSION_ID, title: '记忆同步演示' },
    storage,
    llm: {
      apiKey: import.meta.env.VITE_AI_API_KEY || '',
      baseUrl: import.meta.env.VITE_AI_BASE_URL || undefined,
      model: import.meta.env.VITE_AI_MODEL || 'deepseek-v4-flash',
      temperature: Number(import.meta.env.VITE_AI_TEMPERATURE) || 0.7,
      maxTokens: import.meta.env.VITE_AI_MAX_TOKENS ? Number(import.meta.env.VITE_AI_MAX_TOKENS) : undefined,
    },
    capabilities: { fetch: false, planning: false, skills: false, vfs: false, summarization: false, subagent: false },
    autoTitle: false,
    systemPrompt: '你是一个记忆同步演示助手。回答简洁;用户设置的长期记忆会作为固定指令随每轮注入。',
    dialog: {
      title: '记忆同步助手',
      placeholder: '输入消息;在左侧设置长期记忆并同步到服务端…',
    },
  })
  unhook = agent.hook((e) => {
    if (e.type === 'storage') pushEvent(fmtEvent(e.event as unknown as { type: string; [k: string]: unknown }))
  })
  await agent.mount()
  ;(window as any).__sdk = agent
  ;(window as any).__memorySyncDemo = {
    getStatus: () => agent?.inspect().storage,
    isOffline: () => serverOffline.value,
    setOffline: (v: boolean) => { serverOffline.value = !!v; refresh() },
    toggleOffline,
    syncNow,
    saveMemory,
    clearLocalCacheAndReload,
    getDocText: () => docText.value,
  }
  await refreshMirrorDoc()
  refresh()
  // 本地状态每秒刷新;服务端文档只在操作/事件后刷新(避免每秒拉整份文档)
  timer = setInterval(() => { refresh() }, 1000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  unhook?.()
  agent?.unmount()
})
</script>

<template>
  <DevNav />
  <div class="layout">
    <aside class="pane-left">
      <h1>记忆同步 · 服务端备份(本地≈内存 / 服务端≈硬盘)</h1>
      <p class="hint">
        固定流程入口 <code>createServerSyncStorage({ server, dbName })</code>:本地缓存先写立即返回,
        启动/恢复时与服务端文件双向合并;版本信封 + 删除水印保证服务端旧版本不会覆盖前端最新记忆。
      </p>

      <section class="card">
        <div class="row">
          <strong>当前会话</strong>
          <code class="mono">{{ sessionId || '—' }}</code>
        </div>
        <div class="kv">长期记忆:<span class="mono">{{ memoryNow || '(空)' }}</span></div>
        <div class="kv">
          存储状态:
          <code class="mono">服务端={{ status.remoteAvailable ? '在线' : '不可用(本地缓存兜底)' }} · pendingSync={{ status.pendingSync }} · degraded={{ status.degraded }}<template v-if="status.lastSyncAt"> · lastSyncAt={{ new Date(status.lastSyncAt).toLocaleTimeString() }}</template><template v-if="status.lastPullAt"> · lastPullAt={{ new Date(status.lastPullAt).toLocaleTimeString() }}</template><template v-if="status.syncConflicts"> · syncConflicts={{ status.syncConflicts }}</template></code>
        </div>
        <div class="kv">
          本地缓存:<code class="mono">{{ status.backend }} · {{ cacheLabel }}</code>(容量有限,自动 LRU 淘汰空闲会话;服务端保留完整备份)
        </div>
        <div v-if="status.lastError" class="kv warn">lastError:{{ status.lastError }}</div>
      </section>

      <section class="card">
        <label for="memory-draft"><strong>长期记忆(memory,随会话快照同步保存)</strong></label>
        <textarea
          id="memory-draft"
          v-model="memoryDraft"
          rows="4"
          placeholder="例如:用户偏好简洁中文回答;项目代号是「朱雀」;每次改动页面先说明方案。"
          @input="onDraftInput"
        />
        <div class="actions">
          <button class="primary" data-test="save-memory" @click="saveMemory">保存记忆并同步</button>
          <button data-test="sync-now" @click="syncNow">立即同步</button>
          <button data-test="toggle-offline" @click="toggleOffline">{{ serverOffline ? '恢复服务端在线' : '模拟服务端离线' }}</button>
          <button data-test="clear-cache" @click="clearLocalCacheAndReload">清空本地缓存并重载(从服务端恢复)</button>
        </div>
        <p class="hint">
          服务端:{{ serverOffline ? '离线(保存先落本地缓存并进待推送队列,恢复后自动/立即补同步)' : '在线' }}。
          清空本地缓存只删前端缓存,服务端文件仍保留完整备份;重载后启动合并会先回填再读取。旧版原型 <code>__memsync</code> 缓存不兼容,曾运行旧示例时请先清空本地缓存并重载。
        </p>
      </section>

      <section class="card doc-card">
        <div class="row">
          <strong>服务端文件 · {{ docPath }}({{ docEntryCount }} 条记录;值含版本信封 <code>__pgSync</code>)</strong>
          <div class="doc-actions">
            <button @click="refresh">刷新</button>
            <button @click="downloadDoc">导出 .json</button>
          </div>
        </div>
        <pre class="doc">{{ docText }}</pre>
      </section>

      <section class="card">
        <strong>存储事件(最多 12 条)</strong>
        <ul class="events">
          <li v-for="(line, i) in events" :key="i" class="mono">{{ line }}</li>
          <li v-if="!events.length" class="hint">暂无 storage 事件</li>
        </ul>
      </section>
    </aside>
    <section ref="root" class="pane-right"></section>
  </div>
</template>

<style scoped>
.layout {
  display: flex;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}
.pane-left {
  width: 46%;
  min-width: 360px;
  overflow: auto;
  background: var(--ark-bg);
  padding: 64px 20px 24px;
  color: var(--ark-fg);
}
.pane-right {
  flex: 1;
  min-width: 0;
  border-left: 1px solid rgba(255, 255, 255, 0.06);
  background: var(--ark-panel);
}
.pane-right > :deep(.chat-dialog) {
  width: 100%;
  height: 100%;
}
h1 {
  font-size: 22px;
  margin: 0 0 8px;
}
.hint {
  line-height: 1.55;
  color: var(--ark-muted);
  font-size: 13px;
  margin: 6px 0;
}
code {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.16);
}
.card {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid rgba(127, 127, 127, 0.22);
  background: rgba(127, 127, 127, 0.06);
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.kv {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.5;
  word-break: break-all;
}
.kv.warn {
  color: #f59e0b;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
}
textarea {
  width: 100%;
  box-sizing: border-box;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(127, 127, 127, 0.3);
  background: var(--ark-bg);
  color: var(--ark-fg);
  font: inherit;
  font-size: 13px;
  resize: vertical;
}
.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
}
button {
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(127, 127, 127, 0.3);
  background: rgba(127, 127, 127, 0.12);
  color: var(--ark-fg);
  cursor: pointer;
  font-size: 12px;
}
button:hover:not(:disabled) {
  border-color: #7c6ff0;
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
button.primary {
  background: #6c5ce7;
  border-color: #6c5ce7;
  color: #fff;
}
.doc-actions {
  display: flex;
  gap: 6px;
}
.doc {
  max-height: 260px;
  overflow: auto;
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.22);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}
.events {
  margin: 8px 0 0;
  padding-left: 18px;
  color: var(--ark-muted);
}
.events li {
  line-height: 1.6;
  word-break: break-all;
}
</style>
