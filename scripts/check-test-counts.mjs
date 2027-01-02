#!/usr/bin/env node
/**
 * 测试计数对账(2026-09-09 六路审计 Batch A9)
 *
 * 背景:同一 release 曾三处计数漂移(CHANGELOG 漏报 selftest +22 / 错报 e2e +5 实为 +13、README 双语徽章
 * 停在两版前)。「计数同步」原是纯人工约定,本脚本把它变成发布前机械检查。
 *
 * 用法:
 *   node scripts/check-test-counts.mjs           # 静态对账:各文件「声明的计数」互相一致(CLAUDE.md / README×2 / CHANGELOG 最新版)
 *   node scripts/check-test-counts.mjs --run     # 实跑 npm test + test:e2e + test:browser 取真值再对账(慢;发布前用),
 *                                                 # 并做模块级下限比较(见下)
 *   node scripts/check-test-counts.mjs --floors  # 只做模块级下限比较:实跑 npm test + test:e2e(不跑 browser、不比对声明计数)
 *
 * 模块级下限(v5-api-config-redesign 任务 0.5;design D9「功能不减的证明」第 ② 项):
 *   断言总数不低于基线证明不了功能不减 —— 模块内删 20 条、别处补 20 条,总数不变。所以把每个模块的通过数存成基线
 *   (tests/baselines/selftest-modules.json / e2e-modules.json),逐模块比较:
 *     - 某模块通过数**低于**基线,且没在 tests/baselines/module-deltas.json 登记 → 判红,打印差了多少
 *     - 基线里有、本次没有的模块(被删 / 改名)同样判红,除非登记了差异
 *     - 登记过的模块:通过数低于登记的 `to` 仍判红(登记说降到 38 就不能是 37);本次多出来的新模块只提示,不判红
 *   module-deltas.json 结构:{ "<suite>:<module>": { "from": 旧通过数(须等于基线值), "to": 新通过数(0 = 已删除), "reason": "…" } }
 *   基线刷新:SELFTEST_MODULE_BASELINE=tests/baselines/selftest-modules.json npm test;E2E_MODULE_BASELINE=tests/baselines/e2e-modules.json npm run test:e2e
 *   (v5 迁移完成后统一刷一次基线并把 module-deltas.json 清空)。browser 套件不做模块级(Playwright 输出不适合解析,见 tests/baselines/README.md)。
 *
 * 退出码:0 = 全部一致;1 = 有漂移或下限不达标(输出差异清单);2 = 解析失败(需人工看输出格式是否变了)
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

const problems = []
const parseWarnings = []
const infos = []

/** 从各文件提取 { selftest, e2e, browser } 声明计数(提取不到记 parseWarnings,不直接判败) */
function collectDeclared() {
  const declared = {}

  // 1) CLAUDE.md 常用命令段(npm run test 行)+ 计数同步行(3375/1085/153)
  const claude = read('CLAUDE.md')
  const cm = claude.match(/npm run test\s+# 自测[^\d]*(\d+)\s*项断言/)
  if (cm) declared['CLAUDE.md 自测行'] = { selftest: +cm[1] }
  else parseWarnings.push('CLAUDE.md:未匹配到自测计数行(格式变了?)')
  const cmSync = claude.match(/计数同步\*\*:更新本文件断言计数\((\d+)\/(\d+)\/(\d+)\)/)
  if (cmSync) declared['CLAUDE.md 计数同步行'] = { selftest: +cmSync[1], e2e: +cmSync[2], browser: +cmSync[3] }
  else parseWarnings.push('CLAUDE.md:未匹配到计数同步行')

  // 1b) selftest 模块数(CLAUDE.md 声明 vs modules/sec-*.ts 实际文件数;Batch A3 曾写 116 实为 115)
  const cmMod = claude.match(/sec-NN\.ts`\((\d+)\s*个模块\)/)
  const modActual = readdirSync(join(root, 'src/core/__tests__/modules')).filter((f) => /^sec-\d+\.ts$/.test(f)).length
  if (cmMod) {
    if (+cmMod[1] !== modActual) problems.push(`[selftest 模块数] CLAUDE.md 声明 ${cmMod[1]} ≠ 实际 sec-*.ts 文件数 ${modActual}`)
  } else parseWarnings.push('CLAUDE.md:未匹配到 selftest 模块数声明行')

  // 2) README 双语徽章
  for (const f of ['README.md', 'README.zh-CN.md']) {
    const badge = read(f).match(/self%20tests-(\d+)%20asserts/)
    if (badge) declared[`${f} 徽章`] = { selftest: +badge[1] }
    else parseWarnings.push(`${f}:未匹配到 tests 徽章`)
  }

  // 3) CHANGELOG 的测试计数(取「selftest X → **Y**」等终值;段内无该项则跳过)
  //    ⚠️ 不能无条件取 [Unreleased](2026-09-30 修):它恒排在最新版本段之前,发布时条目会被搬进版本段、
  //    留它为空壳 —— 取空壳 = latest 是空串 = 该维度恒为 null = CHANGELOG 对账自始形同虚设(静默失效)。
  //    修法只前移到「最新版本段」而**不**回退到历史声明:CHANGELOG 的计数是「变化时才写」的增量记录
  //    (4.25.2 只写 selftest、4.25.0 才三个都写),且历史存在声明缺口(browser 末次声明 4.25.0 的 184、
  //    实际已 185)—— 拿历史值当基准会把这类缺口误报成漂移。段内无计数 = 该版未改计数 = 跳过,语义正确。
  //    2026-12-25 修订:开发期 CLAUDE.md / README 已按 [Unreleased] 的新计数更新,而 [Unreleased] 里就有
  //    「计数:… → **Y**」行 —— 这时仍拿上一个发布段当基准,整个开发周期对账都是红的(fix-silent-data-loss
  //    评审实测)。所以:[Unreleased] 里有计数箭头就拿它,没有(发布后被搬空的壳)才回落到最新版本段。
  const changelog = read('CHANGELOG.md')
  const firstVer = (() => { const m = /^## \[(?!Unreleased\])/m.exec(changelog); return m ? m.index : -1 })()
  if (firstVer === -1) parseWarnings.push('CHANGELOG:未找到版本段(是否全被 [Unreleased] 占据?)')
  const nextVer = firstVer === -1 ? -1 : changelog.indexOf('## [', firstVer + 1)
  const latest = firstVer === -1 ? '' : changelog.slice(firstVer, nextVer === -1 ? undefined : nextVer)
  const unrelStart = changelog.search(/^## \[Unreleased\]/m)
  const unrelEnd = unrelStart === -1 ? -1 : changelog.indexOf('\n## [', unrelStart + 1)
  const unreleased = unrelStart === -1 ? '' : changelog.slice(unrelStart, unrelEnd === -1 ? undefined : unrelEnd)
  const hasCounts = (text) => /(?:selftest|e2e|browser)\s+\d+\s*→\s*\*{0,2}\d+/.test(text)
  const useUnreleased = hasCounts(unreleased)
  const section = useUnreleased ? unreleased : latest
  const verName = useUnreleased ? 'Unreleased' : firstVer === -1 ? '最新版本' : ((changelog.slice(firstVer, firstVer + 40).match(/## \[([^\]]+)\]/) || [])[1] || '最新版本')
  const pick = (re) => { const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'); const m = [...section.matchAll(g)].pop(); return m ? +m[1] : null }
  const st = pick(/selftest\s+\d+\s*→\s*\*{0,2}(\d+)\*{0,2}/)
  const e2 = pick(/e2e\s+\d+\s*→\s*\*{0,2}(\d+)\*{0,2}/)
  const br = pick(/browser\s+\d+\s*→\s*\*{0,2}(\d+)\*{0,2}/)
  declared[`CHANGELOG ${verName}`] = { selftest: st, e2e: e2, browser: br }

  return declared
}

/** 实跑取真值;modules = 本次要跑的套件。返回 { selftest?, e2e?, browser?, modules: { selftest: {id: pass}, e2e: {...} } }
 *  汇总行与模块行都从同一段输出里解析;模块行格式由两个 runner 打印(selftest.ts / e2e-integration.mjs) */
const SUITE_CMDS = {
  selftest: { cmd: 'npm test', summary: /==== (\d+), \d+ failed ====/, module: /^\[selftest:(sec-\d+)\] (\d+) passed, \d+ failed$/gm },
  e2e: { cmd: 'npm run test:e2e', summary: /==== e2e: (\d+) passed/, module: /^\[e2e:([A-Za-z0-9_-]+)\] (\d+) passed, \d+ failed$/gm },
  browser: { cmd: 'npx playwright test --reporter=line 2>&1 | tail -5', summary: /(\d+) passed/ },
}
function collectActual(suites) {
  const actual = { modules: { selftest: {}, e2e: {} } }
  for (const label of suites) {
    const { cmd, summary, module } = SUITE_CMDS[label]
    // matchAll 需全局标志(line 64 pick 同款归一;修前三个裸正则均无 g → --run 必抛 TypeError 崩溃)
    const g = new RegExp(summary.source, summary.flags.includes('g') ? summary.flags : summary.flags + 'g')
    let out
    try {
      out = execSync(cmd, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20 * 60_000 })
    } catch (e) {
      out = (e.stdout || '') + (e.stderr || '')
      const m = [...out.matchAll(g)].pop()
      if (m) actual[label] = +m[1]
      else problems.push(`实跑 ${cmd} 失败(exit ${e.status});汇总行未解析`)
      if (module) parseModules(out, module, actual.modules[label])
      continue
    }
    const m = [...out.matchAll(g)].pop()
    if (m) actual[label] = +m[1]
    else parseWarnings.push(`实跑 ${cmd}:输出未匹配到汇总行`)
    if (module) parseModules(out, module, actual.modules[label])
  }
  return actual
}
/** 模块行解析;同一模块出现两次(重复注册)记 parseWarnings —— 基线要求键唯一 */
function parseModules(out, re, into) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
  for (const m of out.matchAll(g)) {
    if (m[1] in into) parseWarnings.push(`模块 ${m[1]} 的结果行出现了多次(重复注册?)`)
    into[m[1]] = +m[2]
  }
}

// ---- 模块级下限比较 ----
const BASELINE_FILES = { selftest: 'tests/baselines/selftest-modules.json', e2e: 'tests/baselines/e2e-modules.json' }
const DELTA_FILE = 'tests/baselines/module-deltas.json'
function readJson(rel) {
  if (!existsSync(join(root, rel))) { problems.push(`[floors] 缺少基线文件 ${rel}(采集方式见脚本头部注释)`); return null }
  try { return JSON.parse(read(rel)) } catch (e) { problems.push(`[floors] ${rel} 不是合法 JSON:${e.message}`); return null }
}
/** 逐模块比较:modules = { suite: { module: pass } },totals = { suite: 汇总行通过数 };
 *  返回 { suite: { baseline, run, below, delta, fresh } } 供打印 */
function checkFloors(modules, totals) {
  const deltas = readJson(DELTA_FILE) || {}
  const summary = {}
  for (const suite of Object.keys(BASELINE_FILES)) {
    const baseline = readJson(BASELINE_FILES[suite])
    if (!baseline) continue
    const run = modules[suite] || {}
    const row = summary[suite] = { baseline: Object.keys(baseline).length, run: Object.keys(run).length, below: 0, delta: 0, fresh: [] }
    // 基线里有的模块:通过数不能更低;没了要登记
    for (const [mod, floor] of Object.entries(baseline)) {
      const key = `${suite}:${mod}`
      const delta = deltas[key]
      if (!(mod in run)) {
        if (delta) { row.delta++; if (delta.to !== 0) parseWarnings.push(`[floors] ${key} 登记为差异(to=${delta.to})但本次没有跑这个模块`) }
        else problems.push(`[floors:${suite}] 模块 ${mod} 在基线里有 ${floor} 条通过,本次没有跑(被删 / 改名?)—— 删模块或改名要在 ${DELTA_FILE} 登记`)
        continue
      }
      if (run[mod] < floor) {
        if (delta) {
          row.delta++
          if (typeof delta.to === 'number' && run[mod] < delta.to) problems.push(`[floors:${suite}] 模块 ${mod} 通过 ${run[mod]} 低于登记的去向值 to=${delta.to}(基线 ${floor})`)
        } else { row.below++; problems.push(`[floors:${suite}] 模块 ${mod} 通过 ${run[mod]} 低于基线 ${floor}(差 ${floor - run[mod]} 条;语义翻转请在 ${DELTA_FILE} 登记 "${key}": { from, to, reason })`) }
      } else if (delta) row.delta++
    }
    // 本次有、基线没有的模块:只提示(新模块不判红;刷新基线时收进来)
    for (const mod of Object.keys(run)) if (!(mod in baseline)) row.fresh.push(mod)
    // 登记条目自检:from 要等于基线值;指向的模块要存在
    for (const [key, d] of Object.entries(deltas)) {
      if (!key.startsWith(suite + ':')) continue
      const mod = key.slice(suite.length + 1)
      if (!(mod in baseline)) parseWarnings.push(`[floors] ${key} 登记指向基线里不存在的模块`)
      else if (d.from !== baseline[mod]) parseWarnings.push(`[floors] ${key}.from=${d.from} 与基线值 ${baseline[mod]} 不一致`)
      if (d.to === 0 && mod in run) parseWarnings.push(`[floors] ${key} 登记为已删除(to=0)但本次仍在跑`)
    }
  }
  // 模块通过数之和应等于汇总通过数(解析漏行时这里先暴露)
  for (const suite of Object.keys(BASELINE_FILES)) {
    if (totals && totals[suite] != null) {
      const sum = Object.values(modules[suite] || {}).reduce((a, b) => a + b, 0)
      if (sum !== totals[suite]) parseWarnings.push(`[floors] ${suite} 模块通过数之和 ${sum} ≠ 汇总行 ${totals[suite]}(模块行有漏解析或汇总口径不同)`)
    }
  }
  return summary
}

// ---- 对账 ----
const doFloors = process.argv.includes('--floors')
const doRun = process.argv.includes('--run')
// --floors 只做下限:跳过静态对账(开发期文档计数往往滞后,别让无关漂移盖住下限信号)
const declared = doFloors && !doRun ? null : collectDeclared()
const actual = doRun ? collectActual(['selftest', 'e2e', 'browser']) : doFloors ? collectActual(['selftest', 'e2e']) : null
const floors = actual ? checkFloors({ selftest: actual.modules.selftest, e2e: actual.modules.e2e }, { selftest: actual.selftest, e2e: actual.e2e }) : null

// 声明值两两一致性(同维度只比都有值的)
if (declared) {
  for (const dim of ['selftest', 'e2e', 'browser']) {
    const entries = Object.entries(declared)
      .map(([src, counts]) => [src, counts[dim]])
      .filter(([, v]) => v != null)
    if (entries.length === 0) continue
    const ref = entries[0][1]
    for (const [src, v] of entries.slice(1)) {
      if (v !== ref) problems.push(`[${dim}] 声明计数不一致:${entries[0][0]}=${ref} vs ${src}=${v}`)
    }
  }

  // 声明值 vs 实测值
  if (actual) {
    for (const dim of ['selftest', 'e2e', 'browser']) {
      if (actual[dim] == null) continue
      for (const [src, counts] of Object.entries(declared)) {
        if (counts[dim] != null && counts[dim] !== actual[dim]) {
          problems.push(`[${dim}] ${src} 声明 ${counts[dim]} ≠ 实测 ${actual[dim]}`)
        }
      }
    }
  }
}

// ---- 输出 ----
const mode = doRun ? '静态 + 实跑 + 模块级下限' : doFloors ? '仅模块级下限' : '静态'
console.log('== 测试计数对账(' + mode + ')==')
if (declared) {
  for (const [src, counts] of Object.entries(declared)) {
    console.log(`  ${src}: selftest=${counts.selftest ?? '—'} e2e=${counts.e2e ?? '—'} browser=${counts.browser ?? '—'}`)
  }
}
if (actual) {
  const shown = doRun ? `selftest=${actual.selftest ?? '—'} e2e=${actual.e2e ?? '—'} browser=${actual.browser ?? '—'}` : `selftest=${actual.selftest ?? '—'} e2e=${actual.e2e ?? '—'}`
  console.log(`  实测: ${shown}`)
}
if (floors) {
  console.log('  模块级下限(基线 tests/baselines/*-modules.json,差异登记 module-deltas.json):')
  for (const [suite, r] of Object.entries(floors)) {
    console.log(`    ${suite}: 基线 ${r.baseline} 个模块 / 本次 ${r.run} 个;低于基线 ${r.below} 个;登记差异 ${r.delta} 个` + (r.fresh.length ? `;新模块 ${r.fresh.length} 个` : ''))
    if (r.fresh.length) infos.push(`[floors:${suite}] 基线里没有的模块:${r.fresh.join(', ')}(新加的模块不判红;刷新基线后收进来)`)
  }
}
for (const w of parseWarnings) console.log(`  ⚠️ ${w}`)
for (const i of infos) console.log(`  ℹ️ ${i}`)
if (problems.length) {
  console.log('\n✗ 发现计数漂移:')
  for (const p of problems) console.log('  - ' + p)
  process.exit(1)
}
console.log('\n✓ 计数一致' + (parseWarnings.length ? '(有解析警告,请核对输出格式)' : ''))
