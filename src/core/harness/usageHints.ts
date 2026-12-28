/**
 * 能力用法提示中间件 —— 各内置能力开启时,向 system prompt 注入一行简短用法引导。
 *
 * 设计(design §4):
 *  - 克制:仅在该能力开启时注入对应提示,一行/能力;全部关闭时返回 undefined(不增上下文)。
 *  - 由 createChatSdk 构造(它知道 caps),非各能力中间件自注入(中间件不感知 caps)。
 *  - 装载栈最前 → 其 augmentPrompt 段紧跟 base systemPrompt。
 *  - 绝不覆盖集成方 systemPrompt(拼接在其后,由 buildSystemPrompt 组装)。
 */
import type { Middleware } from './middleware'
import type { HarnessState } from './state'
import { resolveCapabilities } from '../capabilities'
import { resolveModelLocale, resolveModelText, type ModelTextLocale } from './modelText'

/** capabilities 子集(仅用法提示相关开关) */
type HintCapabilityFlags = {
  planning?: boolean
  dataOps?: boolean
  subagent?: boolean
  humanConfirm?: boolean
  inspectEnv?: boolean
  domInspect?: boolean
  draftWrite?: boolean
  /** 上下文聚焦(注入 set_focus/clear_focus 引导) */
  focus?: boolean
  /** 预声明子 agent(用于注入"规划-反思-执行"路由提示;空则不注入) */
  subagents?: { id: string; description: string; temperature?: number }[]
  /** take_screenshot 已装配(非 capability:装配条件含 vision/describe,装配侧传入;未装不教) */
  screenshot?: boolean
  /** skills 能力开(load_skill 在池;domInspect 引导行的「先取 dom_search」段按此门控,勿教幻影工具) */
  skills?: boolean
  /** DOM 编辑已装配(capabilities.domEdit + requires domInspect 归一;未装不教) */
  domEdit?: boolean
  /** 宿主已注册 actions(A8:domInspect 行末「改数据→看渲染→触发动作」闭环只在两环都在时教) */
  hasActions?: boolean
  /** content-proposals 通道已装配(注入 read/propose 纪律;未装不教) */
  hasProposals?: boolean
  /** view_image 已装配(注入 URL 原图直投引导;未装不教) */
  viewImage?: boolean
}

/** 高温阈值:≥0.7 视为创意/规划型子 agent */
const CREATIVE_TEMP = 0.7

/** 自感知预算提示配置(C1:softCap 传入才有 token 维度触发) */
export interface BudgetHintOptions {
  /** 解析后的有效 prompt 软上限(resolvePromptSoftCap 产物;Infinity=不参与) */
  promptSoftCap?: number
}

/** token 预算提示:半程(≥50%)提醒档 */
const TOKEN_HINT_TIER1 = 0.5
/** token 预算提示:85% 告急档(两档升级,对齐轮次维度 3.43 设计) */
const TOKEN_HINT_TIER2 = 0.85

/**
 * C1 token 预算提示文本(纯函数,host-integration-contract A1 修复形态)。
 *
 * 历史:原为一次性 `budgetHinted` 标志(每任务只注入一次)。但 augmentPrompt 每次模型调用会被调多次
 * (toLC / replaceSystem / 轮次耗尽 wrap-up / inspect() 内省),只有部分调用的输出随请求发出 ——
 * 一次性标志会被输出被丢弃的调用消费,提示从未稳定送达模型(2026-09-17 溯根,同族缺陷亦伤及集成方
 * augmentSystem)。改纯函数:轮内幂等(usedTokens 轮内恒定,多次调用逐字节一致)、跨轮持续注入、
 * 两档升级(半程提醒 / 85% 告急),零状态零消费。
 */
export function tokenBudgetHintText(usedTokens: number, softCap: number, locale?: ModelTextLocale | string): string {
  if (!Number.isFinite(softCap) || softCap <= 0 || usedTokens <= 0) return ''
  if (usedTokens < softCap * TOKEN_HINT_TIER1) return ''
  const k = Math.max(1, Math.round(usedTokens / 1000))
  if (usedTokens >= softCap * TOKEN_HINT_TIER2) {
    return resolveModelText(locale, 'hint.token.tier2', { k, pct: Math.round(TOKEN_HINT_TIER2 * 100) })
  }
  return resolveModelText(locale, 'hint.token.tier1', { k })
}

/**
 * @param caps 能力开关(planning / dataOps / subagent / humanConfirm / subagents)
 * @param hasDataOps 是否实际装了 数据操作工具(用于判断 snapshot 回退提示是否有意义)
 * @param budget C1 自感知预算提示配置(softCap;不传则仅轮次维度触发)
 */
export function createUsageHintsMiddleware(caps: HintCapabilityFlags | undefined, hasDataOps: boolean, budget?: BudgetHintOptions, locale?: ModelTextLocale | string): Middleware {
  const rc = resolveCapabilities(caps)  // 单一解析 capability 开关(humanConfirm/subagents 非 capability,caps 直接访问)
  const loc = resolveModelLocale(locale)
  const mt = (key: string, params?: Record<string, unknown>): string => resolveModelText(loc, key, params)
  return {
    name: 'usageHints',
    augmentPrompt: (state: HarnessState) => {
      const hints: string[] = []
      if (rc.planning) {
        hints.push(mt('hint.planning.header'))
        hints.push(mt('hint.planning.simple'))
        hints.push(mt('hint.planning.complex'))
        hints.push(mt('hint.planning.update'))
        // evidence-audit-gate A1:evidence 引导无条件注入(与机制同 ship)——收口审计会核对 evidence 路径与写入记录,
        // 不教引导会让「规范完成任务」因缺 evidence 被系统性回灌(2026-08-23 评审阻断 A-1)
        hints.push(mt('hint.planning.evidence'))
        // request_human_confirmation 仅 humanConfirm 能力开时装载;关闭时改引导文字征询,勿教调不存在的工具
        if (caps?.humanConfirm) hints.push(mt('hint.planning.rhcOn'))
        else hints.push(mt('hint.planning.rhcOff'))
        hints.push(mt('hint.planning.revisions'))
      }
      if (hasDataOps) {
        hints.push(mt('hint.dataOps.readFirst'))
        hints.push(mt('hint.dataOps.readRouting'))
        hints.push(mt('hint.dataOps.preferPatch'))
        hints.push(mt('hint.dataOps.restore'))
        hints.push(mt('hint.dataOps.queryFilter'))
        hints.push(mt('hint.dataOps.search'))
        hints.push(mt('hint.dataOps.eval'))
        hints.push(mt('hint.dataOps.readPaging'))
        hints.push(mt('hint.dataOps.batch'))
        hints.push(mt('hint.dataOps.placeholders'))
        hints.push(mt('hint.dataOps.diffHistory'))
      }
      if (rc.subagent) hints.push(mt('hint.subagent'))
      if (rc.inspectEnv) hints.push(mt('hint.inspectEnv'))
      if (rc.domInspect) {
        // A8(host-integration-contract):行末「改数据→看渲染→触发动作」闭环按两环装配态门控 ——
        // dataOps 关(文档站形态无 write 工具)或未配 actions 时,闭环的前两环/末环是幻影,勿教
        const loopTail = hasDataOps && caps?.hasActions
          ? mt('hint.domInspect.loopWithActions')
          : hasDataOps
            ? mt('hint.domInspect.loopNoActions')
            : ''
        // dom_search/dom_info 经 dom-inspect skill 按需注入,skills 开着才教「先取再搜」——
        // 门户真机 dump(2026-09-21):模型 reasoning 自证 "no search tool except read_page",
        // 长文定位只能整页翻页(50K tokens/轮);load_skill 一跳即得定向检索
        const searchTail = (caps as HintCapabilityFlags | undefined)?.skills
          ? mt('hint.domInspect.searchTail')
          : ''
        hints.push(mt('hint.domInspect.tpl', { loopTail, searchTail }))
      }
      if ((caps as HintCapabilityFlags | undefined)?.screenshot) hints.push(mt('hint.screenshot'))
      if ((caps as HintCapabilityFlags | undefined)?.domEdit) hints.push(mt('hint.domEdit'))
      if ((caps as HintCapabilityFlags | undefined)?.viewImage) hints.push(mt('hint.viewImage'))
      if ((caps as HintCapabilityFlags | undefined)?.hasProposals) hints.push(mt('hint.proposals'))
      if (rc.draftWrite) {
        hints.push(mt('hint.draftWrite.write'))
        hints.push(mt('hint.draftWrite.rounds'))
      }
      // todoDeps 层级依赖教学已随 config-surface-pruning 撤除(schema 的 parentId/deps 字段描述仍自解释;evidence 教学在 A1 无条件段)
      // focus 幻影面收窄(2026-09-21 门户真机 dump):无数据槽(dataOps:false 文档站形态)时聚焦是
      // jsonPath 概念幻影 —— 教「调导航栏/改 components.3」给笔记门户纯误导 + 工具调用必失败
      if (rc.focus && hasDataOps) {
        hints.push(mt('hint.focus.header'))
        hints.push(mt('hint.focus.local'))
        hints.push(mt('hint.focus.multi'))
        hints.push(mt('hint.focus.global'))
        hints.push(mt('hint.focus.clear'))
        hints.push(mt('hint.focus.schema'))
      }
      // 受保护资源:resourcesPin 中间件每轮已注入功能段(占位符语义/资源工具用法),此处不重复(实测曾双份注入浪费)
      if (caps?.subagents?.length) {
        const planners = caps.subagents.filter((s) => (s.temperature ?? 0) >= CREATIVE_TEMP || /规划|创意|设计|方案|brainstorm|plan/i.test(s.description))
        const reflectors = caps.subagents.filter((s) => (s.temperature ?? 0) < CREATIVE_TEMP && /反思|审查|挑刺|校验|review|critique|reflect/i.test(s.description))
        hints.push(mt('hint.subagents.header'))
        if (planners.length) {
          hints.push(mt('hint.subagents.creators', { planners: planners.map((s) => 'use_' + s.id).join('/') }))
          hints.push(caps?.humanConfirm ? mt('hint.subagents.creators.rhcOn') : mt('hint.subagents.creators.rhcOff'))
        }
        if (reflectors.length) {
          hints.push(mt('hint.subagents.reflectors', { reflectors: reflectors.map((s) => 'use_' + s.id).join('/') }))
        }
        hints.push(mt('hint.subagents.final'))
        hints.push(mt('hint.subagents.simple'))
      }
      if (caps?.humanConfirm) {
        hints.push(mt('hint.humanConfirm.header'))
        hints.push(mt('hint.humanConfirm.1'))
        hints.push(mt('hint.humanConfirm.2'))
        hints.push(mt('hint.humanConfirm.3'))
        hints.push(mt('hint.humanConfirm.4'))
        hints.push(mt('hint.humanConfirm.after'))
      }
      // C1/C2 自感知预算提示(context-economy-phase2):数据源 state.loopProgress(createAgent 每轮更新);
      // 3.43 起轮次维度移交 createAgent 核心(roundBudgetHintText:持续注入 + 两档升级)。
      // token 维度 host-integration-contract A1(2026-09-17)同步改纯函数持续注入:原一次性 budgetHinted
      // 会被「输出被丢弃的 augmentPrompt 调用」(toLC/内省)消费,提示从未稳定送达 —— 与集成方
      // augmentSystem 一次性标志被吞是同族缺陷;写失败提醒随失败存续注入(不变)。
      const p = state?.loopProgress
      if (p) {
        const usedTokens = p.invokeUsage.prompt_tokens || p.invokeUsage.total_tokens
        const softCap = budget?.promptSoftCap ?? Number.POSITIVE_INFINITY
        const tokenHint = tokenBudgetHintText(usedTokens, softCap, loc)
        if (tokenHint) hints.push(tokenHint)
        const failEntries = Object.entries(p.writeFailures).filter(([, n]) => n >= 2)
        if (failEntries.length) {
          const list = failEntries.map(([path, n]) => `${path || (loc === 'en-US' ? '(whole)' : '(整体)')}×${n}`).join(loc === 'en-US' ? ', ' : '、')
          hints.push(mt('hint.writeFailures', { list }))
        }
      }
      if (hints.length) {
        hints.unshift(mt('hint.toolFormat'))
      }
      return hints.length ? mt('hint.heading') + '\n' + hints.join('\n') : undefined
    },
  }
}
