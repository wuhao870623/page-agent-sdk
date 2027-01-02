#!/usr/bin/env node
// scripts/typecheck-src.mjs —— src 类型检查门禁
//
// 背景(2027-01-02 修正;发现于 5.0 阶段 1 验收):原门禁
//   npx tsc -p tsconfig.json --noEmit 2>&1 | grep 'error TS' | grep -v __tests__ | grep -v examples/
// 在仓库里任何一处有语法错时恒为空 —— tsc 先出语法诊断,只要有语法错就不再出语义诊断,而当时唯一的语法错
// 恰好在被过滤的测试目录里(sec-137.ts 一行「箭头函数直接返回对象、下一行紧跟裸 { 块」触发 TS 7.0.2 解析缺陷)。
// 门禁因此空转了很久:migrationMap.ts 的 121 处类型错与 10 处未使用声明都没被看到。
//
// 现在分两段判,任一段不满足即退出码 1:
//   ① 全仓(含测试与示例)零语法错(TS1xxx)—— 语法错会屏蔽全部语义诊断,出现即红并列出位置;
//   ② src 正式代码(排除 __tests__ 与 examples)零语义错 —— 过滤口径与原门禁一致。
// 被豁免目录里的语义诊断不拦,只在末尾报个数(不影响产物,但会让测试代码的类型慢慢失真)。
//
// 用法:node scripts/typecheck-src.mjs            跑门禁
//      node scripts/typecheck-src.mjs --all      额外打印被豁免目录里的全部诊断
//      node scripts/typecheck-src.mjs --self-test 只跑分类器的自测(不跑 tsc)
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const isSyntax = (code) => /^TS1\d{3}$/.test(code)
/** 与原门禁的 grep -v __tests__ / grep -v examples/ 同口径 */
export const isExempt = (file) => file.includes('__tests__/') || /(^|\/)examples\//.test(file)
const LINE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/

/** 把 tsc 输出解析成诊断列表;带位置的行逐条解析,其余含 error 的行整行保留(未知形态按拦截处理) */
export function parseDiagnostics(output) {
  const out = []
  for (const raw of output.split(/\r?\n/)) {
    if (!raw.includes('error TS')) continue
    const m = LINE.exec(raw)
    if (m) out.push({ file: m[1].replace(/\\/g, '/'), line: Number(m[2]), col: Number(m[3]), code: m[4], message: m[5], raw })
    else out.push({ file: '', line: 0, col: 0, code: '', message: raw.trim(), raw, unknown: true })
  }
  return out
}

/** 三分:语法错(全仓,拦)/ src 正式代码语义错(拦)/ 豁免目录语义错(不拦) */
export function splitDiagnostics(list) {
  const syntax = []
  const blocking = []
  const exempt = []
  for (const d of list) {
    if (d.unknown || isSyntax(d.code)) syntax.push(d)
    else if (isExempt(d.file)) exempt.push(d)
    else blocking.push(d)
  }
  return { syntax, blocking, exempt }
}

const fmt = (d) => (d.unknown ? d.message : `${d.file}:${d.line}:${d.col} ${d.code} ${d.message}`)
function printCapped(title, list, cap) {
  console.error(`${title}(${list.length} 条):`)
  for (const d of list.slice(0, cap)) console.error(`  ${fmt(d)}`)
  if (list.length > cap) console.error(`  … 其余 ${list.length - cap} 条略`)
}

function selfTest() {
  let n = 0
  const ok = (c, m) => { n++; if (!c) { console.error(`✗ ${m}`); process.exitCode = 1 } else console.log(`✓ ${m}`) }
  const sample = [
    'src/core/__tests__/modules/sec-137.ts(43,40): error TS1003: Identifier expected.',
    'src/core/sdk/migrationMap.ts(43,27): error TS2322: Type \'"rewrite"\' is not assignable to type \'"keep"\'.',
    'src/core/backends/serverSync.ts(21,3): error TS6133: \'sleep\' is declared but its value is never read.',
    'examples/minimal/main.ts(5,1): error TS6133: \'x\' is declared but its value is never read.',
    'src\\core\\sdk\\a.ts(1,1): error TS2322: windows 路径也要认',
    'error TS2688: 未知形态(无位置)',
    'not a diagnostic line',
  ].join('\n')
  const all = parseDiagnostics(sample)
  ok(all.length === 6, '自测 → 解析 6 条诊断(无 error 的行不计)')
  const { syntax, blocking, exempt } = splitDiagnostics(all)
  ok(syntax.length === 2 && syntax[0].line === 43 && syntax[1].unknown, '自测 → 语法错与无位置的未知形态都进「拦」')
  ok(blocking.length === 3 && blocking.every((d) => d.file.startsWith('src/core/') && !d.file.includes('__tests__')), '自测 → src 正式代码的语义错进「拦」(含 Windows 路径)')
  ok(exempt.length === 1 && exempt[0].file.startsWith('examples/'), '自测 → examples 的语义错进「豁免」')
  ok(splitDiagnostics(parseDiagnostics('src/core/__tests__/modules/sec-9.ts(9,9): error TS6133: unused')).blocking.length === 0, '自测 → 测试目录里的未使用声明不拦')
  ok(splitDiagnostics(parseDiagnostics('src/core/x.ts(1,1): error TS1005: \'}\' expected.')).syntax.length === 1, '自测 → 正式代码里的语法错进「拦」')
  ok(splitDiagnostics([]).blocking.length === 0 && splitDiagnostics([]).syntax.length === 0, '自测 → 空输出 = 全绿')
  console.log(`==== typecheck 自测:${n} 项 ====`)
  if (process.exitCode) process.exit(process.exitCode)
}

function main() {
  const showAll = process.argv.includes('--all')
  const tsc = join(ROOT, 'node_modules', '.bin', 'tsc')
  if (!existsSync(tsc)) { console.error('[typecheck] 找不到 node_modules/.bin/tsc,先 npm install'); process.exit(2) }
  const run = spawnSync(tsc, ['-p', 'tsconfig.json', '--noEmit'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
  })
  if (run.error) { console.error(`[typecheck] tsc 无法启动:${run.error.message}`); process.exit(2) }
  const all = parseDiagnostics(`${run.stdout ?? ''}\n${run.stderr ?? ''}`)
  const { syntax, blocking, exempt } = splitDiagnostics(all)
  // tsc 非零退出却一条都解析不出(输出形态变了 / 编译器自身崩溃):不能当绿
  if (run.status !== 0 && all.length === 0) {
    console.error('[typecheck] tsc 退出码非 0 但没有可解析的诊断 —— 先确认编译器输出形态:')
    console.error(`${run.stdout ?? ''}${run.stderr ?? ''}`.slice(0, 4000))
    process.exit(1)
  }
  const failed = syntax.length > 0 || blocking.length > 0
  if (syntax.length) {
    printCapped('语法错(全仓;语法错会屏蔽全部语义诊断,先修它们)', syntax, 30)
  }
  if (blocking.length) printCapped('src 正式代码的语义错', blocking, 80)
  if (failed) {
    console.error('==== typecheck:未通过 ====')
    process.exit(1)
  }
  if (exempt.length) {
    console.error(`[typecheck] 豁免目录(__tests__ / examples)另有 ${exempt.length} 条语义诊断未拦${showAll ? '' : ';看明细加 --all'}`)
    if (showAll) for (const d of exempt) console.error(`  ${fmt(d)}`)
  }
  console.log(`==== typecheck:通过(语法错 0;src 语义错 0)====`)
}

const args = process.argv.slice(2)
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (args.includes('--self-test')) selfTest()
else if (invokedDirectly) main()
