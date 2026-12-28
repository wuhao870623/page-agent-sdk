/**
 * Focus 中间件 —— 上下文聚焦 · 多焦点精修(focus-context / multi-focus)
 *
 * 会话级焦点状态 Focus[](可同时聚焦多个组件),聚焦后 agent 三层行为收敛:
 *  - 目标提示:augmentPrompt 注入「## 当前精修目标」(列出所有 path + label)
 *  - 视野收敛:注入每个焦点 `getSchemaAtPath(schema, path)` 子树 schema 描述,LLM 每轮看到所有焦点组件结构
 *  - 范围收紧(strict):wrapToolCall 对写工具拦截,jsonPath **不在任一焦点子树内** → PATH_DENIED(聚焦越界)
 *
 * **压缩豁免(天然)**:focus 经 augmentPrompt 每轮重建到 system prompt(不在 messages),
 * compressInput 压的是 messages → focus 不随 older 轮次丢(同 mission/workingMemory,无需改 summarization)。
 *
 * 触发方式:① sdk.setFocus(替换)/addFocus(累积)/removeFocus/clearFocus ② agent 工具 set_focus/add_focus/remove_focus/clear_focus
 * ③ ChatDialog chip(✕ 移除单个)。capabilities.focus 默认开。
 *
 * **invoke-freeze(2026-08-26 实测事故驱动)**:宿主来源(UI/API)的焦点变更**下一次输入生效** ——
 * beforeAgent 取生效快照,在途 invoke 的 guard/prompt 全读快照,不追溯掐住正在跑的流程(事故:用户在
 * 方案确认挂起窗口点选深层组件 → mid-run 到达的聚焦立刻 PATH_DENIED 掐住整页打乱)。agent 自己的
 * focus 工具变更立即生效(含在途 invoke;clear_focus 自救依赖立即生效)。
 *
 * 兼容:getFocus() 返 focuses[0](旧单焦点代码零改);setFocus(f)=替换全部(旧覆盖语义);getFocuses/addFocus/removeFocus 为多焦点新增。
 *
 * 与 mission 共存:mission 管任务级目标,Focus 管对象级精修目标,可同时聚焦多个对象。
 */
import type { Middleware, ToolCallContext, ToolExecResult } from './middleware'
import type { Focus } from './state'
import type { ZodType } from 'zod'
import { getSchemaAtPath } from '../tools/schemaUtils'
import { getByPath } from '../tools/jsonUtils'
import { extractSchemaHint } from '../presets'
import { describeToolEffect } from './toolEffect'

/** scope 是否在 focusPath 子树内(=== 焦点本身,或以 `focusPath.` 为前缀的子路径) */
function isUnderFocus(scope: string, focusPath: string): boolean {
  return scope === focusPath || scope.startsWith(focusPath + '.')
}

/**
 * scope 是否为「尾部追加」:<arrayPath>.<N>,bind 中 arrayPath 是数组且 N >= 当前长度。
 * 追加新元素到数组末尾,不改动已有元素 → 不破坏焦点子树(聚焦模式下允许新建组件等场景)。
 * 仅认直接数组索引(components.5);更深路径(components.5.code)不认(patch 写不存在的元素本就失败)。
 */
function isTailAppend(scope: string, bind: unknown): boolean {
  if (!bind || typeof bind !== 'object') return false
  const dot = scope.lastIndexOf('.')
  if (dot < 0) return false
  const arrPath = scope.slice(0, dot)
  const idxStr = scope.slice(dot + 1)
  if (!/^\d+$/.test(idxStr)) return false  // 非数字索引不算
  const arr = getByPath(bind, arrPath)
  return Array.isArray(arr) && Number(idxStr) >= arr.length
}

// ===== A1 focus-anchor(4.9.2,团队评估缩小范围):焦点值锚定 =====
// focus 路径按下标存储(components.0),调序后换人 → strict 拦截/全文豁免/子树 schema 作用到错误元素,
// 删除后死索引静默(修复前全程无信号)。锚定 __pgId「值」:调序跟随、删除失联显式警告。
// 恒等门(硬约束:非 codeAsset 场景逐字节零变化):无 pgId / 元素仍在原位 / path 无索引段 → 返回原对象/原数组。

/** 最近数组元素祖先路径('components.0.props' → 'components.0';无数字索引段返 null) */
function elemPathOf(path: string): string | null {
  const parts = path.split('.')
  for (let i = parts.length - 1; i >= 0; i--) {
    if (/^\d+$/.test(parts[i])) return parts.slice(0, i + 1).join('.')
  }
  return null
}

/**
 * 捕获焦点锚:最近数组元素祖先的 `__pgId`。无数组元素祖先 / 元素无 __pgId → undefined
 * (非 codeAsset 数据恒 undefined → 解析恒等,零行为面)。纯函数可单测。
 */
export function captureFocusAnchor(bind: unknown, path: string): string | undefined {
  const ep = elemPathOf(path)
  if (!ep) return undefined
  const pg = (getByPath(bind, ep) as { __pgId?: unknown } | null | undefined)?.__pgId
  return typeof pg === 'string' ? pg : undefined
}

/**
 * 解析焦点(消费读点用):元素仍在原位 → 原对象(恒等);调序漂移 → 在元素所在数组容器按 __pgId 找同元素
 * 并改写 path(锚「值」不锚「位置」);元素已删 → 原对象 + lost 标记(strict 维持现状不自动放宽,augmentPrompt
 * 门控警告)。纯函数可单测。
 */
export function resolveFocus(f: Focus, bind: unknown): { focus: Focus; lost: boolean } {
  if (!f.pgId) return { focus: f, lost: false }
  const ep = elemPathOf(f.path)
  if (!ep) return { focus: f, lost: false }
  if ((getByPath(bind, ep) as { __pgId?: unknown } | null | undefined)?.__pgId === f.pgId) return { focus: f, lost: false }
  const dot = ep.lastIndexOf('.')
  const container = dot > 0 ? ep.slice(0, dot) : ''
  const arr = dot > 0 ? getByPath(bind, container) : bind
  if (Array.isArray(arr)) {
    const idx = arr.findIndex((x) => (x as { __pgId?: unknown } | null)?.__pgId === f.pgId)
    if (idx >= 0) {
      const newElem = dot > 0 ? `${container}.${idx}` : String(idx)
      return { focus: { ...f, path: newElem + f.path.slice(ep.length) }, lost: false }
    }
  }
  return { focus: f, lost: true }
}

/** Focus 中间件控制器(闭包操作 + 供 createChatSdk 暴露 + agent 工具调用) */
export interface FocusController {
  /**
   * 替换全部焦点(传 null 清空)。**注意**:path 合法性校验在 createChatSdk 层(有 schema getter);
   * 中间件只负责赋值 + 注入/拦截。
   *
   * @param source 变更来源(invoke-freeze,2026-08-26 实测事故驱动):
   *  - 'host'(默认)= 宿主 API/UI/applySnapshot → **下一次输入生效**(在途 invoke 的生效快照冻结,防 mid-run 到达的聚焦掐住正在跑的流程)
   *  - 'agent' = agent focus 工具 → **立即生效**(含在途 invoke;clear_focus 自救等依赖立即生效)
   */
  setFocus: (focus: Focus | null, source?: FocusMutationSource) => void
  /** 兼容旧 API:返回首个焦点(focuses[0]);无焦点 → undefined */
  getFocus: () => Focus | undefined
  /** 全量焦点(副本,防外部 mutate)。**实时态** —— UI chip/事件同步/persist/inspect/宿主 API 消费面用 */
  getFocuses: () => Focus[]
  /**
   * **生效**焦点(invoke-freeze 口径):在途 invoke 用 beforeAgent 快照,invoke 间隙回退实时态(team-audit P1#5)。
   * 仅供**委派继承接线**(createChatSdk spawn/预声明两处)—— 子 agent 与主 agent 同一 invoke 内写面口径一致
   (修前:子继承读实时态 → 宿主 mid-run 焦点穿透冻结,主/子 PATH_DENIED 口径打架)。
   * 其余消费面一律用 getFocuses(实时态)。
   */
  getActiveFocuses: () => Focus[]
  /**
   * 累积追加焦点(去重 by path:已存在则更新 label,否则 push)。
   * **注意**:path 校验在 createChatSdk 层;中间件只去重追加。source 语义同 setFocus。
   */
  addFocus: (focus: Focus, source?: FocusMutationSource) => void
  /** 移除单个焦点(by path)。source 语义同 setFocus。 */
  removeFocus: (path: string, source?: FocusMutationSource) => void
  /** 清空所有焦点。source 语义同 setFocus。 */
  clearFocus: (source?: FocusMutationSource) => void
  /** 重置为初始态(切会话/清空聊天):清焦点(含在途快照) */
  reset: () => void
  /** 是否有在途 invoke(focus 快照冻结中;宿主改焦点 → 下一次输入生效) */
  isInvokeActive: () => boolean
}

/** 焦点变更来源:'host' = 宿主 API/UI(下一次输入生效);'agent' = agent focus 工具(立即生效,含在途 invoke) */
export type FocusMutationSource = 'host' | 'agent'

export interface FocusMiddlewareOptions {
  /** 取当前主数据 schema 的 getter(适配 sdk.setData 运行时替换;取子树视野用;path 校验在 createChatSdk 层) */
  getSchema: () => ZodType | null | undefined
  /** 取当前主数据 bind 的 getter(尾部追加分判:isTailAppend 需读数组实际长度;主/子 focus mw 都传) */
  getBind?: () => unknown
  /** 构造时初始焦点数组(子 agent 继承主 agent 多焦点用;主 agent 不传,靠 addFocus/setFocus 后续设) */
  initialFocuses?: Focus[]
  /**
   * 焦点变更回调(所有 mutation 入口统一触发:setFocus/addFocus/removeFocus/clearFocus/reset)。
   * createChatSdk 注入 → emit focus_change 事件(集成方/demo 同步本地焦点镜像,如预览区 🎯 标记);
   * 子 agent 的 focus 中间件不传(只继承不突变,不发事件)。
   */
  onChange?: (focuses: Focus[]) => void
  /**
   * 解焦指引(聚焦下 agent 被拒后如何解除焦点;提示词注入与 PATH_DENIED 文案按此分支,防引导调不存在的工具)。
   * - 'tool'(默认):agent 有 focus 工具 → remove_focus / clear_focus / 换焦点
   * - 'ask-user':无工具,焦点由用户 UI 管理(集成方经 capabilities.focus:false 等关闭 focus 工具时)→ 提示用户在输入框移除聚焦 chip
   * - 'report-parent':子 agent(继承焦点,授权面永不带 focus 工具)→ 收口回复反馈需先取消焦点
   */
  unfocusGuidance?: 'tool' | 'ask-user' | 'report-parent'
}

export function createFocusMiddleware(opts: FocusMiddlewareOptions): Middleware & FocusController {
  let focuses: Focus[] = opts.initialFocuses ? [...opts.initialFocuses] : []
  /**
   * invoke-freeze(2026-08-26 实测事故驱动):beforeAgent 对 focuses 取快照,整个 invoke 内
   * guard(wrapToolCall)与 prompt 注入(augmentPrompt)都读快照 —— 宿主 mid-run 到达的聚焦
   * (用户在方案确认/长流期间点选组件)不追溯掐住在途流程,下一次输入才生效。
   * null = 无在途 invoke(读写实时 focuses)。
   */
  let invokeFocuses: Focus[] | null = null
  /** 当前生效焦点(原始存储,恒保原始 path —— UI chip/removeFocus 匹配/persist 恒用原始态):在途 invoke 用快照;invoke 间用实时态 */
  const activeFocuses = (): Focus[] => invokeFocuses ?? focuses
  /**
   * 消费读点解析(A1 focus-anchor):guard/augmentPrompt/read 注入/委派继承/state 快照经此取「生效路径」 ——
   * 有锚且调序漂移 → 改写 path;失联 → 原对象 + lost(augmentPrompt 门控警告)。**存储恒保原始 path**
   * (getFocuses/事件/persist/removeFocus 匹配不受影响)。无锚/原位 → 原对象,全恒等时返回原数组(引用级零变化)。
   */
  const effectiveFocuses = (): { foci: Focus[]; lost: Focus[] } => {
    const list = activeFocuses()
    if (!opts.getBind) return { foci: list, lost: [] }
    const bind = opts.getBind()
    const out: Focus[] = []
    const lost: Focus[] = []
    let changed = false
    for (const f of list) {
      const r = resolveFocus(f, bind)
      out.push(r.focus)
      if (r.focus !== f) changed = true
      if (r.lost) lost.push(f)
    }
    return { foci: changed || lost.length ? out : list, lost }
  }
  /** mutation 后统一通知(副本防外部 mutate) */
  const notify = () => opts.onChange?.([...focuses])
  /**
   * 统一 mutation:实时态恒更新(UI chip/事件同步);在途快照仅 'agent' 来源同步更新
   * (agent focus 工具是在途任务的主动决策,clear_focus 自救等依赖立即生效;
   * 宿主来源冻结快照,下一次输入 beforeAgent 重取)。
   */
  const mutate = (source: FocusMutationSource | undefined, apply: (list: Focus[]) => Focus[]): void => {
    focuses = apply(focuses)
    if (invokeFocuses !== null && source === 'agent') invokeFocuses = apply(invokeFocuses)
    notify()
  }
  // 解焦指引文案(按 unfocusGuidance 分支;默认目标引导通用 —— 实测用户拾取按钮后说「文字红色」,agent 先误解为全页改)
  const guidance = opts.unfocusGuidance ?? 'tool'
  // 目标归属引导(focus-intent-steering,2026-08-25 实测事故驱动):「增加 tab」被 flash 误解为
  // 新建 tabs 组件追加页尾(用户意图 = 在聚焦的 tabs 里加页签)。创建类动词(增加/添加/新建)同样默认
  // 归属聚焦组件 —— 写其子路径;仅用户明确要求「新的独立组件」才需要解焦
  const defaultTarget = '用户未指明目标的指令默认作用于聚焦组件(「增加/修改/删除 X」类指令优先理解为对聚焦组件本身的改动 —— 如为其加页签/子项,写焦点路径的子路径;仅用户明确要求新建独立组件时才需解除焦点);'
  // PATH_DENIED 正路出口优先(同事故驱动):被拦时先提示「改写焦点子路径」这一正确出路,
  // 解焦出口列后 —— flash 照方抓药,文案给什么出口就走什么出口(示例路径由 deny() 按实际焦点动态填)
  const subpathExit = (examplePath?: string) => `若你的意图是修改聚焦组件本身(如给它新增页签/子项),请改写焦点路径的子路径重试${examplePath ? `(如 ${examplePath})` : ''};`
  const unfocusHint = guidance === 'tool'
    ? `需改其他组件请先 remove_focus / clear_focus 或换焦点。${subpathExit()}`
    : guidance === 'ask-user'
      ? `焦点由用户在输入框设定与移除(聚焦 chip ✕);用户要求改其他组件时,提示用户移除聚焦后重试,勿尝试写焦点外(会被拒)。${subpathExit()}`
      : `需改其他组件时,在收口回复中说明需先取消焦点(焦点由主会话管理),勿尝试越界写。${subpathExit()}`
  const denyHint = (examplePath?: string) => guidance === 'tool'
    ? `${subpathExit(examplePath)}需操作焦点外组件请先 remove_focus / clear_focus 或换焦点后重试。`
    : guidance === 'ask-user'
      ? `${subpathExit(examplePath)}焦点由用户在输入框管理,请提示用户移除输入框中的聚焦 chip 后重试(当前模式无 focus 工具)。`
      : `${subpathExit(examplePath)}请只改焦点子树;需改其他组件时,在收口回复中说明需先取消焦点。`

  const mw: Middleware & FocusController = {
    name: 'focus',
    beforeAgent: () => {
      // invoke-freeze:invoke 开始取生效快照(宿主 mid-run 改焦点不动快照;afterAgent 释放)
      invokeFocuses = [...focuses]
      // 焦点进 state(供其他中间件/工具观测;同 mission 模式)。augmentPrompt 读闭包 focuses。
      // focuses(数组,多焦点)+ focus(首个别名,兼容旧读 state.focus 的代码)。
      // A1:state 面(codeAsset vfs 守卫等消费)给解析后路径(调序跟随);无锚恒等 → 同引用同字节
      const eff = effectiveFocuses()
      return eff.foci.length ? { focuses: [...eff.foci], focus: eff.foci[0] } : {}
    },
    afterAgent: () => {
      // invoke 结束释放快照:焦点读写回到实时态(宿主在上一 invoke 期间设置的焦点自此可见)
      invokeFocuses = null
    },
    augmentPrompt: () => {
      const { foci, lost } = effectiveFocuses()
      if (!foci.length) return undefined
      const lines = [
        '## 当前精修目标',
        foci.map((f) => `· ${f.path}${f.label ? `(${f.label})` : ''}`).join('\n'),
        `仅操作上述 ${foci.length} 个聚焦子树${foci.length > 1 ? '之一' : ''},${defaultTarget}不要改动其他组件;${unfocusHint}`,
        // A1 失联警告(门控:仅锚存在且元素已删才注入 —— 非 codeAsset 场景恒不出现,逐字节零变化)
        ...(lost.length
          ? [`⚠️ 焦点失联:${lost.map((f) => f.path).join('、')} 对应元素(按稳定 id 锚定)已不存在(可能已被删除)。请先 read 确认当前结构;若元素确已删除,用 clear_focus 解焦或换焦点,勿按旧路径写入。`]
          : []),
        // 指代锚定(2026-08-26 实测事故:用户点选深层组件后问「这是啥」,flash 答了整页概况 —— 旧段
        // 全是写向话术,指代类问句零引导)。问答与操作同权重:指示代词默认指聚焦目标
        '用户用指示代词提问(「这是啥/这个/它是干什么的」等)时,所指默认是聚焦目标 —— 先 read 聚焦子树,再围绕聚焦组件回答,勿泛答整页',
        '取景与答述同样锚定:要看画面时 take_screenshot 不传 selector 即默认截聚焦组件(宿主 data-path 锚定);回答以聚焦组件为主体,整页/整屏概况仅在用户明确问整页时给(用户问能力演示如「你能看到啥」也不例外)',
        'read 不带路径时默认只返回聚焦子树;需要全量主数据时显式列顶层键(read({jsonPaths:[...]}) )',
      ]
      // 视野收敛:注入每个焦点子树 schema 描述(LLM 每轮看到所有焦点组件结构)
      const schema = opts.getSchema()
      if (schema) {
        const subs = foci
          .map((f) => {
            const sub = getSchemaAtPath(schema, f.path)
            return sub ? extractSchemaHint(sub) : null
          })
          .filter((h): h is string => !!h)
        if (subs.length) {
          lines.push('', '## 焦点子树结构(仅此范围可操作)', ...subs)
        }
      }
      return lines.join('\n')
    },
    wrapToolCall: async (
      ctx: ToolCallContext,
      next: (ctx: ToolCallContext) => Promise<ToolExecResult>,
    ) => {
      // 范围收紧(strict):聚焦时写工具的 jsonPath 必须在【任一】焦点子树内,全不在才 PATH_DENIED 回灌 LLM 自纠
      // 生效焦点 = 在途 invoke 快照(invoke-freeze:宿主 mid-run 改焦点不追溯作用于本 invoke)
      // A1:消费读点取解析态(调序后跟随元素,不再保护错子树);无锚恒等 → 行为与修前逐字节一致
      // 例外:尾部追加(<arrayPath>.<N>,N>=数组长度)放行 —— 追加新元素不破坏焦点子树(聚焦模式可新建组件)
      const foci = effectiveFocuses().foci
      if (foci.length) {
        const labels = foci.map((f) => (f.label ? `${f.path}(${f.label})` : f.path)).join(', ')
        // 子路径示例用实际焦点路径(deny 引导随数据走,不硬编码)
        const example = foci.length === 1 ? `${foci[0].path}.props.xxx` : undefined
        const deny = (scope: string): ToolExecResult => ({
          content: `PATH_DENIED · 聚焦越界:当前聚焦 [${labels}],不可操作「${scope}」。${denyHint(example)}`,
          status: 'error' as const,
        })
        // 所有写通道受焦点约束(#47,enforce-write-authorization):经统一效果描述取 kind/scopes ——
        // 覆盖 write / draft_commit / restore_data / resource_update / resource_delete / eval_script transform;
        // 数据域与资源域(路径是数据 jsonPath / 受保护字段路径);vfs 工作副本由 codeAsset 的 focus 白名单管,
        // dom 不属焦点数据范围。整体操作(whole:无 jsonPath / 整体回退 / 整体 set)= 越界。
        const eff = describeToolEffect(ctx.tool ?? ctx.name, ctx.args)
        if (eff.kind === 'write' && (eff.domain === 'data' || eff.domain === 'resource')) {
          if (eff.whole || !eff.scopes.length) return deny('(整体数据)')
          for (const scope of eff.scopes) {
            if (!foci.some((f) => isUnderFocus(scope, f.path)) && !isTailAppend(scope, opts.getBind?.())) return deny(scope)
          }
        }
        // focus-scoped-read(用户反馈驱动,openspec 2026-08-16):read 空参(无 jsonPath/jsonPaths)→ 注入焦点路径,
        // 默认只返回聚焦子树(多焦点全含);显式路径读完全自由(「读不限制」设计保留)。教学行放结果级反馈
        // (3.4 立项教训:工具层反馈比 system prompt 引导强)。dataOps 零改动,复用多路径读(hash 供 autoLock)
        if (ctx.name === 'read') {
          // subtree-summary 聚焦全文通道:聚焦态 read 目标落在焦点子树内 → 该子树(含嵌套大子树)读全文。
          // 经 ctx.callConfig 透传 __pgFullTextPaths(同 __pgDataScope per-call 通道),read 侧按绝对路径前缀豁免摘要;
          // 范围外读前缀不匹配不受影响。豁免是无子 agent 可用通道(主 agent 自有 set_focus 工具族)
          ctx.callConfig = { ...(ctx.callConfig ?? {}), __pgFullTextPaths: foci.map((f) => f.path) }
          const a = ctx.args as Record<string, unknown> | undefined
          if (!a?.jsonPath && !a?.jsonPaths) {
            const paths = foci.map((f) => f.path)
            const res = await next({ ...ctx, args: { ...a, jsonPaths: paths } })
            const note = `【聚焦模式】read 未带路径 → 默认返回聚焦子树(${paths.join(', ')});需要全量主数据时显式列顶层键,如 read({jsonPaths:['<顶层键1>','<顶层键2>']})\n`
            return { ...res, content: note + res.content }
          }
        }
      }
      return next(ctx)
    },
    setFocus: (f, source) => {
      mutate(source, () => (f ? [f] : []))
    },
    getFocus: () => focuses[0],
    getFocuses: () => [...focuses],
    // P1#5:生效快照暴露(委派继承接线专用;与 guard/augmentPrompt 同读解析态闭包 —— A1 调序后子 agent 继承正确路径)
    getActiveFocuses: () => [...effectiveFocuses().foci],
    addFocus: (f, source) => {
      // 去重 by path:已存在则更新 label(覆盖),否则追加
      mutate(source, (list) => {
        const idx = list.findIndex((x) => x.path === f.path)
        if (idx >= 0) {
          const next = [...list]
          next[idx] = f
          return next
        }
        return [...list, f]
      })
    },
    removeFocus: (path, source) => {
      // 提示词展示的是解析后的生效路径(调序后 components.0 → components.1):按原始 path 或生效路径任一命中即移除(#48)
      const matches = (f: Focus): boolean => {
        if (f.path === path) return true
        if (f.pgId && opts.getBind) return resolveFocus(f, opts.getBind()).focus.path === path
        return false
      }
      mutate(source, (list) => list.filter((f) => !matches(f)))
    },
    clearFocus: (source) => {
      mutate(source, () => [])
    },
    reset: () => {
      // 会话边界(resetSession/switchSession):实时态与在途快照全清(在途流会被 abort,快照清空是安全方向)
      focuses = []
      invokeFocuses = null
      notify()
    },
    isInvokeActive: () => invokeFocuses !== null,
  }
  return mw
}
