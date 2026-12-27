/**
 * 模型能力解析 + token 估算 —— 让阈值自适应模型,而非固定字数/轮数
 *
 * 上下文窗口与最大输出是两个独立维度(如 DeepSeek-Chat 128K 上下文 / 8K 输出),
 * 固定阈值会导致:1M 模型过早压缩丢信息、8K 模型过晚压缩 OOM、maxTokens 设错被截断。
 *
 * 能力来源(优先级链):集成方显式声明 > 内置模型表按 model 名匹配 > 保守缺省。
 * token 估算:浏览器无 tiktoken,用中文字符 ~1.5 token、其余 ~0.25 token 的粗略近似,够用不求精确。
 */

export interface ModelCaps {
  /** 模型上下文窗口(token) */
  contextWindow: number
  /** 模型最大输出(token) */
  maxOutputTokens: number
  /** 是否支持多模态识图(image-input-vision):true = user 消息 images 组装 content parts 直发;缺省 false(保守,宁走旁路/报错不误发 parts 吃 400) */
  vision?: boolean
  /** 是否支持思考/推理模式(default-deep-thinking):true = 集成方未显式配置时默认注入 thinking(deep)保质量;缺省 false(未知模型不猜,防 400) */
  thinking?: boolean
}

/**
 * 内置常见模型表(longest-match:model 名子串匹配,大小写不敏感;多命中取 pattern 源字符串最长的条目 = 最具体)。
 * 数字随厂商升级会变,仅作兜底;集成方显式声明优先覆盖。
 */
const MODEL_TABLE: Array<{ pattern: RegExp; caps: ModelCaps }> = [
  { pattern: /deepseek-v4/i, caps: { contextWindow: 1048576, maxOutputTokens: 393216, thinking: true } }, // v4:1M 上下文 / 384K 输出;官方默认开思考(实测响应带 reasoning_content)
  { pattern: /deepseek-flash/i, caps: { contextWindow: 1048576, maxOutputTokens: 393216, thinking: true, vision: true } }, // 官方 V4 flash 档(2026-09-18 实测:270K token prompt 200 OK + API 自报输出上限 [1,393216];vision:true = 2026-09-19 双协议图像块实测〔OpenAI content parts 答「蓝色」/ Anthropic image block 答「红色」,1×1 像素〕;须在 generic /deepseek/i 之前 —— 其 128K 低估会撞 MIN_CONTEXT_WINDOW 200K 地板把可用模型误拒)
  { pattern: /deepseek-reasoner|deepseek-r1/i, caps: { contextWindow: 65536, maxOutputTokens: 8192, thinking: true } },
  { pattern: /deepseek/i, caps: { contextWindow: 131072, maxOutputTokens: 8192, thinking: true } }, // deepseek-chat 别名实测映射 v4-flash(思考默认开)
  { pattern: /gpt-5/i, caps: { contextWindow: 1048576, maxOutputTokens: 32768, vision: true } }, // GPT-5:1M 上下文 / 32K 输出(2026-08 网关实测模型面;缺条目会落 DEFAULT_CAPS 32K 撞 MIN_CONTEXT_WINDOW 闸)
  { pattern: /gpt-4\.1/i, caps: { contextWindow: 1047576, maxOutputTokens: 32768, vision: true } },
  { pattern: /gpt-4o-mini/i, caps: { contextWindow: 131072, maxOutputTokens: 16384, vision: true } },
  { pattern: /gpt-4o/i, caps: { contextWindow: 131072, maxOutputTokens: 16384, vision: true } },
  { pattern: /gpt-4-turbo|gpt-4-1106|gpt-4-0125/i, caps: { contextWindow: 131072, maxOutputTokens: 4096, vision: true } },
  { pattern: /gpt-3\.5/i, caps: { contextWindow: 16385, maxOutputTokens: 4096 } },
  { pattern: /claude-(sonnet|opus)-4|claude-4/i, caps: { contextWindow: 200000, maxOutputTokens: 64000, vision: true, thinking: true } }, // Claude 4 系:extended thinking
  { pattern: /claude-3-7-sonnet/i, caps: { contextWindow: 200000, maxOutputTokens: 8192, vision: true, thinking: true } }, // 3.7 起支持 extended thinking
  { pattern: /claude-3-5-sonnet/i, caps: { contextWindow: 200000, maxOutputTokens: 8192, vision: true } },
  { pattern: /claude-3-opus/i, caps: { contextWindow: 200000, maxOutputTokens: 4096, vision: true } },
  { pattern: /claude-3-haiku/i, caps: { contextWindow: 200000, maxOutputTokens: 4096, vision: true } },
  { pattern: /qwen2\.5-vl|qwen2-vl|qwen-vl|qvq/i, caps: { contextWindow: 32768, maxOutputTokens: 2048, vision: true } }, // Qwen-VL 系:32K / 2K,多模态
  { pattern: /qwen3(\.\d+)?-vl/i, caps: { contextWindow: 262144, maxOutputTokens: 32768, vision: true } }, // Qwen3-VL 系:256K / 32K,多模态(2026 网关模型面)
  { pattern: /qwen3(\.\d+)?-(max|plus|flash)/i, caps: { contextWindow: 262144, maxOutputTokens: 32768, thinking: true } }, // Qwen3.x 新代:256K / 32K;实测响应带 reasoning_content(qwen3.8-max 经 openhubs,2026-08)。注意「qwen3.8-max」不含子串「qwen-max」,旧条目不命中
  { pattern: /qwen-max|qwen-plus/i, caps: { contextWindow: 32768, maxOutputTokens: 8192 } }, // Qwen-Max/Plus(旧代):默认 32K(128K 需申请)/ 8K 输出
  { pattern: /qwen2\.5-1m|qwen-1m/i, caps: { contextWindow: 1048576, maxOutputTokens: 8192 } }, // Qwen2.5-1M:1M / 8K
  { pattern: /qwen2\.5/i, caps: { contextWindow: 32768, maxOutputTokens: 8192 } }, // Qwen2.5:默认 32K / 8K
  { pattern: /glm-5\.2/i, caps: { contextWindow: 1048576, maxOutputTokens: 65536, thinking: true } }, // GLM-5.2:1M / 64K;实测默认带 reasoning
  { pattern: /glm-5/i, caps: { contextWindow: 200000, maxOutputTokens: 65536 } }, // GLM-5/5.1:200K / 64K
  { pattern: /glm-4v|glm4v/i, caps: { contextWindow: 32768, maxOutputTokens: 2048, vision: true } }, // GLM-4V:32K / 2K,多模态
  { pattern: /glm-4\.[6-9]/i, caps: { contextWindow: 131072, maxOutputTokens: 131072 } }, // GLM-4.6/4.7:128K / 128K 输出
  { pattern: /glm-4\.5/i, caps: { contextWindow: 131072, maxOutputTokens: 98304 } }, // GLM-4.5:128K / 96K 输出
  { pattern: /glm-4|glm4/i, caps: { contextWindow: 131072, maxOutputTokens: 4096 } }, // GLM-4:128K / 4K
  { pattern: /kimi-k3/i, caps: { contextWindow: 1048576, maxOutputTokens: 65536 } }, // Kimi K3:1M / 64K
  { pattern: /kimi-k2|kimi|moonshot/i, caps: { contextWindow: 262144, maxOutputTokens: 32768 } }, // Kimi K2/Moonshot:256K / 32K
  { pattern: /yi-34b|yi-large/i, caps: { contextWindow: 32768, maxOutputTokens: 4096 } },
]

/** 保守缺省(未知模型按 32K 上下文 / 4K 输出,避免大模型假设导致 OOM) */
export const DEFAULT_CAPS: ModelCaps = { contextWindow: 32768, maxOutputTokens: 4096 }

/**
 * 最小支持上下文窗口(harden-context-resilience):contextWindow < 此值 → throw。
 * 排除小窗口模型(128K 档主流如 DeepSeek/GPT-4o/GLM-4.6 亦不满足),强制用 ≥200K 大窗口模型
 * (GLM-5.2 1M / Claude 200K / Kimi 256K+ / Qwen-1M / DeepSeek-v4 1M)。
 * 设计假设窗口 ≥ 此值:全局预算宽松、单条超窗口几乎不可能、压缩/offload 阈值有余量。
 */
export const MIN_CONTEXT_WINDOW = 200000

export interface ResolveCapsOptions {
  /** 模型名(查表用) */
  model?: string
  /** 集成方显式声明:上下文窗口(优先) */
  contextWindow?: number
  /** 集成方显式声明:最大输出(优先) */
  maxOutputTokens?: number
  /** 集成方显式声明:是否多模态识图(优先;网关代理模型名不可辨时用,true/false 均覆盖表值) */
  vision?: boolean
  /** 集成方显式声明:是否支持思考模式(优先;true/false 均覆盖表值 —— 网关代理模型名不可辨时声明 true 即享默认 deep) */
  thinking?: boolean
}

/** 模型表最长匹配(内部共用):返回命中条目的能力;未命中 undefined */
function matchTableCaps(model?: string): ModelCaps | undefined {
  if (!model) return undefined
  // longest-match:按"实际匹配到的子串长度"降序取最具体的 —— 用匹配长度而非 pattern.source.length(后者会被 | 分支数虚高,如 `glm-4|glm4` source 长 9 但只匹配 `glm-4` 5 字符,反而压过更具体的 `glm-4.5`)。消除 first-match 顺序依赖(harden-model-caps-matching)
  const hits = MODEL_TABLE
    .map((e) => {
      const m = e.pattern.exec(model)
      return m ? { caps: e.caps, matchedLen: m[0].length } : null
    })
    .filter((x): x is { caps: ModelCaps; matchedLen: number } => x !== null)
  if (!hits.length) return undefined
  hits.sort((a, b) => b.matchedLen - a.matchedLen)
  return hits[0].caps
}

/**
 * 表内该模型的输出上限(request-maxtokens-default,2026-08-27 诊断驱动):LLMConfig.maxTokens 未设时
 * 作请求 max_tokens 缺省(与 createAgent 直构造路径同口径)—— 不发 max_tokens 会落 provider/网关缺省
 * (常为 4K),大输出任务(代码生成/长思考)易截断。**仅表命中模型返回值**(= 模型已知实际上限,不会超发 400);
 * 未知模型返回 undefined(维持不发,防对严格 provider 超发报错)。
 */
export function tableMaxOutputTokens(model?: string): number | undefined {
  return matchTableCaps(model)?.maxOutputTokens
}

/** 低能力提示基线(low-caps-hint,2026-08-28 用户拍板:生产 fleet ≥1M 上下文/100K+ 输出,低于基线给显式提示) */
export const LOW_CAPS_HINT_BASELINE = { contextWindow: 200_000, requestMaxTokens: 32_768 } as const

/**
 * 低能力提示文案:上下文 <200K 或请求输出上限 <32K → 返回提示;两维均达基线返回 null(不提示)。
 * 调用面分流:主 agent 装配期 console.warn 一次(集成方必见);子 agent 每委派 onLog 留痕(不刷 console)。
 * 注:主链/子链装配期已有 <200K 上下文硬闸(throw),此提示主要覆盖**输出维度**(如网关模型名不匹配能力表
 * → max_tokens 落 4K 缺省,静默低输出是复杂任务(大页面/长思考)最隐蔽的瓶颈)。
 */
export function lowCapsHint(
  model: string | undefined,
  caps: { contextWindow: number; maxOutputTokens: number },
  requestMaxTokens?: number,
): string | null {
  const req = requestMaxTokens ?? caps.maxOutputTokens
  const lowCtx = caps.contextWindow < LOW_CAPS_HINT_BASELINE.contextWindow
  const lowOut = req < LOW_CAPS_HINT_BASELINE.requestMaxTokens
  if (!lowCtx && !lowOut) return null
  const parts: string[] = []
  if (lowCtx) parts.push(`上下文 ${Math.round(caps.contextWindow / 1000)}K(基线 ≥200K)`)
  if (lowOut) parts.push(`输出上限 ${Math.round(req / 1000)}K(基线 ≥32K)`)
  return `[page-agent-sdk] 模型 ${model || '(未命名)'} 能力低于推荐基线:${parts.join(' / ')}。复杂任务(大页面生成/长对话/深度思考)可能受约束 —— 若实际模型能力更强,显式配置 llm.contextWindow / llm.maxTokens;若模型确实较小,建议换大窗口模型(DeepSeek-v4/GLM-5.2/Claude-4/GPT-5)`
}

/**
 * 解析模型能力:声明优先 > 模型表 > 缺省。
 * 声明值与表值取较大者(集成方可能更了解自家模型上限)。
 */
export function resolveModelCaps(opts: ResolveCapsOptions = {}): ModelCaps {
  const fromTable = matchTableCaps(opts.model)
  const contextWindow = opts.contextWindow ?? fromTable?.contextWindow ?? DEFAULT_CAPS.contextWindow
  const maxOutputTokens = opts.maxOutputTokens ?? fromTable?.maxOutputTokens ?? DEFAULT_CAPS.maxOutputTokens
  // vision:显式声明(含显式 false)> 表 > 缺省 false(保守:误发 parts 吃 400 比走旁路/报错更糟)
  const vision = opts.vision ?? fromTable?.vision ?? false
  // thinking:同 vision 优先级链;缺省 false = 未知模型不猜(防给不支持思考的模型注 thinking 吃 400)
  const thinking = opts.thinking ?? fromTable?.thinking ?? false
  return { contextWindow, maxOutputTokens, vision, thinking }
}

/**
 * 粗略 token 估算(浏览器无 tiktoken):中文字符 ~1.5 token,其余 ~0.25 token。
 * 用于压缩触发/窗口预算,不要求精确,只求量级正确。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length
  const other = text.length - cjk
  return Math.ceil(cjk * 1.5 + other * 0.25)
}

/** 多条文本 token 估算总和 */
export function estimateTokensMany(texts: string[]): number {
  return texts.reduce((s, t) => s + estimateTokens(t), 0)
}

/**
 * 每张图片的默认视觉 token 成本(fix-common-path-failures 1.3 / D3;无尺寸信息时)。
 * 量级 = 评审实测的视觉开销(~1~2K):一张 500KB 图片的 base64 若按字符估会算成 ~12.5 万 token,
 * 128K 视觉模型上每轮都会把较长的工具结果截成预览。只用于上下文预算,不进计费。
 */
export const DEFAULT_IMAGE_TOKENS = 1600
/** 有尺寸时的面积折算档位夹逼(≈ (w*h)/750 = Anthropic 口径;极端尺寸不放大预算破坏) */
const IMAGE_TOKENS_MIN = 85
const IMAGE_TOKENS_MAX = 6000

/** LangChain content part 是否图片段(OpenAI image_url / Anthropic image / 标准 input_image) */
function isImagePart(part: unknown): boolean {
  if (!part || typeof part !== 'object') return false
  const t = (part as { type?: unknown }).type
  return t === 'image_url' || t === 'image' || t === 'input_image'
}

/** 图片段成本:声明了尺寸按面积档位,否则取默认值(只认数字,不解析 data URI 头) */
function imagePartTokens(part: unknown): number {
  const p = part as Record<string, any>
  const w = Number(p.width ?? p.image_url?.width ?? p.source?.width)
  const h = Number(p.height ?? p.image_url?.height ?? p.source?.height)
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return Math.min(IMAGE_TOKENS_MAX, Math.max(IMAGE_TOKENS_MIN, Math.round((w * h) / 750)))
  }
  return DEFAULT_IMAGE_TOKENS
}

/**
 * 消息内容占用估算(fix-common-path-failures 1.3):字符串按字符算(同 estimateTokens);
 * 数组型内容(LangChain content parts)里有图片段时 —— 文本段按字符、图片段按固定视觉成本
 * (DEFAULT_IMAGE_TOKENS / 尺寸档位),不再把 base64 当文本;没有图片段的数组与其它值走旧口径
 * (JSON 序列化后按字符),纯文本历史的估算与修前逐一相同。
 */
export function estimateContentTokens(content: unknown): number {
  if (typeof content === 'string') return estimateTokens(content)
  if (!Array.isArray(content)) {
    if (content == null) return 0
    return estimateTokens(JSON.stringify(content) ?? '')
  }
  if (!content.some(isImagePart)) return estimateTokens(JSON.stringify(content) ?? '')
  let total = 0
  for (const part of content) {
    if (isImagePart(part)) { total += imagePartTokens(part); continue }
    if (typeof part === 'string') { total += estimateTokens(part); continue }
    const text = part && typeof part === 'object' ? (part as { text?: unknown }).text : undefined
    if (typeof text === 'string') { total += estimateTokens(text); continue }
    total += estimateTokens(JSON.stringify(part) ?? '')
  }
  return total
}

/**
 * 大结果外存阈值(字符数):按上下文 1% 推导(token→字符 ×3.5),clamp [2000, 20000]。
 * - 1M 上下文 → 20000(上限,避免单工具结果占太多)
 * - 128K → ~4480
 * - 32K → 2000(下限,避免正常小结果频繁外存)
 */
export function offloadThresholdChars(contextWindow: number): number {
  return Math.max(2000, Math.min(20000, Math.round(contextWindow * 0.035)))
}

/**
 * vfs 不可用时的放行上限(字符数):等价于 token 窗口的 20%(1 token≈3.5 字符 → 代码用 0.7 字符倍率实现),clamp [offloadThreshold, 200000]。
 * - vfs 不可用时不再固定截断:结果 ≤ 此上限则完整进上下文(信任大模型容量,避免丢信息),
 *   超过才截断兜底。
 * - 1M 上下文 → 200000(上限,~57K token,占 5.7%)
 * - 128K → ~91750(~26K token,占 20%)
 * - 32K → ~22937(~6.5K token,占 20%)
 * 下限取 offloadThreshold,保证放行上限 ≥ 外存阈值(否则 vfs 不可用比可用更早截断)。
 */
export function offloadPassThroughChars(contextWindow: number): number {
  const threshold = offloadThresholdChars(contextWindow)
  return Math.min(200000, Math.max(threshold, Math.round(contextWindow * 0.7)))
}
