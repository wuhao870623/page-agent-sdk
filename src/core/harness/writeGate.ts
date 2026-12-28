/**
 * stale-read-invalidation Phase 0 —— 写成功判定纯函数
 *
 * 动机(三方怀疑论评审 A1/B1):harness 现有「写成功」口径只看 r.status !== 'error',但
 * dataOps 业务失败(SCHEMA_INVALID/VERSION_CONFLICT/PATH_DENIED/keep_external/restore 裁决)
 * 是 `return toolError({...})` 返回 `ERROR: {json}` 字符串、不 throw —— coreExecTool 只有
 * throw 才置 error。结果:失败写被 turnUsage.writePaths 计入 fact-sheet「成功写入路径」,
 * zero-tool 门禁的事实清单失真(把没写成的说成写成了)。
 *
 * 后续(stale-read-invalidation 主体)以本判定为失效触发的地基:失败写不触发读失效,
 * 防「占位文案宣称已写入 = 机制供给假事实」。
 */
import type { ToolExecResult } from './middleware'
import { outcomeOf } from '../tools/toolError'
import { describeToolEffect } from './toolEffect'

/**
 * 判定一次工具调用是否为「成功的写」(structure-tool-outcomes / design D3,全部满足):
 *  ① writeCapable(args-aware:条件写如 eval_script 仅 transform 模式算写)
 *  ② 非 dryRun(预检不落盘)
 *  ③ outcome.ok(成败只读结构化字段,不对 content 做前缀/子串匹配 —— 修前 data 里含「未写入」会把成功写误判成失败)
 *  ④ written 口径:写工具显式上报 written 时以它为准(dataOps 成功写 true;dryRun / 冲突保留外部 / no-op 删除 false);
 *     没上报的写工具(defineTool 集成方工具等)按 ok 推定(成功即视为已写)
 * 委派工具(use_ 与 spawn 族)不在本判定内:那是「等效写」口径(isZeroEffectiveWrite),语义不同。
 */
export function isSuccessfulWriteResult(
  tool: ({ name: string } & Record<string, unknown>) | undefined,
  args: Record<string, unknown> | undefined,
  result: Pick<ToolExecResult, 'content' | 'status' | 'outcome'> | undefined,
): boolean {
  if (!tool || !result) return false
  // 写能力判定走统一效果描述(单一真相源;含旧 writeCapable 兼容折算;query 模式 eval 效果为 none → 不判写)
  if (describeToolEffect(tool, args).kind !== 'write') return false
  // 预检不落盘(上报了 written 的写工具已含此意;不上报的写工具带 dryRun 参数时也按不变判定)
  if (args && args.dryRun === true) return false
  const o = outcomeOf(result)
  if (!o.ok) return false
  // written 显式上报优先(keep_external 冲突裁决 / no-op 删除 / dryRun:操作没失败但数据零变化,不是写);
  // 没上报 written 的写工具按 ok 推定
  if (o.written !== undefined) return !!o.written
  return true
}
