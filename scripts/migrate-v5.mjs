#!/usr/bin/env node
/**
 * migrate-v5.mjs —— page-agent-sdk 4.x → 5.0 配置迁移 codemod(OpenSpec v5-api-config-redesign 任务 0.4)
 *
 * 用法:
 *   node --import tsx scripts/migrate-v5.mjs                       # dry-run(默认):逐文件逐处改动报告 + 人工清单 + 汇总
 *   node --import tsx scripts/migrate-v5.mjs --write               # 落盘
 *   node --import tsx scripts/migrate-v5.mjs --paths examples "demo/*.html"   # 目录 / 文件 / glob;默认见 DEFAULT_PATHS
 *   node --import tsx scripts/migrate-v5.mjs --report json         # 机器可读报告(结构稳定、键有序)
 *
 * 原则:
 *  - 只处理 createChatSdk( 第一个实参里的对象字面量,以及明确接收者的 7 个接口方法调用;其它一律进人工清单。
 *  - 用节点范围做文本切片式改写:没动的代码(注释、空行、引号风格)逐字节保持;每个代码段改完重新解析校验,
 *    失败即整段回退并进人工清单 —— 任何情况下不崩溃退出、不写坏文件。
 *  - 规则来源是 src/core/sdk/migrationMap.ts(单一来源),本文件只实现「怎么改」,不自带映射表。
 *  - 幂等:已迁移代码再跑一遍零改动(5.0 新键不在映射的 v4 列表里)。
 *
 * 永不触碰(即使被 --paths 命中):openspec/ · local/ · node_modules/ · dist/ · doc/archive/ · CHANGELOG.md
 */
import fs from 'node:fs'
import path from 'node:path'
import { parse } from '@babel/parser'
import { MIGRATION_MAP, findMigration } from '../src/core/sdk/migrationMap.ts'

const TOOL = 'migrate-v5'
const REPORT_VERSION = 1
const DEFAULT_PATHS = ['examples', 'demo', 'tests/e2e', 'tests/runtime', 'tests/browser', 'doc', 'README.md', 'README.zh-CN.md', 'skills']
/** 相对 cwd 的前缀;另有任一路径段为 node_modules 的也跳过 */
const NEVER_TOUCH_PREFIX = ['openspec/', 'local/', 'node_modules/', 'dist/', 'doc/archive/']
const NEVER_TOUCH_BASENAME = ['CHANGELOG.md']
const CODE_EXTS = new Set(['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.vue', '.html', '.htm', '.md'])
const CREATE_FN = 'createChatSdk'

/** 接口方法改名(MIGRATION_API 里机械可做的子集)。to = 新的被调用文本(null = 无机械替代,只进人工清单) */
const API_RENAMES = {
  afterRound: { to: 'flush', note: 'afterRound() 已删除;flush(opts?) = afterRound + flushStorage(异步、不 reject;不等落盘的场合写 void sdk.flush())' },
  flushStorage: { to: 'flush', note: 'flushStorage → flush:返回值由 Promise<void> 变为 Promise<FlushResult>,原调用形态保持' },
  hook: { to: 'on', note: 'hook(handler) → on(handler);另有 on(type, handler) 按事件类型过滤' },
  setLlm: { to: 'setModel', note: 'setLlm → setModel(input: ModelInput):先校验后提交,失败抛 SdkConfigError' },
  getFocus: { to: 'getFocuses', manual: 'getFocus() 删除;getFocuses() 返回 Focus[](原为单个 Focus | undefined),调用处需人工调整' },
  inspectContext: { to: 'inspect().context', note: 'inspectContext() 删除,改读 inspect().context' },
  listSessions: { to: null, manual: 'listSessions() 删除:改用 await refreshSessions() 后读响应式 sessions.value' },
}
const API_METHODS = new Set(Object.keys(API_RENAMES))
/** 允许改名的接收者:以 sdk / agent / chat / instance / pg 结尾的标识符(不分大小写),或以 .__sdk 结尾的成员表达式;可再接 .current / .value */
const RECEIVER_RE = /(sdk|agent|chat|instance|pg)$/i

// ---------- 从映射表派生的子表(不在本文件重复声明映射) ----------
const CAP_ENTRIES = new Map(MIGRATION_MAP.filter((e) => e.v4.startsWith('capabilities.')).map((e) => [e.v4.slice('capabilities.'.length), e]))
/** 默认开:false 才迁出关闭写法;true 省略 */
const CAP_DEFAULT_ON = new Set(['dataOps', 'fetch', 'planning', 'missionAnchor', 'workingMemory', 'focus', 'inspectEnv', 'vfs', 'skills', 'memory', 'summarization', 'subagent'])
/** opt-in:true 才迁出开启写法(verify / automation / agentCompression 另有合成逻辑) */
const CAP_OPT_IN = new Set(['domInspect', 'pageContext', 'domEdit', 'draftWrite', 'verify', 'automation', 'agentCompression'])
/** contextInspector:5.0 开关删除,两种取值都进人工清单 */
const CAP_REMOVED = 'contextInspector'
/** contextOptions 里 4.x 经 SDK 配置不生效的子键 */
const CONTEXT_DEAD_KEYS = new Set(MIGRATION_MAP.filter((e) => e.v4.startsWith('contextOptions.') && e.v5.length === 0).map((e) => e.v4.split('.')[1]))
/** subagent 子键改名:enabled → spawn,llm → model */
const SUBAGENT_RENAMES = new Map(MIGRATION_MAP.filter((e) => e.v4.startsWith('subagent.') && e.v5[0]?.startsWith('advanced.subagent.') && e.v5[0].split('.')[2] !== e.v4.split('.')[1]).map((e) => [e.v4.split('.')[1], e.v5[0].split('.')[2]]))
/** 预算三键:仅当 capabilities.automation 为字面量 true 才迁入 features.automation */
const BUDGET_KEYS = new Set(['tokenBudget', 'timeBudgetMs', 'maxAutoRetries'])

// ============================================================ CLI ==========
function parseArgs(argv) {
  const opts = { write: false, paths: null, report: 'text', help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--write') opts.write = true
    else if (a === '--report') { opts.report = (argv[++i] || 'text').toLowerCase() }
    else if (a.startsWith('--report=')) opts.report = a.slice('--report='.length).toLowerCase()
    else if (a === '--paths') { opts.paths = []; while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.paths.push(argv[++i]) }
    else if (a === '--help' || a === '-h') opts.help = true
    else throw new Error(`未知参数:${a}(--help 查看用法)`)
  }
  if (opts.paths && opts.paths.length === 0) opts.paths = null
  if (!['text', 'json'].includes(opts.report)) throw new Error(`--report 只支持 text / json,收到:${opts.report}`)
  return opts
}
function usage() {
  console.log(`用法:node --import tsx scripts/migrate-v5.mjs [--write] [--paths <目录|文件|glob …>] [--report json]

默认 dry-run,不改任何文件;--write 落盘。默认扫描(相对 cwd):${DEFAULT_PATHS.join(' ')}
永不触碰:${[...NEVER_TOUCH_PREFIX, ...NEVER_TOUCH_BASENAME].join(' ')}
--report json 输出机器可读报告(键有序);默认输出文本报告。`)
}

// ============================================================ 文件发现 ==========
function toPosix(p) { return p.split(path.sep).join('/') }
function neverTouch(rel) {
  const r = toPosix(rel)
  if (NEVER_TOUCH_BASENAME.includes(path.posix.basename(r))) return true
  if (NEVER_TOUCH_PREFIX.some((p) => r === p.replace(/\/$/, '') || r.startsWith(p))) return true
  return r.split('/').some((seg) => seg === 'node_modules')
}
function globToRegExp(pattern) {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '*') { if (pattern[i + 1] === '*') { re += '.*'; i++ } else re += '[^/]*' }
    else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`)
}
const isGlob = (p) => /[*?]/.test(p)
function walkDir(dir, out) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name)
    if (neverTouch(toPosix(path.relative(process.cwd(), abs)))) continue
    if (ent.isDirectory()) walkDir(abs, out)
    else if (ent.isFile() && CODE_EXTS.has(path.extname(ent.name).toLowerCase())) out.push(abs)
  }
  return out
}
/** 规范化成真实绝对路径(macOS 的 os.tmpdir() 是 /private/var 的符号链接,与 process.cwd() 不一致会让 never-touch 的相对路径判断失效) */
function realAbs(p) { try { return fs.realpathSync(path.resolve(process.cwd(), p)) } catch { return path.resolve(process.cwd(), p) } }
function expandPaths(paths) {
  const files = new Set()
  for (const p of paths) {
    if (isGlob(p)) {
      const norm = toPosix(p)
      const cut = norm.lastIndexOf('/', norm.search(/[*?]/))
      const base = cut >= 0 ? norm.slice(0, cut + 1) : ''
      const baseAbs = realAbs(base || '.')
      const re = globToRegExp(norm.slice(base.length))
      for (const f of walkDir(baseAbs, [])) if (re.test(toPosix(path.relative(baseAbs, f)))) files.add(f)
      continue
    }
    const abs = realAbs(p)
    if (neverTouch(toPosix(path.relative(process.cwd(), abs)))) continue
    if (!fs.existsSync(abs)) { console.error(`[migrate-v5] 路径不存在,跳过:${p}`); continue }
    if (fs.statSync(abs).isDirectory()) { for (const f of walkDir(abs, [])) files.add(f) }
    else if (CODE_EXTS.has(path.extname(abs).toLowerCase())) files.add(abs)
  }
  return [...files].sort()
}
function categoryOf(rel) {
  if (rel.startsWith('tests/e2e/')) return 'e2e'
  if (rel.startsWith('examples/') || rel.startsWith('demo/')) return 'examples'
  if (rel.startsWith('doc/') || rel.startsWith('skills/') || /^README(\.[a-zA-Z-]+)?\.md$/.test(rel)) return 'docs'
  return 'other'
}

// ============================================================ 代码段抽取 ==========
const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
function scriptSegments(source, defaultMode, offset) {
  const out = []
  for (const m of source.matchAll(SCRIPT_RE)) {
    const attrs = m[1]
    if (/\bsrc\s*=/.test(attrs)) continue
    const langM = /\blang\s*=\s*["']?([A-Za-z]+)/.exec(attrs)
    const lang = langM ? langM[1].toLowerCase() : ''
    const mode = lang === 'ts' ? 'ts' : lang === 'tsx' ? 'tsx' : defaultMode
    const start = offset + m.index + m[0].indexOf('>') + 1
    const end = start + m[2].length
    if (end > start) out.push({ start, end, code: m[2], mode, lang: `script${lang ? ':' + lang : ''}` })
  }
  return out
}
function modeFromLang(lang) {
  if (['ts', 'tsx', 'mts', 'cts', 'typescript'].includes(lang)) return lang === 'tsx' ? 'tsx' : 'ts'
  if (['js', 'javascript', 'mjs', 'cjs', 'jsx'].includes(lang)) return 'js'
  return null
}
function pushFence(out, source, start, end, lang) {
  const content = source.slice(start, end)
  if (!content.trim()) return
  if (lang === 'vue' || lang === 'html' || lang === 'htm') { out.push(...scriptSegments(content, 'js', start)); return }
  let mode = modeFromLang(lang)
  if (mode === null) {
    if (lang !== '') return // json / bash / text / mermaid … 不是代码
    if (/<script\b/.test(content)) { out.push(...scriptSegments(content, 'js', start)); return }
    mode = 'ts' // 无语言标注:按代码试解析
  }
  out.push({ start, end, code: content, mode, lang: lang || '(bare)' })
}
/** Markdown 围栏代码块(``` 与 ~~~;语言取 info string 首词) */
function mdSegments(source) {
  const out = []
  let off = 0
  let fence = null
  const lines = source.split('\n')
  for (let i = 0; i <= lines.length; i++) {
    const line = i < lines.length ? lines[i] : null
    if (fence) {
      const closeRe = fence.tilde ? /^ {0,3}~{3,}\s*$/ : /^ {0,3}(`{3,})\s*$/
      if (line === null || closeRe.test(line)) {
        pushFence(out, source, fence.contentStart, line === null ? source.length : off, fence.lang)
        fence = null
        if (line === null) break
      }
    } else if (line !== null) {
      const m = /^ {0,3}(`{3,})(.*)$/.exec(line) || /^ {0,3}(~{3,})(.*)$/.exec(line)
      if (m) fence = { ticks: m[1].length, tilde: m[1][0] === '~', lang: m[2].trim().split(/\s+/)[0].toLowerCase(), contentStart: off + line.length + 1 }
    }
    off += line === null ? 0 : line.length + 1
  }
  return out
}
function segmentsFor(file, source) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.md') return mdSegments(source)
  if (ext === '.vue' || ext === '.html' || ext === '.htm') return scriptSegments(source, 'js', 0)
  const mode = ext === '.tsx' || ext === '.jsx' ? 'tsx' : ['.js', '.mjs', '.cjs'].includes(ext) ? 'js' : 'ts'
  return [{ start: 0, end: source.length, code: source, mode, lang: ext.slice(1) }]
}

// ============================================================ 解析 ==========
function parseSegment(code, mode) {
  const plugins = mode === 'tsx' ? ['typescript', 'jsx'] : mode === 'ts' ? ['typescript'] : mode === 'jsx' ? ['jsx'] : []
  const attempts = mode === 'js' ? ['module', 'unambiguous', 'script'] : ['module', 'unambiguous']
  let lastErr
  for (const sourceType of attempts) {
    try { return parse(code, { sourceType, plugins, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true }) } catch (e) { lastErr = e }
  }
  throw lastErr
}
const SKIP_KEYS = new Set(['loc', 'leadingComments', 'trailingComments', 'innerComments', 'extra', 'range', 'errors', 'tokens', 'comments'])
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return
  visit(node)
  for (const k of Object.keys(node)) {
    if (SKIP_KEYS.has(k) || k === 'start' || k === 'end') continue
    const v = node[k]
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c, visit) }
    else if (v && typeof v.type === 'string') walk(v, visit)
  }
}
const TS_WRAPPERS = new Set(['TSAsExpression', 'TSTypeAssertion', 'TSNonNullExpression', 'TSSatisfiesExpression', 'TSInstantiationExpression'])
function unwrap(node) { let n = node; while (n && TS_WRAPPERS.has(n.type)) n = n.expression; return n }
function isCreateCall(node) {
  if (node.type !== 'CallExpression') return false
  const c = node.callee
  if (c.type === 'Identifier' && c.name === CREATE_FN) return true
  return c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier' && c.property.name === CREATE_FN
}
const isLit = (node, type, value) => !!node && node.type === type && (value === undefined || node.value === value)
const litBool = (node) => (isLit(node, 'BooleanLiteral', true) ? true : isLit(node, 'BooleanLiteral', false) ? false : undefined)

// ============================================================ 文本工具 ==========
function applyEdits(text, edits) {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1], cur = sorted[i]
    if (cur.start < prev.end) { const err = new Error(`编辑区间重叠 [${prev.start},${prev.end}) × [${cur.start},${cur.end})`); err.code = 'OVERLAP'; throw err }
  }
  let out = '', pos = 0
  for (const e of sorted) { out += text.slice(pos, e.start) + e.text; pos = e.end }
  return out + text.slice(pos)
}
/** 把 [from, to) 切片,并在切片内应用(段内绝对偏移的)编辑 */
function sliceWithEdits(code, from, to, edits) { return edits.length ? applyEdits(code.slice(0, to), edits).slice(from) : code.slice(from, to) }
function indentOf(code, pos) {
  const ls = code.lastIndexOf('\n', pos - 1) + 1
  const pre = code.slice(ls, pos)
  return /^\s*$/.test(pre) ? pre : ''
}
function skipWsFwd(code, i, end) { while (i < end && /\s/.test(code[i])) i++; return i }
function skipWsBwd(code, i, start) { while (i > start && /\s/.test(code[i - 1])) i--; return i }
function skipCommentFwd(code, i) {
  if (code.startsWith('//', i)) { const nl = code.indexOf('\n', i); return nl < 0 ? code.length : nl + 1 }
  if (code.startsWith('/*', i)) { const e = code.indexOf('*/', i + 2); return e < 0 ? code.length : e + 2 }
  return i
}
function skipWsAndCommentsFwd(code, i, end) { for (;;) { const j = skipWsFwd(code, i, end); const k = skipCommentFwd(code, j); if (k === j) return j; i = k } }
function skipWsAndCommentsBwd(code, i, start) {
  for (;;) {
    const j = skipWsBwd(code, i, start)
    if (j >= start + 2 && code.startsWith('*/', j - 2)) { const s = code.lastIndexOf('/*', j - 2); if (s >= start) { i = s; continue } }
    const ls = code.lastIndexOf('\n', j - 1) + 1
    if (code.startsWith('//', skipWsFwd(code, ls, j))) { i = ls; continue }
    return j
  }
}
/**
 * 删除对象字面量 obj 里的属性 prop 所需的编辑:连带相邻逗号一起去掉,保证结果仍是合法字面量。
 * 优先取属性后面的逗号(保住前一属性的逗号与后一属性的前导注释);没有再取前面的;都没有就只删属性本体。
 */
/**
 * 从对象字面量 obj 里删除一组属性所需的编辑(批量:相邻删除共用逗号时不会重叠)。
 * 每个属性:删本体 + 删其后的逗号;没有后逗号(末尾且无尾逗号)才删前逗号。
 * 属性独占一行时连缩进与换行一起删,不留空行(尾随注释的行不动);最后把重叠 / 相接的区间合并。
 */
function removalEdits(code, obj, props, leadOf) {
  const close = obj.end - 1
  const ranges = []
  const startOf = (p) => (leadOf && leadOf(p)) || p.start
  const indexOf = new Map(obj.properties.map((p, i) => [p, i]))
  const eatLine = (r) => {
    const ls = code.lastIndexOf('\n', r.start - 1) + 1
    if (ls > 0 && ls >= obj.start && /^\s*$/.test(code.slice(ls, r.start))) {
      let nl = r.end
      while (nl < code.length && code[nl] !== '\n' && /\s/.test(code[nl])) nl++
      if (code[nl] === '\n' && /^\s*$/.test(code.slice(r.end, nl))) return { start: ls, end: nl + 1 }
    }
    return r
  }
  if (props.length && props.length === obj.properties.length) return [{ start: obj.start, end: obj.end, text: '{}' }] // 属性全删:整体写成 {}
  const removed = new Set(props)
  for (const p of props) {
    const base = { start: startOf(p), end: p.end }
    let i = skipWsFwd(code, p.end, close)
    let commaAfter = code[i] === ',' ? i : -1
    if (commaAfter < 0) { i = skipWsAndCommentsFwd(code, p.end, close); if (code[i] === ',') commaAfter = i }
    if (commaAfter >= 0) {
      base.end = commaAfter + 1
      while (/[ \t]/.test(code[base.end] || '')) base.end++ // 单行写法:连逗号后的空格一起删,免得留下双空格
      ranges.push(eatLine(base)); continue
    }
    ranges.push(eatLine(base))
    // 无后逗号 = 末尾属性:前逗号要删在「连续被删的一段」之前(ui: true, streaming, dialog → ui 变末尾,其逗号才是多余的)
    let k = indexOf.get(p)
    while (k > 0 && removed.has(obj.properties[k - 1])) k--
    const first = obj.properties[k]
    const j = skipWsAndCommentsBwd(code, first.start, obj.start + 1)
    if (j > obj.start + 1 && code[j - 1] === ',') ranges.push({ start: j - 1, end: first.start }) // 前逗号 + 其后空白
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const r of ranges) {
    const last = merged[merged.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else merged.push({ ...r })
  }
  return merged.map((r) => ({ start: r.start, end: r.end, text: '' }))
}

/** 向已存在的对象字面量末尾追加若干属性文本(props: 已渲染的 "k: v" 串);保持单行 / 多行风格与尾逗号风格 */
function insertionEdit(code, obj, props) {
  if (!props.length) return null
  const open = obj.start + 1, close = obj.end - 1
  const inner = code.slice(open, close)
  const list = obj.properties
  const text = props.join(', ')
  if (list.length === 0) {
    if (inner.trim() === '') {
      if (inner.includes('\n')) { const pad = `${indentOf(code, obj.start)}  `; return { start: open, end: close, text: `\n${pad}${props.join(`,\n${pad}`)}\n${indentOf(code, obj.start)}` } }
      else return { start: open, end: close, text: inner.length === 0 ? ` ${text} ` : ` ${text}${inner}` }
    }
  }
  const last = list[list.length - 1]
  const afterLast = skipWsFwd(code, last.end, close)
  const trailingComma = code[afterLast] === ','
  const multiline = inner.includes('\n')
  const pad = indentOf(code, last.start)
  if (trailingComma) {
    if (multiline) return { start: afterLast + 1, end: afterLast + 1, text: `\n${pad}${props.join(`,\n${pad}`)},` }
    return { start: afterLast + 1, end: afterLast + 1, text: ` ${text},` }
  }
  if (multiline) return { start: last.end, end: last.end, text: `,\n${pad}${props.join(`,\n${pad}`)}` }
  return { start: last.end, end: last.end, text: `, ${text}` }
}
/** 对「已切片出来的对象文本」做末尾追加(先包裹成表达式重新解析,避免与切片内其它编辑错位) */
function insertIntoObjectText(text, props, mode) {
  const ast = parse(`(${text})`, { sourceType: 'module', plugins: mode === 'tsx' ? ['typescript', 'jsx'] : mode === 'ts' ? ['typescript'] : [] })
  const obj = ast.program.body[0].expression
  // 包裹的 "(" 使偏移整体 +1,这里减回去
  const rel = { start: obj.start - 1, end: obj.end - 1, properties: obj.properties.map((p) => ({ start: p.start - 1, end: p.end - 1 })) }
  return applyEdits(text, [insertionEdit(text, rel, props)])
}

// ============================================================ 树渲染 ==========
/** 叶子值:string = 普通值(渲染成 "k: v");{ method }: 方法简写后缀(渲染成 "k<suffix>") */
/** 对象文本(字符串)的顶层键集合;解析失败返回 null */
function objectTextKeys(text) {
  try { return objKeys(parse(`(${text})`, { sourceType: 'module', plugins: ['typescript'] }).program.body[0].expression) } catch { return null }
}
const isObjectText = (t) => typeof t === 'string' && t.trimStart().startsWith('{')
function leafStrings(node) { const out = []; for (const v of node.values()) { if (typeof v === 'string') out.push(v); else if (v && typeof v === 'object' && 'method' in v) out.push(v.method); else out.push(...leafStrings(v)) } return out }
const isMethodLeaf = (v) => v && typeof v === 'object' && 'method' in v
const fmtLeaf = (k, v, renderObj) => (typeof v === 'string' ? `${k}: ${v}` : isMethodLeaf(v) ? `${k}${v.method}` : `${k}: ${renderObj(v)}`)
/** 把前导注释原文(含原缩进)重缩进到 pad;每行以 pad 开头,不带尾换行 */
function reindentComment(text, pad) {
  const lines = text.replace(/\n$/, '').split('\n')
  const orig = /^\s*/.exec(lines[0])[0]
  return lines.map((l) => (l.trim() === '' ? '' : pad + (l.startsWith(orig) ? l.slice(orig.length) : l.replace(/^\s*/, '')))).join('\n')
}
function renderSingle(node) { return [...node].map(([k, v]) => fmtLeaf(k, v, (n) => `{ ${renderSingle(n)} }`)).join(', ') }
/** 渲染对象内部文本(不含花括号)。任一叶子含换行 / 带前导注释 / 单行过长 → 多行;comments: 叶子路径 → 前导注释原文 */
const hasCommentUnder = (comments, prefix, k) => !!comments && [...comments.keys()].some((key) => key === [...prefix, k].join('.') || key.startsWith([...prefix, k].join('.') + '.'))
const hasCommentBelow = (comments, prefix, k) => !!comments && [...comments.keys()].some((key) => key.startsWith([...prefix, k].join('.') + '.'))
function renderNode(node, indent, comments, prefix = []) {
  const single = renderSingle(node)
  const hasComment = [...node.keys()].some((k) => hasCommentUnder(comments, prefix, k))
  // 单行上下文(锚点不在行首,如 e2e 一行式调用)放宽单行阈值;多行上下文 100 列内保持单行
  const maxSingle = indent === '' ? 200 : 100
  if (!hasComment && !leafStrings(node).some((t) => t.includes('\n')) && single.length <= maxSingle) return ` ${single} `
  const pad = `${indent}  `
  return `\n${[...node].map(([k, v]) => {
    const path = [...prefix, k]
    const c = comments && comments.get(path.join('.'))
    const head = c ? `${reindentComment(c, pad)}\n` : ''
    // 内层 renderNode 的输出以「\n + 缩进」收尾(那是它自己的右花括号缩进),这里会再补一次,必须先去掉 —— 否则多出一行只有空白的空行
    const nested = !isMethodLeaf(v) && hasCommentBelow(comments, prefix, k) ? `{\n${renderNode(v, pad, comments, path).replace(/^\n/, '').replace(/\n[ \t]*$/, '')}\n${pad}}` : null
    return `${head}${pad}${fmtLeaf(k, v, () => nested ?? `{ ${renderSingle(v)} }`)}`
  }).join(',\n')},\n${indent}`
}
const renderObject = (node, indent, comments) => `{${renderNode(node, indent, comments)}}`
function buildTree(entries) {
  const root = new Map()
  for (const e of entries) {
    let m = root
    for (let i = 0; i < e.sub.length - 1; i++) {
      const k = e.sub[i]
      if (!m.has(k)) m.set(k, new Map())
      else if (typeof m.get(k) === 'string') { const err = new Error(`${e.sub.join('.')} 与同路径的叶子冲突`); err.code = 'CONFLICT'; throw err }
      m = m.get(k)
    }
    const leaf = e.sub[e.sub.length - 1]
    if (m.has(leaf)) { const err = new Error(e.sub.join('.')); err.code = 'CONFLICT'; throw err }
    m.set(leaf, e.text)
  }
  return root
}

/** 锚点属性行尾的同行注释(注释之后到行尾只有空白才算):返回 { start, end, text } 或 null */
function trailingCommentOf(code, anchor) {
  const nl = code.indexOf('\n', anchor.end)
  const stop = nl < 0 ? code.length : nl
  let i = anchor.end
  while (i < stop && /[ \t]/.test(code[i])) i++
  if (code[i] === ',') { i++; while (i < stop && /[ \t]/.test(code[i])) i++ } // 「属性, // 注释」是最常见的形态
  const isLine = code.startsWith('//', i)
  if (!isLine && !code.startsWith('/*', i)) return null
  const cEnd = isLine ? stop : code.indexOf('*/', i) + 2
  if (cEnd > stop || code.slice(cEnd, stop).trim() !== '') return null
  return { start: i, end: stop, text: code.slice(i, cEnd) }
}
/**
 * 用分组文本替换锚点属性。分组是多行时,锚点行尾的同行注释挪到分组上方:
 * 留在原处的话,它会跟到整个分组的右花括号之后,读起来像是在说那个分组而不是原来那个属性。
 * 分组是单行时保持原样(注释仍在这一行的末尾)。between 是属性与注释之间的文本(通常是逗号),原样接回分组之后。
 */
function anchorEdit(code, anchor, text, leadStart) {
  const edit = { start: leadStart || anchor.start, end: anchor.end, text }
  if (!text.includes('\n')) return edit
  const tc = trailingCommentOf(code, anchor)
  if (!tc) return edit
  const between = code.slice(anchor.end, tc.start).replace(/[ \t]+$/, '')
  const indent = indentOf(code, anchor.start)
  // 锚点带前导注释时,替换区间从注释行首开始,原缩进被区间吃掉,每行都要自己带缩进;
  // 不带时替换区间从属性本体开始,原缩进还在源码里 —— 让被挪上来的注释占这一行,分组文本另起一行并自带缩进
  const body = leadStart ? `${indent}${tc.text}\n${edit.text}` : `${tc.text}\n${indent}${edit.text}`
  return { start: edit.start, end: tc.end, text: `${body}${between}` }
}

// ============================================================ 属性工具 ==========
function keyNameOf(p) {
  if (!p || p.computed || !p.key) return null
  const k = p.key
  if (k.type === 'Identifier') return k.name
  if (k.type === 'StringLiteral') return k.value
  return null
}
/** 属性的前导注释块(babel 挂在 Property 的 leadingComments):注释之间、注释与属性之间只允许空白;返回 { start, text } 或 null */
function leadingCommentOf(p, code) {
  const cs = p.leadingComments
  if (!cs || !cs.length) return null
  // babel 会把前一属性行尾的 // 注释也挂到下一属性的 leadingComments 上;只取「独占一行」且与属性相邻的那一段
  const ownLine = (c) => code.slice(code.lastIndexOf('\n', c.start - 1) + 1, c.start).trim() === ''
  const wsBetween = (a, b) => code.slice(a.end, b).trim() === ''
  let i = cs.length - 1
  while (i >= 0 && ownLine(cs[i]) && wsBetween(cs[i], i + 1 < cs.length ? cs[i + 1].start : p.start)) i--
  const taken = cs.slice(i + 1)
  if (!taken.length) return null
  const start = code.lastIndexOf('\n', taken[0].start - 1) + 1
  return { start, text: code.slice(start, p.start).replace(/\s+$/, '') }
}
function propInfo(p, code) {
  const base = { node: p, start: p.start, end: p.end, lead: leadingCommentOf(p, code) }
  if (p.type === 'SpreadElement') return { ...base, kind: 'spread', key: null, argNode: p.argument }
  if (p.type === 'ObjectMethod') return { ...base, kind: 'method', key: keyNameOf(p), keyNode: p.key, valueNode: null, shorthand: false }
  if (p.type === 'ObjectProperty') return { ...base, kind: 'prop', key: keyNameOf(p), keyNode: p.key, valueNode: p.value, shorthand: !!p.shorthand }
  return { ...base, kind: 'other', key: null }
}
/** 叶子值文本(用于分组树):普通属性取值切片;方法简写取 { method: 后缀 } */
function leafValue(code, pi) {
  if (pi.kind === 'method') return { method: code.slice(pi.keyNode.end, pi.node.end) }
  return code.slice(pi.valueNode.start, pi.valueNode.end)
}
function presetName(argNode) {
  if (argNode.type === 'MemberExpression' || argNode.type === 'OptionalMemberExpression') {
    const obj = unwrap(argNode.object)
    if (obj.type === 'Identifier' && obj.name === 'presets') {
      if (!argNode.computed && argNode.property.type === 'Identifier') return argNode.property.name
      if (argNode.computed && argNode.property.type === 'StringLiteral') return argNode.property.value
    }
  }
  return null
}
function objKeys(obj) { const s = new Set(); for (const p of obj.properties) { const k = keyNameOf(p); if (k) s.add(k) } return s }
function findProp(obj, key) { return obj.properties.find((p) => (p.type === 'ObjectProperty' || p.type === 'ObjectMethod') && !p.computed && keyNameOf(p) === key) || null }
const isPlainProp = (pi, key) => pi && pi.kind === 'prop' && pi.key === key && !pi.node.computed

// ============================================================ 调用点迁移 ==========
/**
 * 处理一个 createChatSdk({...}) 调用点。返回 site 记录;编辑写入 S.edits(段内绝对偏移),由调用方并入 ctx.edits。
 */
function migrateCallSite(call, code) {
  const site = { status: 'unchanged', changes: [], manual: [], notes: [], callStart: call.start }
  const arg0 = call.arguments[0]
  let obj = arg0 ? unwrap(arg0) : null
  // 已迁移形态 createChatSdk(presets.X({...})):下钻到内层对象字面量
  if (obj && obj.type === 'CallExpression' && presetName(obj.callee) && obj.arguments[0] && unwrap(obj.arguments[0]).type === 'ObjectExpression') { site.presetWrapped = true; obj = unwrap(obj.arguments[0]) }
  if (!obj || obj.type !== 'ObjectExpression') {
    if (!arg0) return site
    site.status = 'manual'
    site.manual.push({ reason: 'non-literal-arg', message: '第一个实参不是对象字面量(变量 / 函数返回值 / 三元等),codemod 不追进去;请迁移其来源处的旧键', at: arg0.start })
    return site
  }
  const S = { edits: [], remove: new Set(), anchorProps: new Set(), anchorEdit: new Map(), droppedAnchor: new Map(), groups: new Map(), presetSpread: null, uiDone: false }
  const manual = (at, reason, message) => site.manual.push({ reason, message, at })
  const change = (text) => site.changes.push(text)
  const note = (text) => site.notes.push(text)
  const props = obj.properties.map((p) => propInfo(p, code))
  const leadOfNode = new Map(props.filter((pi) => pi.lead).map((pi) => [pi.node, pi.lead]))
  const byKey = new Map()
  for (const pi of props) if (pi.key && !byKey.has(pi.key)) byKey.set(pi.key, pi)
  const isObj = (key) => { const pi = byKey.get(key); return isPlainProp(pi, key) && pi.valueNode.type === 'ObjectExpression' ? pi.valueNode : null }
  const valText = (pi) => code.slice(pi.valueNode.start, pi.valueNode.end)
  const group = (top) => { if (!S.groups.has(top)) S.groups.set(top, { top, entries: [], anchor: null, comments: new Map() }); return S.groups.get(top) }
  /** 登记一条「旧键 → 新路径」;同组里已有其父路径的对象条目时直接插进去(如 maxMemoryRounds × contextOptions → context.tuning) */
  const addEntry = (top, sub, text, src, comment = null) => {
    const g = group(top)
    if (comment) g.comments.set(sub.join('.'), comment) // 前导注释随属性搬进复合对象
    const leafKey = sub[sub.length - 1]
    const parentPath = sub.slice(0, -1).join('.')
    const parent = sub.length > 1 && g.entries.find((e) => e.sub.join('.') === parentPath && isObjectText(e.text))
    if (parent) {
      const keys = objectTextKeys(parent.text)
      if (!keys) { S.remove.delete(src.node); manual(src.start, 'internal-error', '对象切片解析失败'); return }
      if (keys.has(leafKey)) { manual(src.start, 'target-conflict', `${src.key} → ${top}.${sub.join('.')} 的目标对象里已有同名子键,原样保留`); return }
      parent.text = insertIntoObjectText(parent.text, [fmtLeaf(leafKey, text, (n) => renderObject(n, ''))], 'ts')
      S.remove.add(src.node)
      return
    }
    if (isObjectText(text)) {
      const pref = sub.join('.')
      const deeper = g.entries.filter((e) => e.sub.length === sub.length + 1 && e.sub.slice(0, -1).join('.') === pref)
      if (deeper.length) {
        const keys = objectTextKeys(text)
        const clash = keys ? deeper.filter((d) => keys.has(d.sub[d.sub.length - 1])) : deeper
        if (!keys || clash.length) { manual(src.start, 'target-conflict', `${top}.${pref} 的目标对象里已有同名子键(${clash.map((d) => d.sub[d.sub.length - 1]).join(' / ')}),相关旧键原样保留`); if (keys) { for (const d of deeper) if (!clash.includes(d)) S.remove.add(d.src.node); for (const d of deeper) if (!clash.includes(d)) g.entries.splice(g.entries.indexOf(d), 1); return } }
        for (const d of deeper) { text = insertIntoObjectText(text, [fmtLeaf(d.sub[d.sub.length - 1], d.text, (n) => renderObject(n, ''))], 'ts'); g.entries.splice(g.entries.indexOf(d), 1); S.remove.add(d.src.node) }
      }
    }
    g.entries.push({ sub, text, src })
    if (!g.anchor || src.start < g.anchor.start) g.anchor = src.node // 锚点 = 源码顺序最靠前的来源
  }

  // ---- 预扫描
  const capObj = isObj('capabilities')
  const capVals = new Map()
  let capsLiteral = !!capObj
  if (capObj) for (const p of capObj.properties) {
    const k = keyNameOf(p)
    if (p.type !== 'ObjectProperty' || !k || p.computed || p.value.type !== 'BooleanLiteral') { capsLiteral = false; break }
    capVals.set(k, p.value)
  }
  const capB = (k) => (capsLiteral && capVals.has(k) ? capVals.get(k).value : undefined)
  const capAutomationOn = capB('automation') === true
  const capAgentCompOn = capB('agentCompression') === true
  const capVerify = capB('verify')
  const llmObj = isObj('llm')
  const uiPi = byKey.get('ui')
  const uiObj = isObj('ui')
  const uiDropped = isPlainProp(uiPi, 'ui') && (isLit(uiPi.valueNode, 'BooleanLiteral', true) || isLit(uiPi.valueNode, 'StringLiteral', 'default'))
  const uiBlocked = !!uiPi && !uiObj && !uiDropped // ui 是变量 / false:不能并入
  const streamingPi = byKey.get('streaming')
  const hasStreaming = isPlainProp(streamingPi, 'streaming')
  const dialogPi = byKey.get('dialog')
  const hasDialog = isPlainProp(dialogPi, 'dialog')

  // ---- humanConfirm × approval.humanConfirmTool 取 AND 合成 features.humanConfirmation(两处来源都在这里处理)
  const hcTopPi = byKey.get('humanConfirm')
  const approvalPi = byKey.get('approval')
  const approvalObj = isObj('approval')
  const hctP = approvalObj ? findProp(approvalObj, 'humanConfirmTool') : null
  const hcTopLit = isPlainProp(hcTopPi, 'humanConfirm') ? litBool(hcTopPi.valueNode) : undefined
  const hctLit = hctP ? litBool(hctP.value) : undefined
  if (hctP && hctLit === undefined) manual(hctP.start, 'approval-human-confirm-tool-non-literal', 'approval.humanConfirmTool 不是布尔字面量,请手工改成 features.humanConfirmation(与顶层 humanConfirm 取 AND)')
  if (isPlainProp(hcTopPi, 'humanConfirm') && hcTopLit === undefined) manual(hcTopPi.start, 'human-confirm-non-literal', 'humanConfirm 的值不是布尔字面量,请手工改成 features.humanConfirmation')
  const hcResolvable = (!hctP || hctLit !== undefined) && (!isPlainProp(hcTopPi, 'humanConfirm') || hcTopLit !== undefined)
  if (hcResolvable && (hctP || isPlainProp(hcTopPi, 'humanConfirm'))) {
    const result = (hctP ? hctLit : true) && (isPlainProp(hcTopPi, 'humanConfirm') ? hcTopLit : true)
    if (result === false) { addEntry('features', ['humanConfirmation'], 'false', hcTopPi && hcTopLit === false ? hcTopPi : approvalPi, hcTopPi && hcTopLit === false && hcTopPi.lead ? hcTopPi.lead.text : null); change('humanConfirm × approval.humanConfirmTool → features.humanConfirmation:false(取 AND)') }
    else change('humanConfirm / approval.humanConfirmTool 均为 true → 去掉(5.0 默认 true)')
    if (isPlainProp(hcTopPi, 'humanConfirm') && (result === true || hcTopLit === true)) S.remove.add(hcTopPi.node)
  }

  // ---- ui 组:dialog 整体并入 + streaming 搬家(两者谁先出现谁触发,顺序无关)
  const handleUi = (trigger) => {
    const d = hasDialog ? dialogPi.valueNode : null
    const streamTxt = hasStreaming ? valText(streamingPi) : null
    if (uiBlocked) { // ui 是变量 / false:不能并入
      if (d) manual(dialogPi.start, 'ui-non-literal-merge', 'ui 不是对象字面量(变量 / false),dialog 无法并入 ui;请手工改成 ui: { ...dialog }')
      if (hasStreaming) manual(streamingPi.start, 'ui-non-literal-merge', 'ui 不是对象字面量(变量 / false),streaming 无法并入 ui;请手工改成 ui: { streaming }')
      return
    }
    if (uiObj) {
      const uiKeys = objKeys(uiObj)
      const parts = []
      if (d) {
        const clash = [...objKeys(d)].filter((k) => uiKeys.has(k))
        if (clash.length) manual(dialogPi.start, 'target-conflict', `dialog 与已有的 ui 对象同有子键 ${clash.join(' / ')},dialog 原样保留,请手工合并`)
        else { if (d.properties.length) parts.push(code.slice(d.start + 1, d.end - 1).trim().replace(/,\s*$/, '')); S.remove.add(dialogPi.node); change('dialog → 并入已有 ui 对象') }
      }
      if (hasStreaming) {
        if (uiKeys.has('streaming')) manual(streamingPi.start, 'target-conflict', '顶层 streaming 与已有 ui.streaming 冲突,原样保留')
        else { parts.push(`streaming: ${streamTxt}`); S.remove.add(streamingPi.node); change('streaming → 并入已有 ui.streaming') }
      }
      const ins = insertionEdit(code, uiObj, parts)
      if (ins) S.edits.push(ins)
      return
    }
    // 新建 ui:dialog 内部文本整体切片(注释随之保留),streaming 插进去;锚点 = 被去掉的 ui:true 或触发者
    let text = d ? code.slice(d.start, d.end) : null
    if (!d) { // 只有 streaming
      addEntry('ui', ['streaming'], streamTxt, streamingPi, streamingPi.lead ? streamingPi.lead.text : null); change('streaming → ui.streaming'); return
    }
    if (hasStreaming) {
      if (objKeys(d).has('streaming')) manual(streamingPi.start, 'target-conflict', '顶层 streaming 与 dialog 内的同名子键冲突,原样保留')
      else { text = insertIntoObjectText(text, [`streaming: ${streamTxt}`], 'ts'); S.remove.add(streamingPi.node); change('streaming → ui.streaming') }
    }
    const anchor = S.droppedAnchor.get('ui') || (hasDialog && trigger === dialogPi ? dialogPi.node : streamingPi.node)
    S.edits.push(anchorEdit(code, anchor, `ui: ${text}`))
    S.anchorProps.add(anchor)
    if (hasDialog && anchor !== dialogPi.node) S.remove.add(dialogPi.node)
    change('dialog → ui(整体并入)')
  }

  // ---- 逐属性处理
  for (const pi of props) {
    if (pi.kind === 'spread') {
      const name = presetName(pi.argNode)
      if (name) {
        if (S.presetSpread) { S.presetSpread.multiple = true; continue } // 多个预设展开:都不包,人工处理
        S.presetSpread = { pi, name }
      } else {
        manual(pi.start, 'foreign-spread', `展开 ...${code.slice(pi.argNode.start, pi.argNode.end)} 的来源里可能含旧键,codemod 不追进去;若是预设成员可写成 createChatSdk(名字({...}))`)
      }
      continue
    }
    if (!pi.key) { manual(pi.start, 'computed-key', '属性键是计算表达式,无法静态识别,未处理'); continue }
    const entry = findMigration(pi.key)
    if (!entry) continue // 5.0 新键或未知键:原样

    // ===== rewrite 类
    if (isPlainProp(pi, 'ui')) {
      if (uiDropped) { S.remove.add(pi.node); S.droppedAnchor.set('ui', pi.node); change("ui:true/'default' → 去掉(5.0 用 {} 或省略)"); continue }
      continue // false / 对象:原样(对象是 dialog / streaming 的合并目标)
    }
    if ((hasDialog && pi === dialogPi) || (hasStreaming && pi === streamingPi)) {
      if (S.uiDone) continue // 另一个已触发 handleUi,本键已被处理 / 删除 / 留人工清单
      S.uiDone = true; handleUi(pi); continue
    }
    if (isPlainProp(pi, 'storage')) {
      const v = pi.valueNode
      if (v.type === 'ObjectExpression') {
        const en = findProp(v, 'enabled')
        if (en) {
          const lit = litBool(en.value)
          if (lit === false) {
            const others = v.properties.filter((p) => p !== en).map((p) => keyNameOf(p)).filter(Boolean)
            S.edits.push({ start: v.start, end: v.end, text: 'false' })
            change(`storage.enabled:false → storage:false${others.length ? `(丢弃 ${others.join(' / ')})` : ''}`)
          } else if (lit === true) { S.edits.push(...removalEdits(code, v, [en])); change('storage.enabled:true → 去掉') }
          else manual(en.start, 'storage-enabled-non-literal', 'storage.enabled 不是布尔字面量,请手工处理')
        }
      }
      continue
    }
    if (isPlainProp(pi, 'subagent')) {
      const v = pi.valueNode
      if (v.type !== 'ObjectExpression') { manual(pi.start, 'subagent-non-literal', 'subagent 的值不是对象字面量,无法迁到 advanced.subagent'); continue }
      const rel = []
      for (const p of v.properties) {
        const k = keyNameOf(p)
        if (p.type !== 'ObjectProperty' || !SUBAGENT_RENAMES.has(k)) continue
        const nk = SUBAGENT_RENAMES.get(k)
        if (p.shorthand) rel.push({ start: p.start, end: p.end, text: `${nk}: ${code.slice(p.value.start, p.value.end)}` })
        else rel.push({ start: p.key.start, end: p.key.end, text: nk })
        change(`subagent.${k} → advanced.subagent.${nk}`)
      }
      addEntry('advanced', ['subagent'], sliceWithEdits(code, v.start, v.end, rel), pi, pi.lead ? pi.lead.text : null)
      if (!rel.length) change('subagent → advanced.subagent')
      continue
    }
    if (isPlainProp(pi, 'verify')) {
      if (capVerify === false) { S.remove.add(pi.node); continue } // 恒赢:在 capabilities 分支留痕
      const v = pi.valueNode
      if (v.type !== 'ObjectExpression') { manual(pi.start, 'verify-non-literal', 'verify 的值不是对象字面量,无法迁到 features.verify'); continue }
      const en = findProp(v, 'enabled')
      const enLit = en ? litBool(en.value) : undefined
      if (en && enLit === undefined) { manual(en.start, 'verify-enabled-non-literal', 'verify.enabled 不是布尔字面量,请手工处理'); continue }
      const rest = v.properties.filter((p) => p !== en)
      if (enLit === false) {
        addEntry('features', ['verify'], 'false', pi, pi.lead ? pi.lead.text : null); change('verify.enabled:false → features.verify:false')
        if (rest.length) manual(pi.start, 'verify-disabled-drops-keys', `verify.enabled:false 迁为 features.verify:false,同对象的 ${rest.map((p) => keyNameOf(p)).filter(Boolean).join(' / ')} 被丢弃(4.x 本就未启用自检),请确认`)
        continue
      }
      if (!rest.length) {
        if (capVerify === true) { addEntry('features', ['verify'], 'true', pi, pi.lead ? pi.lead.text : null); change('verify:{enabled:true} → features.verify:true(capabilities.verify:true)'); continue }
        if (capObj && !capsLiteral) { manual(pi.start, 'verify-with-non-literal-caps', 'verify 为空或仅 enabled,而 capabilities 不是字面量,无法确认自检是否开启,请手工处理'); continue }
        S.remove.add(pi.node); change(`verify:${en ? '{enabled:true}' : '{}'} → 去掉(4.x 本就未开启自检)`)
        manual(pi.start, en ? 'verify-enabled-true-alone' : 'verify-empty', en ? '4.x 里仅 verify.enabled:true 不开启自检(需 check / maxAttempts / adversarial 或 capabilities.verify),已按 4.x 行为去掉;若本意是开启请写 features.verify:true' : 'verify:{} 在 4.x 是关闭、5.0 是开启;已按 4.x 行为去掉,若要开启请写 features.verify:true')
        continue
      }
      addEntry('features', ['verify'], sliceWithEdits(code, v.start, v.end, en ? removalEdits(code, v, [en]) : []), pi, pi.lead ? pi.lead.text : null)
      change('verify → features.verify(去掉 enabled)'); continue
    }
    if (isPlainProp(pi, 'humanConfirm')) { continue } // 已在预扫描处理(未解析 → 原样 + 人工清单)
    if (isPlainProp(pi, 'approval')) {
      const v = pi.valueNode
      if (v.type !== 'ObjectExpression') { manual(pi.start, 'approval-non-literal', 'approval 的值不是对象字面量,无法迁到 features.approval'); continue }
      const toolsP = findProp(v, 'tools'), confirmP = findProp(v, 'confirm'), rememberP = findProp(v, 'remember')
      const rel = []
      let rulesText = null, dropped = false
      if (toolsP) {
        const tv = toolsP.value
        if (tv.type === 'ArrayExpression' && tv.elements.every((el) => el && el.type === 'StringLiteral')) {
          if (confirmP) { rel.push(...removalEdits(code, v, [toolsP])); dropped = true }
          else { rulesText = `{ ${tv.elements.map((el) => `${el.value}: 'ask'`).join(', ')} }`; rel.push({ start: toolsP.key.start, end: tv.end, text: `rules: ${rulesText}` }) }
        } else manual(toolsP.start, 'approval-tools-non-literal', 'approval.tools 不是字符串字面量数组,无法改成 rules(每个工具名对应 ask),请手工处理')
      }
      if (hctP && hctLit !== undefined) rel.push(...removalEdits(code, v, [hctP]))
      let text = sliceWithEdits(code, v.start, v.end, rel)
      if (dropped) { change('approval.tools → 丢弃(与 confirm 并存只留 confirm)'); note('approval 同时有 tools 与 confirm:4.x 里 confirm 完全覆盖 tools,已只保留 confirm') }
      else if (rulesText) change('approval.tools → features.approval.rules(每个工具名对应 ask)')
      if (!toolsP && !confirmP) {
        const rememberLit = rememberP ? litBool(rememberP.value) : undefined
        if (rememberLit === true) { text = insertIntoObjectText(text, ["rules: { '*': 'ask' }"], 'ts'); change("approval.remember:true → 补 rules: { '*': 'ask' }"); note("只写了 remember:true 而没有 tools / confirm:4.x 全部工具确认、5.0 全放行,已补 rules:{'*':'ask'} 保持 4.x 行为") }
        else manual(pi.start, 'approval-intercepts-nothing', 'approval 没有 tools / confirm(且 remember 不为 true):4.x 不装审批中间件,5.0 会装但全放行并警告;请确认是否删除该键或补 rules')
      }
      addEntry('features', ['approval'], text, pi, pi.lead ? pi.lead.text : null)
      if (!dropped && !rulesText) change('approval → features.approval')
      continue
    }
    if (isPlainProp(pi, 'capabilities')) {
      if (!capsLiteral) { manual(pi.start, 'capabilities-non-literal', 'capabilities 的值不是「布尔字面量的对象」(常量取值 / 含非布尔项 / 计算键),整条无法自动拆分,请手工改成 features / skills / memory / subagents'); continue }
      const capChange = []
      let remnant = null
      // capabilities 属性自己的前导注释:只随第一条派生条目走(多个子键各带一份会变成复制注释)
      let capLead = pi.lead ? pi.lead.text : null
      const takeCapLead = () => { const c = capLead; capLead = null; return c }
      for (const p of pi.valueNode.properties) {
        const k = keyNameOf(p)
        const val = p.value.value
        if (k === CAP_REMOVED) {
          if (val === true) { capChange.push('capabilities.contextInspector:true → 去掉(5.0 开关删除、中间件恒装)'); manual(p.start, 'context-inspector-removed', 'capabilities.contextInspector 开关已删除(中间件恒装):true 已去掉;inspectContext() 改读 inspect().context') }
          else { remnant = p; capChange.push('capabilities.contextInspector:false → 原样保留'); manual(p.start, 'context-inspector-removed', 'capabilities.contextInspector:false 在 5.0 没有等价写法(开关删除、中间件恒装,inspectContext 改读 inspect().context),已原样保留请人工删除该键') }
          continue
        }
        const me = CAP_ENTRIES.get(k)
        if (!me || (!CAP_DEFAULT_ON.has(k) && !CAP_OPT_IN.has(k))) { manual(p.start, 'capabilities-unknown-key', `capabilities.${k} 不在 20 个已知子键里,未处理`); continue }
        const target = me.v5[0]
        if (CAP_DEFAULT_ON.has(k)) {
          if (val !== false) continue
          const [t0, ...ts] = target.split('.')
          addEntry(t0, ts, 'false', pi, takeCapLead()); capChange.push(`capabilities.${k}:false → ${target}:false`); continue
        }
        if (val !== true || k === 'verify' || k === 'automation' || k === 'agentCompression') continue
        const [t0, ...ts] = target.split('.')
        addEntry(t0, ts, 'true', pi, takeCapLead()); capChange.push(`capabilities.${k}:true → ${target}:true`)
      }
      if (capAutomationOn) {
        const parts = []
        for (const bk of BUDGET_KEYS) { const bp = byKey.get(bk); if (isPlainProp(bp, bk)) { parts.push(`${bk}: ${valText(bp)}`); S.remove.add(bp.node); change(`${bk} → features.automation.${bk}`) } }
        addEntry('features', ['automation'], parts.length ? `{ ${parts.join(', ')} }` : 'true', pi, takeCapLead())
        capChange.push(`capabilities.automation:true → features.automation${parts.length ? '(含预算键)' : ':true'}`)
      }
      if (capAgentCompOn) {
        const dp = byKey.get('decisionTimeoutMs')
        addEntry('features', ['agentCompression'], isPlainProp(dp, 'decisionTimeoutMs') ? `{ timeoutMs: ${valText(dp)} }` : 'true', pi, takeCapLead())
        if (isPlainProp(dp, 'decisionTimeoutMs')) { S.remove.add(dp.node); change('decisionTimeoutMs → features.agentCompression.timeoutMs') }
        capChange.push(`capabilities.agentCompression:true → features.agentCompression${dp ? '(含 decisionTimeoutMs)' : ':true'}`)
      }
      if (capVerify === true && !isPlainProp(byKey.get('verify'), 'verify')) { addEntry('features', ['verify'], 'true', pi, takeCapLead()); capChange.push('capabilities.verify:true → features.verify:true') }
      if (capVerify === false) {
        addEntry('features', ['verify'], 'false', pi, takeCapLead()); capChange.push('capabilities.verify:false → features.verify:false')
        const vp = byKey.get('verify')
        if (isPlainProp(vp, 'verify')) { S.remove.add(vp.node); manual(vp.start, 'cap-false-overrides-object', 'capabilities.verify:false 与 verify 对象同传:false 恒赢,已迁为 features.verify:false 并丢弃 verify 对象(同对象的其余键一并丢弃)') }
      }
      S.remove.add(pi.node)
      if (remnant) { const edit = { start: pi.start, end: pi.end, text: `capabilities: { ${code.slice(remnant.start, remnant.end)} }` }; S.edits.push(edit); S.anchorProps.add(pi.node); S.anchorEdit.set(pi.node, edit) }
      for (const c of capChange) change(c)
      continue
    }
    if (isPlainProp(pi, pi.key) && BUDGET_KEYS.has(pi.key)) {
      if (capAutomationOn) continue // 已在 capabilities 分支迁入并删除
      manual(pi.start, 'budget-without-automation', `${pi.key} 需要 capabilities.automation 为字面量 true 才迁入 features.automation;当前未开(4.x 本就无效)或 capabilities 非字面量,原样保留`)
      continue
    }
    if (isPlainProp(pi, 'decisionTimeoutMs')) {
      if (capAgentCompOn) continue
      manual(pi.start, 'decision-timeout-without-agent-compression', 'decisionTimeoutMs 只在 capabilities.agentCompression 为字面量 true 时才有意义;当前未开或 capabilities 非字面量,原样保留(4.x 本就无效)')
      continue
    }
    if (isPlainProp(pi, 'contextOptions')) {
      const v = pi.valueNode
      if (isLit(v, 'BooleanLiteral', false)) { S.remove.add(pi.node); change('contextOptions:false → 去掉(4.x 是空操作)'); manual(pi.start, 'context-options-false', 'contextOptions:false 在 4.x 是空操作(不关压缩),该取值 5.0 删除;已去掉,要真正关闭压缩请写 features.summarization:false'); continue }
      if (v.type !== 'ObjectExpression') { manual(pi.start, 'context-options-non-literal', 'contextOptions 的值不是对象字面量,无法迁到 context.tuning'); continue }
      const dead = v.properties.filter((p) => p.type === 'ObjectProperty' && !p.computed && CONTEXT_DEAD_KEYS.has(keyNameOf(p)))
      addEntry('context', ['tuning'], sliceWithEdits(code, v.start, v.end, removalEdits(code, v, dead)), pi, pi.lead ? pi.lead.text : null)
      if (dead.length) { change(`contextOptions → context.tuning(去掉无效子键 ${dead.map((p) => keyNameOf(p)).join(' / ')})`); note(`contextOptions.${dead.map((p) => keyNameOf(p)).join(' / ')} 在 4.x 经 SDK 配置就不生效,已去掉`) }
      else change('contextOptions → context.tuning')
      continue
    }
    if ((pi.key === 'contextWindow' || pi.key === 'maxOutputTokens') && isPlainProp(pi, pi.key)) {
      if (llmObj) {
        if (findProp(llmObj, pi.key)) { manual(pi.start, 'target-conflict', `顶层 ${pi.key} 与 llm 对象内同名键冲突,原样保留`); continue }
        S.edits.push(insertionEdit(code, llmObj, [`${pi.key}: ${valText(pi)}`])); S.remove.add(pi.node); change(`${pi.key} → 并入 model.${pi.key}`); continue
      }
      manual(pi.start, 'model-caps-no-llm-object', `顶层 ${pi.key} 要并入模型配置对象,但 llm 不是对象字面量(实例 / 变量):实例场景改用 defineModel(instance, { ${pi.key} }),原样保留`)
      continue
    }
    if (entry.kind === 'remove') { manual(pi.start, 'removed-key', `${pi.key} 在 5.0 删除:${entry.note || ''}`); continue }

    // ===== keep / rename / move / merge
    if (entry.kind === 'keep') continue
    const [top, ...sub] = entry.v5[0].split('.') // v5 条目是完整点分路径
    if (entry.kind === 'rename' && sub.length === 0) {
      // 同层改名:只替换键范围(简写属性展开),值与注释逐字保留
      if (pi.kind === 'method' || !pi.shorthand) S.edits.push({ start: pi.keyNode.start, end: pi.keyNode.end, text: top })
      else S.edits.push({ start: pi.start, end: pi.end, text: `${top}: ${code.slice(pi.valueNode.start, pi.valueNode.end)}` })
      change(`${pi.key} → ${top}`); continue
    }
    // 目标已在字面量里但是变量 / 非对象 → 人工;是对象 → 登记后由物化阶段一次性并入
    if (!isObj(top) && byKey.has(top) && pi.key !== top) { manual(pi.start, 'target-not-object', `${pi.key} → ${entry.v5.join('.')} 的目标 ${top} 不是对象字面量,无法并入,原样保留`); continue }
    addEntry(top, sub, leafValue(code, pi), pi, pi.lead ? pi.lead.text : null)
    change(isObj(top) ? `${pi.key} → 并入已有 ${entry.v5.join('.')}` : `${pi.key} → ${entry.v5.join('.')}`)
  }

  // ---- 后置:capabilities.X:false 与 X 的声明 / 对象同传 → false 恒赢
  for (const k of ['vfs', 'verify']) {
    const g = S.groups.get('features'); if (!g) continue
    const same = g.entries.filter((e) => e.sub.length === 1 && e.sub[0] === k)
    if (same.length >= 2 && same.some((e) => e.text === 'false')) {
      for (const e of same) if (e.text !== 'false') { g.entries.splice(g.entries.indexOf(e), 1); S.remove.add(e.src.node); manual(e.src.start, 'cap-false-overrides-object', `capabilities.${k}:false 与顶层 ${k} 对象同传:false 恒赢,已迁为 features.${k}:false 并丢弃 ${k} 对象`) }
    }
  }
  for (const k of ['skills', 'memory', 'subagents']) {
    const g = S.groups.get(k); if (!g) continue
    const top = byKey.get(k)
    if (isPlainProp(top, k) || (top && top.kind === 'method')) {
      S.groups.delete(k)
      S.edits.push({ start: top.valueNode ? top.valueNode.start : top.start, end: top.valueNode ? top.valueNode.end : top.end, text: 'false' })
      change(`${k} 声明 → ${k}:false(capabilities.${k === 'subagents' ? 'subagent' : k}:false 恒赢)`)
      manual(top.start, 'cap-false-overrides-object', `capabilities.${k === 'subagents' ? 'subagent' : k}:false 与顶层 ${k} 声明同传:false 恒赢(5.0 声明即开),已迁为 ${k}:false 并丢弃原声明`)
    }
  }

  // ---- 物化分组
  for (const g of S.groups.values()) {
    const entries = g.entries
    const existing = isObj(g.top)
    if (existing) {
      const conflicts = mergeIntoExisting(S, code, existing, entries, g.comments)
      if (conflicts.length) for (const e of conflicts) if (e) manual(e.src.start, 'target-conflict', `${e.src.key} → ${g.top}.${e.sub.join('.')} 的目标对象里已有同名子键,原样保留`)
      change(`并入已有 ${g.top} 对象`)
      continue
    }
    let text
    if (entries.every((e) => e.sub.length === 0)) {
      const texts = [...new Set(entries.map((e) => e.text))]
      if (texts.length > 1) { manual(g.anchor.start, 'target-conflict', `${g.top} 有多个不同的取值(${texts.join(' / ')}),原样保留`); continue }
      text = `${g.top}: ${texts[0]}`
    } else {
      let tree
      try { tree = buildTree(entries) }
      catch (e) { manual(g.anchor.start, 'target-conflict', `${g.top} 分组内子键重复(${e.message});相关旧键原样保留`); continue }
      text = `${g.top}: ${renderObject(tree, indentOf(code, g.anchor.start), g.comments)}`
    }
    for (const e of entries) S.remove.add(e.src.node)
    const anchor = S.droppedAnchor.get(g.top) || g.anchor
    if (!S.anchorProps.has(anchor)) { const edit = anchorEdit(code, anchor, leadOfNode.has(anchor) ? indentOf(code, anchor.start) + text : text, leadOfNode.get(anchor) && leadOfNode.get(anchor).start); S.edits.push(edit); S.anchorProps.add(anchor); S.anchorEdit.set(anchor, edit) }
    else { const prev = S.anchorEdit.get(anchor); if (prev) prev.text += `, ${text}`; else { const ins = insertionEdit(code, obj, [text]); if (ins) S.edits.push(ins) } } // 锚点已被别的分组占用:紧接其后(同为 capabilities 来源的 skills/memory/subagents:false)
  }

  // ---- 预设展开包装
  if (S.presetSpread) {
    const { pi, name, multiple } = S.presetSpread
    if (multiple) manual(pi.start, 'multiple-preset-spreads', '同一实参里有多个 ...presets.x 展开,无法机械合并,两个展开都原样保留,请人工处理')
    else if (site.presetWrapped) manual(pi.start, 'preset-spread-in-wrapped', 'presets.x({...}) 内又有 ...presets.y 展开,内层展开原样保留,请人工处理')
    else {
      S.remove.add(pi.node)
      S.edits.push({ start: arg0.start, end: arg0.start, text: `presets.${name}(` }, { start: arg0.end, end: arg0.end, text: ')' })
      change(`...presets.${name} → createChatSdk(presets.${name}({...}))`)
      if (props[0] !== pi) manual(pi.start, 'preset-spread-not-first', '...presets.x 不在实参开头:4.x 里预设会覆盖前面同名的显式键,改成 presets.x({...}) 后变为显式键覆盖预设,请确认顺序语义')
    }
  }


  // ---- 删除被搬走的旧键
  const gone = [...S.remove].filter((node) => !S.anchorProps.has(node))
  S.edits.push(...removalEdits(code, obj, gone, (p) => leadOfNode.get(p) && leadOfNode.get(p).start))
  // ---- 预设展开包装
  S.edits = S.edits.filter((e) => code.slice(e.start, e.end) !== e.text) // 文本相同的编辑不算改动(幂等)
  if (process.env.MIGRATE_V5_DEBUG) for (const e of S.edits) console.error(`[migrate-v5][debug] edit [${e.start},${e.end}) ${JSON.stringify(code.slice(e.start, e.end))} → ${JSON.stringify(e.text.length > 80 ? e.text.slice(0, 80) + '…' : e.text)}`)
  if (S.edits.length) { site.status = site.manual.length ? 'partial' : 'auto'; site.edits = S.edits }
  else if (site.manual.length) site.status = 'manual'
  return site
}
/**
 * 把同一分组的 entries(各自带来源属性)并入已存在的对象字面量 existing。
 * 先把整组建树再一次性插入(conflict.policy × conflict.watchFields 并成一个 conflict 对象);
 * 返回发生冲突(目标已有同名子键)的条目,由调用方保留其来源属性并进人工清单。
 */
function mergeIntoExisting(S, code, existing, entries, comments = null) {
  const conflicts = []
  const byLeaf = new Map(entries.map((e) => [e.sub.join('.'), e]))
  const tree = buildTree(entries)
  const edits = []
  const walkMerge = (obj, node, prefix) => {
    const keys = objKeys(obj)
    const parts = []
    const pad = `${indentOf(code, obj.start)}  `
    for (const [k, v] of node) {
      const path = [...prefix, k].join('.')
      if (!keys.has(k)) { const c = comments && comments.get(path); parts.push(`${c ? `${reindentComment(c, pad)}\n${pad}` : ''}${fmtLeaf(k, v, (n) => renderObject(n, pad, comments, path))}`); continue }
      const child = findProp(obj, k)
      const isObjNode = typeof v !== 'string' && !(v && typeof v === 'object' && 'method' in v)
      if (!isObjNode || !child || child.type !== 'ObjectProperty' || child.value.type !== 'ObjectExpression') { conflicts.push(byLeaf.get(path)); continue }
      const sub = new Map()
      for (const [sk, sv] of v) {
        const sp = `${path}.${sk}`
        if (objKeys(child.value).has(sk)) conflicts.push(byLeaf.get(sp))
        else sub.set(sk, sv)
      }
      if (sub.size) walkMerge(child.value, sub, [...prefix, k])
    }
    const ins = insertionEdit(code, obj, parts)
    if (ins) edits.push(ins)
  }
  walkMerge(existing, tree, [])
  S.edits.push(...edits)
  for (const e of entries) if (!conflicts.includes(e)) S.remove.add(e.src.node)
  return conflicts
}

// ============================================================ 接收者方法改名 ==========
function receiverAllowed(base) {
  if (base.type === 'Identifier') return RECEIVER_RE.test(base.name)
  return base.type === 'MemberExpression' && !base.computed && base.property.type === 'Identifier' && base.property.name === '__sdk'
}
function migrateReceiverCall(node, code) {
  const callee = node.callee
  if ((callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') || callee.computed || callee.property.type !== 'Identifier') return null
  const name = callee.property.name
  // 必须是自有键:API_RENAMES 是普通对象,直接下标取会把原型上的 toString / toLocaleString 等当成条目
  const spec = Object.hasOwn(API_RENAMES, name) ? API_RENAMES[name] : null
  if (!spec) return null
  const site = { status: 'unchanged', changes: [], manual: [], notes: [], callStart: node.start, api: name }
  let base = callee.object
  if (base.type === 'MemberExpression' && !base.computed && base.property.type === 'Identifier' && (base.property.name === 'value' || base.property.name === 'current')) base = base.object
  if (!receiverAllowed(base)) {
    site.status = 'manual'
    site.manual.push({ reason: 'unrecognized-receiver', message: `${code.slice(callee.object.start, callee.object.end)}.${name}():接收者不是以 sdk / agent / chat / instance / pg 结尾的标识符或 .__sdk 成员,codemod 不动;5.0 里该${spec.manual && !spec.to ? '方法已删除' : `方法改名为 ${spec.to}`},请手工处理`, at: callee.start })
    return site
  }
  if (spec.to === null) { site.status = 'manual'; site.manual.push({ reason: 'api-needs-rewrite', message: spec.manual, at: callee.start }); return site }
  if (name === 'inspectContext') {
    if (node.arguments.length) { site.status = 'manual'; site.manual.push({ reason: 'api-needs-rewrite', message: 'inspectContext 带实参,无法机械改成 inspect().context', at: callee.start }); return site }
    const recv = code.slice(callee.object.start, callee.object.end)
    site.edits = [{ start: callee.start, end: node.end, text: `${recv}.inspect().context` }]
  } else site.edits = [{ start: callee.property.start, end: callee.property.end, text: spec.to }]
  site.changes.push(`${name} → ${spec.to}`)
  if (spec.manual) { site.status = 'partial'; site.manual.push({ reason: 'api-semantic-change', message: spec.manual, at: callee.start }) }
  else site.status = 'auto'
  if (spec.note) site.notes.push(spec.note)
  return site
}

// ============================================================ 段 / 文件 ==========
function stripCommentsForDetect(code) { return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/[^\n]*/gm, '$1') }
const CALL_TEXT_RE = new RegExp(`\\b${CREATE_FN}\\s*\\(|\\b(${[...API_METHODS].join('|')})\\s*\\??\\.\\?\\(`)
function processSegment(ast, code) {
  const sites = [], edits = []
  walk(ast, (node) => {
    if (isCreateCall(node)) sites.push(migrateCallSite(node, code))
    else if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') { const s = migrateReceiverCall(node, code); if (s) sites.push(s) }
  })
  for (const s of sites) if (s.edits) edits.push(...s.edits)
  return { sites, edits }
}
function lineOf(lineStarts, pos) { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= pos) lo = mid; else hi = mid - 1 }; return lo + 1 }
function makeLineStarts(source) { const starts = [0]; for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1); return starts }
function pushSite(file, s, lineStarts, segStart) {
  const pos = segStart + s.callStart
  const line = lineOf(lineStarts, pos)
  const rec = { line, col: pos - lineStarts[line - 1] + 1, status: s.status, api: s.api || null, changes: s.changes, manual: s.manual.map((m) => ({ reason: m.reason, line: lineOf(lineStarts, segStart + m.at), message: m.message })) }
  file.sites.push(rec)
  for (const m of rec.manual) file.manual.push({ kind: s.api ? 'api' : 'call-site', reason: m.reason, message: m.message, line: m.line, col: rec.col })
  for (const n of s.notes || []) file.notes.push({ line, message: n })
}
function processFile(absPath, relPath, source) {
  const lineStarts = makeLineStarts(source)
  const file = { path: relPath, category: categoryOf(relPath), segments: 0, sites: [], manual: [], notes: [], edits: [], changed: false, failed: false }
  for (const seg of segmentsFor(absPath, source)) {
    file.segments++
    let ast
    try { ast = parseSegment(seg.code, seg.mode) } catch (e) {
      if (CALL_TEXT_RE.test(stripCommentsForDetect(seg.code))) { file.manual.push({ kind: 'segment', reason: 'unparseable', message: `代码段无法解析(${seg.lang || seg.mode}:${String(e.message).split('\n')[0]}),未处理`, line: lineOf(lineStarts, seg.start), col: 1 }); file.failed = true }
      continue
    }
    let ctx
    try { ctx = processSegment(ast, seg.code) }
    catch (e) {
      if (process.env.MIGRATE_V5_DEBUG) console.error(e.stack)
      file.manual.push({ kind: 'segment', reason: 'internal-error', message: `处理代码段时异常(${e.code || ''} ${String(e.message).split('\n')[0]}),整段未改`, line: lineOf(lineStarts, seg.start), col: 1 })
      file.failed = true
      continue
    }
    if (ctx.edits.length) {
      let out = null
      try { out = applyEdits(seg.code, ctx.edits); parseSegment(out, seg.mode) } catch (e) {
        if (process.env.MIGRATE_V5_DEBUG && out !== null) { const dbg = path.join(process.cwd(), '.migrate-v5-debug'); fs.mkdirSync(dbg, { recursive: true }); const f = path.join(dbg, `${path.basename(relPath)}.${seg.start}.out.txt`); fs.writeFileSync(f, out); console.error(`[migrate-v5][debug] 改写结果已写到 ${f}`) }
        file.manual.push({ kind: 'segment', reason: e.code === 'OVERLAP' ? 'internal-overlap' : 'invalid-output', message: `改写结果未通过重新解析校验(${e.code || ''} ${String(e.message).split('\n')[0]}),整段保持原样${e.loc && out ? `(输出第 ${e.loc.line} 行附近:${out.split('\n').slice(Math.max(0, e.loc.line - 3), e.loc.line + 1).join(' ⏎ ').slice(0, 300)})` : ''}`, line: lineOf(lineStarts, seg.start), col: 1 })
        file.failed = true
        for (const s of ctx.sites) { if (s.status === 'auto' || s.status === 'partial') { s.status = 'manual'; s.manual.push({ reason: 'segment-reverted', message: '所在代码段改写失败,整段保持原样', at: s.callStart }) } }
        for (const s of ctx.sites) pushSite(file, s, lineStarts, seg.start)
        continue
      }
      file.edits.push(...ctx.edits.map((e) => ({ start: e.start + seg.start, end: e.end + seg.start, text: e.text })))
      file.changed = true
    }
    for (const s of ctx.sites) pushSite(file, s, lineStarts, seg.start)
  }
  return file
}

// ============================================================ 报告 ==========
function buildReport(files, mode, roots) {
  const manualByReason = {}, byCategory = {}, apiRenames = {}
  const manualItems = []
  let total = 0, auto = 0, partial = 0, manualOnly = 0, unchanged = 0
  const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n }
  for (const f of files) {
    const cat = byCategory[f.category] ||= { files: 0, changedFiles: 0, callSites: 0, auto: 0, partial: 0, manual: 0, unchanged: 0, manualItems: 0 }
    cat.files++; if (f.changed) cat.changedFiles++
    for (const s of f.sites) {
      if (s.api) { const a = (apiRenames[s.api] ||= { total: 0, auto: 0, manual: 0 }); a.total++ }
      else { total++; cat.callSites++ }
      if (s.api) { if (s.status === 'auto' || s.status === 'partial') apiRenames[s.api].auto++; else apiRenames[s.api].manual++; continue }
      if (s.status === 'auto') { auto++; cat.auto++ }
      else if (s.status === 'partial') { partial++; cat.partial++ }
      else if (s.status === 'manual') { manualOnly++; cat.manual++ }
      else { unchanged++; cat.unchanged++ }
    }
    for (const m of f.manual) { bump(manualByReason, m.reason); cat.manualItems++; manualItems.push({ path: f.path, category: f.category, line: m.line, col: m.col, kind: m.kind, reason: m.reason, message: m.message }) }
  }
  const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
  return {
    tool: TOOL,
    reportVersion: REPORT_VERSION,
    mode,
    roots,
    files: files.map((f) => ({ path: f.path, category: f.category, segments: f.segments, changed: f.changed, failed: f.failed, sites: f.sites.map((s) => ({ line: s.line, col: s.col, status: s.status, api: s.api, changes: s.changes, manual: s.manual.map((m) => ({ reason: m.reason, line: m.line, message: m.message })) })), notes: f.notes, segmentIssues: f.manual.filter((m) => m.kind === 'segment').map((m) => ({ reason: m.reason, line: m.line, message: m.message })) })),
    manual: manualItems,
    summary: {
      files: { scanned: files.length, withCallSites: files.filter((f) => f.sites.some((s) => !s.api)).length, changed: files.filter((f) => f.changed).length, failed: files.filter((f) => f.failed).length },
      callSites: { total, auto, partial, manual: manualOnly, unchanged },
      manualItems: manualItems.length,
      manualByReason: sortKeys(manualByReason),
      byCategory: sortKeys(byCategory),
      apiRenames: sortKeys(apiRenames),
    },
  }
}
function printTextReport(report) {
  const s = report.summary
  console.log(`# migrate-v5 ${report.mode === 'write' ? '落盘' : 'dry-run'} 报告`)
  console.log(`扫描根:${report.roots.join(' ')}`)
  console.log(`文件:${s.files.scanned} 个,含 createChatSdk 调用点 ${s.files.withCallSites} 个,${report.mode === 'write' ? '已改写' : '可改写'} ${s.files.changed} 个,失败 ${s.files.failed} 个`)
  console.log(`createChatSdk 调用点:${s.callSites.total}(自动 ${s.callSites.auto} / 部分 ${s.callSites.partial} / 仅人工 ${s.callSites.manual} / 无需改 ${s.callSites.unchanged})`)
  console.log(`人工清单:${s.manualItems} 条`)
  console.log()
  for (const f of report.files) {
    if (!f.sites.length && !f.segmentIssues.length) continue
    console.log(`${f.changed ? '*' : ' '} ${f.path}`)
    for (const st of f.sites) {
      console.log(`    L${st.line}:${st.col} ${st.api ? `[api:${st.api}]` : '[cfg]'} ${{ auto: '自动', partial: '部分', manual: '人工', unchanged: '不变' }[st.status]}${st.changes.length ? '  ' + st.changes.join(';') : ''}`)
      for (const m of st.manual) console.log(`        ! [${m.reason}] L${m.line} ${m.message}`)
    }
    for (const m of f.segmentIssues) console.log(`    !! [${m.reason}] L${m.line} ${m.message}`)
    for (const n of f.notes) console.log(`    · L${n.line} ${n.message}`)
  }
  console.log()
  console.log('## 人工清单(按原因)')
  for (const [reason, n] of Object.entries(s.manualByReason)) {
    const items = report.manual.filter((x) => x.reason === reason)
    console.log(`- ${reason} ×${n}`)
    for (const msg of [...new Set(items.map((x) => x.message))]) console.log(`    ${msg}`)
    const locs = items.map((x) => `${x.path}:${x.line}`)
    console.log(`    位置:${locs.slice(0, 12).join(' , ')}${locs.length > 12 ? ` …(+${locs.length - 12})` : ''}`)
  }
  console.log()
  console.log('## 分类汇总')
  for (const [cat, c] of Object.entries(s.byCategory)) console.log(`- ${cat}:文件 ${c.files}(改写 ${c.changedFiles}),createChatSdk 调用点 ${c.callSites}(自动 ${c.auto} / 部分 ${c.partial} / 人工 ${c.manual} / 不变 ${c.unchanged}),人工条目 ${c.manualItems}`)
  console.log('## 接口方法(apiRenames)')
  for (const [k, v] of Object.entries(s.apiRenames)) console.log(`- ${k}:共 ${v.total}(自动 ${v.auto} / 人工 ${v.manual})`)
}

// ============================================================ 主流程 ==========
function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) { usage(); return }
  const roots = opts.paths || DEFAULT_PATHS
  const results = []
  for (const abs of expandPaths(roots)) {
    const rel = toPosix(path.relative(process.cwd(), abs)) || path.basename(abs)
    let source
    try { source = fs.readFileSync(abs, 'utf8') } catch (e) { console.error(`[migrate-v5] 读不到 ${rel}:${e.message}`); continue }
    let file
    try { file = processFile(abs, rel, source) }
    catch (e) { file = { path: rel, category: categoryOf(rel), segments: 0, sites: [], notes: [], edits: [], changed: false, failed: true, manual: [{ kind: 'file', reason: 'internal-error', message: `处理文件异常:${e.message}`, line: 1, col: 1 }] } }
    if (opts.write && file.changed) {
      try { fs.writeFileSync(abs, applyEdits(source, file.edits)); file.written = true }
      catch (e) { file.changed = false; file.failed = true; file.manual.push({ kind: 'file', reason: 'write-failed', message: `写盘失败:${e.message}`, line: 1, col: 1 }) }
    }
    results.push(file)
  }
  const report = buildReport(results, opts.write ? 'write' : 'dry-run', roots)
  if (opts.report === 'json') console.log(JSON.stringify(report, null, 2))
  else printTextReport(report)
}
try { main() } catch (e) { console.error(`[migrate-v5] 致命错误:${(e && e.stack) || e}`); process.exit(1) }
