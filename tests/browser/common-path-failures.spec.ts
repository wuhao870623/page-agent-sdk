import { test, expect, type Page } from '@playwright/test'
import { mockLlm, fillInput, clickSend, waitForAgentIdle } from './_helpers'

/**
 * fix-common-path-failures 界面三条(评审 #9 / #10 / #11):
 * - 4.1 排队保留图片(生成中带图/纯图入队 → 轮到它时带图发出;修前图片被清掉)
 * - 4.2 新建 skill 当轮可读(SkillPanel 提交后 load_skill 读到提交时内容;之后表单草稿不串入)
 * - 4.3 大图查看后恢复页面滚动(宿主 body 无内联 overflow 时关闭/卸载都还原)
 */

async function realPng(page: Page): Promise<Buffer> {
  return await page.screenshot()
}

test.describe('fix-common-path-failures:界面三条(排队附件 / 新建 skill 当轮可读 / 大图还原滚动)', () => {
  const waitLoading = (page: Page) => page.waitForSelector('.chat-dialog .stop-btn', { timeout: 10_000 })

  test('4.1 生成中带图入队 → 轮到它时消息带图发出(修前图片被清掉)', async ({ page }) => {
    await page.goto('/examples/complex-demo/')
    await page.waitForSelector('.chat-dialog')
    await page.evaluate(() => (window as any).__sdk.setLlm({ apiKey: 'sk-test', model: 'gpt-4.1' })) // 多模态主模型
    const { calls } = await mockLlm(page, [
      { tool_calls: [{ name: 'read', arguments: { jsonPath: 'title' } }] },
      { text: 'A 完成回复' },
      { text: 'B 完成回复(带图)' },
    ], [2000, 0, 0])

    await fillInput(page, '任务A')
    await clickSend(page)
    await waitLoading(page)

    // 生成中:贴一张图 + 文字 → Enter 入队(图片随队保留,不再被清空丢弃)
    await page.setInputFiles('[data-test="attach-input"]', { name: 'q.png', mimeType: 'image/png', buffer: await realPng(page) })
    await expect(page.locator('[data-test="img-chips"] .img-chip')).toHaveCount(1) // 压缩落 chip 后再发(压缩是异步的)
    await fillInput(page, '任务B(带图)')
    await page.keyboard.press('Enter')

    await expect(page.locator('.queued-bar')).toBeVisible()
    await expect(page.locator('.queued-text')).toHaveText('任务B(带图)')

    // 放行后 B 自动执行:消息区出现带图缩略图(修前排队丢图 → 0 张)
    await expect.poll(() => calls(), { timeout: 30_000 }).toBeGreaterThanOrEqual(3)
    await expect.poll(async () => (await page.textContent('.chat-dialog')) || '', { timeout: 30_000 }).toContain('B 完成回复(带图)')
    await expect(page.locator('.msg-images .msg-image')).toHaveCount(1)
  })

  test('4.1 生成中纯图(无文字)入队 → 占位文本入队并带图发出(不产生空消息)', async ({ page }) => {
    await page.goto('/examples/complex-demo/')
    await page.waitForSelector('.chat-dialog')
    await page.evaluate(() => (window as any).__sdk.setLlm({ apiKey: 'sk-test', model: 'gpt-4.1' }))
    const { calls } = await mockLlm(page, [
      { tool_calls: [{ name: 'read', arguments: { jsonPath: 'title' } }] },
      { text: 'A 完成回复' },
      { text: '纯图回复' },
    ], [2000, 0, 0])

    await fillInput(page, '任务A')
    await clickSend(page)
    await waitLoading(page)

    // 生成中:只贴图不写字 → Enter(纯图发送是合法形态;入队的应是占位文本而非空串)
    await page.setInputFiles('[data-test="attach-input"]', { name: 'only.png', mimeType: 'image/png', buffer: await realPng(page) })
    await expect(page.locator('[data-test="img-chips"] .img-chip')).toHaveCount(1) // 压缩落 chip 后再发
    await page.press('.chat-dialog textarea', 'Enter')

    await expect(page.locator('.queued-bar')).toBeVisible()
    await expect(page.locator('.queued-text')).toHaveText('[image]')

    await expect.poll(() => calls(), { timeout: 30_000 }).toBeGreaterThanOrEqual(3)
    await expect.poll(async () => (await page.textContent('.chat-dialog')) || '', { timeout: 30_000 }).toContain('纯图回复')
    await expect(page.locator('.msg-images .msg-image')).toHaveCount(1)
  })

  test('4.2 SkillPanel 新建 skill 当轮可读:load_skill 读到提交时内容,后续表单草稿不串入', async ({ page }) => {
    await page.goto('/')
    await page.waitForSelector('.chat-dialog')
    // 打开「更多 → 创建 / 管理自定义 Skill」面板
    await page.click('.chat-dialog .more-btn')
    await page.click('.chat-dialog .more-item[title="创建 / 管理自定义 Skill"]')
    await page.waitForSelector('.skill-panel')
    const inputs = page.locator('.skill-panel input.field-input')
    await inputs.nth(0).fill('my-writer')
    await inputs.nth(1).fill('浏览器 E2E 测试 skill')
    await page.locator('.skill-panel textarea.field-input').fill('SKILL-ORIGINAL-42 全文指令')
    await page.click('.skill-panel .btn-primary')
    await expect(page.locator('.skill-panel .skill-list .skill-name').first()).toHaveText('my-writer')

    // 提交后:在表单里打一份新草稿(未提交)→ 已保存 skill 的内容不应跟着变(修前 getContent 是表单 ref 活引用)
    await page.locator('.skill-panel textarea.field-input').fill('DRAFT-B 未提交草稿')
    await page.click('.skill-panel .skill-close')

    const bodies: string[] = []
    page.on('request', (r) => {
      if (r.url().includes('/chat/completions') || r.url().includes('/v1/messages')) bodies.push(r.postData() || '')
    })
    await mockLlm(page, [
      { tool_calls: [{ name: 'load_skill', arguments: { name: 'my-writer' } }] },
      { text: 'my-writer 是一个测试写作 skill。' },
    ])
    await fillInput(page, 'my-writer 这个 skill 里写了什么?')
    await clickSend(page)
    await waitForAgentIdle(page)

    const loaded = bodies.find((b) => b.includes('SKILL-ORIGINAL-42'))
    expect(loaded, 'load_skill 回执含提交时的 skill 内容(修前读到空内容)').toBeTruthy()
    expect(bodies.some((b) => b.includes('DRAFT-B')), '未提交的表单草稿不串进已保存 skill').toBe(false)
  })

  test('4.3 大图查看后恢复页面滚动(宿主无内联 overflow 时关闭/卸载都还原)', async ({ page }) => {
    await page.goto('/examples/complex-demo/')
    await page.waitForSelector('.chat-dialog')
    await page.evaluate(() => (window as any).__sdk.setLlm({ apiKey: 'sk-test', model: 'gpt-4.1' }))
    await mockLlm(page, [{ text: '收到图片' }])
    await page.setInputFiles('[data-test="attach-input"]', { name: 'a.png', mimeType: 'image/png', buffer: await realPng(page) })
    await fillInput(page, '看这张图')
    await clickSend(page)
    await waitForAgentIdle(page)
    await expect(page.locator('.msg-images .msg-image')).toHaveCount(1)
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('')

    // 打开 → 锁滚动;Esc 关闭 → 还原(修前 prevOverflow==='' 永不还原 → 永久 hidden)
    await page.click('.msg-images .msg-image')
    await expect(page.locator('[data-test="image-viewer"] img')).toBeVisible()
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-test="image-viewer"]')).toHaveCount(0)
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('')

    // 打开态下组件卸载(重置会话 → 消息行卸载 → onBeforeUnmount)同样还原
    await page.click('.msg-images .msg-image')
    await expect(page.locator('[data-test="image-viewer"] img')).toBeVisible()
    await page.evaluate(() => (window as any).__sdk.resetSession())
    await expect(page.locator('[data-test="image-viewer"]')).toHaveCount(0)
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('')
  })
})
