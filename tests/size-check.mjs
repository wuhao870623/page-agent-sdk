// 体积监控薄 CLI(fix-stall-attribution-and-size-guard,2026-12-23)
// 阈值与文档注册表的唯一真相源在 tests/size-budget.mjs,本脚本只做三件事:
//   1) 逐产物断言(实测 ≤ 阈值)+ 打印余量;余量 < 3% 预警(非致命,不改退出码)
//   2) 文档体积数字对账(注册表逐条严格相等;失配 / 零命中 / 多命中 / 占位数不符即红)
//   3) --write-docs:按同一格式化规则把实测写回全部注册位(原子:任一失配不写任何文件)
// 运行:先 npm run build,再 node tests/size-check.mjs [--write-docs]
import { writeFileSync } from 'node:fs'
import {
  PRODUCTS, DOC_SITES, limitBytes, measure, assessHeadroom, checkDocSite, applyDocSite, readDoc,
} from './size-budget.mjs'

const KB = 1024, MB = 1024 * KB
let pass = 0, fail = 0
function assert(cond, msg) { if (cond) { pass++; console.log('  ✓', msg) } else { fail++; console.error('  ✗', msg) } }
const WRITE = process.argv.includes('--write-docs')
/** 阈值显示:达到 1MB 用 MB,否则用 KB(避免 880KB 显示成 0.86MB) */
const fmtLimit = (max) => (max >= MB ? `${(max / MB).toFixed(2)}MB` : `${(max / KB).toFixed(0)}KB`)
/** 注册位失配(非数字过期)的成因与修法 */
const KIND_HINT = {
  zero: '注册位零命中(文案被改写?)→ 更新 tests/size-budget.mjs 的 DOC_SITES',
  multi: '注册位命中多次(须恰好一次)→ 收紧 DOC_SITES 该条的 source',
  arity: '占位符 (num) 个数与 targets 数不一致 → 修正 DOC_SITES 该条',
  nodist: '产物文件缺失,无法实测(先 npm run build)',
}

console.log('[size-check] dist 产物体积监控' + (WRITE ? '(--write-docs 写回模式)' : ''))

// ---- 1) 产物断言 + 余量 ----
for (const p of PRODUCTS) {
  let size
  try { size = measure(p.file) } catch { size = null }
  if (size == null) {
    assert(false, `${p.label} ${p.file}: 文件不存在(先 npm run build)`)
    continue
  }
  const max = limitBytes(p.id)
  const head = assessHeadroom(size, max)
  const warn = head.low ? ' ⚠️ 余量不足 3%,按「实测 × 约 10%」重校 tests/size-budget.mjs' : ''
  assert(size <= max, `${p.label} ${p.file}: ${(size / KB).toFixed(1)}KB ≤ ${fmtLimit(max)}(余量 ${head.pct}%)${warn}`)
  if (size > max) console.error(`    超限: ${(size / KB).toFixed(1)}KB > ${fmtLimit(max)}`)
}

// ---- 2 / 3) 文档对账(默认)或写回(--write-docs) ----
if (!WRITE) {
  console.log('\n[size-check] 文档体积数字对账(注册表 tests/size-budget.mjs)')
  let bad = 0
  for (const site of DOC_SITES) {
    const r = checkDocSite(site)
    if (r.ok) { pass++; continue }
    bad++
    fail++
    if (r.kind === 'mismatch') {
      const got = r.values[r.at], exp = r.expected[r.at]
      console.error(`  ✗ ${site.file} 数字过期:文档 ${got.n}${got.unit} vs 实测 ${exp.n}${exp.unit}(${exp.id}${exp.gzip ? ' gzip' : ''})`)
    } else {
      console.error(`  ✗ ${site.file} ${KIND_HINT[r.kind] ?? r.kind}`)
    }
  }
  if (bad) console.error(`\n  文档体积数字问题 ${bad} 处 → 数字过期运行 node tests/size-check.mjs --write-docs 一键写回;注册位失配按上面提示改 DOC_SITES`)
} else {
  console.log('\n[size-check] --write-docs:先对全部注册位求写回结果(原子性:任一失配不写任何文件)')
  const texts = new Map()   // file → 写回后的整篇文本
  const counts = new Map()  // file → 替换的数字个数
  let bad = 0
  for (const site of DOC_SITES) {
    // 同一文件有多处失配时,后一处必须基于前一处的写回结果继续算
    const getText = (file) => texts.get(file) ?? readDoc(file)
    const r = applyDocSite(site, getText)
    if (!r.ok) { bad++; console.error(`  ✗ ${site.file} ${KIND_HINT[r.kind] ?? r.kind}`); continue }
    if (r.unchanged) continue
    texts.set(site.file, r.text)
    counts.set(site.file, (counts.get(site.file) ?? 0) + r.changed)
  }
  if (bad) {
    console.error(`\n==== size-check --write-docs: ${bad} 个注册位失配,未写任何文件 ====`)
    process.exit(1)
  }
  if (texts.size === 0) console.log('  全部注册位已与实测一致,无需写回')
  for (const [file, text] of texts) {
    writeFileSync(new URL(`../${file}`, import.meta.url), text)
    console.log(`  ✓ ${file}:写回 ${counts.get(file)} 处`)
    pass++
  }
  console.log('\n  写回完成,重跑 node tests/size-check.mjs 确认全绿')
}

console.log(`\n==== size-check: ${pass} passed, ${fail} failed ====`)
if (fail > 0) process.exit(1)
