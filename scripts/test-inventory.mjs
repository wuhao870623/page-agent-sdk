#!/usr/bin/env node
/**
 * 测试清单(只读扫描)—— v5-api-config-redesign 任务 0.5:迁移映射初表的数据源
 *
 * 用法:
 *   node scripts/test-inventory.mjs            重新生成并原地写 tests/test-migration-map.md(回填已填的「迁移去向」列)
 *   node scripts/test-inventory.mjs --check    只校验文档与当前扫描是否一致(不一致退出码 1)
 *   node scripts/test-inventory.mjs --stdout    输出到 stdout(只读;不要重定向回原文件 —— `>` 会先清空它)
 *
 * 扫四组测试文件,逐文件列出:模块说明(头部注释首行)、用到的 v4 配置键(MIGRATION_MAP 里的 4.x 路径:顶层 66 键
 * + 映射表登记过的嵌套键)、用到的待改名接口成员(afterRound / flushStorage / hook / listSessions / inspectContext /
 * getFocus / setLlm),再按「键 → 文件数」汇总。详细口径与已知误判写在输出的「口径」段里(与代码同步,不另写文档)。
 *
 * 实现要点:
 *  - 解析器 @babel/parser(与 codemod 任务 0.4 同一个):注释与字符串里的命中天然不算
 *  - 「配置上下文」只认:createChatSdk(...)(含测试里把形参转交给它的包装函数)的直接实参及其嵌套对象、赋给变量且该变量
 *    被传进 createChatSdk 调用;没有引用关系可依时做结构判定 —— 对象顶层键必须全部能挂到映射表同一个前缀下(顶层键是
 *    封闭集合),且名字像配置(opts / config / caps / base / preset ...)或含 ≥2 个「独特键」。createAgent /
 *    createHtmlSubagent / createDataOps 等其它工厂的直接实参**不算**
 *  - 键按「从配置根算起的点分路径」报:`capabilities: { skills: false }` 报 `capabilities.skills` 而不是顶层 `skills`;
 *    只有路径在 MIGRATION_MAP 里才列(顶层 = 无点路径)
 *  - 重生成时按文件名回填旧文件里已填的「迁移去向」列,补了去向再重跑不会丢
 *
 * 需要较新的 Node:≥ 23.6 原生 strip types,直接 import migrationMap.ts(单一来源);更旧版本走正则回退。
 */
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from '@babel/parser'

const ROOT = join(fileURLToPath(import.meta.url), '..', '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

// ---- 映射单一来源:MIGRATION_MAP(顶层 66 键 + 嵌套键)----
async function loadMap() {
  try {
    const m = await import(pathToFileURL(join(ROOT, 'src/core/sdk/migrationMap.ts')).href)
    if (Array.isArray(m.MIGRATION_MAP) && m.MIGRATION_MAP.length) {
      const paths = m.MIGRATION_MAP.map((e) => e.v4)
      const top = paths.filter((p) => !p.includes('.'))
      if (top.length) return { top, paths }
    }
  } catch { /* 旧 Node 无 strip types → 正则回退 */ }
  const src = read('src/core/sdk/migrationMap.ts')
  // 只取 MIGRATION_MAP 数组体:MIGRATION_API 的条目也有 v4: '…' 字段,不能混进来
  const block = src.slice(src.indexOf('export const MIGRATION_MAP'), src.indexOf('export const MIGRATION_API'))
  const paths = [...block.matchAll(/^\s*\{\s*v4:\s*'([^']+)'/gm)].map((m) => m[1])
  return { top: paths.filter((p) => !p.includes('.')), paths }
}
const { top: V4_TOP, paths: MAP_PATHS_LIST } = await loadMap()
const V4_SET = new Set(V4_TOP)
const MAP_PATHS = new Set(MAP_PATHS_LIST)
/** 嵌套键按「父.子」展示;顺序同映射表 */
const NESTED_PATHS = MAP_PATHS_LIST.filter((p) => p.includes('.'))
const NESTED_BY_PARENT = new Map()
for (const p of NESTED_PATHS) {
  const parent = p.slice(0, p.lastIndexOf('.'))
  if (!NESTED_BY_PARENT.has(parent)) NESTED_BY_PARENT.set(parent, [])
  NESTED_BY_PARENT.get(parent).push(p)
}

/** 待改名接口成员(MIGRATION_API 里的 7 个方法级改名);hook 只认调用形态 */
const RENAMED_API = ['afterRound', 'flushStorage', 'hook', 'listSessions', 'inspectContext', 'getFocus', 'setLlm']
const API_CALL_ONLY = new Set(['hook'])

/** 配置工厂:直接实参视为 ChatSdkOptions;测试里的包装函数在扫描时动态发现 */
const CONFIG_FACTORIES = new Set(['createChatSdk'])
/** 其它 SDK / harness 工厂:直接实参明确**不是** ChatSdkOptions(即便键名与顶层键同名) */
const NON_CONFIG_FACTORIES = new Set([
  'createAgent', 'createDataOps', 'createVfs', 'createSubagentMiddleware', 'defineTool', 'defineSkill',
  'createHtmlSubagent', 'createRagSubagent', 'createSessionStore', 'createSyncedBackend', 'createServerSyncStorage',
  'createMemoryBackend', 'createWebStorageBackend', 'createHttpStorageBackend', 'createProxyLlm', 'constructLlm',
  'resolveContextOptions', 'createWriteBackCheck', 'createComponentWriteGuardMiddleware', 'defineModel',
])
/** 通用名:几乎只在确认的配置上下文里才算;其余顶层键视为「独特键」,可反过来给所在对象定配置性 */
const GENERIC_KEYS = new Set(['id', 'data', 'tools', 'memory', 'session', 'storage', 'streaming', 'debug', 'images'])
const DISTINCTIVE_KEYS = new Set([...V4_SET].filter((k) => !GENERIC_KEYS.has(k)))
/** 变量 / 函数名里像「配置」的词段(按驼峰与下划线切词) */
const CONFIG_NAME_TOKENS = new Set(['opt', 'opts', 'option', 'options', 'config', 'configs', 'cfg', 'conf', 'confs',
  'setting', 'settings', 'props', 'args', 'params', 'base', 'default', 'defaults', 'preset', 'presets', 'profile'])
/** 片段变量名里暗示父键的词段:`MIN_CAPS = { skills: false }` 是 capabilities 的片段,`FAKE_LLM = { contextWindow }` 是 llm 的片段 */
const FRAGMENT_PARENT_HINT = { caps: 'capabilities', capabilities: 'capabilities', llm: 'llm' }

// ---- 文件收集(顺序固定,保证两次输出一致)----
function listFiles(dir, re) {
  if (!existsSync(join(ROOT, dir))) return []
  return readdirSync(join(ROOT, dir)).filter((f) => re.test(f)).sort().map((f) => join(dir, f))
}
function listFilesDeep(dir, re, out = []) {
  if (!existsSync(join(ROOT, dir))) return out
  for (const f of readdirSync(join(ROOT, dir)).sort()) {
    const p = join(dir, f)
    if (statSync(join(ROOT, p)).isDirectory()) listFilesDeep(p, re, out)
    else if (re.test(f)) out.push(p)
  }
  return out
}
const SUITES = [
  { id: 'selftest', title: 'selftest', files: listFiles('src/core/__tests__/modules', /^sec-\d+\.ts$/) },
  { id: 'e2e', title: 'e2e', files: listFiles('tests/e2e', /\.mjs$/) },
  { id: 'browser', title: 'browser', files: listFiles('tests/browser', /\.spec\.ts$/) },
  { id: 'runtime', title: 'runtime', files: listFilesDeep('tests/runtime', /\.(mjs|ts)$/) },
]
const SUITE_NOTE = {
  selftest: 'src/core/__tests__/modules/sec-*.ts',
  e2e: 'tests/e2e/*.mjs = 47 个模块 + _helpers / _stub-model 2 个共享桩',
  browser: 'tests/browser/*.spec.ts',
  runtime: 'tests/runtime/**/*.{mjs,ts},真 LLM 套件与夹具',
}

// ---- AST 工具 ----
const SKIP_KEYS = new Set(['loc', 'start', 'end', 'range', 'leadingComments', 'trailingComments', 'innerComments', 'extra', 'errors', 'comments'])
/** 带父指针的全量遍历;parentMap 是 WeakMap,每个文件新建 */
function walkWithParents(program) {
  const parentMap = new WeakMap()
  const nodes = []
  const stack = [[program, null]]
  while (stack.length) {
    const [node, parent] = stack.pop()
    if (!node || typeof node.type !== 'string') continue
    parentMap.set(node, parent)
    nodes.push(node)
    for (const k of Object.keys(node)) {
      if (SKIP_KEYS.has(k)) continue
      const v = node[k]
      if (Array.isArray(v)) { for (let i = v.length - 1; i >= 0; i--) if (v[i] && typeof v[i].type === 'string') stack.push([v[i], node]) }
      else if (v && typeof v.type === 'string') stack.push([v, node])
    }
  }
  return { parentMap, nodes }
}
const parent = (pm, n) => pm.get(n) || null
function calleeName(call) {
  const c = call.callee
  if (!c) return null
  if (c.type === 'Identifier') return c.name
  if (c.type === 'TSAsExpression' || c.type === 'TSTypeAssertion' || c.type === 'ParenthesizedExpression') return calleeName({ callee: c.expression })
  if ((c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') && !c.computed) return c.property.type === 'Identifier' ? c.property.name : null
  return null
}
const isFunctionLike = (n) => n && ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod'].includes(n.type)
const WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'ParenthesizedExpression', 'TypeCastExpression'])
const isCall = (n) => n.type === 'CallExpression' || n.type === 'OptionalCallExpression'
/** 直接包含某个属性 / spread 的对象字面量(中间只允许 as / 括号包装);不是对象字面量就返回 null */
function directObject(node, pm) {
  let cur = node
  for (;;) {
    const p = parent(pm, cur)
    if (!p) return null
    if (p.type === 'ObjectExpression') return p
    if (WRAPPERS.has(p.type)) { cur = p; continue }
    return null
  }
}
/** 向上穿过对象字面量 / 属性值 / spread / 包装,得到**最外层对象字面量**(不穿数组) */
function enclosingObjectLiteral(node, pm) {
  let cur = node
  for (;;) {
    const p = parent(pm, cur)
    if (!p) return cur
    if (p.type === 'ObjectProperty' && p.value === cur) { cur = p; continue }
    if (p.type === 'ObjectExpression' || p.type === 'SpreadElement' || WRAPPERS.has(p.type)) { cur = p; continue }
    return cur
  }
}
/** 从最外层对象字面量再向上穿数组与包装,得到链条根(它的父节点决定上下文:调用实参 / 变量 / return ...) */
function chainFrom(obj, pm) {
  let cur = obj
  for (;;) {
    const p = parent(pm, cur)
    if (p && (p.type === 'ArrayExpression' || WRAPPERS.has(p.type))) { cur = p; continue }
    return cur
  }
}
/** 子树里遍历节点(pred 早退时返回 true) */
function someNode(root, pm, pred) {
  const stack = [[root, parent(pm, root)]]
  while (stack.length) {
    const [n, par] = stack.pop()
    if (!n || typeof n.type !== 'string') continue
    if (pred(n, par)) return true
    for (const k of Object.keys(n)) {
      if (SKIP_KEYS.has(k)) continue
      const v = n[k]
      if (Array.isArray(v)) { for (let i = v.length - 1; i >= 0; i--) if (v[i] && typeof v[i].type === 'string') stack.push([v[i], n]) }
      else if (v && typeof v.type === 'string') stack.push([v, n])
    }
  }
  return false
}
/** 标识符是否「真的引用了」某个名字(排除 obj.name 的属性位、{ name: x } 的键位;shorthand / spread / 实参都算) */
function referencesName(root, pm, name) {
  return someNode(root, pm, (n, par) => {
    if (n.type !== 'Identifier' || n.name !== name) return false
    if (par && (par.type === 'MemberExpression' || par.type === 'OptionalMemberExpression') && !par.computed && par.property === n) return false
    if (par && (par.type === 'ObjectProperty' || par.type === 'ObjectMethod') && par.key === n && !par.shorthand && !par.computed) return false
    return true
  })
}
const keyName = (n) => n.key && (n.key.type === 'Identifier' ? n.key.name : n.key.type === 'StringLiteral' ? n.key.value : null)
/** 名字切词:先按 _ - . 切,再按驼峰切(MIN_CAPS → min / caps,baseUrl → base / url,sdkOpts → sdk / opts) */
function tokensOf(name) {
  const out = []
  for (const part of name.split(/[_\-.]+/)) {
    for (const m of part.matchAll(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|\d+/g)) out.push(m[0].toLowerCase())
  }
  return out
}
const looksLikeConfigName = (name) => !!name && tokensOf(name).some((t) => CONFIG_NAME_TOKENS.has(t))
/** 节点所在函数的名字(声明名 / 赋值目标变量名 / 对象方法名) */
function functionName(fn, pm) {
  if (!fn) return null
  if (fn.id && fn.id.name) return fn.id.name
  const p = parent(pm, fn)
  if (p && p.type === 'VariableDeclarator' && p.id.type === 'Identifier') return p.id.name
  if (p && p.type === 'ObjectProperty' && p.key && p.key.type === 'Identifier') return p.key.name
  return null
}
function ancestorFunction(node, pm) {
  let cur = node
  while (cur) {
    const p = parent(pm, cur)
    if (!p) return null
    if (isFunctionLike(p)) return p
    cur = p
  }
  return null
}

/** 单文件扫描:返回 { paths: Set<string>(点分路径,顶层无点), apis: Set<string>, description, parseError } */
function scanFile(relPath) {
  const src = read(relPath)
  const isTs = /\.ts$/.test(relPath)
  let ast
  try {
    ast = parse(src, { sourceType: 'module', plugins: isTs ? ['typescript'] : [], errorRecovery: false, allowReturnOutsideFunction: true })
  } catch (e) {
    return { paths: new Set(), apis: new Set(), description: describeFromSource(src), parseError: e.message.split('\n')[0] }
  }
  const { parentMap: pm, nodes } = walkWithParents(ast.program)

  // 1) 发现「包装函数」:形参被转交给配置工厂的函数;迭代到不动点(包装套包装)
  const wrappers = new Set()
  const calls = nodes.filter((n) => isCall(n) || n.type === 'NewExpression')
  const isConfigCall = (c) => { const n = calleeName(c); return !!n && (CONFIG_FACTORIES.has(n) || wrappers.has(n)) }
  const isNonConfigCall = (c) => NON_CONFIG_FACTORIES.has(calleeName(c))
  for (let grew = true; grew;) {
    grew = false
    for (const fn of nodes.filter(isFunctionLike)) {
      const name = functionName(fn, pm)
      if (!name || wrappers.has(name)) continue
      if ((fn.params || []).some((param) => {
        const pn = param.type === 'Identifier' ? param.name : param.type === 'AssignmentPattern' && param.left.type === 'Identifier' ? param.left.name : null
        return pn && calls.some((c) => isConfigCall(c) && c.arguments.some((a) => referencesName(a, pm, pn)))
      })) { wrappers.add(name); grew = true }
    }
  }
  // 2) 片段前缀:变量 V 在配置调用里作为键 K 的值出现(capabilities: MIN_CAPS)→ V 自己的对象按 "K." 前缀解读
  const fragmentPrefix = new Map()
  for (const c of calls.filter(isConfigCall)) {
    for (const a of c.arguments) someNode(a, pm, (n, par) => {
      if (n.type !== 'Identifier') return false
      let prefix = null
      if (par && par.type === 'ObjectProperty' && par.value === n && !par.computed) prefix = keyName(par) ? `${keyName(par)}.` : ''
      else if (par && par.type === 'SpreadElement') prefix = ''
      if (prefix !== null && !fragmentPrefix.has(n.name)) fragmentPrefix.set(n.name, prefix)
      return false
    })
  }
  const referencedInCall = (name, pred) => calls.some((c) => pred(c) && c.arguments.some((a) => referencesName(a, pm, name)))
  const namePrefix = (name) => {
    const hit = tokensOf(name || '').map((t) => FRAGMENT_PARENT_HINT[t]).find(Boolean)
    return hit ? `${hit}.` : ''
  }
  /** 对象顶层键能否全部挂到同一个前缀下(每个键都是映射表路径 prefix+key):能则返回该前缀,否则 null。
   *  ChatSdkOptions 顶层键是封闭集合,一个「像配置」的对象里混进 allTools / hasActions / bind 这类非映射键就不是配置 */
  const PARENT_PREFIXES = ['', ...new Set(NESTED_PATHS.map((p) => p.slice(0, p.lastIndexOf('.')) + '.'))]
  const inferPrefix = (obj, hint) => {
    if (!obj || obj.type !== 'ObjectExpression') return null
    const keys = []
    for (const prop of obj.properties) {
      if (prop.type === 'SpreadElement') continue
      if (prop.type !== 'ObjectProperty' || prop.computed) return null
      const k = keyName(prop)
      if (!k) return null
      keys.push(k)
    }
    if (!keys.length) return null
    const fits = (prefix) => keys.every((k) => MAP_PATHS.has(prefix + k))
    if (hint && fits(hint)) return hint
    const ok = PARENT_PREFIXES.filter(fits)
    return ok.includes('') ? '' : ok.length === 1 ? ok[0] : null
  }
  const distinctiveCount = (obj) => obj && obj.type === 'ObjectExpression'
    ? obj.properties.filter((prop) => prop.type === 'ObjectProperty' && !prop.computed && keyName(prop) && DISTINCTIVE_KEYS.has(keyName(prop))).length
    : 0
  /** 没有引用关系可依时的判定:键集封闭(全部能挂到一个前缀下)+ (名字像配置 / ≥2 个独特键)。
   *  ≥2 是为了滤掉只借了一两个键名的 mock 与普通数据对象(`{ subagent: { active: [] } }`、`{ id, title }`);
   *  代价是单键片段(如 `const verify = { maxAttempts: 2 }`)可能漏 */
  const structuralContext = (obj, name, hint) => {
    const prefix = inferPrefix(obj, hint)
    if (prefix === null) return false
    return looksLikeConfigName(name) || distinctiveCount(obj) >= 2 ? prefix : false
  }
  const varContext = (name, obj) => {
    if (referencedInCall(name, isConfigCall)) return fragmentPrefix.get(name) ?? inferPrefix(obj, namePrefix(name)) ?? ''
    if (referencedInCall(name, isNonConfigCall)) return false
    return structuralContext(obj, name, namePrefix(name))
  }
  const funcContext = (fn, obj) => {
    const name = functionName(fn, pm)
    if (name && referencedInCall(name, (c) => isConfigCall(c))) return ''
    return structuralContext(obj, name, '')
  }
  /** 调用实参是否就是 root(允许 as any / 括号包装) */
  const argIs = (call, root) => call.arguments.some((a) => {
    let cur = a
    while (cur && WRAPPERS.has(cur.type)) cur = cur.expression
    return cur === root
  })
  /** 对象字面量是否处于配置上下文;返回 false 或该对象自身的路径前缀('' = 顶层)。
   *  probe = 判定对象:链条根穿过了数组时用数组元素本身,而不是整个数组 */
  const configCache = new Map()
  const configObject = (root, probe) => {
    const cached = probe === undefined || probe === root
    if (cached && configCache.has(root)) return configCache.get(root)
    let verdict = false
    const obj = probe || root
    const p = parent(pm, root)
    if (p) {
      // ① 直接实参:只有配置工厂(含包装函数)算;其它任何被调函数(createAgent / assert / JSON.stringify / 未知名)都不算
      if ((isCall(p) || p.type === 'NewExpression') && argIs(p, root)) {
        const n = calleeName(p)
        verdict = !!n && (CONFIG_FACTORIES.has(n) || wrappers.has(n)) ? '' : false
      }
      // ② 变量 / 赋值 / 类字段
      else if (p.type === 'VariableDeclarator' && p.init === root && p.id.type === 'Identifier') verdict = varContext(p.id.name, obj)
      else if (p.type === 'AssignmentExpression' && p.right === root && p.left.type === 'Identifier') verdict = varContext(p.left.name, obj)
      else if ((p.type === 'ClassProperty' || p.type === 'ClassAccessorProperty') && p.value === root && p.key && p.key.type === 'Identifier') verdict = varContext(p.key.name, obj)
      // ③ 函数返回值 / 简写箭头体 / 默认参数值
      else if (p.type === 'ReturnStatement') verdict = funcContext(ancestorFunction(root, pm), obj)
      else if (isFunctionLike(p) && p.body === root) verdict = funcContext(p, obj)
      else if (p.type === 'AssignmentPattern' && p.right === root) verdict = inferPrefix(obj, '') ?? ''
      // ④ 其余(数组元素 / 导出 / 条件分支 ...):结构判定
      else verdict = structuralContext(obj, null, '')
    }
    if (cached) configCache.set(root, verdict)
    return verdict
  }
  /** 从配置根算到某个属性的点分路径;穿过数组 / computed 键时路径断开返回 null(spread 对象内联展开不加分段) */
  const pathOf = (prop) => {
    const outer = enclosingObjectLiteral(prop, pm)
    const base = configObject(chainFrom(outer, pm), outer)
    if (base === false) return null
    const segs = [keyName(prop)]
    let cur = prop
    for (;;) {
      const obj = directObject(cur, pm)
      if (!obj) return null
      if (obj === outer) break
      const p = parent(pm, obj)
      if (p && WRAPPERS.has(p.type)) { cur = p; continue }
      if (p && p.type === 'SpreadElement') { cur = p; continue } // ...{ k: v } 内联展开:并入所在层
      if (p && p.type === 'ObjectProperty' && p.value === obj && !p.computed && keyName(p)) { segs.unshift(keyName(p)); cur = p; continue }
      return null
    }
    return base + segs.join('.')
  }

  const paths = new Set()
  const apis = new Set()
  /** 映射表路径的末段集合:属性名不在其中的直接跳过 */
  const LAST_SEGMENTS = new Set(MAP_PATHS_LIST.map((p) => p.split('.').pop()))
  for (const n of nodes) {
    // ---- 配置键:对象字面量属性(含 shorthand)按点分路径 ----
    //  类型字面量 / interface 里的 `key?:` 不统计:测试文件里的局部 interface 是 harness 选项或 mock 形状,与 ChatSdkOptions 无法区分
    if (n.type === 'ObjectProperty') {
      const k = keyName(n)
      if (!k || !LAST_SEGMENTS.has(k)) continue
      const path = pathOf(n)
      if (path && MAP_PATHS.has(path)) paths.add(path)
    }
    // ---- 待改名接口成员 ----
    if ((n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') && !n.computed && n.property.type === 'Identifier' && RENAMED_API.includes(n.property.name)) {
      const par = parent(pm, n)
      const isCallee = par && isCall(par) && par.callee === n
      if (!API_CALL_ONLY.has(n.property.name) || isCallee) apis.add(n.property.name)
    } else if (n.type === 'StringLiteral' && RENAMED_API.includes(n.value)) {
      const par = parent(pm, n)
      const asIndex = par && (par.type === 'MemberExpression' || par.type === 'OptionalMemberExpression') && par.computed && par.property === n
      const asIn = par && par.type === 'BinaryExpression' && par.operator === 'in' && par.left === n
      if (asIndex || asIn) apis.add(n.value)
    } else if (n.type === 'ObjectProperty' && n.shorthand && n.key.type === 'Identifier' && RENAMED_API.includes(n.key.name)) {
      apis.add(n.key.name) // 解构:const { hook, setLlm } = sdk
    }
  }
  return { paths, apis, description: describeFromAst(ast, src), parseError: null }
}

/** 模块说明:文件头部第一段注释的首行;没有时退回第一个 test()/test.describe() 标题;再退回文件内第一条 `//` 注释
 *  (跳过 `declare const process` 上方那句样板注释 —— 老 selftest 模块都是 import 直接开头,说明写在 import 之后) */
function firstCommentLine(comment) {
  const line = comment.value.split('\n').map((s) => s.replace(/^\s*[*\/]+\s?/, '').replace(/\*\/\s*$/, '').trim()).find(Boolean)
  return line || null
}
const BOILERPLATE_COMMENT = /tsx 运行时由 node 提供 process/
function describeFromAst(ast, src) {
  const first = ast.program.body[0]
  const lead = first && first.leadingComments && first.leadingComments[0]
  if (lead) return firstCommentLine(lead)
  const firstTokenStart = first ? first.start : src.length
  const c = (ast.comments || []).filter((x) => x.start < firstTokenStart).sort((a, b) => a.start - b.start)[0]
  if (c) return firstCommentLine(c)
  const stack = [ast.program]
  while (stack.length) {
    const n = stack.pop()
    if (!n || typeof n.type !== 'string') continue
    if (isCall(n) && n.arguments[0] && n.arguments[0].type === 'StringLiteral') {
      const name = calleeName(n)
      if (name === 'test' || name === 'describe' || name === 'it') return n.arguments[0].value
    }
    for (const k of Object.keys(n)) {
      if (SKIP_KEYS.has(k)) continue
      const v = n[k]
      if (Array.isArray(v)) { for (let i = v.length - 1; i >= 0; i--) if (v[i] && typeof v[i].type === 'string') stack.push(v[i]) }
      else if (v && typeof v.type === 'string') stack.push(v)
    }
  }
  const line = (ast.comments || []).filter((x) => x.type === 'CommentLine' && !BOILERPLATE_COMMENT.test(x.value)).sort((a, b) => a.start - b.start)[0]
  // `// ===== memory 动态化 =====` 这类分节装饰去掉两侧的 = / -
  if (line) return line.value.replace(/^\/\//, '').replace(/^[=\-\s]+|[=\-\s]+$/g, '').trim() || null
  return null
}
function describeFromSource(src) {
  const m = /^(?:\/\*\*?([\s\S]*?)\*\/|\/\/[^\n]*)/.exec(src.trimStart())
  return m ? firstCommentLine({ value: m[1] ?? m[0].slice(2) }) : null
}

// ---- 扫描 + 汇总 ----
const results = []
for (const suite of SUITES) {
  for (const f of suite.files) {
    const r = scanFile(f)
    results.push({ suite: suite.id, file: f, label: basename(f), ...r })
  }
}
/**
 * v5 工具产物:把 4.x 的每个键逐个喂给 `normalizeOptions` 的自测。它不是功能用例(不经过 createChatSdk),
 * 计入逐文件表(阶段 2 切到 v5 键时该文件要整体重写),但不计入「键 × 文件数」汇总 —— 否则每个键都会多出一个文件,
 * 「四组测试都没用到」的键就看不出来了。
 */
const TOOL_PRODUCTS = new Set(['sec-155.ts'])
const pathFiles = new Map(MAP_PATHS_LIST.map((k) => [k, { total: 0, bySuite: {} }]))
const apiFiles = new Map(RENAMED_API.map((a) => [a, { total: 0, bySuite: {} }]))
for (const r of results) {
  if (TOOL_PRODUCTS.has(r.label)) continue
  for (const k of r.paths) { const e = pathFiles.get(k); if (!e) continue; e.total++; e.bySuite[r.suite] = (e.bySuite[r.suite] || 0) + 1 }
  for (const a of r.apis) { const e = apiFiles.get(a); e.total++; e.bySuite[r.suite] = (e.bySuite[r.suite] || 0) + 1 }
}
/** 单元格展示:顶层键按映射表顺序;嵌套键挂在父键后用花括号收拢(capabilities{skills,memory}) */
function formatPaths(set) {
  const parts = []
  for (const k of V4_TOP) {
    if (!set.has(k)) {
      const nested = (NESTED_BY_PARENT.get(k) || []).filter((p) => set.has(p))
      if (nested.length) parts.push(`${k}{${nested.map((p) => p.slice(k.length + 1)).join(',')}}`)
      continue
    }
    const nested = (NESTED_BY_PARENT.get(k) || []).map((p) => p.slice(k.length + 1)).filter((s) => set.has(`${k}.${s}`))
    // 三层路径(vfs.poolBytes.largeResults)只在直接父路径也命中时收拢到二层下
    parts.push(nested.length ? `${k}{${nested.join(',')}}` : k)
  }
  return parts
}

// ---- 回填旧文件里已填的「迁移去向」列 ----
const OUT = 'tests/test-migration-map.md'
const carried = new Map()
if (existsSync(join(ROOT, OUT))) {
  let suite = null
  for (const line of read(OUT).split('\n')) {
    const h = /^### (\w+)\(/.exec(line)
    if (h) { suite = h[1]; continue }
    if (/^## /.test(line)) suite = null
    const cells = line.startsWith('| ') && line.endsWith(' |') ? line.slice(2, -2).split(' | ') : null
    if (suite && cells && cells.length === 5 && !/^[- ]+$/.test(cells[0]) && cells[0] !== '文件' && cells[4].trim()) carried.set(`${suite}:${cells[0]}`, cells[4].trim())
  }
}

// ---- 输出 ----
const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ')
const out = []
out.push('# 测试迁移映射(v5-api-config-redesign 任务 0.5 初表)')
out.push('')
out.push('> 由 `scripts/test-inventory.mjs` 生成(只读扫描),**勿手改前四列**;`node scripts/test-inventory.mjs` 原地重新生成(`--check` 只校验),两次生成一致。不要用 `>` 重定向回本文件:shell 会先清空它,手工填的第五列就丢了。')
out.push('> 基线:page-agent-sdk 4.35.0 + sec-154 / sec-155。第五列「迁移去向」现在留空,每个文件迁完后手工补(按文件名回填,重生成不丢)。')
out.push('')
out.push('## 口径')
out.push('')
out.push(`- **扫描范围**:${SUITES.map((s) => `${s.id} ${s.files.length} 个(${SUITE_NOTE[s.id]})`).join('、')};共 ${results.length} 个文件。`)
out.push(`- **旧配置键**:\`MIGRATION_MAP\` 里的 4.x 路径 —— 顶层 ${V4_TOP.length} 键 + 映射表登记过的 ${NESTED_PATHS.length} 个嵌套键(\`src/core/sdk/migrationMap.ts\`,单一来源)。按 AST 统计,注释与字符串里的命中不算。`)
out.push('- 键按**从配置根算起的点分路径**报:`capabilities: { skills: false }` 是 `capabilities.skills`(5.0 搬成顶层 `skills`),不算顶层 `skills`。表里顶层键单列,嵌套键挂在父键后:`capabilities{skills,memory}`。')
out.push('- **只认配置上下文**:① `createChatSdk(...)`(含测试里把形参转交给它的包装函数)的直接实参及其嵌套对象 —— 允许 `as any` 包装;② 赋给变量且该变量被传进 `createChatSdk` 调用(作为某键的值时按该键作前缀:`capabilities: MIN_CAPS` → `capabilities.*`);③ 没有引用关系可依时做**结构判定**:对象的顶层键必须全部能挂到映射表同一个前缀下(顶层键是封闭集合,混进 `allTools` / `hasActions` / `bind` 就不是配置),且变量名像配置(`opts` / `config` / `caps` / `base` / `preset` 等词段)或含 ≥2 个「独特键」。')
out.push(`  「独特键」= 顶层键去掉通用名(${[...GENERIC_KEYS].join(' / ')})后的 ${DISTINCTIVE_KEYS.size} 个(llm / capabilities / systemPrompt / ui / verify ... 几乎只会出现在配置里);≥2 的门槛滤掉只借了一两个键名的 mock 与普通数据对象(\`{ subagent: { active: [] } }\`、\`{ id, title }\`)。`)
out.push(`- **明确不算**:\`createAgent\` / \`createHtmlSubagent\` / \`createDataOps\` / \`defineTool\` 等其它工厂的直接实参(共 ${NON_CONFIG_FACTORIES.size} 个名字;被它们引用的变量也不算)—— 它们的 \`llm\` / \`maxRetries\` 不是 ChatSdkOptions 顶层键,5.0 也不改这些工厂的入参名。类型字面量 / interface 里的 \`key?:\`(\`as unknown as { __sdk: { proposals } }\` 这类)同样不算。`)
out.push('- **shorthand 也算**:`createChatSdk({ llm, data })` 这种无冒号写法在 AST 下零成本,漏掉会低估。')
out.push('- **待改名接口成员**(`MIGRATION_API` 方法级 7 个):属性访问 `sdk.setLlm(...)`、解构 `const { hook } = sdk`、下标 `sdk[\'hook\']`、`\'hook\' in sdk`。`hook` 只认调用 / 解构形态,不认把它当普通对象键的 `{ hook: fn }`。断言文案里的字符串(如「✓ setLlm 改名后 …」)**不算**。同名不同物会混入:`SessionStore.listSessions()`(selftest 的存储层用例)与要删的 `ChatSdk.listSessions()` 同名。')
out.push('- **模块说明**:文件头部第一段注释的首行;没有头部注释时退回第一个 `test(...)` / `test.describe(...)` 标题(browser spec 多数如此);再退回文件内第一条 `//` 注释(跳过 `declare const process` 上方那句样板;老 selftest 模块都是 import 直接开头、说明写在 import 之后);都没有则「(无头部注释)」。')
out.push('- **已知误判**(看结果时带着这个滤镜):')
out.push('  - 结构判定是兜底:一个与配置无关的对象字面量只要顶层键全在映射表里且含 ≥2 个独特键(如伪造的 inspect() 返回值 `{ llm, capabilities }`),会被算成配置。')
out.push('  - 变量名像配置但与配置无关(`baseXxx` / `defaults`)且顶层键封闭时会被算进去;反之,配置片段起了个不像配置的名字、只有 1 个独特键、又没被直接传进 `createChatSdk` 时会漏(如 `const verify = { maxAttempts: 2 }`)。')
out.push('  - 跨文件引用看不到:`_helpers.mjs` 导出的 `MIN_CAPS` 在被 import 的文件里以常量名出现,子键不算该文件的(只算共享桩那一行,靠「键全部能挂到 `capabilities.` 下」推出来)。')
out.push('  - browser spec 多经 `window.__sdk` 驱动 demo 页,SDK 实例由 `examples/*/main.ts` 创建 —— 那些配置在 codemod(任务 4.1)范围,不在本表。')
out.push('  - 事件 / 消息载荷里的同名字段若恰好构成「顶层键封闭 + ≥2 独特键」的对象,会被误算。')
out.push('')
out.push('## 汇总:顶层旧配置键 × 文件数')
out.push('')
out.push('| 键 | 文件数 | ' + SUITES.map((s) => s.id).join(' | ') + ' |')
out.push('|---|---:|' + SUITES.map(() => '---:').join('|') + '|')
const topRows = V4_TOP.map((k) => [k, pathFiles.get(k)]).sort((a, b) => b[1].total - a[1].total || V4_TOP.indexOf(a[0]) - V4_TOP.indexOf(b[0]))
for (const [k, e] of topRows) out.push(`| \`${k}\` | ${e.total} | ${SUITES.map((s) => e.bySuite[s.id] || '—').join(' | ')} |`)
out.push('')
out.push(`文件数为 0 的键 = 四组测试都没有直接用到(迁移时不涉及测试,但功能矩阵 0.3 要确认有间接覆盖);共 ${topRows.filter(([, e]) => e.total === 0).length} 个。`)
const toolRows = results.filter((r) => TOOL_PRODUCTS.has(r.label))
if (toolRows.length) {
  for (const r of toolRows) {
    const top = [...r.paths].filter((p) => !p.includes('.')).length
    const nested = r.paths.size - top
    out.push(`\`src/core/__tests__/modules/${r.label}\`(v5 工具产物)不计入上面的汇总:它把顶层 ${top} 个、嵌套 ${nested} 个旧键各喂了一遍 \`normalizeOptions\`,不是功能用例。它仍在下面的逐文件表里,阶段 2 切到 v5 键时要整体重写。`)
  }
}
out.push('')
out.push('## 汇总:嵌套旧键 × 文件数(只列命中 ≥1 的)')
out.push('')
out.push('| 嵌套键 | 文件数 | ' + SUITES.map((s) => s.id).join(' | ') + ' |')
out.push('|---|---:|' + SUITES.map(() => '---:').join('|') + '|')
const nestedRows = NESTED_PATHS.map((k) => [k, pathFiles.get(k)]).filter(([, e]) => e.total > 0).sort((a, b) => b[1].total - a[1].total || NESTED_PATHS.indexOf(a[0]) - NESTED_PATHS.indexOf(b[0]))
for (const [k, e] of nestedRows) out.push(`| \`${k}\` | ${e.total} | ${SUITES.map((s) => e.bySuite[s.id] || '—').join(' | ')} |`)
if (!nestedRows.length) out.push('| (无) | 0 |' + SUITES.map(() => ' —').join(' |') + ' |')
out.push('')
out.push('## 汇总:待改名接口成员 × 文件数')
out.push('')
out.push('| 接口成员 | 文件数 | ' + SUITES.map((s) => s.id).join(' | ') + ' |')
out.push('|---|---:|' + SUITES.map(() => '---:').join('|') + '|')
for (const [a, e] of [...apiFiles.entries()].sort((x, y) => y[1].total - x[1].total || RENAMED_API.indexOf(x[0]) - RENAMED_API.indexOf(y[0]))) out.push(`| \`${a}\` | ${e.total} | ${SUITES.map((s) => e.bySuite[s.id] || '—').join(' | ')} |`)
out.push('')
out.push('## 逐文件表')
out.push('')
out.push('「旧配置键」列:顶层键 + 花括号里的嵌套键(如 `capabilities{skills,memory}`),顺序同映射表;「—」= 该文件没有命中。')
out.push('')
const parseFailures = results.filter((r) => r.parseError)
for (const suite of SUITES) {
  out.push(`### ${suite.title}(${SUITE_NOTE[suite.id]};${suite.files.length} 个)`)
  out.push('')
  out.push('| 文件 | 模块说明 | 旧配置键 | 待改名接口 | 迁移去向 |')
  out.push('|---|---|---|---|---|')
  for (const r of results.filter((x) => x.suite === suite.id)) {
    const ks = formatPaths(r.paths)
    const as = RENAMED_API.filter((a) => r.apis.has(a))
    const desc = r.parseError ? `⚠ 解析失败:${esc(r.parseError)}` : esc(r.description || '(无头部注释)')
    const dest = carried.get(`${r.suite}:${r.label}`) || ''
    out.push(`| ${r.label} | ${desc} | ${ks.length ? ks.map((k) => `\`${k}\``).join(', ') : '—'} | ${as.length ? as.map((a) => `\`${a}\``).join(', ') : '—'} | ${dest} |`)
  }
  out.push('')
}
if (parseFailures.length) {
  out.push('## ⚠ 解析失败的文件(这些文件的键没有统计)')
  out.push('')
  for (const r of parseFailures) out.push(`- ${r.file}:${r.parseError}`)
  out.push('')
}
out.push(`— 生成自 scripts/test-inventory.mjs;MIGRATION_MAP 顶层 ${V4_TOP.length} 键 / 嵌套 ${NESTED_PATHS.length} 键;文件 ${results.length} 个;回填「迁移去向」${carried.size} 条。`)
out.push('')

// ---- 落盘:原地写,不能让调用方用 `>` 重定向 ----
// shell 的 `>` 在进程启动前就把目标文件清空了,脚本再读旧文件就读不到已填的「迁移去向」列(2027-01-02 实测丢过一次)。
const text = out.join('\n')
const target = join(ROOT, OUT)
const argv = process.argv.slice(2)
if (argv.includes('--stdout')) {
  process.stdout.write(text)
} else if (argv.includes('--check')) {
  const prev = existsSync(target) ? readFileSync(target, 'utf8') : ''
  if (prev === text) console.log(`[test-inventory] ${OUT} 与当前扫描一致`)
  else { console.error(`[test-inventory] ${OUT} 与当前扫描不一致:运行 node scripts/test-inventory.mjs 重新生成`); process.exit(1) }
} else {
  writeFileSync(target, text)
  console.log(`[test-inventory] 已写出 ${OUT}(文件 ${results.length} 个;回填「迁移去向」${carried.size} 条)`)
}
