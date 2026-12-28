/**
 * 上下文索引纯函数 —— 从 useContextManager.ts 抽离(refactor-module-extraction 期二)。
 * 含停用词 / 分词 / token 估算 / 索引摘要 / 关键词召回。纯函数无状态、易白盒测。
 */
import type { AgentMessage } from '../types'
import { plainSummary, type Round } from '../utils/rounds'
import { estimateTokens } from '../utils/modelCaps'

/** 中文停用词，召回时过滤 */
export const STOP_WORDS = new Set([
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '这', '那', '和', '与',
  '及', '或', '一个', '什么', '怎么', '如何', '为什么', '可以', '能', '请', '帮',
  '一下', '需要', '想要', 'the', 'a', 'an', 'is', 'are', 'of', 'to', 'in', 'on',
])

/** 分词:拉丁/数字按词切分(长度 ≥2);连续汉字串拆字二元组(长度 ≤2 保留整串、>2 滑窗 bigram)。
 *  修前连续汉字整段成一个 token(无标点中文查询恒不命中 → 关键词召回对默认 locale 空转);
 *  bigram 让「导航栏颜色是什么」与「把导航栏的颜色改成蓝色」按共有片段命中(recallTopK 限流 + prompt「可能」兜底)。 */
export function tokenize(text: string): string[] {
  const out = new Set<string>()
  const lower = String(text || '').toLowerCase()
  for (const run of lower.match(/[a-z0-9]+|[一-龥]+/g) ?? []) {
    if (/^[一-龥]+$/.test(run)) {
      if (run.length === 2) out.add(run)
      else if (run.length > 2) {
        for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
      }
      // 单字汉字:长度 <2,按既有短 token 过滤规则丢弃
    } else if (run.length >= 2) {
      out.add(run)
    }
  }
  return [...out].filter((t) => t.length >= 2 && !STOP_WORDS.has(t))
}

/** 估算单条消息 token(content + reasoning + 工具步骤的 args/result;消息对象体量口径,存储/内存预算参考。压缩路径勿用 —— 见 wire 变体) */
export function estimateMessageTokens(m: AgentMessage): number {
  let s = typeof m.content === 'string' ? m.content : ''
  if (m.reasoning) s += m.reasoning
  if (m.steps) {
    for (const st of m.steps) {
      s += ' ' + (st.name || '')
      if (st.args != null) s += ' ' + (typeof st.args === 'string' ? st.args : JSON.stringify(st.args))
      if (st.result) s += ' ' + st.result
    }
  }
  return estimateTokens(s)
}

/**
 * 估算单条消息重发到模型的 token(仅 content)。跨 invoke 发送面(toLC)只重发 content ——
 * 历史轮的 steps 工具结果/reasoning 出了当轮 invoke 就不再上 wire;压缩触发/窗口切分/inspectContextTool
 * 共用此口径:全量口径会让长工具链会话(read/write result KB 级)估算虚高数倍 → 系统性过早压缩、近窗被压小
 * (team-audit P2 修)。OOM 硬防线不受影响(createAgent 对真实 LC 请求消息实测,含当轮活 ToolMessage)。
 */
export function estimateMessageWireTokens(m: AgentMessage): number {
  return estimateTokens(typeof m.content === 'string' ? m.content : '')
}

/** 估算一轮重发 token(user + 所有 assistant 的 content;与压缩触发同口径) */
export function estimateRoundWireTokens(r: Round): number {
  let t = estimateMessageWireTokens(r.userMsg)
  for (const m of r.assistantMsgs) t += estimateMessageWireTokens(m)
  return t
}

/** 估算一轮 token(user + 所有 assistant 消息;全量口径,见 estimateMessageTokens) */
export function estimateRoundTokens(r: Round): number {
  let t = estimateMessageTokens(r.userMsg)
  for (const m of r.assistantMsgs) t += estimateMessageTokens(m)
  return t
}

/** 用索引摘要（零成本）生成旧轮次摘要文本 */
export function indexSummarize(older: Round[], preserve?: Set<string>): string {
  return older
    .map((r) => {
      const q = plainSummary(r.userMsg.content, 60) || '(空)'
      const a = r.assistantMsgs[0] ? plainSummary(r.assistantMsgs[0].content, 80) : '(无回复)'
      const tools = r.assistantMsgs.flatMap((m) => (m.steps || []).map((s) => s.name))
      const toolTag = tools.length ? ` [工具: ${tools.join(', ')}]` : ''
      // C:对 preserve 集合内的工具,额外保留其 result 摘要(防字段描述被摘要掉)
      let preserveBlock = ''
      if (preserve && preserve.size) {
        const kept: string[] = []
        for (const m of r.assistantMsgs) {
          for (const st of m.steps || []) {
            if (st.name && preserve.has(st.name) && st.result) {
              kept.push(`${st.name}: ${plainSummary(st.result, 120)}`)
            }
          }
        }
        if (kept.length) preserveBlock = `\n  字段提示: ${kept.join(' | ')}`
      }
      return `- 第${r.round}轮：${q} → ${a}${toolTag}${preserveBlock}`
    })
    .join('\n')
}

/** 关键词召回：按当前问题匹配旧轮次，返回最相关的 Top-K */
export function recallRounds(older: Round[], query: string, topK: number): Round[] {
  const keywords = tokenize(query)
  if (keywords.length === 0) return []
  const scored = older.map((r) => {
    const hay = (
      r.userMsg.content +
      ' ' +
      r.assistantMsgs.map((m) => m.content).join(' ') +
      // 召回纳入工具结果(解 B2:让「之前 read/query 出来的 X」能被关键词召回;plainSummary 截断防大 result 撑爆匹配串)
      ' ' +
      r.assistantMsgs
        .flatMap((m) => (m.steps || []).map((st) => plainSummary(st.result || '', 120)))
        .join(' ')
    ).toLowerCase()
    let score = 0
    for (const kw of keywords) {
      if (hay.includes(kw)) score++
    }
    return { r, score }
  })
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((s) => s.r)
}

/** 触发预检所需配置(useContextManager 传 config 对象,结构兼容;解耦不引 ContextManagerOptions 防循环依赖) */
export interface CompressionTriggerConfig {
  contextWindow?: number
  summaryThresholdRatio?: number
  summaryThresholdRounds?: number
  /** prompt 软上限(token):成本维度触发上界;解析规则见 resolvePromptSoftCap */
  promptSoftCapTokens?: number
}

/** softCap 默认参与门槛:窗口 ≥320K 的大窗口模型才默认启用(常规窗口 ratio 阈值仍先生效,零变化) */
export const SOFT_CAP_MIN_WINDOW = 320_000
/** 默认 softCap:超大窗口(flash/v4 档 1M)下 ratio×window=500K 才首压、prompt 成本线性膨胀;160K 留 16× 常规会话余量(真 LLM 复测校准,非契约值) */
export const DEFAULT_PROMPT_SOFT_CAP = 160_000
/** ≥1M 窗口模型的软上限(2026-08-28 抬升:生产 1M 模型长会话 160K 过早触发压缩;成本换复杂任务跑道) */
export const LARGE_WINDOW_PROMPT_SOFT_CAP = 320_000

/**
 * 解析有效 softCap(纯函数,单一真源;供触发判断 + 消耗提示 C1 共用):
 * - 显式 promptSoftCapTokens > 0 → 该值(覆盖默认)
 * - 显式 0 → Infinity(显式关,一键回退)
 * - 未传 + 窗口 ≥320K → 默认 160K
 * - 未传 + 小窗口 → Infinity(不参与)
 */
export function resolvePromptSoftCap(contextWindow?: number, promptSoftCapTokens?: number): number {
  if (promptSoftCapTokens != null) return promptSoftCapTokens > 0 ? promptSoftCapTokens : Infinity
  if (contextWindow && contextWindow >= SOFT_CAP_MIN_WINDOW) {
    // 窗口自适应:≥1M(生产大窗口 fleet)→ 320K;320K~1M → 160K
    return contextWindow >= 1_000_000 ? LARGE_WINDOW_PROMPT_SOFT_CAP : DEFAULT_PROMPT_SOFT_CAP
  }
  return Infinity
}

/**
 * 压缩触发预检(纯函数):是否已达压缩阈值(agent-driven-compression §1 HIGH)。
 * - token 模式(contextWindow>0):历史估算 token > min(contextWindow * summaryThresholdRatio, softCap)(context-economy-phase2:softCap 成本维度,与 ratio 阈值同为上界取更紧者)
 * - 轮数模式:轮数 > summaryThresholdRounds(默认 8,严格 >)
 * 单一真源:compressInput 的 decide 前置 gate + compress() 内部触发判断共用,
 * 避免「开启 agentCompression 后每条消息都 decide 烧 1~2 次 LLM 调用」(design §1 HIGH)。
 */
export function shouldTriggerCompression(rounds: Round[], config: CompressionTriggerConfig): boolean {
  if (config.contextWindow && config.contextWindow > 0) {
    // wire 口径(仅 content):历史 steps/reasoning 跨 invoke 不重发,计入会让长工具链会话虚高数倍
    const totalTokens = rounds.reduce((s, r) => s + estimateRoundWireTokens(r), 0)
    const threshold = Math.min(
      config.contextWindow * (config.summaryThresholdRatio ?? 0.5),
      resolvePromptSoftCap(config.contextWindow, config.promptSoftCapTokens),
    )
    return totalTokens > threshold
  }
  return rounds.length > (config.summaryThresholdRounds ?? 8)
}
