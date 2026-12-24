// 体积预算真相源的行为测试(fix-stall-attribution-and-size-guard,2026-12-23)
// 覆盖:纯函数(formatSize 边界 / assessHeadroom / limitBytes 同源)+ 注册表健康度
// (每条 source 在真实文档恰好命中一次、占位数与 targets 一致)+ 写回按捕获组位置替换且收敛。
// 数值过期不在这里断言 —— 那是 npm run test:size 的对账面;本模块只锁「机制本身」不坏,
// 避免对账漂移把 e2e 一起打红。期望值一律取产物的当前格式化值,测试里不写死字面阈值。
import * as fs from 'fs'
import { setupEnv, createAssert } from './_helpers.mjs'
import * as budget from '../size-budget.mjs'

const HEADLESS = 'dist/page-agent-sdk.headless.js'
const ESM = 'dist/page-agent-sdk.js'
const IIFE = 'dist/page-agent-sdk.iife.js'
/** 产物的当前格式化值 */
const cur = (file, gzip = false) => budget.formatSize(budget.measure(file, { gzip }))
const same = (bytes, n, unit) => { const f = budget.formatSize(bytes); return f.n === n && f.unit === unit }

export async function run() {
  setupEnv()
  const ctx = createAssert(); const { assert } = ctx
  const es = cur(HEADLESS), ee = cur(ESM), ei = cur(IIFE)

  console.log('[e2e:size-budget] formatSize(MB 一位小数 / KB 档取整到 10KB)')
  assert(same(1024 * 1024, 1, 'MB'), 'formatSize(1MB) → 1 MB(达标即 MB 档)')
  assert(same(1024 * 1024 + 60000, 1.1, 'MB'), 'formatSize(1.057MB) → 1.1 MB(一位小数四舍五入)')
  assert(same(1024 * 1024 - 1, 1020, 'KB'), 'formatSize(1MB-1) → 1020 KB(差 1 字节仍 KB 档,取整到 10KB)')
  assert(same(800 * 1024, 800, 'KB'), 'formatSize(800KB) → 800 KB')
  assert(same(804 * 1024, 800, 'KB'), 'formatSize(804KB) → 800 KB(10KB 档内的小改动不翻数字)')
  assert(same(806 * 1024, 810, 'KB'), 'formatSize(806KB) → 810 KB(跨过取整边界才翻)')
  assert(same(88 * 1024, 90, 'KB'), 'formatSize(88KB) → 90 KB(规格口径:取整到 10KB)')

  console.log('[e2e:size-budget] assessHeadroom(3% 预警线按原始值判定)')
  {
    const near = budget.assessHeadroom(860 * 1024, 880 * 1024)
    assert(near.low === true && near.pct === 2.3, '余量 2.27% → low=true, pct=2.3')
    const edgeMax = 880 * 1024
    assert(budget.assessHeadroom(edgeMax * (1 - 0.0296), edgeMax).low === true, '余量 2.96% → low=true(显示值四舍五入成 3.0 也不漏报)')
    assert(budget.assessHeadroom(800 * 1024, 880 * 1024).low === false, '余量 9.1% → low=false')
    const zero = budget.assessHeadroom(880 * 1024, 880 * 1024)
    assert(zero.pct === 0 && zero.low === true, '零余量 → pct=0, low=true')
  }

  console.log('[e2e:size-budget] PRODUCTS / limitBytes / e2e 同源(阈值只定义一处)')
  {
    assert(budget.PRODUCTS.length === 6, 'PRODUCTS 覆盖六个产物(iife / esm / umd / headless / legacy / css)')
    for (const p of budget.PRODUCTS) {
      assert(fs.existsSync(new URL(`../../${p.file}`, import.meta.url)), `产物文件存在:${p.file}(先 npm run build)`)
      assert(Number.isFinite(p.max) && p.max > 0, `阈值有限且为正:${p.id}`)
    }
    // 与 PRODUCTS 同源 = 取的是同一处定义;不钉字面值,下次重校阈值这里不需要跟着改
    for (const id of ['iife', 'esm', 'umd', 'headless', 'legacy', 'css']) {
      assert(budget.limitBytes(id) === budget.PRODUCTS.find((p) => p.id === id).max, `limitBytes('${id}') 与 PRODUCTS 同源(重校阈值只需改一处)`)
    }
    let threw = false
    try { budget.limitBytes('nope') } catch { threw = true }
    assert(threw, 'limitBytes 未知 id 抛错(防静默返 undefined)')
    // e2e 的体积断言必须消费同一真相源(防再次各自硬编码)
    const headlessSrc = fs.readFileSync(new URL('./headless-subpath.mjs', import.meta.url), 'utf8')
    const legacySrc = fs.readFileSync(new URL('./legacy-subpath.mjs', import.meta.url), 'utf8')
    assert(/limitBytes\('headless'\)/.test(headlessSrc), 'e2e headless-subpath 的阈值来自 limitBytes')
    assert(/limitBytes\('legacy'\)/.test(legacySrc), 'e2e legacy-subpath 的阈值来自 limitBytes')
    assert(!/sizeKB <= \d{3,}/.test(headlessSrc) && !/sizeKB <= \d{3,}/.test(legacySrc), '两处 e2e 不再有硬编码的数字阈值')
  }

  console.log('[e2e:size-budget] checkDocSite(命中数、失配分类、占位数校验)')
  {
    const site = { file: 'fake.md', source: 'ESM (num) vs main (num)', targets: [{ id: 'headless' }, { id: 'esm' }] }
    const real = () => `ESM ~${es.n} ${es.unit} vs main ~${ee.n} ${ee.unit}`
    assert(budget.checkDocSite(site, real).ok === true, '数字一致 → ok')
    const stale = budget.checkDocSite(site, () => 'ESM ~446 KB vs main ~963 KB')
    assert(stale.ok === false && stale.kind === 'mismatch', '数字过期 → mismatch')
    assert(budget.checkDocSite(site, () => '文案被改写,没有数字').kind === 'zero', '零命中 → zero')
    assert(budget.checkDocSite(site, () => `${real()}\n${real()}`).kind === 'multi', '多次命中 → multi')
    const one = { file: 'f', source: 'ESM (num)', targets: [{ id: 'headless' }] }
    assert(budget.checkDocSite(one, () => `ESM ~${es.n}${es.unit}`).ok === true, '紧贴单位(无空格)同样命中')
    assert(budget.checkDocSite(one, () => `ESM ${es.n} ${es.unit}`).ok === true, '无 ~ 前缀同样命中')
    const arity = budget.checkDocSite({ ...site, targets: [{ id: 'headless' }] }, real)
    assert(arity.ok === false && arity.kind === 'arity', '占位符 2 个但 targets 只有 1 个 → arity(干净的失败,不抛 TypeError)')
  }

  console.log('[e2e:size-budget] applyDocSite(按捕获组位置替换;写回后必收敛)')
  {
    const site = { file: 'fake.md', source: 'ESM (num) vs main (num)', targets: [{ id: 'headless' }, { id: 'esm' }] }
    const want = () => `ESM ~${es.n} ${es.unit} vs main ~${ee.n} ${ee.unit}`
    const r = budget.applyDocSite(site, () => 'ESM ~446 KB vs main ~963 KB')
    assert(r.ok === true && r.text === want() && r.changed === 2, '写回只替换数字与单位,返回整篇文档')
    // 位置陷阱 1:两个数字文本相同,前一个已正确、后一个过期 → 只能动后一个
    const trap1 = budget.applyDocSite(site, () => `ESM ~${es.n} ${es.unit} vs main ~${es.n} ${es.unit}`)
    assert(trap1.ok === true && trap1.text === want() && trap1.changed === 1, '同串两个数字:只改过期的后一个,前一个原样')
    // 位置陷阱 2:前一个的新值恰好等于后一个的旧值(2026-12-24 评审实测形态:曾写反并陷入不动点)
    const bundle = { file: 'README.md', source: String.raw`\| Bundle \| (num) ESM / (num) IIFE \| React dep`, targets: [{ id: 'esm' }, { id: 'iife' }] }
    const oldEsm = ee.n === 1.2 ? 1.1 : 1.2  // 一个不同于 ESM 当前值的过期数字
    const trap2 = budget.applyDocSite(bundle, () => `| Bundle | ~${oldEsm} MB ESM / ~${ee.n} ${ee.unit} IIFE | React dep`)
    assert(trap2.ok === true && trap2.text === `| Bundle | ~${ee.n} ${ee.unit} ESM / ~${ei.n} ${ei.unit} IIFE | React dep`, '前一个的新值等于后一个的旧值:两个数字各归其位')
    assert(budget.checkDocSite(bundle, () => trap2.text).ok === true, '一次写回后对账即通过(收敛,不进不动点)')
    // 排版保留:加粗、~、空格有无都原样
    const bold = { file: 'f', source: String.raw`\*\*(num)\*\* vs (num)`, targets: [{ id: 'headless' }, { id: 'esm' }] }
    const rb = budget.applyDocSite(bold, () => '**~446 KB** vs ~963KB')
    assert(rb.ok === true && rb.text === `**~${es.n} ${es.unit}** vs ~${ee.n}${ee.unit}`, '加粗 / ~ / 分隔有无全部保留')
    // 失配拒写;已一致不写
    assert(budget.applyDocSite(site, () => `${want()}\n${want()}`).ok === false, '多次命中 → 拒写(ok=false)')
    assert(budget.applyDocSite(site, () => '没有数字').kind === 'zero', '零命中 → 拒写(kind=zero)')
    assert(budget.applyDocSite({ ...site, targets: [{ id: 'headless' }] }, () => want()).kind === 'arity', '占位数不符 → 拒写(kind=arity)')
    const done = budget.applyDocSite(site, () => want())
    assert(done.ok === true && done.unchanged === true, '已一致 → unchanged,无替换')
  }

  console.log('[e2e:size-budget] 注册表 × 真实文档(走真正的 compile:每条恰好命中一次,占位数 = targets 数)')
  {
    const bad = []
    for (const site of budget.DOC_SITES) {
      const { re, count } = budget.compile(site.source)
      const hits = [...budget.readDoc(site.file).matchAll(re)].length
      if (hits !== 1 || site.targets.length !== count) bad.push(`${site.file}(命中 ${hits} 次 / 占位 ${count} / 目标 ${site.targets.length})`)
    }
    assert(bad.length === 0, `DOC_SITES ${budget.DOC_SITES.length} 条全部健康${bad.length ? `(异常: ${bad.join('; ')})` : ''}`)
  }

  return { pass: ctx.pass, fail: ctx.fail }
}
