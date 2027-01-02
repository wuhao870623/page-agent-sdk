/**
 * sec-154 — v4→v5 迁移映射(v5-api-config-redesign 任务 0.1)自测
 *
 * 迁移映射是 5.0 的单一来源(提示表 / codemod / 迁移文档共用)。这里机械核对它与 4.x 类型、
 * 规划文档、迁移文档逐项对得上:少一个键,codemod 就会漏迁、提示表就给不出出路。
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { TestCtx } from './_ctx'
import {
  BREAKING_LIST,
  BREAKING_MAX,
  MIGRATION_API,
  MIGRATION_MAP,
  V4_TOP_LEVEL_KEYS,
  findMigration,
  type MigrationEntry,
} from '../../sdk/migrationMap'

const read = (f: string): string => readFileSync(resolve(process.cwd(), f), 'utf8')
const tryRead = (f: string): string | undefined => (existsSync(resolve(process.cwd(), f)) ? read(f) : undefined)

/** 取接口体里「两格缩进的成员名」:block 是包含该接口的那段源码 */
function topMembers(block: string): string[] {
  const out: string[] = []
  for (const line of block.split('\n')) {
    const m = line.match(/^ {2}([A-Za-z_$][\w$]*)\??:/)
    if (m) out.push(m[1])
  }
  return out
}

/** 从源码里切出 `export interface NAME {` 到配对 `}` 的那段 */
function interfaceBlock(src: string, name: string): string {
  const start = src.search(new RegExp(`^export interface ${name}\\b[^{]*\\{`, 'm'))
  if (start < 0) return ''
  const end = src.indexOf('\n}', start)
  return src.slice(start, end < 0 ? undefined : end)
}

/** 行内对象类型 `key?: { a?: T; b?: U }` 的子键(取一行之内的标识符) */
function inlineObjectKeys(line: string): string[] {
  const open = line.indexOf('{')
  const close = line.lastIndexOf('}')
  if (open < 0 || close <= open) return []
  const body = line.slice(open + 1, close)
  const out: string[] = []
  for (const part of body.split(';')) {
    const m = part.trim().match(/^([A-Za-z_$][\w$]*)\??:/)
    if (m) out.push(m[1])
  }
  return out
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const sa = new Set(a)
  const sb = new Set(b)
  return sa.size === sb.size && [...sa].every((x) => sb.has(x))
}
const diff = (a: readonly string[], b: readonly string[]): string[] => a.filter((x) => !b.includes(x))

/** 5.0 的 18 个顶层键(design D1) */
const V5_TOP_LEVEL = ['container', 'ui', 'id', 'model', 'storage', 'session', 'prompt', 'data', 'tools', 'skills', 'subagents', 'memory', 'debug', 'onEvent', 'i18n', 'context', 'features', 'advanced']

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  console.log('\n[sec-154] v4→v5 迁移映射')

  // ---- 1. 条目自身的一致性 ----
  const allPaths = MIGRATION_MAP.map((e) => e.v4)
  assert(new Set(allPaths).size === allPaths.length, '✓ 映射条目 → 旧路径无重复')
  assert(MIGRATION_MAP.every((e) => (e.kind === 'remove') === (e.v5.length === 0)), '✓ 映射条目 → 只有删除类条目没有目标路径')
  assert(MIGRATION_MAP.every((e) => ['keep', 'rename', 'move', 'merge', 'rewrite', 'split', 'remove'].includes(e.kind) && ['auto', 'literal', 'manual'].includes(e.codemod)), '✓ 映射条目 → 类型与 codemod 模式取值合法')
  assert(MIGRATION_MAP.every((e) => e.breaking === undefined || (Number.isInteger(e.breaking) && e.breaking >= 1 && e.breaking <= BREAKING_MAX)), '✓ 映射条目 → breaking 编号都在 1–22 内')
  const badRoot = MIGRATION_MAP.filter((e) => e.v5.some((p) => !V5_TOP_LEVEL.includes(p.split('.')[0])))
  assert(badRoot.length === 0, `✓ 映射条目 → 每个目标路径都落在 5.0 的 18 个顶层键内(越界 ${badRoot.length})`)

  // ---- 2. 顶层 66 键:与 4.x 类型逐键对齐 ----
  const optionsSrc = read('src/core/sdk/options.ts')
  const chatSdkBlock = interfaceBlock(optionsSrc, 'ChatSdkOptions')
  const typeKeys = topMembers(chatSdkBlock)
  assert(V4_TOP_LEVEL_KEYS.length === 66, `✓ 顶层旧键 → 共 66 个(实际 ${V4_TOP_LEVEL_KEYS.length})`)
  assert(diff(typeKeys, V4_TOP_LEVEL_KEYS).length === 0, `✓ 顶层旧键 → 4.x 类型的每个键都有映射条目(缺:${diff(typeKeys, V4_TOP_LEVEL_KEYS).join(',') || '无'})`)
  assert(diff(V4_TOP_LEVEL_KEYS, typeKeys).length === 0, `✓ 顶层旧键 → 映射里没有 4.x 类型之外的键(多:${diff(V4_TOP_LEVEL_KEYS, typeKeys).join(',') || '无'})`)
  assert(findMigration('llm')?.v5[0] === 'model' && findMigration('capabilities')?.kind === 'split', '✓ 顶层旧键 → llm 改名 model、capabilities 是拆分')

  // ---- 3. 嵌套键:与 4.x 的内联对象类型逐键对齐 ----
  const capLine = chatSdkBlock.split('\n').find((l) => /^ {2}capabilities\?: \{/.test(l)) ?? ''
  const capStart = chatSdkBlock.indexOf(capLine)
  const capBlock = chatSdkBlock.slice(capStart, chatSdkBlock.indexOf('\n  }', capStart))  // 截到对象结尾,别把后面 verify / approval 的子键算进来
  const capKeys = [...capBlock.matchAll(/^ {4}([A-Za-z_$][\w$]*)\??:/gm)].map((m) => m[1])
  const capMapped = MIGRATION_MAP.filter((e) => e.v4.startsWith('capabilities.')).map((e) => e.v4.split('.')[1])
  assert(capKeys.length === 20 && sameSet(capKeys, capMapped), `✓ capabilities 子键 → 20 个全部有落点(缺:${diff(capKeys, capMapped).join(',') || '无'})`)
  const subagentLine = chatSdkBlock.split('\n').find((l) => /^ {2}subagent\?: \{/.test(l)) ?? ''
  const subagentMapped = MIGRATION_MAP.filter((e) => e.v4.startsWith('subagent.')).map((e) => e.v4.split('.')[1])
  assert(sameSet(inlineObjectKeys(subagentLine), subagentMapped) && subagentMapped.length === 11, `✓ subagent 子键 → 11 个全部有落点(实际 ${subagentMapped.length})`)
  for (const [name, expected] of [['verify', 4], ['approval', 7]] as const) {
    const line = chatSdkBlock.split('\n').find((l) => l.startsWith(`  ${name}?: {`)) ?? ''
    const mapped = MIGRATION_MAP.filter((e) => e.v4.startsWith(`${name}.`)).map((e) => e.v4.split('.')[1])
    // verify / approval 的子键跨多行:从源码块里按「四格缩进 + 类型」取
    const start = chatSdkBlock.indexOf(`\n  ${name}?: {`)
    const seg = start >= 0 ? chatSdkBlock.slice(start, chatSdkBlock.indexOf('\n  }', start)) : ''
    const keys = [...seg.matchAll(/^ {4}([A-Za-z_$][\w$]*)\??:/gm)].map((m) => m[1])
    assert(keys.length === expected && sameSet(keys, mapped), `✓ ${name} 子键 → ${expected} 个全部有落点(缺:${diff(keys, mapped).join(',') || '无'})`)
  }
  const ctxSrc = read('src/core/composables/useContextManager.ts')
  const ctxKeys = topMembers(interfaceBlock(ctxSrc, 'ContextManagerOptions')).filter((k) => !k.startsWith('//'))
  const ctxMapped = MIGRATION_MAP.filter((e) => e.v4.startsWith('contextOptions.')).map((e) => e.v4.split('.')[1])
  const ctxDead = MIGRATION_MAP.filter((e) => e.v4.startsWith('contextOptions.') && e.kind === 'remove').map((e) => e.v4.split('.')[1])
  assert(ctxKeys.length === 14 && sameSet(ctxKeys, ctxMapped), `✓ contextOptions 子键 → 14 个全部有落点(缺:${diff(ctxKeys, ctxMapped).join(',') || '无'})`)
  assert(sameSet(ctxDead, ['toolResultMaxChars', 'llmInvoke', 'getRegisteredData', 'getRegisteredSlots']), '✓ contextOptions 子键 → 删除的恰是 4 个无效键')

  // ---- 4. vfs 第四池 ----
  const vfsLine = chatSdkBlock.split('\n').find((l) => l.startsWith('  vfs?: {')) ?? ''
  assert(!!findMigration('vfs.poolBytes.resources') && vfsLine.includes('resources?'), '✓ vfs.poolBytes → 映射与公开类型都含内部早已支持的第四池 resources')

  // ---- 5. 修正性 breaking 编号覆盖 ----
  const cfgBreaking = new Set(MIGRATION_MAP.map((e) => e.breaking).filter((n): n is number => n !== undefined))
  const apiBreaking = new Set(MIGRATION_API.map((e) => e.breaking).filter((n): n is number => n !== undefined))
  const missingCfg = Array.from({ length: 20 }, (_, i) => i + 1).filter((n) => !cfgBreaking.has(n))
  assert(missingCfg.length === 0, `✓ breaking 清单 → 配置类 1–20 每条都有对应条目(缺:${missingCfg.join(',') || '无'})`)
  assert(apiBreaking.has(21) && apiBreaking.has(22), '✓ breaking 清单 → 接口类 21、22 挂在接口迁移表上')
  // ---- 5b. 清单本体:编号连续,映射里引用的编号都在清单里,每条都被引用 ----
  const listIds = BREAKING_LIST.map((b) => b.id)
  assert(listIds.length === BREAKING_MAX && listIds.every((id, i) => id === i + 1), `✓ breaking 清单本体 → 编号 1–${BREAKING_MAX} 连续无缺(实际 ${listIds.length} 条)`)
  const known = new Set(listIds)
  const dangling = [...cfgBreaking, ...apiBreaking].filter((n) => !known.has(n))
  const referenced = new Set([...cfgBreaking, ...apiBreaking])
  assert(dangling.length === 0 && referenced.size === BREAKING_MAX, `✓ breaking 清单本体 → 每条都被某个映射条目引用(悬空:${dangling.join(',') || '无'};未被引用:${listIds.filter((n) => !referenced.has(n)).join(',') || '无'})`)

  // ---- 6. 与规划文档对齐(openspec/ 不随包分发,缺文件时跳过) ----
  const design = tryRead('openspec/changes/v5-api-config-redesign/design.md')
  if (design) {
    const a = design.indexOf('**完整旧键映射**')
    const b = design.indexOf('`capabilities` 的 20 个子键')
    const rows = design.slice(a, b).split('\n').filter((l) => /^\| `/.test(l))
    const rowKeys = rows.map((l) => (l.match(/^\| `([^`]+)`/) || [])[1])
    assert(rows.length === 66 && sameSet(rowKeys, V4_TOP_LEVEL_KEYS), `✓ 规划对齐 → design 的映射表与映射常量的 66 个顶层键一致(表内 ${rows.length} 行)`)
    const mismatch: string[] = []
    for (const l of rows) {
      const cols = l.split('|').map((s) => s.trim())
      const key = (cols[1].match(/^`([^`]+)`/) || [])[1]
      const e = findMigration(key)
      if (!e) continue
      const target = (cols[2].match(/^`([^`]+)`/) || [])[1]
      if (cols[2].startsWith('删除')) { if (e.kind !== 'remove') mismatch.push(key) }
      else if (target && e.v5.length === 1 && target !== e.v5[0] && target.split('.').pop() !== e.v5[0].split('.').pop()) mismatch.push(key)
    }
    assert(mismatch.length === 0, `✓ 规划对齐 → design 映射表每行的目标与映射常量一致(不一致:${mismatch.join(',') || '无'})`)
  } else {
    console.log('  - 跳过规划文档对齐(未找到 design.md)')
  }

  // ---- 7. 与迁移文档对齐(文档在任务 0.6 生成;缺文件时跳过) ----
  const doc = tryRead('doc/migration-v5.md')
  if (doc) {
    // 表格行以「| `键`」开头;用字符串拼接,避免模板字符串里的反引号转义歧义
    const missingKeys = V4_TOP_LEVEL_KEYS.filter((k) => !new RegExp('^\\| `' + k + '`', 'm').test(doc))
    const missingApi = MIGRATION_API.filter((e) => e.kind !== 'add').filter((e) => !doc.includes(e.v4.split('(')[0]))
    assert(missingKeys.length === 0, `✓ 迁移文档 → 66 个顶层旧键每个都有一行(缺:${missingKeys.join(',') || '无'})`)
    assert(missingApi.length === 0, `✓ 迁移文档 → 接口改名逐条出现(缺:${missingApi.map((e) => e.v4).join(';') || '无'})`)
  } else {
    console.log('  - 跳过迁移文档对齐(尚未生成 doc/migration-v5.md)')
  }

  // ---- 8. 典型条目抽查(防止批量改动时把语义改丢) ----
  const spot = (p: string, pred: (e: MigrationEntry | undefined) => boolean, msg: string) => assert(pred(findMigration(p)), msg)
  spot('subagent.enabled', (e) => e?.v5[0] === 'advanced.subagent.spawn', '✓ 抽查 → subagent.enabled 改名 spawn(只关自由 spawn 的语义保留)')
  spot('capabilities.subagent', (e) => e?.v5[0] === 'subagents', '✓ 抽查 → capabilities.subagent 归到 subagents(全部关闭)')
  spot('humanConfirm', (e) => e?.v5[0] === 'features.humanConfirmation', '✓ 抽查 → humanConfirm 归到 features.humanConfirmation')
  spot('debug', (e) => e?.kind === 'keep' && e?.v5[0] === 'debug', '✓ 抽查 → debug 留在顶层')
  spot('contextOptions.contextWindow', (e) => e?.kind === 'move', '✓ 抽查 → contextOptions.contextWindow 保留(0 是轮数压缩模式的开关)')
}
