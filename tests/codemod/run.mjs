#!/usr/bin/env node
/**
 * codemod 夹具回归(不依赖测试框架):node tests/codemod/run.mjs
 *
 * 步骤:
 *  1. 对 fixtures/in 做两次 dry-run(--report json),报告逐字节相同(确定性)
 *  2. 把 fixtures/in 拷到临时目录跑 --write,与 fixtures/out 逐字节比较(无多无少)
 *  3. 再跑一遍 --write:零改动(幂等),文件仍与 out 一致
 *  4. 按 fixtures/expect/<同名>.json 断言 dry-run 报告(调用点计数 / 人工清单原因 / 指定行状态)
 *  5. 永不触碰目录:openspec/ local/ node_modules/ dist/ doc/archive/ CHANGELOG.md 即使被 --paths 命中也不改
 * 任何断言失败 → 退出码 1。夹具目录本身永远不被写入。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const script = path.join(repoRoot, 'scripts/migrate-v5.mjs')
const fixtures = path.join(here, 'fixtures')
const IN = path.join(fixtures, 'in'), OUT = path.join(fixtures, 'out'), EXPECT = path.join(fixtures, 'expect')

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ✓', msg) } else { fail++; console.error('  ✗', msg) } }
const TSX = path.join(repoRoot, 'node_modules/tsx/dist/loader.mjs') // cwd 不在仓库里时 --import tsx 解析不到,用绝对路径
function runCodemod(args, cwd = repoRoot) {
  const r = spawnSync(process.execPath, ['--import', TSX, script, ...args], { cwd, encoding: 'utf8', env: { ...process.env, MIGRATE_V5_DEBUG: '' } })
  if (r.status !== 0) throw new Error(`codemod 退出码 ${r.status}\n${r.stderr}`)
  return r.stdout
}
function listFiles(dir, base = dir) {
  const out = []
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...listFiles(abs, base))
    else out.push(path.relative(base, abs))
  }
  return out.sort()
}
function compareTrees(actualDir, expectedDir, label) {
  const expected = listFiles(expectedDir)
  const actual = listFiles(actualDir)
  ok(JSON.stringify(actual) === JSON.stringify(expected), `${label}:文件清单一致(${expected.length} 个)`)
  if (JSON.stringify(actual) !== JSON.stringify(expected)) console.error('    expected', expected, '\n    actual  ', actual)
  for (const rel of expected) {
    const a = path.join(actualDir, rel), e = path.join(expectedDir, rel)
    if (!fs.existsSync(a)) { ok(false, `${label}:${rel} 缺失`); continue }
    const same = fs.readFileSync(a).equals(fs.readFileSync(e))
    ok(same, `${label}:${rel} 逐字节相同`)
    if (!same) {
      const A = fs.readFileSync(a, 'utf8').split('\n'), E = fs.readFileSync(e, 'utf8').split('\n')
      for (let i = 0; i < Math.max(A.length, E.length); i++) if (A[i] !== E[i]) { console.error(`    首个差异 L${i + 1}\n      expected: ${JSON.stringify(E[i])}\n      actual  : ${JSON.stringify(A[i])}`); break }
    }
  }
}
const sortedJson = (o) => JSON.stringify(Object.keys(o).sort().reduce((m, k) => ({ ...m, [k]: o[k] }), {}))

console.log('[codemod] 1. dry-run 确定性(两次报告逐字节相同)')
const dry1 = runCodemod(['--paths', IN, '--report', 'json'])
const dry2 = runCodemod(['--paths', IN, '--report', 'json'])
ok(dry1 === dry2, '两次 dry-run 报告逐字节相同')
const dry = JSON.parse(dry1)
ok(dry.mode === 'dry-run' && dry.tool === 'migrate-v5' && dry.reportVersion === 1, '报告头:{tool, reportVersion, mode}')
ok(dry.summary.files.failed === 1 && dry.summary.manualByReason.unparseable === 1, '夹具里恰有 1 个无法解析的代码块(08-docs.md 截断块),进人工清单')
ok(Object.keys(dry.summary.manualByReason).every((k, i, arr) => i === 0 || arr[i - 1].localeCompare(k) < 0), 'manualByReason 键有序')
ok(!dry.manual.some((m) => m.reason === 'segment-reverted' || m.reason === 'internal-overlap' || m.reason === 'invalid-output' || m.reason === 'internal-error'), '没有任何 internal-* / invalid-output / segment-reverted(全部调用点都被识别)')

console.log('[codemod] 2. --write 落盘与期望输出逐字节比较')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-v5-fixtures-'))
fs.cpSync(IN, tmp, { recursive: true })
const write1 = JSON.parse(runCodemod(['--paths', tmp, '--write', '--report', 'json']))
ok(write1.mode === 'write', '落盘报告 mode = write')
ok(write1.summary.files.changed === dry.summary.files.changed, `落盘改写文件数(${write1.summary.files.changed})与 dry-run 可改写数(${dry.summary.files.changed})一致`)
compareTrees(tmp, OUT, 'write#1')

console.log('[codemod] 3. 第二遍 --write 零改动(幂等)')
const write2 = JSON.parse(runCodemod(['--paths', tmp, '--write', '--report', 'json']))
ok(write2.summary.files.changed === 0, '第二遍改写文件数为 0')
ok(write2.summary.callSites.auto === 0 && write2.summary.callSites.partial === 0, '第二遍自动 / 部分改写的调用点数为 0')
compareTrees(tmp, OUT, 'write#2')

console.log('[codemod] 4. expect/*.json 断言(针对 dry-run 报告)')
const fileReports = new Map(dry.files.map((f) => [path.basename(f.path), f]))
for (const name of listFiles(EXPECT)) {
  const exp = JSON.parse(fs.readFileSync(path.join(EXPECT, name), 'utf8'))
  const base = name.replace(/\.json$/, '')
  const f = fileReports.get(base)
  if (!f) { ok(false, `${base}:dry-run 报告里没有该文件`); continue }
  console.log(`  - ${base}`)
  if (exp.callSites) {
    const statuses = f.sites.filter((s) => !s.api)
    const got = { total: statuses.length, auto: statuses.filter((s) => s.status === 'auto').length, partial: statuses.filter((s) => s.status === 'partial').length, manual: statuses.filter((s) => s.status === 'manual').length, unchanged: statuses.filter((s) => s.status === 'unchanged').length }
    ok(JSON.stringify(got) === JSON.stringify(exp.callSites), `callSites ${JSON.stringify(got)}`)
  }
  if (exp.manualByReason) {
    const got = {}
    for (const m of dry.manual) if (m.path === f.path) got[m.reason] = (got[m.reason] || 0) + 1
    ok(sortedJson(got) === sortedJson(exp.manualByReason), `manualByReason ${JSON.stringify(got)}`)
  }
  if (exp.apiRenames) {
    const got = {}
    for (const s of f.sites) if (s.api) { const a = (got[s.api] ||= { total: 0, auto: 0, manual: 0 }); a.total++; if (s.status === 'auto' || s.status === 'partial') a.auto++; else a.manual++ }
    ok(sortedJson(got) === sortedJson(exp.apiRenames), `apiRenames ${JSON.stringify(got)}`)
  }
  if (exp.segmentIssues) ok(JSON.stringify(f.segmentIssues.map((i) => ({ reason: i.reason, line: i.line }))) === JSON.stringify(exp.segmentIssues), `segmentIssues ${JSON.stringify(f.segmentIssues)}`)
  for (const want of exp.sites || []) {
    const cands = f.sites.filter((s) => s.line === want.line && (!want.api || s.api === want.api))
    if (!cands.length) { ok(false, `L${want.line}:报告里没有该调用点`); continue }
    const s = cands[0]
    ok(s.status === want.status, `L${want.line} ${want.api ? `[${want.api}] ` : ''}status = ${want.status}(实际 ${s.status})`)
    if (want.api) ok(s.api === want.api, `L${want.line} api = ${want.api}`)
    if (want.manual) ok(JSON.stringify(s.manual.map((m) => m.reason)) === JSON.stringify(want.manual), `L${want.line} manual = ${JSON.stringify(want.manual)}(实际 ${JSON.stringify(s.manual.map((m) => m.reason))})`)
    if (want.changes) for (const c of want.changes) ok(s.changes.includes(c), `L${want.line} changes 含「${c}」`)
  }
}

console.log('[codemod] 5. 永不触碰目录')
const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-v5-never-'))
const call = "import { createChatSdk } from 'page-agent-sdk'\ncreateChatSdk({ llm: x, systemPrompt: 'p' })\n"
for (const rel of ['openspec/a.ts', 'local/b.ts', 'node_modules/pkg/c.ts', 'dist/d.ts', 'doc/archive/e.md', 'CHANGELOG.md', 'tests/e2e/f.ts', 'ok.ts']) {
  const abs = path.join(tmp2, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, rel.endsWith('.md') ? '```ts\n' + call + '```\n' : call)
}
fs.writeFileSync(path.join(tmp2, 'CHANGELOG.md'), '```ts\n' + call + '```\n')
// never-touch 按 cwd 相对路径判定:这里把 cwd 换成临时目录,模拟「在仓库根目录运行」
const never = JSON.parse(runCodemod(['--paths', tmp2, '--write', '--report', 'json'], tmp2))
const untouched = ['openspec/a.ts', 'local/b.ts', 'node_modules/pkg/c.ts', 'dist/d.ts', 'doc/archive/e.md', 'CHANGELOG.md']
ok(untouched.every((rel) => fs.readFileSync(path.join(tmp2, rel), 'utf8').includes('systemPrompt')), 'openspec/ local/ node_modules/ dist/ doc/archive/ CHANGELOG.md 原样未动')
ok(fs.readFileSync(path.join(tmp2, 'ok.ts'), 'utf8').includes('prompt: { system:') && fs.readFileSync(path.join(tmp2, 'tests/e2e/f.ts'), 'utf8').includes('prompt: { system:'), '同目录下普通文件正常改写')
ok(never.roots.length === 1 && never.summary.files.scanned === 2, `只扫描到 2 个可改文件(实际 ${never.summary.files.scanned})`)
const glob = JSON.parse(runCodemod(['--paths', `${tmp2}/*.ts`, '--report', 'json'], tmp2))
ok(glob.summary.files.scanned === 1 && glob.files[0].path.endsWith('ok.ts'), '--paths 支持 glob(且 never-touch 仍生效)')

fs.rmSync(tmp, { recursive: true, force: true })
fs.rmSync(tmp2, { recursive: true, force: true })
console.log(`\n[codemod] ${pass} 通过,${fail} 失败`)
process.exit(fail ? 1 : 0)
