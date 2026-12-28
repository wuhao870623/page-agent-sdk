/**
 * 体积预算单一真相源(size-budget,stall-attribution-and-size-guard 2026-12-23)
 *
 * 缺口:阈值曾在三处重复(size-check / e2e headless-subpath / e2e legacy-subpath),余量被逐版
 * 增长吃光(headless 曾只剩 334 字节);文档里的产物体积数字散落 7 个文件,三个时代的值并存
 * 而无任何机制对账。本模块收口:
 *  - PRODUCTS:每个构建产物的阈值(id / 文件 / 阈值 / 说明)。说明**不含**手写实测数值 ——
 *    实测由 size-check 运行时打印,写进标签只会再次腐化。
 *  - DOC_SITES:文档里产物体积数字的注册表。每条 = 文件 + 定位正则(source)+ 目标产物序
 *    (targets,与 source 里 (num) 占位按序对应)。正则必须在文件中**恰好命中一次**
 *    (命中 0 次说明文案被改写、守卫失效,报红逼人更新注册表)。
 *  - 纯函数:measure / formatSize / limitBytes / checkDocSite / applyDocSite / assessHeadroom。
 *
 * 对账规则:文档中的数字与单位(忽略分隔与可选 ~)必须严格等于 formatSize(实测)。格式化:
 * 达到 1MB 取一位小数的 MB;否则取整到 10KB 的 KB;gzip 为 zlib 实测,同规则。粗粒度取整让
 * 小改动不触发失败(gzip 随 Node / zlib 版本有小幅波动,10KB 档足以吸收),数字跨过取整
 * 边界才需要 `node tests/size-check.mjs --write-docs` 写回。
 *
 * 阈值策略:最近一次重校的实测 × 约 10% 余量,向上取整到整数单位。余量低于 3% 时
 * size-check 预警(非致命)。重校方法:修完代码 → npm run build → 按当次实测更新本表。
 *
 * 本模块必须零副作用(不读写文件、不打印、不退出):size-check 与 e2e 都 import 它。
 */
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 构建产物与阈值(字节)。
 * 2026-12-28 重校(storage-backend-hardening:storage 超时/事件/去重/组合后端 → 实测×约 10%:iife 2.6MB / esm 1.6MB / umd 1.3MB / headless 1.05MB / legacy 3.8MB;css 维持 98KB)
 * 2026-12-23 重校(策略:实测 × 约 10% 向上取整;重校前余量:headless 0.3KB / CSS 0.7KB /
 * ESM 10KB / UMD 11KB,legacy 的 e2e 断言另以 3350KB 与 size-check 的 3.55MB 双轨并存)。
 */
export const PRODUCTS = [
  { id: 'iife', file: 'dist/page-agent-sdk.iife.js', max: 2.6 * 1024 * 1024, label: 'IIFE 全量(CDN <script> 直引;含 dompurify + overlayscrollbars + design-skill)' },
  { id: 'esm', file: 'dist/page-agent-sdk.js', max: 1.6 * 1024 * 1024, label: 'ESM(npm import;含 design-skill)' },
  { id: 'umd', file: 'dist/page-agent-sdk.umd.cjs', max: 1.3 * 1024 * 1024, label: 'UMD(require;含 design-skill)' },
  { id: 'headless', file: 'dist/page-agent-sdk.headless.js', max: 1.05 * 1024 * 1024, label: 'headless ESM(/headless 子路径;纯核心不含 UI/overlayscrollbars,含 design-skill)' },
  { id: 'legacy', file: 'dist/page-agent-sdk.legacy.js', max: 3.8 * 1024 * 1024, label: 'legacy ESM(/legacy 子路径;es2017 全量打包含 anthropic + design-skill)' },
  { id: 'css', file: 'dist/style.css', max: 98 * 1024, label: 'CSS(overlayscrollbars 样式 + 对话框与消息样式)' },
]

/**
 * 文档体积数字注册表。
 * source:正则源;(num) 占位 = 「数字 + 单位」三元组捕获(~ 与分隔符可选),按序对应 targets。
 * targets:产物 id 序;gzip 句用 { id, gzip: true }。metric 字段 = 该句里部分目标按 gzip 计。
 * 例:usage-guide 的 headless 句「ESM ~N KB / gzip ~N KB,主包 ESM ~N KB」→
 *     targets: [{id:'headless'},{id:'headless',gzip:true},{id:'esm'}]。
 */
export const DOC_SITES = [
  // source 为普通字符串(不是 String.raw):转义需双反斜杠;`(num)` 占位 = 「~? 数字 + 单位」捕获,
  // 按序对应 targets。source 镜像真实行(含反引号与标点),改动文档文案时必须同步更新注册表。
  // ---- README.md(en) ----
  { file: 'README.md', source: '\\| ESM \\(bundled, peer external\\) \\| `dist/page-agent-sdk\\.js` \\| `import` via npm or esm\\.sh — recommended for module hosts \\| (num) \\|', targets: [{ id: 'esm' }] },
  { file: 'README.md', source: '\\| UMD \\| `dist/page-agent-sdk\\.umd\\.cjs` \\| `require\\(\\)` in Node/legacy bundlers \\| (num) \\|', targets: [{ id: 'umd' }] },
  { file: 'README.md', source: '\\| IIFE \\(all-inlined, single file\\) \\| `dist/page-agent-sdk\\.iife\\.js` \\| `<script src>` CDN direct include, zero config \\| (num) \\|', targets: [{ id: 'iife' }] },
  { file: 'README.md', source: '\\| \\*\\*headless ESM\\*\\* \\(no UI layer\\) \\| `dist/page-agent-sdk\\.headless\\.js` \\| `page-agent-sdk/headless` — pure core for `ui:false` custom UI \\| \\*\\*(num)\\*\\* \\|', targets: [{ id: 'headless' }] },
  { file: 'README.md', source: '\\| \\*\\*legacy ESM\\*\\* \\(es2017, all-inlined\\) \\| `dist/page-agent-sdk\\.legacy\\.js` \\| [^|]*\\| \\*\\*(num)\\*\\* \\|', targets: [{ id: 'legacy' }] },
  { file: 'README.md', source: '\\((num) ESM vs (num) main; drops marked/highlight\\.js/overlayscrollbars/ChatDialog — dompurify stays for dom_edit HTML sanitization', targets: [{ id: 'headless' }, { id: 'esm' }] },
  // ---- README.zh-CN.md ----
  { file: 'README.zh-CN.md', source: '\\| ESM\\(peer 外置\\) \\| `dist/page-agent-sdk\\.js` \\| npm 或 esm\\.sh `import`,模块化宿主推荐 \\| (num) \\|', targets: [{ id: 'esm' }] },
  { file: 'README.zh-CN.md', source: '\\| UMD \\| `dist/page-agent-sdk\\.umd\\.cjs` \\| Node/老 bundler `require` \\| (num) \\|', targets: [{ id: 'umd' }] },
  { file: 'README.zh-CN.md', source: '\\| IIFE\\(全量单文件\\) \\| `dist/page-agent-sdk\\.iife\\.js` \\| CDN `<script>` 直引,零配置 \\| (num) \\|', targets: [{ id: 'iife' }] },
  { file: 'README.zh-CN.md', source: '\\| \\*\\*headless ESM\\*\\*\\(无 UI 层\\) \\| `dist/page-agent-sdk\\.headless\\.js` \\| `page-agent-sdk/headless` —— `ui:false` 自建 UI 纯核心 \\| \\*\\*(num)\\*\\* \\|', targets: [{ id: 'headless' }] },
  { file: 'README.zh-CN.md', source: '\\| \\*\\*legacy ESM\\*\\*\\(es2017 全量打包\\) \\| `dist/page-agent-sdk\\.legacy\\.js` \\| [^|]* \\| \\*\\*(num)\\*\\* \\|', targets: [{ id: 'legacy' }] },
  { file: 'README.zh-CN.md', source: '\\(ESM (num) vs 主包 (num);去掉运行时从不使用的 marked/highlight\\.js/overlayscrollbars/ChatDialog —— dompurify 保留给 dom_edit HTML 净化', targets: [{ id: 'headless' }, { id: 'esm' }] },
  // ---- CLAUDE.md ----
  { file: 'CLAUDE.md', source: 'page-agent-sdk/headless`\\(纯核心,ESM (num) vs 主包 (num)\\)', targets: [{ id: 'headless' }, { id: 'esm' }] },
  // ---- doc/usage-guide.md ----
  { file: 'doc/usage-guide.md', source: '\\(`dist/page-agent-sdk\\.headless\\.js`,ESM (num) / gzip (num),主包 ESM (num)\\)', targets: [{ id: 'headless' }, { id: 'headless', gzip: true }, { id: 'esm' }] },
  { file: 'doc/usage-guide.md', source: '\\(`dist/page-agent-sdk\\.legacy\\.js`,(num),`await import\\(\\)` 懒加载不进首屏\\)', targets: [{ id: 'legacy' }] },
  // ---- doc/usage-guide.en.md ----
  { file: 'doc/usage-guide.en.md', source: '\\(`dist/page-agent-sdk\\.headless\\.js`, ESM (num) / gzip (num) vs main ESM (num)\\)', targets: [{ id: 'headless' }, { id: 'headless', gzip: true }, { id: 'esm' }] },
  { file: 'doc/usage-guide.en.md', source: '\\(`dist/page-agent-sdk\\.legacy\\.js`, (num), lazy-loaded via `await import\\(\\)` so it never enters your first-screen bundle\\)', targets: [{ id: 'legacy' }] },
  // ---- skills/page-agent-sdk-integrate/SKILL.md(随 npm 包分发) ----
  { file: 'skills/page-agent-sdk-integrate/SKILL.md', source: 'one-line, no build, (num) all-in', targets: [{ id: 'iife' }] },
  { file: 'skills/page-agent-sdk-integrate/SKILL.md', source: 'es2017 fully-bundled single file \\\((num)\\)', targets: [{ id: 'legacy' }] },
]

const UNIT_RE = String.raw`\s?(?:KB|MB)`

/**
 * 把 source 编译为正则:(num) 占位展开为两个捕获组 —— 组 1 数字,组 2 含前导分隔的单位;
 * 数字前的 ~ 可选且不进捕获(写回时原样保留)。带 d 标志:match.indices 给出各组在全文中的
 * 起止下标,写回按位置替换时用。count = 占位符个数,须与 targets 数一致(由调用方校验)。
 * 导出供 e2e 复用,避免测试里手抄一份正则而没走真正的编译器。
 */
export function compile(source) {
  const parts = source.split('(num)')
  const numPat = '~?(\\d+(?:\\.\\d+)?)(' + UNIT_RE + ')'
  return { re: new RegExp(parts.join(numPat), 'gd'), count: parts.length - 1 }
}

/** 读文档文本(相对仓库根);可注入供测试 */
export function readDoc(file) {
  return readFileSync(join(ROOT, file), 'utf8')
}

/** 实测产物字节数;gzip: true 返回 zlib 压缩后字节数 */
export function measure(file, { gzip = false } = {}) {
  const buf = readFileSync(join(ROOT, file))
  return gzip ? gzipSync(buf).length : buf.length
}

/** 按对账口径格式化:≥1MB 取一位小数的 MB;否则取整到 10KB 的 KB(规格口径)。返回 { n, unit } */
export function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return { n: Math.round((bytes / (1024 * 1024)) * 10) / 10, unit: 'MB' }
  return { n: Math.round(bytes / 1024 / 10) * 10, unit: 'KB' }
}

/** 产物阈值(字节);未知 id 抛错(size-check / e2e 共用,单一真相源) */
export function limitBytes(id) {
  const p = PRODUCTS.find((x) => x.id === id)
  if (!p) throw new Error(`[size-budget] 未知产物 id: ${id}(可选: ${PRODUCTS.map((x) => x.id).join(', ')})`)
  return p.max
}

/** 每个捕获组的期望值(按 targets 逐个实测格式化) */
function expectedValues(targets) {
  return targets.map((t) => ({ id: t.id, gzip: !!t.gzip, ...formatSize(measure(PRODUCTS.find((x) => x.id === t.id).file, { gzip: t.gzip })) }))
}

/**
 * 对账一个注册位。返回:
 *  - { ok: true, values, expected }                      唯一命中且全部数字一致
 *  - { ok: false, kind: 'mismatch', values, expected, at } 数字过期(at = 首个失配下标)
 *  - { ok: false, kind: 'zero' | 'multi' }               命中 0 次 / 多次(文案被改写,须更新注册表)
 *  - { ok: false, kind: 'arity' | 'nodist' }             占位数与 targets 不一致 / 产物缺失无法实测
 * values[i] / expected[i] = { n, unit }。
 */
export function checkDocSite(site, getText = readDoc) {
  const { re, count } = compile(site.source)
  if (site.targets.length !== count) return { ok: false, kind: 'arity', count, wanted: site.targets.length }
  let expected
  try { expected = expectedValues(site.targets) } catch (e) { return { ok: false, kind: 'nodist', message: String(e?.message ?? e) } }
  const text = getText(site.file)
  const hits = [...text.matchAll(re)]
  if (hits.length === 0) return { ok: false, kind: 'zero', hits: 0, expected }
  if (hits.length > 1) return { ok: false, kind: 'multi', hits: hits.length, expected }
  const m = hits[0]
  const values = []
  for (let g = 0; g < count; g++) {
    values.push({ n: m[1 + g * 2], unit: (m[2 + g * 2] || '').trim() })
  }
  for (let i = 0; i < values.length; i++) {
    const got = values[i]
    const exp = expected[i]
    if (got.unit !== exp.unit || Number(got.n) !== exp.n) {
      return { ok: false, kind: 'mismatch', hits: 1, values, expected, at: i }
    }
  }
  return { ok: true, values, expected }
}

/**
 * 写回一个注册位:把失配的「数字 + 单位」按**捕获组位置**换成期望值;~、分隔(空格有无)、
 * 加粗等排版原样保留。返回:
 *  - { ok: true, unchanged: true }        已一致,无需写
 *  - { ok: true, text, changed }          text = 写回后的整篇文档;changed = 替换的数字个数
 *  - { ok: false, kind }                  失配(zero / multi / arity / nodist),调用方不得写入
 *
 * 必须按位置替换,不能用「替换首个相同字符串」:同一注册位里两个数字的文本可能相同,或前一个
 * 改写后的新值等于后一个的旧值 —— 那样会改到前一个身上并陷入不动点,对账永不收敛。
 * 从右往左替换,前面各组的下标不受影响。
 */
export function applyDocSite(site, getText = readDoc) {
  const { re, count } = compile(site.source)
  if (site.targets.length !== count) return { ok: false, kind: 'arity' }
  let expected
  try { expected = expectedValues(site.targets) } catch { return { ok: false, kind: 'nodist' } }
  const text = getText(site.file)
  const hits = [...text.matchAll(re)]
  if (hits.length !== 1) return { ok: false, kind: hits.length === 0 ? 'zero' : 'multi' }
  const m = hits[0]
  let out = text
  let changed = 0
  for (let i = expected.length - 1; i >= 0; i--) {
    const numStr = m[1 + i * 2]
    const unitStr = m[2 + i * 2] ?? ''
    const exp = expected[i]
    if (unitStr.trim() === exp.unit && Number(numStr) === exp.n) continue
    const from = m.indices[1 + i * 2][0]
    const to = m.indices[2 + i * 2][1]
    const sep = unitStr.startsWith(' ') ? ' ' : ''  // 原文「800 KB」保留空格,「800KB」保留紧贴
    out = out.slice(0, from) + String(exp.n) + sep + exp.unit + out.slice(to)
    changed++
  }
  return changed ? { ok: true, text: out, changed } : { ok: true, unchanged: true }
}

/** 余量评估:{ pct(百分比,保留 1 位,仅供显示), low }。low 按原始值判定,不受显示值四舍五入影响 */
export function assessHeadroom(size, max) {
  const raw = ((max - size) / max) * 100
  return { pct: Math.round(raw * 10) / 10, low: raw < 3 }
}
