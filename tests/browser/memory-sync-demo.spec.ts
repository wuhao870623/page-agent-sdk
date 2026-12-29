// memory-sync-demo(server-backup-sync):SDK createServerSyncStorage 正式入口
// 保存记忆→服务端文件信封 / 模拟离线→pending / 恢复→补同步 / 清本地缓存重载从服务端回填 / 状态显示
import { test, expect, type APIRequestContext, type Page } from '@playwright/test'

const SERVER_BASE = '/api/server-memory'
const DB = 'memory-sync-demo'

async function clearServer(request: APIRequestContext): Promise<void> {
  await request.post(`${SERVER_BASE}/clear-prefix`, { data: { prefix: `v:1::${DB}::` } })
  await request.post(`${SERVER_BASE}/clear-prefix`, { data: { prefix: `v:1::__pg_sync__::${DB}::` } })
}

async function getDoc(request: APIRequestContext): Promise<Record<string, { __pgSync?: number; value?: unknown; deleted?: boolean }>> {
  const res = await request.get(`${SERVER_BASE}/doc`)
  const data = await res.json() as { doc?: Record<string, { __pgSync?: number; value?: unknown; deleted?: boolean }> }
  return data.doc ?? {}
}

async function openDemo(page: Page): Promise<void> {
  page.on('dialog', (d) => { void d.accept() })
  await page.goto('/examples/memory-sync-demo/')
  await page.waitForSelector('.chat-dialog', { state: 'attached' })
  await expect(page.locator('.pane-left')).toContainText('记忆同步 · 服务端备份')
  await expect.poll(async () => page.evaluate(() => (window as any).__memorySyncDemo?.getStatus()?.remoteAvailable), { timeout: 8000 }).toBe(true)
}

async function statusOf(page: Page): Promise<any> {
  return page.evaluate(() => (window as any).__memorySyncDemo?.getStatus())
}

test.beforeEach(async ({ request }) => {
  await clearServer(request)
})

test('保存长期记忆 → 本地立即生效 + 服务端文件信封 + 状态显示', async ({ page, request }) => {
  await openDemo(page)
  await page.fill('#memory-draft', 'BROWSER_MEM_SAVED')
  await page.click('[data-test="save-memory"]')
  await expect.poll(async () => (await statusOf(page))?.pendingSync, { timeout: 8000 }).toBe(0)
  await expect(page.locator('.pane-left')).toContainText('BROWSER_MEM_SAVED')
  const doc = await getDoc(request)
  const memKey = Object.keys(doc).find((k) => k.endsWith('::memory'))
  expect(memKey).toBeTruthy()
  expect(doc[memKey!].__pgSync).toBe(1)
  expect(doc[memKey!].value).toBe('BROWSER_MEM_SAVED')
  const st = await statusOf(page)
  expect(st.sync).toBe(true)
  expect(st.remoteAvailable).toBe(true)
  expect(st.cacheBytes).toBeGreaterThan(0)
})

test('模拟服务端离线 → 待推送队列 → 恢复在线补同步', async ({ page, request }) => {
  await openDemo(page)
  await page.fill('#memory-draft', 'OFFLINE_BASE')
  await page.click('[data-test="save-memory"]')
  await expect.poll(async () => (await statusOf(page))?.pendingSync, { timeout: 8000 }).toBe(0)

  await page.click('[data-test="toggle-offline"]')
  await expect(page.locator('.pane-left')).toContainText('离线(')
  await page.fill('#memory-draft', 'OFFLINE_LATEST')
  await page.click('[data-test="save-memory"]')
  await expect.poll(async () => (await statusOf(page))?.pendingSync, { timeout: 8000 }).toBeGreaterThan(0)
  const stOffline = await statusOf(page)
  expect(stOffline.remoteAvailable).toBe(false)
  expect(stOffline.lastError).toBeTruthy()
  await expect(page.locator('.pane-left')).toContainText('OFFLINE_LATEST')
  let doc = await getDoc(request)
  const memKey = Object.keys(doc).find((k) => k.endsWith('::memory'))!
  expect(doc[memKey].value).toBe('OFFLINE_BASE')

  await page.click('[data-test="toggle-offline"]')
  await expect.poll(async () => (await statusOf(page))?.pendingSync, { timeout: 8000 }).toBe(0)
  await expect.poll(async () => {
    const d = await getDoc(request)
    return d[memKey]?.value
  }, { timeout: 8000 }).toBe('OFFLINE_LATEST')
  expect((await statusOf(page)).remoteAvailable).toBe(true)
})

test('清空本地缓存并重载 → 启动先从服务端回填会话与记忆', async ({ page, request }) => {
  await openDemo(page)
  await page.fill('#memory-draft', 'CACHE_REFILL')
  await page.click('[data-test="save-memory"]')
  await expect.poll(async () => (await statusOf(page))?.pendingSync, { timeout: 8000 }).toBe(0)
  const doc = await getDoc(request)
  expect(Object.values(doc).some((e) => e.value === 'CACHE_REFILL')).toBe(true)

  await page.click('[data-test="clear-cache"]')
  await page.waitForSelector('.chat-dialog', { state: 'attached' })
  await expect.poll(async () => page.evaluate(() => (window as any).__memorySyncDemo?.getStatus()?.remoteAvailable), { timeout: 8000 }).toBe(true)
  await expect(page.locator('.pane-left')).toContainText('CACHE_REFILL')
  const st = await statusOf(page)
  expect(st.cacheBytes).toBeGreaterThan(0)
  expect(st.lastPullAt).toBeTruthy()
})

test('服务端有新版本 → 立即同步拉取并重载应用最新记忆', async ({ page, request }) => {
  await openDemo(page)
  await page.fill('#memory-draft', 'BROWSER_LOCAL_V1')
  await page.click('[data-test="save-memory"]')
  await expect.poll(async () => (await statusOf(page))?.pendingSync, { timeout: 8000 }).toBe(0)
  const doc = await getDoc(request)
  const memKey = Object.keys(doc).find((k) => k.endsWith('::memory'))!
  const cur = doc[memKey]
  const newer = {
    __pgSync: 1,
    value: 'SERVER_NEWER_UI',
    version: ((cur.version as number) ?? 0) + 1,
    updatedAt: ((cur.updatedAt as number) ?? 0) + 1000,
    writer: 'ui-test',
  }
  const put = await request.put(`${SERVER_BASE}/kv`, { data: { key: memKey, value: newer, ifNewer: true } })
  expect(put.ok()).toBeTruthy()
  await Promise.all([
    page.waitForNavigation({ timeout: 8000 }).catch(() => {}),
    page.click('[data-test="sync-now"]'),
  ])
  await expect(page.locator('.pane-left')).toContainText('SERVER_NEWER_UI', { timeout: 8000 })
  expect((await getDoc(request))[memKey].value).toBe('SERVER_NEWER_UI')
})
