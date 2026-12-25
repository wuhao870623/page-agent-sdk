/**
 * sec-145:fix-covered-patch-replay 被整体写入覆盖的后续 patch 不重复应用(batched-patch-write)
 * - 同批 patches 里,写回值是「全批终值」的 patch(整体 set 对象或数组 / merge / append 新增元素)之后,
 *   再改这块数据内部的 patch 不得再单独重放(修前应用两遍:删一个变删两个 / move 落空或重复 / 追加变两份 /
 *   凭空多出残缺元素;预览与回执显示正确终态,落盘却是另一回事)
 * - 跨边界 move 只重放一半
 * - 随机批差分扩形态(整体替换、嵌套数组内部操作、跨数组与跨边界移动、字符串追加),配不依赖 SDK 的参考实现
 * 来源:实施 fix-silent-data-loss-followups 时撞见的既有缺陷,探针 probes/main/p-covered.ts、p-covered2.ts、p-chunk.ts
 */
import { z } from 'zod'
import { applyPatchesToBind, createDataOps } from '../../tools/dataOps'
import type { TestCtx } from './_ctx'

type Patch = { op?: 'set' | 'merge' | 'append' | 'remove' | 'move'; jsonPath: string; value?: unknown }

const schema = z.object({
  components: z.array(z.object({ type: z.string(), title: z.string(), code: z.string().optional() })),
  sections: z.array(z.object({ name: z.string(), blocks: z.array(z.object({ text: z.string() })) })),
})
const mk = () => ({
  components: [{ type: 'A', title: 'a' }, { type: 'B', title: 'b' }, { type: 'C', title: 'c' }],
  sections: [0, 1].map((s) => ({ name: `s${s}`, blocks: [{ text: `a${s}` }, { text: `b${s}` }] })),
})
const comp = (t: string, extra: Record<string, unknown> = {}) => ({ type: t, title: t.toLowerCase(), ...extra })
const sec = (name: string, texts: string[]) => ({ name, blocks: texts.map((t) => ({ text: t })) })

/**
 * 不依赖 SDK 的参考实现:按文档语义对一份数据副本依次应用(整值替换 / 浅合并 / splice 删除 / 追加 /
 * move 先删后插、目标下标按移除后的数组解释、越界 clamp 到末尾)。差分用「预览 == 落盘 == 参考」三方比较 ——
 * clone 上的应用与 live 上的重放都在 SDK 里,只比这两者时应用本身出错会两边一起错。
 */
function refApply(root: any, patches: Patch[]): void {
  const get = (p: string) => (p ? p.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), root) : root)
  const dot = (p: string) => p.lastIndexOf('.')
  const parentPath = (p: string) => (dot(p) < 0 ? '' : p.slice(0, dot(p)))
  const last = (p: string) => p.slice(dot(p) + 1)
  const copy = (v: unknown) => JSON.parse(JSON.stringify(v))
  for (const p of patches) {
    const op = p.op ?? 'set'
    const jp = p.jsonPath
    if (op === 'set') get(parentPath(jp))[last(jp)] = copy(p.value)
    else if (op === 'merge') { const t = get(jp); for (const k of Object.keys(p.value as object)) t[k] = (p.value as Record<string, unknown>)[k] }
    else if (op === 'remove') { const par = get(parentPath(jp)); if (Array.isArray(par)) par.splice(Number(last(jp)), 1); else delete par[last(jp)] }
    else if (op === 'append') {
      if (typeof get(jp) === 'string') get(parentPath(jp))[last(jp)] = (get(jp) as string) + (p.value as string)
      else if (Array.isArray(p.value)) get(jp).push(...copy(p.value))
      else get(jp).push(copy(p.value))
    } else if (op === 'move') {
      const el = get(parentPath(jp)).splice(Number(last(jp)), 1)[0]
      const to = String(p.value)
      const dest = get(to)
      if (Array.isArray(dest)) dest.push(el)
      else {
        const dp = get(parentPath(to))
        const dl = last(to)
        if (dest === undefined && !/^\d+$/.test(dl)) dp[dl] = [el]
        else dp.splice(Math.min(Number(dl), dp.length), 0, el)
      }
    }
  }
}

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  console.log('\n[fix-covered-patch-replay · 被整体写入覆盖的后续 patch 不重复应用]')

  /** 形态用例:落盘 == 期望终态,且 dryRun 预览 == 落盘(函数级深比较,不经回执里被截断的字符串) */
  // 每次调用都用深拷贝的 patches:applyPatchToClone 会把调用方传入的 value 对象原样放进 clone 并就地改,
  // 两次调用共用同一份 patches 会互相污染(真实链路里每次工具调用各自解析参数,没有这个问题)
  const fresh = (patches: Patch[]): Patch[] => JSON.parse(JSON.stringify(patches))
  const shape = (label: string, mkBind: () => any, patches: Patch[], expected: (orig: any) => unknown, note = '') => {
    const dryBind = mkBind()
    const dry: any = applyPatchesToBind({ bindRef: dryBind, patches: fresh(patches), schema, allowKeys: null, snapshots: [], maxSnapshots: 3, dryRun: true })
    const liveBind = mkBind()
    const live: any = applyPatchesToBind({ bindRef: liveBind, patches: fresh(patches), schema, allowKeys: null, snapshots: [], maxSnapshots: 3 })
    const want = JSON.stringify(expected(mkBind()))
    const got = JSON.stringify(liveBind)
    assert(live.ok, `✓ ${label}:合法批次被接受${note}`, String(live.error ?? ''))
    assert(got === want, `✓ ${label}:落盘 == 期望终态${note}`, `落盘=${got} vs 期望=${want}`)
    assert(dry.ok && JSON.stringify(dry.clone) === got, `✓ ${label}:dryRun 预览 == 落盘${note}`, `预览=${JSON.stringify(dry.clone ?? null)}`)
  }
  const types = (b: any) => b.components.map((c: any) => c.type)
  const secs = (b: any) => b.sections.map((s: any) => `${s.name}[${s.blocks.map((x: any) => x.text).join(',')}]`)
  const keep = (o: any) => ({ components: o.components, sections: o.sections })

  shape('整体替换数组后删除一个', mk,
    [{ op: 'set', jsonPath: 'components', value: [comp('A'), comp('B'), comp('C')] }, { op: 'remove', jsonPath: 'components.0' }],
    (o) => ({ ...keep(o), components: [comp('B'), comp('C')] }), '(修前删掉了两个)')
  shape('整体替换数组后重排', mk,
    [{ op: 'set', jsonPath: 'components', value: [comp('A'), comp('B'), comp('C')] }, { op: 'move', jsonPath: 'components.0', value: 'components.2' }],
    (o) => ({ ...keep(o), components: [comp('B'), comp('C'), comp('A')] }), '(修前挪了两次)')
  shape('整体替换数组后追加', mk,
    [{ op: 'set', jsonPath: 'components', value: [comp('A')] }, { op: 'append', jsonPath: 'components', value: comp('N') }],
    (o) => ({ ...keep(o), components: [comp('A'), comp('N')] }), '(现状锁:同路径 append 早已跳过)')
  shape('整体替换元素后删除其内部一项', mk,
    [{ op: 'set', jsonPath: 'sections.0', value: sec('s0', ['a0', 'b0']) }, { op: 'remove', jsonPath: 'sections.0.blocks.0' }],
    (o) => ({ ...keep(o), sections: [sec('s0', ['b0']), o.sections[1]] }), '(修前落盘为 [])')
  shape('整体替换元素后向其内部数组追加', mk,
    [{ op: 'set', jsonPath: 'sections.0', value: sec('s0', ['a0']) }, { op: 'append', jsonPath: 'sections.0.blocks', value: { text: 'n' } }],
    (o) => ({ ...keep(o), sections: [sec('s0', ['a0', 'n']), o.sections[1]] }), '(修前落盘为 [a0,n,n])')
  shape('整体替换元素后把外部元素移入', mk,
    [{ op: 'set', jsonPath: 'sections.1', value: sec('s1', ['a1', 'b1']) }, { op: 'move', jsonPath: 'sections.0.blocks.0', value: 'sections.1.blocks' }],
    (o) => ({ ...keep(o), sections: [sec('s0', ['b0']), sec('s1', ['a1', 'b1', 'a0'])] }), '(修前 a0 重复)')
  shape('整体替换元素后把其内部元素移出', mk,
    [{ op: 'set', jsonPath: 'sections.0', value: sec('s0', ['a0', 'b0']) }, { op: 'move', jsonPath: 'sections.0.blocks.0', value: 'sections.1.blocks' }],
    (o) => ({ ...keep(o), sections: [sec('s0', ['b0']), sec('s1', ['a1', 'b1', 'a0'])] }), '(修前挪错了元素)')
  shape('追加的新元素内部再改动', mk,
    [{ op: 'append', jsonPath: 'sections', value: sec('sN', ['n0', 'n1']) }, { op: 'remove', jsonPath: 'sections.2.blocks.0' }],
    (o) => ({ ...keep(o), sections: [...o.sections, sec('sN', ['n1'])] }), '(修前落盘为 [])')
  shape('追加的新元素挪位后内部再改动', mk,
    [{ op: 'append', jsonPath: 'sections', value: sec('sN', ['n0', 'n1']) }, { op: 'move', jsonPath: 'sections.2', value: 'sections.0' }, { op: 'remove', jsonPath: 'sections.0.blocks.0' }],
    (o) => ({ ...keep(o), sections: [sec('sN', ['n1']), ...o.sections] }), '(修前落盘为 [])')
  shape('错位叠加', mk,
    [{ op: 'set', jsonPath: 'sections.1', value: sec('s1', ['a1']) }, { op: 'move', jsonPath: 'sections.0.blocks.0', value: 'sections.1.blocks' }, { op: 'remove', jsonPath: 'sections.0.blocks.0' }],
    (o) => ({ ...keep(o), sections: [sec('s0', []), sec('s1', ['a1', 'a0'])] }), '(修前 a0 重复)')
  shape('顺序相反时维持现状', mk,
    [{ op: 'remove', jsonPath: 'components.0' }, { op: 'set', jsonPath: 'components', value: [comp('Q')] }],
    (o) => ({ ...keep(o), components: [comp('Q')] }), '(现状锁)')
  shape('追加的新元素内部再重排与再追加', mk,
    [{ op: 'append', jsonPath: 'sections', value: sec('sN', ['n0', 'n1', 'n2']) }, { op: 'move', jsonPath: 'sections.2.blocks.0', value: 'sections.2.blocks.2' }, { op: 'append', jsonPath: 'sections.2.blocks', value: { text: 'n9' } }],
    (o) => ({ ...keep(o), sections: [...o.sections, sec('sN', ['n1', 'n2', 'n0', 'n9'])] }), '(修前落盘顺序全错)')
  shape('追加的新元素内部一项移到别的 section', mk,
    [{ op: 'append', jsonPath: 'sections', value: sec('sN', ['n0']) }, { op: 'move', jsonPath: 'sections.2.blocks.0', value: 'sections.1.blocks' }],
    (o) => ({ ...keep(o), sections: [o.sections[0], sec('s1', ['a1', 'b1', 'n0']), sec('sN', [])] }), '(修前 n0 落空)')
  shape('整体替换后改内部字段、再删前面的元素', mk,
    [{ op: 'set', jsonPath: 'components', value: [comp('A'), comp('B'), comp('C')] }, { op: 'set', jsonPath: 'components.2.title', value: 'X' }, { op: 'remove', jsonPath: 'components.0' }],
    (o) => ({ ...keep(o), components: [comp('B'), { type: 'C', title: 'X' }] }), '(修前凭空多出一个残缺元素)')
  shape('分块写:追加新组件带首段 code,再追加两段', mk,
    [{ op: 'append', jsonPath: 'components', value: comp('N', { code: 'A' }) }, { op: 'append', jsonPath: 'components.3.code', value: 'B' }, { op: 'append', jsonPath: 'components.3.code', value: 'C' }],
    (o) => ({ ...keep(o), components: [...o.components, { type: 'N', title: 'n', code: 'ABC' }] }), '(修前 code 落盘为 ABCBC)')
  shape('整体替换元素带 code 首段,再追加一段', mk,
    [{ op: 'set', jsonPath: 'components.1', value: comp('B', { code: 'A' }) }, { op: 'append', jsonPath: 'components.1.code', value: 'B' }],
    (o) => ({ ...keep(o), components: [o.components[0], { type: 'B', title: 'b', code: 'AB' }, o.components[2]] }), '(修前 code 落盘为 ABB)')
  shape('对照:set 叶子首段 + append 次段(既有分块写)', mk,
    [{ op: 'set', jsonPath: 'components.1.code', value: 'A' }, { op: 'append', jsonPath: 'components.1.code', value: 'B' }],
    (o) => ({ ...keep(o), components: [o.components[0], { ...o.components[1], code: 'AB' }, o.components[2]] }), '(现状锁)')
  shape('被移出的元素在移出之后又被改动', mk,
    [{ op: 'set', jsonPath: 'sections.0', value: sec('s0', ['a0', 'b0']) }, { op: 'move', jsonPath: 'sections.0.blocks.0', value: 'sections.1.blocks' }, { op: 'set', jsonPath: 'sections.1.blocks.2.text', value: 'Z' }],
    (o) => ({ ...keep(o), sections: [sec('s0', ['b0']), sec('s1', ['a1', 'b1', 'Z'])] }), '(半程重放插入的副本上照常重放)')
  shape('只删不插之后,源数组的后续追加照常', mk,
    [{ op: 'set', jsonPath: 'sections.1', value: sec('s1', ['a1']) }, { op: 'move', jsonPath: 'sections.0.blocks.0', value: 'sections.1.blocks' }, { op: 'append', jsonPath: 'sections.0.blocks', value: { text: 'n0' } }],
    (o) => ({ ...keep(o), sections: [sec('s0', ['b0', 'n0']), sec('s1', ['a1', 'a0'])] }), '')

  console.log('\n[fix-covered-patch-replay · 实施期并入的同族形态(加压差分撞见)]')

  shape('字符串追加的目标被其后的删除位移:片段仍落在那个元素上', mk,
    [{ op: 'append', jsonPath: 'components.2.type', value: '+x' }, { op: 'remove', jsonPath: 'components.1' }],
    (o) => ({ ...keep(o), components: [o.components[0], { ...o.components[2], type: 'C+x' }] }), '(修前:类型按终态原路径现判,字符串追加被当成数组追加,片段静默丢失)')
  shape('对照:叶子 set 之后同路径追加、目标再位移(set 的终值已含追加)', mk,
    [{ jsonPath: 'components.2.code', value: 'c' }, { op: 'append', jsonPath: 'components.2.code', value: '+x' }, { op: 'remove', jsonPath: 'components.1' }],
    (o) => ({ ...keep(o), components: [o.components[0], { ...o.components[2], code: 'c+x' }] }), '(现状锁)')
  shape('字符串追加的目标随元素挪位', mk,
    [{ op: 'append', jsonPath: 'components.0.type', value: 'q' }, { op: 'append', jsonPath: 'components.0.type', value: '+x' }, { op: 'move', jsonPath: 'components.0', value: 'components.2' }],
    (o) => ({ ...keep(o), components: [o.components[1], o.components[2], { ...o.components[0], type: 'Aq+x' }] }), '(现状锁;终值按锚读:叶子此刻的真实位置)')
  shape('merge 的原始值键之后再追加', mk,
    [{ op: 'merge', jsonPath: 'sections.0', value: { name: 'n' } }, { op: 'append', jsonPath: 'sections.0.name', value: '+x' }],
    (o) => ({ ...keep(o), sections: [{ ...o.sections[0], name: 'n+x' }, o.sections[1]] }), '(修前落盘为 n+xx:merge 的键是终值,追加又放了一遍)')
  shape('同一个叶子上连续两次追加', mk,
    [{ op: 'append', jsonPath: 'components.0.type', value: '+a' }, { op: 'append', jsonPath: 'components.0.type', value: '+b' }],
    (o) => ({ ...keep(o), components: [{ ...o.components[0], type: 'A+a+b' }, ...o.components.slice(1)] }), '(回归保护:追加不带终值,槽位规则不能把它吞掉)')
  shape('merge 的目标随后被整体替换:不误拒', mk,
    [{ op: 'merge', jsonPath: 'sections.1', value: { name: 'g' } }, { jsonPath: 'sections', value: [sec('Z', ['z0'])] }],
    (o) => ({ ...keep(o), sections: [sec('Z', ['z0'])] }), '(修前:按原路径从终态读 merge 的键取到空,合法批次被判 SCHEMA_INVALID)')
  shape('set 的目标随后被整体替换:不误拒', mk,
    [{ jsonPath: 'sections.1.name', value: 'q' }, { jsonPath: 'sections', value: [sec('Z', ['z0'])] }],
    (o) => ({ ...keep(o), sections: [sec('Z', ['z0'])] }), '(同上)')
  shape('整体替换某个元素之后再改它的内部字段', mk,
    [{ jsonPath: 'components.1', value: comp('B') }, { jsonPath: 'components.1.title', value: 'X' }],
    (o) => ({ ...keep(o), components: [o.components[0], { type: 'B', title: 'X' }, o.components[2]] }), '(元素级的整体替换同样是终值来源)')
  shape('追加的元素被挪走之后,原数组再追加', mk,
    [{ jsonPath: 'sections.0', value: sec('s0', ['a0']) }, { op: 'append', jsonPath: 'sections.0.blocks', value: { text: 'n0' } }, { op: 'move', jsonPath: 'sections.0.blocks.1', value: 'sections.1.blocks' }, { op: 'append', jsonPath: 'sections.0.blocks', value: { text: 'n1' } }],
    (o) => ({ ...keep(o), sections: [sec('s0', ['a0', 'n1']), sec('s1', ['a1', 'b1', 'n0'])] }), '(只插不删的快照是 move 那一刻的元素;之后的追加照常)')
  shape('字符串追加的片段在叶子被删之后(无终值可校验)', mk,
    [{ op: 'append', jsonPath: 'components.0.type', value: '+a' }, { op: 'remove', jsonPath: 'components.0.type' }],
    (o) => ({ ...keep(o), components: [{ title: 'a' }, ...o.components.slice(1)] }), '(叶子随后被本批删除:追加照常重放,删除把它带走;现状锁)')

  console.log('\n[fix-covered-patch-replay · dryRun 预览不泄露内部字段]')
  {
    const schemaP = z.object({ title: z.string().optional(), components: z.array(z.object({ name: z.string(), code: z.string() })) })
    const bindP: any = {
      title: 't',
      components: [{ name: 'a', code: '<p>a</p>', __pgId: 'c_secret', __pgNotes: ['内部笔记'] }, { name: 'b', code: '<p>b</p>', __pgId: 'c_other' }],
    }
    const tools: any = Object.fromEntries(createDataOps({ schema: schemaP, bind: bindP, description: 'd' }, { pgIdPaths: ['components'] }).map((t) => [t.name, t]))
    const leaked = (r: string) => (/__pgId/.test(r) ? '__pgId ' : '') + (/__pgNotes/.test(r) ? '__pgNotes' : '')
    const dryEdit = await tools.write.invoke({ patch: { op: 'set', jsonPath: 'components.0.code', value: '<p>new</p>' }, dryRun: true })
    assert(/dryRun\(edit\)/.test(dryEdit) && leaked(dryEdit) === '', '✓ dryRun(edit) 预览不含 __pg* 内部字段', `${leaked(dryEdit)}| ${dryEdit.slice(0, 120)}`)
    const dryDel = await tools.write.invoke({ patch: { jsonPath: 'components.0' }, del: true, dryRun: true })
    assert(/dryRun\(delete\)/.test(dryDel) && leaked(dryDel) === '', '✓ dryRun(delete) 预览不含 __pg* 内部字段', `${leaked(dryDel)}| ${dryDel.slice(0, 120)}`)
    const drySet = await tools.write.invoke({ value: { title: 't2' }, dryRun: true })  // 整体 set 的合并语义:预览里带着没传的 components
    assert(/dryRun\(set\)/.test(drySet) && leaked(drySet) === '', '✓ dryRun(set) 预览不含 __pg* 内部字段', `${leaked(drySet)}| ${drySet.slice(0, 120)}`)
    // 对照:成功回执早已脱敏;dryRun 不改数据,内部字段仍在
    const ok = await tools.write.invoke({ patch: { op: 'set', jsonPath: 'components.0.code', value: '<p>new</p>' } })
    assert(leaked(ok) === '', '✓ 成功回执不含 __pg* 内部字段(现状锁)', `${leaked(ok)}| ${ok.slice(0, 120)}`)
    assert(bindP.components[0].__pgId === 'c_secret' && Array.isArray(bindP.components[0].__pgNotes) && bindP.components[1].__pgId === 'c_other', '✓ dryRun 与真实写入之后,数据里的内部字段仍在')
  }

  console.log('\n[fix-covered-patch-replay · 随机批差分:预览 == 落盘 == 参考实现]')
  {
    let seed = 20261226
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    const intn = (n: number) => Math.floor(rnd() * n)
    const total = 800
    let bad = 0, firstBad = ''
    for (let b = 0; b < total; b++) {
      const ref: any = mk()
      const patches: Patch[] = []
      for (let k = 2 + intn(5); k > 0; k--) {
        const S = ref.sections.length
        const C = ref.components.length
        const kind = intn(16)
        // 候选操作的前提不满足(比如要删的数组已空)就落回「整体替换一个组件元素」—— 它永远有效
        let p: Patch | undefined
        if (kind === 0 && C) { p = { jsonPath: `components.${intn(C)}.title`, value: `t${b}_${k}` } }
        else if (kind === 1 && C) { p = { op: 'remove', jsonPath: `components.${intn(C)}` } }
        else if (kind === 2 && C) {
          // 数组本身 = 追加 / 下标 = 插入(含越界 → clamp 到末尾)
          p = { op: 'move', jsonPath: `components.${intn(C)}`, value: intn(3) === 0 ? 'components' : `components.${intn(C + 2)}` }
        } else if (kind === 3) { p = { jsonPath: 'components', value: Array.from({ length: 1 + intn(4) }, (_, j) => comp(`K${b}_${k}_${j}`)) } }  // 整体替换数组
        else if (kind === 4) { p = { op: 'append', jsonPath: 'components', value: comp(`N${b}_${k}`) } }
        else if (kind === 5 && C) { p = { op: 'append', jsonPath: `components.${intn(C)}.type`, value: `+${b}_${k}` } }  // 字符串追加
        else if (kind === 6 && S) { p = { jsonPath: `sections.${intn(S)}`, value: sec(`X${b}_${k}`, Array.from({ length: 1 + intn(3) }, (_, j) => `x${j}`)) } }  // 整体替换元素
        else if (kind === 7 && S) { p = { jsonPath: `sections.${intn(S)}.blocks`, value: sec('q', Array.from({ length: 1 + intn(3) }, (_, j) => `y${b}_${k}_${j}`)).blocks } }  // 整体替换其内部数组
        else if (kind === 8 && S) {
          const K = intn(S)
          if (ref.sections[K].blocks.length) p = { op: 'remove', jsonPath: `sections.${K}.blocks.${intn(ref.sections[K].blocks.length)}` }
        } else if (kind === 9 && S) { p = { op: 'append', jsonPath: `sections.${intn(S)}.blocks`, value: { text: `n${b}_${k}` } } }
        else if (kind === 10 && S) {
          // 嵌套数组之间移动:同数组重排 / 跨 section(跨边界)/ 追加到别的数组
          const K = intn(S)
          if (ref.sections[K].blocks.length) {
            const J = intn(S)
            const r = intn(3)
            p = { op: 'move', jsonPath: `sections.${K}.blocks.${intn(ref.sections[K].blocks.length)}`, value: r === 0 ? `sections.${J}.blocks` : `sections.${J}.blocks.${intn(ref.sections[J].blocks.length + 2)}` }
          }
        } else if (kind === 11 && S) { p = { op: 'move', jsonPath: `sections.${intn(S)}`, value: intn(2) === 0 ? 'sections' : `sections.${intn(S + 2)}` } }  // 整个 section 挪位
        else if (kind === 12 && S) { p = { jsonPath: `sections.${intn(S)}.name`, value: `m${b}_${k}` } }
        else if (kind === 13 && S) { p = { op: 'merge', jsonPath: `sections.${intn(S)}`, value: { name: `g${b}_${k}` } } }
        else if (kind === 14) { p = { op: 'append', jsonPath: 'sections', value: sec(`W${b}_${k}`, Array.from({ length: intn(3) }, (_, j) => `w${j}`)) } }
        p ??= { jsonPath: `components.${C ? intn(C) : 0}`, value: comp(`E${b}_${k}`) }  // 整体替换元素(兜底)
        refApply(ref, [p])  // 生成即应用到参考副本,保证下一条 patch 的路径在那一刻有效
        patches.push(p)
      }
      const dryBind = mk()
      const dry: any = applyPatchesToBind({ bindRef: dryBind, patches: fresh(patches), schema, allowKeys: null, snapshots: [], maxSnapshots: 3, dryRun: true })
      const liveBind = mk()
      const live: any = applyPatchesToBind({ bindRef: liveBind, patches: fresh(patches), schema, allowKeys: null, snapshots: [], maxSnapshots: 3 })
      const want = JSON.stringify(ref)
      if (!dry.ok || !live.ok || JSON.stringify(dry.clone) !== want || JSON.stringify(liveBind) !== want) {
        bad++
        if (!firstBad) firstBad = `${JSON.stringify(patches)}\n       参考=${want}\n       预览=${dry.ok ? JSON.stringify(dry.clone) : '拒绝:' + String(dry.error).slice(0, 80)}\n       落盘=${live.ok ? JSON.stringify(liveBind) : '拒绝:' + String(live.error).slice(0, 80)}`
      }
    }
    assert(bad === 0, `✓ 随机批差分:${total} 批「预览 == 落盘 == 参考」(整体替换 / 嵌套数组 / 跨边界移动 / 字符串追加)`, `${bad} 批不一致,首个:${firstBad.slice(0, 700)}`)
  }
}
