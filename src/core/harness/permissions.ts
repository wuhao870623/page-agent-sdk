/**
 * Permissions 中间件 —— 声明式 scope 白名单(first-match-wins,默认 allow)
 *
 * 对齐 Deep Agents 的 permissions/enforce.ts。本期默认不启用(主数据全开放无审批),
 * 保留 createChatSdk({ permissions }) 收紧口子。
 *
 * 按实际触达面生效(enforce-write-authorization / #2):
 *  - 写:经统一效果描述(describeToolEffect)取 kind/scopes/whole —— 整体 set 与 merge 按实际写入的键路径
 *    (含其祖先)判定;带路径的 restore_data 按路径;整体回退与不可枚举的整体写在存在任何写 deny 规则时拒绝;
 *    resource_update / resource_delete 纳入写规则。
 *  - 读:显式点名被 deny 路径的读在中间件层拒;整体读 / 检索 / 历史 / 差异的过滤下沉到 dataOps(readPolicy)。
 *  - 规则语法(单星单段 / 双星跨段)与 first-match-wins 求值顺序不变。
 */
import type { Middleware, ToolCallContext, ToolExecResult } from './middleware'
import type { StructuredToolInterface } from '@langchain/core/tools'
import { describeToolEffect } from './toolEffect'
import { maybeParseValue } from '../tools/jsonUtils'

export type PermissionOp = 'read' | 'write'

export interface PermissionRule {
  operations: PermissionOp[]
  /** glob 模式,匹配路径 scope(数据 jsonPath / vfs 文件路径 / 资源路径;单星单段、双星跨段,段分隔符 '.'） */
  scopes: string[]
  mode: 'allow' | 'deny'
}

/** 读路径策略(存在读 deny 规则时由 createReadPathPolicy 返回;dataOps readPolicy 消费) */
export interface ReadPathPolicy {
  /** 路径本身或其任一祖先命中读 deny?否 = 可读 */
  canRead: (path: string) => boolean
}

/**
 * 简易 glob → RegExp(对齐 scope 段分隔符 '.'):
 * - 单星 `*` → `[^.]*`(匹配单段,不跨 `.`;`components.*` 只匹配 components 直属一层)
 * - 双星 `**` → `.*`(匹配任意,跨段)
 * scope 字符串以 `.` 为段分隔(extractScopes 把 jsonPath 当 scope,如 `components.0.text`),
 * 故单星按 `.` 隔(非 `/`)—— 否则 deny 规则对深层路径失效(集成方写 `deny:['secrets.*']` 以为禁子项,
 * 实际深层全放行 = 假安全)。audit-five-dimensions SE-P1
 */
function globToRegex(pattern: string): RegExp {
  let r = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        r += '.*'
        i++
      } else {
        r += '[^.]*'
      }
    } else if ('.+?^${}()|[]\\'.includes(c)) {
      r += '\\' + c
    } else {
      r += c
    }
  }
  return new RegExp('^' + r + '$')
}

/** first-match-wins:按规则顺序,首个 op+scope 匹配的规则决定;无匹配默认 allow */
function decideAccess(rules: PermissionRule[], op: PermissionOp, scope: string): 'allow' | 'deny' {
  for (const rule of rules) {
    if (!rule.operations.includes(op)) continue
    if (rule.scopes.some((s) => globToRegex(s).test(scope))) return rule.mode
  }
  return 'allow'
}

function hasDenyRule(rules: PermissionRule[], op: PermissionOp): boolean {
  return rules.some((r) => r.mode === 'deny' && r.operations.includes(op))
}

/**
 * 构建读路径策略:存在读 deny 规则才返回(未配置读 deny 时返回 undefined → dataOps 零变化,
 * 回执逐字节不变)。canRead 对路径本身及其全部祖先逐段求值(祖先被 deny 时子树整体不可读)。
 */
export function createReadPathPolicy(rules: PermissionRule[]): ReadPathPolicy | undefined {
  if (!hasDenyRule(rules, 'read')) return undefined
  const canRead = (path: string): boolean => {
    if (!path) return decideAccess(rules, 'read', '') !== 'deny'
    const segs = path.split('.')
    for (let i = 1; i <= segs.length; i++) {
      if (decideAccess(rules, 'read', segs.slice(0, i).join('.')) === 'deny') return false
    }
    return true
  }
  return { canRead }
}

// ===== 整体写的键路径枚举(design D4):深度上限 8 / 数量上限 4000,超限保守拒绝 =====

const MAX_ENUM_DEPTH = 8
const MAX_ENUM_PATHS = 4000

/** 把值里的键路径(含数组下标)枚举进 out;超限置 overflow */
function enumerateValuePaths(
  value: unknown,
  base: string,
  out: Set<string>,
  state: { overflow: boolean },
  depth: number,
): void {
  if (state.overflow) return
  if (depth > MAX_ENUM_DEPTH) { state.overflow = true; return }
  if (out.size >= MAX_ENUM_PATHS) { state.overflow = true; return }
  if (value === null || typeof value !== 'object') return
  const entries: Array<[string, unknown]> = Array.isArray(value)
    ? value.map((v, i) => [String(i), v] as [string, unknown])
    : Object.keys(value as Record<string, unknown>).map((k) => [k, (value as Record<string, unknown>)[k]] as [string, unknown])
  for (const [k, v] of entries) {
    if (out.size >= MAX_ENUM_PATHS) { state.overflow = true; return }
    const p = base ? `${base}.${k}` : k
    out.add(p)
    enumerateValuePaths(v, p, out, state, depth + 1)
  }
}

/** 解析值(字符串走 maybeParseValue 与 write 的 value 处理对齐)后枚举键路径 */
function addValueCandidates(raw: unknown, base: string, out: Set<string>, state: { overflow: boolean }): void {
  let v: unknown = raw
  if (typeof v === 'string') {
    const pr = maybeParseValue(v)
    if (!pr.parseError) v = pr.parsed
  }
  if (v === null || typeof v !== 'object') {
    if (base === '') out.add('')  // 原始值整体写:按根 scope 判定
    return
  }
  enumerateValuePaths(v, base, out, state, 1)
}

/** 候选路径 + 其全部祖先逐一对写规则求值;返回首个命中的 deny 路径(没有 → null) */
function deniedWriteCandidate(rules: PermissionRule[], path: string): string | null {
  if (path === '') return decideAccess(rules, 'write', '') === 'deny' ? '(根)' : null
  const segs = path.split('.')
  for (let i = 1; i <= segs.length; i++) {
    const pref = segs.slice(0, i).join('.')
    if (decideAccess(rules, 'write', pref) === 'deny') return pref
  }
  return null
}

export interface PermissionsMiddlewareOptions {
  /** 取当前工具池(用于经 describeToolEffect 按工具对象取效果;缺省按内置工具名回退) */
  getTools?: () => StructuredToolInterface[]
}

export function createPermissionsMiddleware(rules: PermissionRule[], mwOpts?: PermissionsMiddlewareOptions): Middleware {
  return {
    name: 'permissions',
    wrapToolCall: async (ctx: ToolCallContext, next: (ctx: ToolCallContext) => Promise<ToolExecResult>) => {
      const tool = mwOpts?.getTools?.()?.find((t) => t.name === ctx.name) ?? ctx.tool
      const eff = describeToolEffect(tool ?? ctx.name, ctx.args)
      if (eff.kind === 'none') return next(ctx)
      // dom 域(路径是 CSS selector 非数据/vfs/资源路径)不在权限规则面
      if (eff.domain === 'dom') return next(ctx)
      const op: PermissionOp = eff.kind === 'write' ? 'write' : 'read'
      const denyResult = (scope: string): ToolExecResult => ({
        content: `权限拒绝:${op} 操作 "${scope}" 被 permissions 规则禁止。`,
        status: 'error' as const,
      })
      const args = (ctx.args ?? {}) as Record<string, unknown>

      if (op === 'read') {
        // 显式点名的读路径:任一命中读 deny 即拒(含祖先 deny);整体读不拒,由 dataOps 的 readPolicy 过滤
        if (eff.scopes.length && hasDenyRule(rules, 'read')) {
          const policy = createReadPathPolicy(rules)
          for (const scope of eff.scopes) {
            if (policy && !policy.canRead(scope)) return denyResult(scope)
          }
        }
        return next(ctx)
      }

      // ---- 写:按实际触达面判定 ----
      // 1) 显式 scopes(带路径的写:patch/patches jsonPath、move 目标、带路径回退、资源路径…)
      for (const scope of eff.scopes) {
        if (decideAccess(rules, 'write', scope) === 'deny') return denyResult(scope)
      }
      if (!hasDenyRule(rules, 'write')) return next(ctx)

      // 2) 键路径枚举:write({value}) 整体 set / merge 与 set patch 的值 / 无 jsonPath 的 patch(作用于根)
      const candidates = new Set<string>()
      const state = { overflow: false }
      let sawValueRoot = false
      const addPatchValue = (it: Record<string, unknown>): void => {
        const base = typeof it.jsonPath === 'string' ? it.jsonPath : ''
        if (base === '') sawValueRoot = true
        addValueCandidates(it.value, base, candidates, state)
      }
      const patchList: unknown[] = Array.isArray(args.patches)
        ? args.patches
        : args.patch !== undefined && args.patch !== null
          ? [args.patch]
          : []
      for (const rawPatch of patchList) {
        if (!rawPatch || typeof rawPatch !== 'object') continue
        const it = rawPatch as Record<string, unknown>
        const pOp = it.op ?? 'set'
        if ((pOp === 'merge' || pOp === 'set') && it.value !== undefined) addPatchValue(it)
      }
      if (patchList.length === 0 && args.del !== true && args.value !== undefined) {
        sawValueRoot = true
        addValueCandidates(args.value, '', candidates, state)
      }

      if (state.overflow) {
        return {
          content: `权限拒绝:write 操作触及的数据路径过多(超过 ${MAX_ENUM_PATHS} 条或嵌套超过 ${MAX_ENUM_DEPTH} 层),无法逐路径核对 permissions 规则。`,
          status: 'error' as const,
        }
      }
      for (const cand of candidates) {
        const hit = deniedWriteCandidate(rules, cand)
        if (hit) return denyResult(hit === '(根)' ? '' : hit)
      }
      // 3) 不可枚举的整体写(整体回退 / draft_commit / 整体 eval transform / 无可枚举值的整体写):
      //    存在任何写 deny 规则时保守拒绝(D4);带路径回退已在 scopes 里判过、不落到这里
      if (eff.whole && !sawValueRoot && candidates.size === 0) {
        if (ctx.name === 'restore_data') {
          return {
            content: `权限拒绝:整体回退会覆盖受写规则禁止的路径(存在写 deny 规则),请改用带路径的回退或增量写入。`,
            status: 'error' as const,
          }
        }
        return {
          content: `权限拒绝:整体写无法逐路径核对 permissions 规则(存在写 deny 规则),请改用增量 patch(write({patch:{jsonPath,...}})) 只写具体路径。`,
          status: 'error' as const,
        }
      }
      // 有值但候选为空(例如 value 是空对象 {}):整体写不触及任何键 → 不拦
      return next(ctx)
    },
  }
}
