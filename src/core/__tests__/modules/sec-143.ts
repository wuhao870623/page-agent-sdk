/**
 * sec-143:fix-silent-data-loss ② 写后读回验证对数组位移免疫(write-back-verification)
 * - 删非末位元素不误报「删除后读回仍有值」(修前诱导模型再删 → 无辜元素被删,#4)
 * - 先写后删的轮次不因原下标读空而误报
 * - 读回不符的回灌是中性文案(要求先 read 核实,不直接指示重做)
 * - 无位移的轮次维持原判定;位移轮的整体 schema 校验照常
 */
import { z } from 'zod'
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages'
import { createWriteBackCheck } from '../../harness/verify'
import type { TestCtx } from './_ctx'

const schema = z.object({
  title: z.string(),
  components: z.array(z.object({ type: z.string(), title: z.string() })).min(1),
})
const check = createWriteBackCheck({ root: () => root, schemas: () => ({ '': schema }) })

/** 构造一轮消息:user + AIMessage(tool_calls)+ 每调用一条 ToolMessage */
function round(calls: Array<{ args: any; result: string }>, user = '改一下'): ReturnType<typeof AIMessage>[] {
  const msgs: any[] = [new HumanMessage(user)]
  calls.forEach((c, i) => {
    msgs.push(new AIMessage({ content: '', tool_calls: [{ name: 'write', args: c.args, id: `c${i}` }] }))
    msgs.push(new ToolMessage({ content: c.result, tool_call_id: `c${i}` }))
  })
  return msgs
}

let root: any = { title: 'p', components: [{ type: 'card', title: 'A' }, { type: 'card', title: 'B' }, { type: 'card', title: 'C' }] }

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  console.log('\n[fix-silent-data-loss · 写后读回验证(write-back-verification)]')

  // R1 规格场景「删除非末位元素不误报」:删 A(用户要求),splice 前移后 components.0 是 B
  {
    root = { title: 'p', components: [{ type: 'card', title: 'A' }, { type: 'card', title: 'B' }, { type: 'card', title: 'C' }] }
    // 先真实删掉 A(模拟工具已生效)
    root.components.splice(0, 1)
    const r = await check({ messages: round([
      { args: { patch: { jsonPath: 'components.0' }, del: true }, result: '已删除主数据 @ components.0' },
    ]) } as any)
    assert(r.ok === true, '✓ 删非末位元素:不再误报「删除后读回仍有值」(修前回灌诱导再删)', JSON.stringify(r).slice(0, 120))
  }

  // R2 规格场景「先写后删不误报」:先写 components.2.title 再删 components.0 → 原下标读空是位移所致
  {
    root = { title: 'p', components: [{ type: 'card', title: 'A' }, { type: 'card', title: 'B' }, { type: 'card', title: 'C' }] }
    // 真实执行:写 C.title=X,再删 A → [B, {C,X}]
    root.components[2].title = 'X'
    root.components.splice(0, 1)
    const r = await check({ messages: round([
      { args: { patch: { jsonPath: 'components.2.title' }, op: 'set', value: 'X' }, result: '已 write(edit) 主数据(1 个 patch)' },
      { args: { patch: { jsonPath: 'components.0' }, del: true }, result: '已删除主数据 @ components.0' },
    ]) } as any)
    assert(r.ok === true, '✓ 先写后删:不因原下标读空而误报(修前判「写入 components.2.title 后读回为空」)', JSON.stringify(r).slice(0, 120))
  }

  // R3+R4 规格场景「无位移时维持原判定」+「文案中性」:声称写 ghost.field(实际不存在)→ 仍报,但文案中性
  {
    root = { title: 'p', components: [{ type: 'card', title: 'A' }] }
    const r = await check({ messages: round([
      { args: { patch: { jsonPath: 'ghost.field' }, op: 'set', value: 'v' }, result: '已 write(set) 主数据 @ ghost.field' },
    ]) } as any)
    assert(r.ok === false, '✓ 无位移轮:真实的未生效写入仍被报出(判定不弱化)')
    const feedback = (r as any).feedback ?? ''
    assert(/请先 read 核实/.test(feedback) && /可能因数组位移或写入被拒/.test(feedback), '✓ 回灌文案中性:含「请先 read 核实」与位移可能', feedback.slice(0, 90))
    assert(!/疑似未生效/.test(feedback) && !/请重新/.test(feedback), '✓ 回灌文案不再直接指示重做')
  }

  // R5 规格场景「位移轮的整体 schema 校验照常」:位移 + 数据本身违反 schema → schema 问题仍报
  {
    root = { title: 123 as unknown as string, components: [{ type: 'card', title: 'B' }] }  // title 违反 string;本轮有删位移
    root.components.splice(0, 1)  // 再删一个元素(制造位移)
    const r = await check({ messages: round([
      { args: { patch: { jsonPath: 'components.0' }, del: true }, result: '已删除主数据 @ components.0' },
    ]) } as any)
    assert(r.ok === false && /schema/.test((r as any).feedback ?? ''), '✓ 位移轮:整体 schema 校验照常(title 违规仍报)', JSON.stringify(r).slice(0, 140))
  }

  // R6 对照:既有「写被合法拒绝则跳过」不回归
  {
    root = { title: 'p', components: [{ type: 'card', title: 'A' }] }
    const r = await check({ messages: round([
      { args: { patch: { jsonPath: 'title' }, op: 'set', value: 'x' }, result: 'ERROR: {"error":"SCHEMA_INVALID","message":"校验失败,未写入"}' },
    ]) } as any)
    assert(r.ok === true, '✓ 对照:写被 dataOps 合法拒绝 → 跳过读回(既有语义不变)')
  }

  console.log('\n[fix-silent-data-loss-followups · 读回判定逐条化]')

  /** 字段可选的 schema:读回判定能单独测(不靠整体 schema 兜底才报得出来) */
  const softSchema = z.object({ components: z.array(z.object({ type: z.string(), title: z.string() })).min(1), config: z.object({ name: z.string().optional() }) })
  let softRoot: any
  const softCheck = createWriteBackCheck({ root: () => softRoot, schemas: () => ({ '': softSchema }) })
  const del = (jp: string) => ({ args: { patch: { jsonPath: jp }, del: true }, result: `已删除主数据 @ ${jp}` })
  const setName = { args: { patch: { jsonPath: 'config.name' }, op: 'set', value: 'v' }, result: '已 write(edit) 主数据(1 个 patch)' }

  // 规格场景「同一批次里的删除不误报」:一次 write 的 patches 里 set + remove(旗舰批次)—— 修前只认 del 形态,这里仍误报
  {
    root = { title: 'p', components: [{ type: 'card', title: 'A' }, { type: 'card', title: 'B' }, { type: 'card', title: 'C' }] }
    root.components[1].title = 'X'
    root.components.splice(0, 1)  // 真实执行:[{B,X}, C]
    const r = await check({ messages: round([
      { args: { patches: [{ op: 'set', jsonPath: 'components.1.title', value: 'X' }, { op: 'remove', jsonPath: 'components.0' }] }, result: '已 write(edit) 主数据(2 个 patch)' },
    ]) } as any)
    assert(r.ok === true, '✓ 同一批次里的 remove 不误报(patches 形态的「先改后删」)', JSON.stringify(r).slice(0, 140))
  }

  // 规格场景「位移之后的写入照常判定」:会话早先一轮删过数组元素,不该让之后的写永久免检
  {
    root = { title: undefined as unknown as string, components: [{ type: 'card', title: 'B' }] }  // 早先那轮删掉了 A;本轮写的 title 没落地
    const r = await check({ messages: [...round([del('components.0')]), ...round([
      { args: { patch: { jsonPath: 'title' }, op: 'set', value: 'v' }, result: '已 write(edit) 主数据(1 个 patch)' },
    ], '继续')] } as any)
    assert(r.ok === false && /写入 title/.test((r as any).feedback ?? ''), '✓ 位移之后的写入照常判定(修前:会话里有过位移,之后的写全被放过)', JSON.stringify(r).slice(0, 160))
  }

  // 规格场景「位移轮里不含下标的路径照常判定」:同一轮里有 del 数组元素,根下的 config.name 写空仍要逐路径报出
  {
    softRoot = { components: [{ type: 'card', title: 'B' }], config: {} }  // A 已删;config.name 没落地
    const r = await softCheck({ messages: round([del('components.0'), setName]) } as any)
    assert(r.ok === false && /config\.name/.test((r as any).feedback ?? ''), '✓ 位移轮里不含下标的路径照常判定(修前:整轮全跳过)', JSON.stringify(r).slice(0, 160))
  }

  // 规格场景「被拒绝的位移不计入」:move 被写工具拒绝 → 没发生位移,config.name 写空照报
  {
    softRoot = { components: [{ type: 'card', title: 'A' }], config: {} }
    const r = await softCheck({ messages: round([
      { args: { patch: { jsonPath: 'components.0', op: 'move' }, value: 'components.9' }, result: 'ERROR: {"error":"SCHEMA_INVALID","message":"move 源下标越界,路径不存在"}' },
      setName,
    ]) } as any)
    assert(r.ok === false && /config\.name/.test((r as any).feedback ?? ''), '✓ 被拒绝的位移不计入(修前:被拒的 move 也让整轮免检)', JSON.stringify(r).slice(0, 160))
  }

  // 对象的类数字键不是数组下标:删 record 的 "0" 键不构成位移
  {
    const recSchema = z.object({ counts: z.record(z.string(), z.string()), config: z.object({ name: z.string().optional() }) })
    let recRoot: any = { counts: { 1: 'b' }, config: {} }  // counts.0 已删;config.name 没落地
    const recCheck = createWriteBackCheck({ root: () => recRoot, schemas: () => ({ '': recSchema }) })
    const r = await recCheck({ messages: round([del('counts.0'), setName]) } as any)
    assert(r.ok === false && /config\.name/.test((r as any).feedback ?? ''), '✓ 对象键的删除不计入位移(修前:被当成数组下标,整轮免检)', JSON.stringify(r).slice(0, 160))
  }

  // 回灌带上观察到的事实(「删除后读回仍有值」「写后读回为空」),且仍是中性口径
  {
    softRoot = { components: [{ type: 'card', title: 'A' }], config: {} }
    const r = await softCheck({ messages: round([setName]) } as any)
    const fb = (r as any).feedback ?? ''
    assert(r.ok === false && /写入 config\.name 后读回为空/.test(fb) && /请先 read 核实/.test(fb) && !/疑似未生效|请重新/.test(fb), '✓ 回灌文案:带观察事实 + 中性口径', fb.slice(0, 120))
  }
}
