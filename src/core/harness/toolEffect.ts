/**
 * 工具效果描述(effect-descriptor)—— 「这次工具调用是读还是写、触及哪些路径、是否整体操作」的单一真相源
 *
 * 背景(enforce-write-authorization,2026-12 评审 #2 #37 #38 #47 #54 的共同根因):
 *  - 路径提取曾有 4 份独立实现(permissions / focus / componentLock / subagent 路径守卫),逻辑相近但不完全相同;
 *  - 写标注曾在 3 处靠 `as any` 重新读取;
 *  - 新增一种带路径的写形态(move)或一个新写工具时,每个守卫都要单独记得同步。
 *
 * 设计(design D1/D2):
 *  - 效果由工具定义点声明(annotateToolEffect 挂 `__pgEffect` 标注;条件写用 kind 函数,如 eval_script 的 transform);
 *  - 本模块的通用提取器是唯一一份路径提取(四种 jsonPath 形态 + move 目标 + restore/draft 路径 + vfs/资源路径);
 *  - `domain` 区分命名空间(data / vfs / resource / dom)— 守卫只处理自己关心的域,不再靠排除名单;
 *  - 旧 `writeCapable` 保留为兼容入口(defineTool 集成方工具):没有 `__pgEffect` 标注时按它折算 kind;
 *  - 守卫只经 `describeToolEffect` 取效果,不再各自从 args 提取路径。
 */
import type { StructuredToolInterface } from '@langchain/core/tools'

export type ToolEffectKind = 'write' | 'read' | 'none'
export type ToolEffectDomain = 'data' | 'vfs' | 'resource' | 'dom' | 'other'

/** 一次「工具 + 参数」的效果描述 */
export interface ToolEffect {
  kind: ToolEffectKind
  /** 这次调用可能触及的全部路径(数据 jsonPath / vfs 文件路径 / 资源路径);整体写为空数组 */
  scopes: string[]
  /** 能触达数据却没有带任何路径(或含无 jsonPath 的 patch)→ true(整体操作) */
  whole: boolean
  domain: ToolEffectDomain
}

/** 工具定义点的效果标注(annotateToolEffect 挂到工具对象上) */
export interface ToolEffectAnnotation {
  /** 读写类别;条件写(如 eval_script 仅 transform 是写)用 args => kind 的函数 */
  kind: ToolEffectKind | ((args: Record<string, unknown>) => ToolEffectKind)
  domain?: ToolEffectDomain
  /** 自定义路径提取器(带路径的新形态在定义处声明);缺省用通用提取器 */
  extract?: (args: Record<string, unknown>) => { scopes: string[]; whole?: boolean }
}

/** 工具对象上的效果标注键(框架内部键,勿与业务字段冲突) */
export const TOOL_EFFECT_KEY = '__pgEffect'

/** 给工具对象挂效果标注(工具定义点调用;返回原对象便于链式) */
export function annotateToolEffect<T>(tool: T, spec: ToolEffectAnnotation): T {
  ;(tool as unknown as Record<string, unknown>)[TOOL_EFFECT_KEY] = spec
  return tool
}

/**
 * 内置工具的默认效果标注(工具定义点用同一份常量 attach;permissions 等只有工具名时按名回退取它)。
 * 读工具也标注(取代 permissions 的两张手工名单)。未列出的内置工具(截图/取文档/委派/计划等)效果为 none。
 */
export const BUILTIN_TOOL_EFFECTS: Record<string, ToolEffectAnnotation> = {
  // ---- data 域 ----
  write: { kind: 'write', domain: 'data' },
  read: { kind: 'read', domain: 'data' },
  query_data: { kind: 'read', domain: 'data' },
  search_data: { kind: 'read', domain: 'data' },
  history_data: { kind: 'read', domain: 'data' },
  diff_data: { kind: 'read', domain: 'data' },
  restore_data: { kind: 'write', domain: 'data' },
  // 条件写:仅 transform 落盘;query 只读不回给数据路径(保持既有 none 语义,不参与 permissions 写校验)
  eval_script: { kind: (a) => (a?.mode === 'transform' ? 'write' : 'none'), domain: 'data' },
  draft_commit: { kind: 'write', domain: 'data' },
  draft_write: { kind: 'write', domain: 'vfs' }, // 写 drafts 池文件(非数据 jsonPath)
  // ---- vfs 域 ----
  vfs_write: { kind: 'write', domain: 'vfs' },
  vfs_edit: { kind: 'write', domain: 'vfs' },
  vfs_json_patch: { kind: 'write', domain: 'vfs' },
  vfs_rm: { kind: 'write', domain: 'vfs' },
  vfs_read: { kind: 'read', domain: 'vfs' },
  vfs_json_read: { kind: 'read', domain: 'vfs' },
  vfs_ls: { kind: 'read', domain: 'vfs' },
  vfs_glob: { kind: 'read', domain: 'vfs' },
  vfs_grep: { kind: 'read', domain: 'vfs' },
  // ---- resource 域 ----
  resource_get: { kind: 'read', domain: 'resource' },
  resource_list: { kind: 'read', domain: 'resource' },
  resource_update: { kind: 'write', domain: 'resource' },
  resource_delete: { kind: 'write', domain: 'resource' },
  // ---- dom 域(路径是 CSS selector 非数据 jsonPath)----
  dom_edit: { kind: 'write', domain: 'dom' },
  dom_restore: { kind: 'write', domain: 'dom' },
}

/** 取工具的标注(对象上的 `__pgEffect`;字符串按内置名回退;兼容旧 writeCapable);无 → undefined */
function specOf(tool: unknown): ToolEffectAnnotation | undefined {
  if (typeof tool === 'string') return BUILTIN_TOOL_EFFECTS[tool]
  if (!tool || typeof tool !== 'object') return undefined
  const t = tool as Record<string, unknown>
  const eff = t[TOOL_EFFECT_KEY]
  if (eff && typeof eff === 'object') return eff as ToolEffectAnnotation
  // 兼容入口(defineTool 的 writeCapable 等旧标注):折算成 kind;域按 data
  const wc = t.writeCapable
  if (typeof wc === 'boolean') return { kind: wc ? 'write' : 'none', domain: 'data' }
  if (typeof wc === 'function') return { kind: (args) => ((wc as (a: Record<string, unknown>) => boolean)(args) ? 'write' : 'none'), domain: 'data' }
  // 无标注的对象:按内置工具名回退(测试/Proxy 桩与内置名一致时仍给效果)
  if (typeof t.name === 'string') return BUILTIN_TOOL_EFFECTS[t.name]
  return undefined
}

/**
 * 通用路径提取器(框架内唯一一份):四种 jsonPath 形态(jsonPath / jsonPaths / patch.jsonPath / patches[].jsonPath)
 * + `path`(restore/资源/vfs 路径)+ move 目标路径(patch.value)。含无 jsonPath 的 patch(作用于根)或无任何路径 → whole。
 */
export function extractEffectScopes(args: unknown): { scopes: string[]; whole?: boolean } {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const scopes = new Set<string>()
  let whole = false
  const add = (v: unknown): void => { if (typeof v === 'string' && v) scopes.add(v) }
  add(a.jsonPath)
  if (Array.isArray(a.jsonPaths)) for (const p of a.jsonPaths) add(p)
  add(a.path)
  const collectPatch = (p: unknown): void => {
    if (!p || typeof p !== 'object') { whole = true; return }
    const pp = p as Record<string, unknown>
    if (typeof pp.jsonPath === 'string' && pp.jsonPath) scopes.add(pp.jsonPath)
    else whole = true // 无 jsonPath 的 patch 作用于根(merge/append 不填作用于根;与 write/draft 语义一致)
    // move:p.value 是元素落点的目标路径(数组/父路径);它同样被这次调用触及
    if (pp.op === 'move') add(pp.value)
  }
  if (a.patch !== undefined && a.patch !== null) collectPatch(a.patch)
  if (Array.isArray(a.patches)) {
    if (!a.patches.length) whole = true
    for (const p of a.patches) collectPatch(p)
  }
  return { scopes: [...scopes], ...(whole ? { whole: true } : {}) }
}

/**
 * 取一次「工具 + 参数」的效果(唯一入口)。
 * @param tool 工具对象(首选;用定义点标注)或内置工具名(无对象时的回退,如 permissions 单元测试)
 * @param args 本次调用参数
 */
export function describeToolEffect(tool: unknown, args?: unknown): ToolEffect {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const spec = specOf(tool)
  if (!spec) return { kind: 'none', scopes: [], whole: false, domain: 'other' }
  const domain: ToolEffectDomain = spec.domain ?? 'data'
  const kind: ToolEffectKind = typeof spec.kind === 'function' ? spec.kind(a) : spec.kind
  if (kind === 'none') return { kind: 'none', scopes: [], whole: false, domain }
  const ex = spec.extract ? spec.extract(a) : extractEffectScopes(a)
  const scopes = ex.scopes
  const whole = ex.whole ?? (scopes.length === 0)
  return { kind, scopes, whole, domain }
}

/**
 * 判定工具是否为写能力(签名/语义保持兼容:对象按标注;字符串恒 false —— 入参必须是对象)。
 * 条件写的 kind 函数在「无法确定 args」时保守按写处理(宁误拦不漏放,子 agent 装配期剥离用)。
 */
export function isWriteCapableTool(tool: StructuredToolInterface | string, args?: unknown): boolean {
  if (typeof tool === 'string' || !tool) return false
  const spec = specOf(tool)
  if (!spec) return false
  if (typeof spec.kind === 'function') {
    return args !== undefined ? spec.kind((args ?? {}) as Record<string, unknown>) === 'write' : true
  }
  return spec.kind === 'write'
}

/** 工具是否带显式效果标注(`__pgEffect`)—— 供测试/诊断判定内置工具标注完整性 */
export function hasToolEffectAnnotation(tool: unknown): boolean {
  return !!tool && typeof tool === 'object' && !!(tool as Record<string, unknown>)[TOOL_EFFECT_KEY]
}
