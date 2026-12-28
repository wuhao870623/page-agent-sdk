// window 大 JSON 查询/搜索/脚本沙箱 —— 纯函数实现(便于自测)

// ============ JSONPath 简化求值器(只读,安全,无 eval) ============
// 支持子集:$ 根、.key、[n]、['key']、[*] 通配、[?(filter)] 过滤、..key 递归、..* 全后代
// 过滤表达式:@.field(嵌套) op literal,&& || (),无 eval 自实现求值

export interface JpNode {
  path: string
  value: unknown
  index?: number
}

interface JpToken {
  type: 'key' | 'index' | 'wildcard' | 'filter' | 'descendKey' | 'descendAll'
  key?: string
  index?: number
  filter?: string
}

const JP_IDENT = /[\w$-]/

export function jpTokenize(expr: string): JpToken[] {
  const tokens: JpToken[] = []
  const s = expr.trim()
  let i = s[0] === '$' ? 1 : 0
  while (i < s.length) {
    const c = s[i]
    if (c === '.') {
      if (s[i + 1] === '.') {
        i += 2
        if (s[i] === '*') {
          tokens.push({ type: 'descendAll' })
          i++
          continue
        }
        let key = ''
        while (i < s.length && JP_IDENT.test(s[i])) key += s[i++]
        if (!key) throw new Error('JSONPath: .. 后缺属性名')
        tokens.push({ type: 'descendKey', key })
        continue
      }
      i++
      if (s[i] === '*') {
        tokens.push({ type: 'wildcard' })
        i++
        continue
      }
      let key = ''
      while (i < s.length && JP_IDENT.test(s[i])) key += s[i++]
      if (!key) throw new Error('JSONPath: . 后缺属性名')
      tokens.push({ type: 'key', key })
      continue
    }
    if (c === '[') {
      i++
      const ch = s[i]
      if (ch === '*') {
        tokens.push({ type: 'wildcard' })
        i += 2
        continue
      }
      if (ch === '?' && s[i + 1] === '(') {
        i += 2
        let depth = 1
        let filter = ''
        while (i < s.length && depth > 0) {
          if (s[i] === '(') depth++
          else if (s[i] === ')') {
            depth--
            if (depth === 0) break
          }
          filter += s[i++]
        }
        if (depth !== 0) throw new Error('JSONPath: 过滤表达式括号不匹配')
        i++
        if (s[i] !== ']') throw new Error('JSONPath: 过滤表达式后缺 ]')
        i++
        tokens.push({ type: 'filter', filter })
        continue
      }
      if (ch === "'" || ch === '"') {
        const q = ch
        i++
        let key = ''
        while (i < s.length && s[i] !== q) key += s[i++]
        i++
        if (s[i] !== ']') throw new Error('JSONPath: 字符串索引后缺 ]')
        i++
        tokens.push({ type: 'key', key })
        continue
      }
      let num = ''
      while (i < s.length && /[\d-]/.test(s[i])) num += s[i++]
      if (s[i] !== ']') throw new Error('JSONPath: 索引后缺 ]')
      i++
      tokens.push({ type: 'index', index: parseInt(num, 10) })
      continue
    }
    throw new Error(`JSONPath: 语法错误,意外字符 '${c}' @${i}`)
  }
  return tokens
}

// ============ 过滤表达式求值(@.field op literal, && || () ,无 eval) ============

function jpExprTokens(expr: string): string[] {
  const toks: string[] = []
  let i = 0
  const s = expr.trim()
  while (i < s.length) {
    const c = s[i]
    if (c === ' ' || c === '\t' || c === '\n') {
      i++
      continue
    }
    if (c === '@' || c === '.') {
      let t = ''
      while (i < s.length && /[@.\w$-]/.test(s[i])) t += s[i++]
      toks.push(t)
      continue
    }
    if (c === "'" || c === '"') {
      const q = c
      let t = c
      i++
      while (i < s.length && s[i] !== q) t += s[i++]
      t += s[i] || ''
      i++
      toks.push(t)
      continue
    }
    if (/[\d-]/.test(c)) {
      let t = ''
      while (i < s.length && /[\d.eE+-]/.test(s[i])) t += s[i++]
      toks.push(t)
      continue
    }
    const two = s.slice(i, i + 2)
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      toks.push(two)
      i += 2
      continue
    }
    if (c === '<' || c === '>' || c === '(' || c === ')') {
      toks.push(c)
      i++
      continue
    }
    if (/[a-zA-Z_$]/.test(c)) {
      let t = ''
      while (i < s.length && /[\w$]/.test(s[i])) t += s[i++]
      toks.push(t)
      continue
    }
    throw new Error(`过滤表达式:意外字符 '${c}'`)
  }
  return toks
}

class JpExprParser {
  private pos = 0
  constructor(private toks: string[], private item: unknown) {}
  parse(): boolean {
    const v = this.or()
    if (this.pos < this.toks.length) throw new Error('过滤表达式:尾部多余 token')
    return v
  }
  private peek(): string {
    return this.toks[this.pos]
  }
  private next(): string {
    return this.toks[this.pos++]
  }
  private or(): boolean {
    let v = this.and()
    while (this.peek() === '||') {
      this.next()
      v = this.and() || v
    }
    return v
  }
  private and(): boolean {
    let v = this.cmp()
    while (this.peek() === '&&') {
      this.next()
      v = this.cmp() && v
    }
    return v
  }
  private cmp(): boolean {
    if (this.peek() === '(') {
      this.next()
      const v = this.or()
      if (this.peek() !== ')') throw new Error('过滤表达式:缺 )')
      this.next()
      return v
    }
    const left = this.operand()
    const op = this.peek()
    if (op === '==' || op === '!=' || op === '<' || op === '<=' || op === '>' || op === '>=') {
      this.next()
      const right = this.operand()
      return jpCompare(op, left, right)
    }
    return jpTruthy(left)
  }
  private operand(): unknown {
    const t = this.next()
    if (t === undefined) throw new Error('过滤表达式:缺操作数')
    if (t.startsWith('@')) {
      return jpResolveAt(t, this.item)
    }
    if (t[0] === "'" || t[0] === '"') {
      return t.slice(1, -1)
    }
    if (t === 'true') return true
    if (t === 'false') return false
    if (t === 'null') return null
    const n = Number(t)
    if (!Number.isNaN(n)) return n
    throw new Error(`过滤表达式:未知操作数 '${t}'`)
  }
}

function jpTruthy(v: unknown): boolean {
  return !!v && v !== 0 && v !== '' && v !== null
}

function jpResolveAt(t: string, item: unknown): unknown {
  const parts = t.split('.').filter((p) => p && p !== '@')
  let cur: unknown = item
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[p]
  }
  return cur
}

function jpCompare(op: string, a: unknown, b: unknown): boolean {
  switch (op) {
    case '==':
      return a === b
    case '!=':
      return a !== b
    case '<':
      return (a as number) < (b as number)
    case '<=':
      return (a as number) <= (b as number)
    case '>':
      return (a as number) > (b as number)
    case '>=':
      return (a as number) >= (b as number)
    default:
      return false
  }
}

export function jpFilterEval(expr: string, item: unknown): boolean {
  return new JpExprParser(jpExprTokens(expr), item).parse()
}

// ============ 求值 ============

function jpChild(parentPath: string, key: string | number): string {
  return parentPath ? `${parentPath}.${key}` : String(key)
}

export function jpEval(root: unknown, expr: string): JpNode[] {
  let cur: JpNode[] = [{ path: '', value: root }]
  for (const t of jpTokenize(expr)) {
    const next: JpNode[] = []
    if (t.type === 'key') {
      for (const n of cur) {
        if (n.value != null && typeof n.value === 'object' && t.key! in (n.value as object)) {
          next.push({ path: jpChild(n.path, t.key!), value: (n.value as Record<string, unknown>)[t.key!] })
        }
      }
    } else if (t.type === 'index') {
      for (const n of cur) {
        if (Array.isArray(n.value)) {
          const v = n.value[t.index!]
          if (t.index! >= 0 && t.index! < n.value.length) {
            next.push({ path: jpChild(n.path, t.index!), value: v, index: t.index! })
          }
        }
      }
    } else if (t.type === 'wildcard') {
      for (const n of cur) {
        if (Array.isArray(n.value)) {
          n.value.forEach((v, i) => next.push({ path: jpChild(n.path, i), value: v, index: i }))
        } else if (n.value != null && typeof n.value === 'object') {
          for (const k of Object.keys(n.value)) next.push({ path: jpChild(n.path, k), value: (n.value as Record<string, unknown>)[k] })
        }
      }
    } else if (t.type === 'descendKey') {
      const key = t.key!
      const walk = (n: JpNode) => {
        if (n.value == null || typeof n.value !== 'object') return
        for (const k of Object.keys(n.value as object)) {
          const child: JpNode = { path: jpChild(n.path, k), value: (n.value as Record<string, unknown>)[k] }
          if (k === key) next.push(child)
          walk(child)
        }
      }
      for (const n of cur) walk(n)
    } else if (t.type === 'descendAll') {
      const walk = (n: JpNode) => {
        if (n.value == null || typeof n.value !== 'object') return
        for (const k of Object.keys(n.value as object)) {
          const child: JpNode = { path: jpChild(n.path, k), value: (n.value as Record<string, unknown>)[k] }
          next.push(child)
          walk(child)
        }
      }
      for (const n of cur) walk(n)
    } else if (t.type === 'filter') {
      for (const n of cur) {
        if (Array.isArray(n.value)) {
          n.value.forEach((v, i) => {
            if (jpFilterEval(t.filter!, v)) next.push({ path: jpChild(n.path, i), value: v, index: i })
          })
        } else if (n.value != null && typeof n.value === 'object') {
          for (const k of Object.keys(n.value as object)) {
            const v = (n.value as Record<string, unknown>)[k]
            if (jpFilterEval(t.filter!, v)) next.push({ path: jpChild(n.path, k), value: v })
          }
        }
      }
    }
    cur = next
  }
  return cur
}

// ============ 模糊/子串/正则搜索 ============

export interface SearchHit {
  path: string
  key?: string
  value: string
  score?: number
}

export type SearchMode = 'substring' | 'regex' | 'fuzzy'

function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  const dp = new Array(n + 1)
  for (let j = 0; j <= n; j++) dp[j] = j
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]
    dp[0] = i
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return dp[n]
}

/** 正则模式:单个叶子的测试长度上限(字符) —— 限制正则引擎的最坏输入 */
export const REGEX_MAX_LEAF_CHARS = 2000
/** 正则模式:整次检索的时间预算(ms;叶子之间检查,超预算停止继续匹配) */
export const REGEX_TIME_BUDGET_MS = 500

/**
 * 正则静态复杂度检查(design D7):计算量词嵌套(星高 > 1)—— 嵌套量词(如 (\w+\s?)+ / (.*)*)是
 * 灾难性回溯的充分条件,直接判不安全。独立纯函数,可单测。
 */
export function checkRegexSafety(pattern: string): { safe: boolean; reason?: string } {
  const stack: Array<{ hasQuantifier: boolean }> = [{ hasQuantifier: false }]
  const quantifierAt = (pos: number): number => {
    const c = pattern[pos]
    if (c === '*' || c === '+' || c === '?') return 1
    if (c === '{') {
      const m = /^\{\d+(?:,\d*)?\}/.exec(pattern.slice(pos))
      if (m) return m[0].length
    }
    return 0
  }
  let i = 0
  let inClass = false
  while (i < pattern.length) {
    const c = pattern[i]
    if (c === '\\') { i += 2; continue }
    if (inClass) { if (c === ']') inClass = false; i++; continue }
    if (c === '[') { inClass = true; i++; continue }
    if (c === '(') {
      let j = i + 1
      if (pattern[j] === '?') {
        if (pattern[j + 1] === '<' && pattern[j + 2] !== '=' && pattern[j + 2] !== '!') {
          const gt = pattern.indexOf('>', j + 2)
          j = gt > 0 ? gt + 1 : j + 2
        } else if (pattern[j + 1] === '<') {
          j += 3
        } else {
          j += 2
        }
      }
      stack.push({ hasQuantifier: false })
      i = j
      continue
    }
    if (c === ')') {
      const g = stack.pop() ?? { hasQuantifier: false }
      i++
      let ql = quantifierAt(i)
      if (ql > 0) {
        if (g.hasQuantifier) return { safe: false, reason: '嵌套量词(灾难性回溯风险)' }
        i += ql
        if (pattern[i] === '?') i++
        stack[stack.length - 1].hasQuantifier = true
        continue
      }
      if (g.hasQuantifier) stack[stack.length - 1].hasQuantifier = true
      continue
    }
    const ql = quantifierAt(i)
    if (ql > 0) {
      stack[stack.length - 1].hasQuantifier = true
      i += ql
      if (pattern[i] === '?') i++
      continue
    }
    i++
  }
  return { safe: true }
}

export function searchJson(
  root: unknown,
  query: string,
  opts: { mode?: SearchMode; fuzzyThreshold?: number; matchKey?: boolean; limit?: number } = {},
): SearchHit[] {
  const mode = opts.mode || 'substring'
  const limit = opts.limit ?? 50
  const matchKey = opts.matchKey !== false
  const hits: SearchHit[] = []
  let regex: RegExp | null = null
  let regexDeadline = 0
  if (mode === 'regex') {
    const safety = checkRegexSafety(query)
    if (!safety.safe) {
      throw new Error(`正则过于复杂:${safety.reason}。请改用普通文本匹配(mode:'substring' 或 'fuzzy'),或去掉嵌套量词(如把 (\\w+\\s?)+ 拆成多个简单匹配)`)
    }
    try {
      regex = new RegExp(query, 'i')
    } catch (e) {
      throw new Error(`正则表达式无效: ${(e as Error).message}`)
    }
    regexDeadline = Date.now() + REGEX_TIME_BUDGET_MS
  }
  const walk = (val: unknown, path: string, key?: string) => {
    if (hits.length >= limit) return
    if (mode === 'regex' && Date.now() > regexDeadline) return  // 时间预算:叶子之间检查,超预算停止继续匹配
    if (val == null) return
    if (typeof val === 'object') {
      if (Array.isArray(val)) {
        val.forEach((v, i) => walk(v, jpChild(path, i), String(i)))
      } else {
        for (const k of Object.keys(val)) walk((val as Record<string, unknown>)[k], jpChild(path, k), k)
      }
      return
    }
    const str = String(val)
    const matched = matchLeaf(str, query, mode, opts.fuzzyThreshold ?? 2, regex)
    if (matched) {
      hits.push({ path, key, value: str.length > 200 ? str.slice(0, 200) + '…' : str, score: matched })
      return
    }
    if (matchKey && key) {
      const km = matchLeaf(key, query, mode, opts.fuzzyThreshold ?? 2, regex)
      if (km) hits.push({ path, key, value: str.length > 200 ? str.slice(0, 200) + '…' : str, score: km })
    }
  }
  walk(root, '')
  return hits
}

function matchLeaf(
  text: string,
  query: string,
  mode: SearchMode,
  threshold: number,
  regex: RegExp | null,
): number | null {
  const lower = text.toLowerCase()
  const q = query.toLowerCase()
  if (mode === 'substring') return lower.includes(q) ? 1 : null
  if (mode === 'regex') {
    if (!regex) return null
    // 叶子测试长度截到上限(design D7 兜底):避免超长字符串把合规正则拖成秒级
    const t = text.length > REGEX_MAX_LEAF_CHARS ? text.slice(0, REGEX_MAX_LEAF_CHARS) : text
    return regex.test(t) ? 1 : null
  }
  if (mode === 'fuzzy') {
    if (lower.includes(q)) return 2
    const d = levenshtein(lower, q)
    return d <= threshold ? threshold - d + 1 : null
  }
  return null
}

// ============ Web Worker 沙箱脚本执行 ============
// 把 data 深拷贝(structured clone)传给 Worker,Worker 内跑 LLM 脚本,主线程可超时 terminate。
// Worker 独立全局,无 window/document 访问;禁用 fetch/XHR/importScripts 防网络外泄。
// mode:'query' 返回结果给 LLM(只读);'transform' 返回值经 schema 校验后落地(就地)。

// 沙箱引擎已抽出到 ./sandbox.ts(单一真相源;eval_script 与 skill exec 共用三层防护:
// 静态扫描 SANDBOX_FORBIDDEN_PATTERNS + lockSandboxGlobal defineProperty 锁网络层 + 超时 terminate)。
// 此处 re-export 保外部 import 路径不变(index.ts 导出 / sec-21 单测 / dataOps eval_script 调用)。
import { createSandboxRunner } from './sandbox'
import type { SandboxResult } from './sandbox'
export { lockSandboxGlobal } from './sandbox'
export type EvalResult = SandboxResult  // 别名:旧 import 路径不断

/**
 * 旧版沙箱执行入口(参数顺序 data 在前)—— 薄包装 createSandboxRunner,行为完全等价(workerCode 不变;
 * 无 input 时传 undefined,JS 多一个未用参数无害)。保留供 eval_script / 旧测试沿用;
 * 新场景(skill exec)直接用 sandbox.ts 的 createSandboxRunner(script)(input?)。
 */
export function runSandboxedScript(data: unknown, script: string, timeoutMs = 3000): Promise<EvalResult> {
  return createSandboxRunner(script, timeoutMs)(data)
}

