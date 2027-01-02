/**
 * 上下文压缩预设档位 —— 降低配置学习难度,对特殊情况保持灵活
 *
 * 普通场景选档(contextPreset)即可;特殊情况经 contextOptions 细参覆盖个别字段。
 * 默认 'auto':按模型窗口自适应,LLM 摘要 + 关键词召回。
 */
import type { ContextManagerOptions } from '../composables/useContextManager'

export type ContextPreset = 'auto' | 'conservative' | 'aggressive' | 'complex'

/**
 * - auto:默认,按模型窗口自适应;LLM 摘要 + 召回 Top-3;触发阈值 0.5、窗口 0.4
 * - conservative:大模型/省成本;更晚触发(0.7)、保留更多近期(0.5)、召回 Top-2、用零成本索引摘要(关 LLM)
 * - aggressive:小模型/省上下文;更早触发(0.3)、保留少(0.3)、召回 Top-5、LLM 摘要更连贯压缩
 * - complex:多步复杂任务/大 JSON/长流程;最大窗口(0.6)、最晚触发(0.7)、召回 Top-5、LLM 摘要
 */
export const CONTEXT_PRESETS: Record<ContextPreset, Partial<ContextManagerOptions>> = {
  auto: { summaryThresholdRatio: 0.5, windowRatio: 0.4, recallTopK: 3, enableRecall: true },
  conservative: { summaryThresholdRatio: 0.7, windowRatio: 0.5, recallTopK: 2, enableRecall: true, enableLLMSummary: false },
  aggressive: { summaryThresholdRatio: 0.3, windowRatio: 0.3, recallTopK: 5, enableRecall: true, enableLLMSummary: true },
  // complex:多步复杂任务 / 大 JSON / 长流程 → 最大窗口 + 最晚触发 + 最多召回 + LLM 摘要
  complex: { summaryThresholdRatio: 0.7, windowRatio: 0.6, recallTopK: 5, enableRecall: true, enableLLMSummary: true },
}

/** 各预设的 preserveLastToolResults 默认值(complex 扩 query/search,跨轮保留更多工具结果);contextOptions.preserveLastToolResults 可覆盖。
 * 4.9 起 describe_data 已删(schema 约束改由 schema_data 承接保留);read 不传路径仍返整体说明 */
export const PRESET_PRESERVE: Record<ContextPreset, string[]> = {
  auto: ['schema_data', 'read'],
  conservative: ['schema_data'],
  aggressive: ['schema_data', 'read'],
  complex: ['schema_data', 'read', 'query_data', 'search_data'],
}

export interface ContextOptionsInput {
  contextPreset?: ContextPreset
  contextOptions?: Partial<ContextManagerOptions> | false
}

/**
 * 解析压缩配置:预设档位(默认 auto)提供合理默认 → contextOptions 细参覆盖个别字段 → contextWindow/enableLLMSummary 兜底。
 * 纯函数,可单测。
 */
export function resolveContextOptions(
  input: ContextOptionsInput,
  modelContextWindow: number,
): Partial<ContextManagerOptions> {
  const preset = CONTEXT_PRESETS[input.contextPreset ?? 'auto'] ?? {}
  const userOpts = input.contextOptions === false ? {} : (input.contextOptions ?? {})
  return {
    ...preset,
    ...userOpts,
    contextWindow: userOpts.contextWindow ?? modelContextWindow,
    enableLLMSummary: userOpts.enableLLMSummary ?? preset.enableLLMSummary ?? true,
  }
}
