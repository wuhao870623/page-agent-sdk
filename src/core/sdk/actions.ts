/**
 * 宿主动作触发(actions)—— agent 调用集成方注册的页面操作(保存/发布/预览/导出等)
 *
 * 定位:区别于用户散 tools(集成方自己造 StructuredToolInterface),actions 是**轻量函数注册**:
 * 集成方只写 { description, run, params? },SDK 自动包成 tool。LLM 直接看到 save_draft/publish
 * 等命名 tool(无需 trigger_action 中转),降低集成负担。
 *
 * 场景(胜任自动化 agent):agent 改完数据 → 调 save_draft 保存草稿 → 调 publish 发布;
 * 配合 get_dom(看渲染)形成"改数据 → 看 DOM → 触发页面动作"闭环。
 *
 * 异常隔离:run 抛错 → 返回结构化错误字符串回灌 LLM 自纠(不崩 agent)。
 */
import { tool } from '@langchain/core/tools'
import type { StructuredToolInterface } from '@langchain/core/tools'
import { z, type ZodTypeAny } from 'zod'
import { toolError } from '../tools/toolError'

/** 宿主动作定义:集成方注册的页面操作 */
export interface ActionDef {
  /** 动作描述(给 LLM 看,说明何时调用 + 参数含义) */
  description: string
  /** 执行函数;接收 params schema 解析的参数(无 params 时为空对象),返回值序列化回灌 LLM */
  run: (args: Record<string, unknown>) => unknown | Promise<unknown>
  /** 可选参数 schema(ZodObject);不传 = 无参 tool */
  params?: ZodTypeAny
  /** params 的别名(2026-10-16):与 defineTool 的 schema 同名同义,消除两入口命名分叉;两者同给时 params 优先 */
  schema?: ZodTypeAny
  /** 标记本 action 读取宿主态(结果随宿主变更过期)→ 注册进 notifyHostChange 失效集(action-host-semantics)。
   *  适用:read_note_source 类「读宿主文件/状态」的 action —— 修前只有 read_page 等五个内置页面读工具享受
   *  占位失效,action 旧结果仅靠 reason 文案口头告知,长对话仍可能被引用;标记后旧 ToolMessage 同样被
   *  替换为过期占位,页面断言门禁的依据计数也计入。不标记 = 现行为零变化 */
  readsHostState?: boolean
  /** 标记本 action 的效果延迟到用户确认才生效(提案类,action-host-semantics)。
   *  语义:调用成功 ≠ 已写入(如 propose_note_edit 只送达提案,用户点「应用」才落地)→ 零工具门禁的
   *  事实清单对此类调用注记「待用户确认后才生效」,防模型收口「已修改完成」;等效写计数明确不含此类 */
  deferredWrite?: boolean
}

/** actions 配置:动作名 → 定义。动作名即 tool 名(需合法标识符,如 save_draft / publish_page) */
export type ActionMap = Record<string, ActionDef>

/** 动作名合法校验(tool 名须 [a-zA-Z][a-zA-Z0-9_]*) */
const VALID_NAME = /^[a-zA-Z][a-zA-Z0-9_]*$/

/** actionsToTools 的可观测性接线:run 抛错时回调(createChatSdk 用来打 debugLogs;纯函数层不持日志通道) */
export interface ActionsToToolsOptions {
  onError?: (info: { name: string; message: string }) => void
}

/**
 * 把集成方注册的 actions 转成 StructuredToolInterface[](每个 action 一个 tool)。
 * 纯函数,可单测。非法名(不符合 tool 命名)跳过 + console.warn(不抛,容错)。
 */
export function actionsToTools(actions: ActionMap, opts: ActionsToToolsOptions = {}): StructuredToolInterface[] {
  const tools: StructuredToolInterface[] = []
  for (const [name, def] of Object.entries(actions)) {
    if (!VALID_NAME.test(name)) {
      console.warn(`[page-agent-sdk][actions] 动作名 "${name}" 非法(须匹配 ${VALID_NAME}),已跳过`)
      continue
    }
    const desc = def.description || `宿主动作 ${name}`
    tools.push(
      tool(
        async (args: Record<string, unknown>) => {
          let result: unknown
          try {
            result = await def.run(args || {})
          } catch (e) {
            const msg = (e as Error)?.message || String(e)
            opts.onError?.({ name, message: msg })
            // toolError 结构化(2026-10-16,4.26.1 纪律补到 actions 面):修前裸中文串 —— 真机实测
            // 模型对同一句裸串原样重调 5 次;ERROR: 前缀 + 错误码给自纠抓手。异常隔离不变(回灌不崩)
            return toolError({
              code: 'ACTION_FAILED',
              message: `动作 ${name} 执行失败:${msg}`,
              hint: '检查参数与宿主状态后修正重试;连续失败时换思路或如实告知用户,不要原样重发相同调用。',
            })
          }
          if (result === undefined) return `动作 ${name} 执行完成。`
          if (typeof result === 'string') return result
          // 序列化与执行分开(#24):run 已成功,序列化失败不得报成「执行失败」(模型会重跑导致动作双执行)
          try {
            const json = JSON.stringify(result)
            return json === undefined ? String(result) : json
          } catch (e) {
            const msg = (e as Error)?.message || String(e)
            opts.onError?.({ name, message: `serialize: ${msg}` })
            return toolError({
              code: 'ACTION_RESULT_UNSERIALIZABLE',
              message: `动作 ${name} 已执行完成,但返回值无法序列化为 JSON:${msg}`,
              hint: '动作已经生效,不要重复调用;请如实向用户说明执行成功但结果无法展示(或让宿主把返回值改为可序列化/字符串)。',
            })
          }
        },
        {
          name,
          description: desc,
          schema: (def.params ?? def.schema ?? z.object({})) as ZodTypeAny,
        },
      ),
    )
  }
  return tools
}

/** inspect().actions 用:动作元信息(名 → {description, hasParams, readsHostState, deferredWrite}) */
export function actionsToInspectInfo(actions: ActionMap): Record<string, { description: string; hasParams: boolean; readsHostState: boolean; deferredWrite: boolean }> {
  const out: Record<string, { description: string; hasParams: boolean; readsHostState: boolean; deferredWrite: boolean }> = {}
  for (const [name, def] of Object.entries(actions)) {
    if (VALID_NAME.test(name)) out[name] = { description: def.description, hasParams: !!(def.params || def.schema), readsHostState: def.readsHostState === true, deferredWrite: def.deferredWrite === true }
  }
  return out
}
