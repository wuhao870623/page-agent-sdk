// doc/migration-v5.md 生成器 —— 从映射单一来源渲染「自动生成」的三节(5.0 v5-api-config-redesign 任务 0.1 / 0.6)
//
//   node --import tsx scripts/gen-migration-doc.mjs           重写 doc/migration-v5.md 里的生成区
//   node --import tsx scripts/gen-migration-doc.mjs --check   只比对:文档落后于映射时退出码 1(发布门禁用)
//
// 只替换成对标记注释之间的内容,标记之外的手写章节不碰:
//   <!-- gen:breaking:start --> … <!-- gen:breaking:end -->
//   <!-- gen:config-map:start --> … <!-- gen:config-map:end -->
//   <!-- gen:api-map:start --> … <!-- gen:api-map:end -->
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { BREAKING_LIST, MIGRATION_API, MIGRATION_MAP } from '../src/core/sdk/migrationMap.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DOC = resolve(ROOT, 'doc/migration-v5.md')
const check = process.argv.includes('--check')

const KIND_LABEL = {
  keep: '不变',
  rename: '改名',
  move: '搬家',
  merge: '合并',
  rewrite: '搬家并改写',
  split: '拆分',
  remove: '删除',
}
const CODEMAP_LABEL = { auto: '自动', literal: '字面量自动', manual: '人工' }
const API_KIND_LABEL = { rename: '改名', remove: '删除', change: '形状变化', add: '新增' }

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const path = (p) => `\`${p}\``

function renderBreaking() {
  const lines = [
    '| # | 写法 | 4.x | 5.0 |',
    '|---|---|---|---|',
    ...BREAKING_LIST.map((b) => `| ${b.id} | ${cell(b.title)} | ${cell(b.before)} | ${cell(b.after)} |`),
  ]
  return lines.join('\n')
}

function renderConfigMap() {
  const row = (e) => {
    const target = e.kind === 'remove' ? '删除' : e.v5.map(path).join('、')
    const change = e.breaking ? `第 ${e.breaking} 条` : '—'
    return `| ${path(e.v4)} | ${target} | ${KIND_LABEL[e.kind]} | ${change} | ${cell(e.note)} |`
  }
  const head = '| 4.x 键 | 5.0 位置 | 类型 | 行为变化(见第 2 节) | 说明 |\n|---|---|---|---|---|'
  const top = MIGRATION_MAP.filter((e) => !e.v4.includes('.'))
  const nested = MIGRATION_MAP.filter((e) => e.v4.includes('.'))
  return [
    `共 ${top.length} 个顶层键、${nested.length} 个嵌套键。「搬家」表示值原样挪到新位置;「搬家并改写」表示值或子键还要跟着变,见说明。`,
    '',
    `### 3.1 顶层 ${top.length} 个键`,
    '',
    head,
    ...top.map(row),
    '',
    `### 3.2 嵌套键(${nested.length} 个)`,
    '',
    head,
    ...nested.map(row),
    '',
    '#### codemod 能自动处理到什么程度',
    '',
    '| 条目 | 旧键 | 程度 |',
    '|---|---|---|',
    ...MIGRATION_MAP.filter((e) => e.kind !== 'keep' && e.kind !== 'rename' && e.kind !== 'move').map(
      (e) => `| ${path(e.v4)} | ${path(e.v4)} | ${CODEMAP_LABEL[e.codemod]} |`,
    ),
  ].join('\n')
}

function renderApiMap() {
  const head = '| 4.x | 5.0 | 类型 | 行为变化 | 说明 |\n|---|---|---|---|---|'
  const row = (a) => `| ${cell(a.v4)} | ${cell(a.v5)} | ${API_KIND_LABEL[a.kind]} | ${a.breaking ? `第 ${a.breaking} 条` : '—'} | ${cell(a.note)} |`
  return [head, ...MIGRATION_API.map(row)].join('\n')
}

const SECTIONS = { breaking: renderBreaking(), 'config-map': renderConfigMap(), 'api-map': renderApiMap() }

const original = readFileSync(DOC, 'utf8')
let updated = original
let touched = []
for (const [name, body] of Object.entries(SECTIONS)) {
  const start = `<!-- gen:${name}:start -->`
  const end = `<!-- gen:${name}:end -->`
  const a = updated.indexOf(start)
  const b = updated.indexOf(end)
  if (a < 0 || b < 0 || b < a) {
    console.error(`[gen-migration-doc] 找不到成对标记 ${start} / ${end}`)
    process.exit(2)
  }
  const next = `${start}\n${body}\n${end}`
  if (updated.slice(a, b + end.length) !== next) touched.push(name)
  updated = updated.slice(0, a) + next + updated.slice(b + end.length)
}

if (check) {
  if (touched.length) {
    console.error(`[gen-migration-doc] 迁移文档落后于映射:${touched.join('、')};运行 node --import tsx scripts/gen-migration-doc.mjs 更新`)
    process.exit(1)
  }
  console.log('[gen-migration-doc] 迁移文档与映射一致')
} else {
  if (touched.length) writeFileSync(DOC, updated)
  console.log(`[gen-migration-doc] ${touched.length ? `已更新:${touched.join('、')}` : '已是最新'}`)
}
