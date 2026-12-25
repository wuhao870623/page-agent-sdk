/**
 * sec-142:fix-silent-data-loss ① 同批 patches 位移(batched-patch-write)
 * - set/merge 目标被其后 remove/move 位移 → 校验与写回必须针对目标元素的最终位置
 * - 目标在批内随后被删 → 该条跳过
 * - dryRun 预览与实际落盘一致
 * 来源:评审报告 #3,复现 repro/dataops-write/r1-displace.ts、r1b-move.ts(r1b = set 前 move 后的错误形态)
 * - fix-silent-data-loss-followups ①(评审跟进):静态重基算错的形态 + 随机批差分门禁(design D2)
 */
import { z } from 'zod'
import { applyPatchesToBind, createDataOps } from '../../tools/dataOps'
import { moveByPath } from '../../tools/jsonUtils'
import type { TestCtx } from './_ctx'

type Patch = { op?: 'set' | 'merge' | 'remove' | 'move' | 'append'; jsonPath?: string; value?: unknown }

const schema = z.object({
  title: z.string(),
  components: z.array(z.object({ type: z.string(), title: z.string(), props: z.object({ trackId: z.string().optional() }) })),
})
const mkBind = () => ({
  title: 'p',
  components: [
    { type: 'a', title: 't0', props: {} },
    { type: 'b', title: 't1', props: {} },
    { type: 'c', title: 't2', props: {} },
  ],
})
const mkBind5 = () => ({
  title: 'p',
  components: [
    { type: 'a', title: 't0', props: {} }, { type: 'b', title: 't1', props: {} }, { type: 'c', title: 't2', props: {} },
    { type: 'd', title: 't3', props: {} }, { type: 'e', title: 't4', props: {} },
  ],
})
/** n 个元素 `c0…c(n-1)`,标题 `t0…`(两位数下标形态用) */
const mkN = (n: number) => ({
  title: 'p',
  components: Array.from({ length: n }, (_, i) => ({ type: `c${i}`, title: `t${i}`, props: {} })),
})
const byName = (tools: any[]) => Object.fromEntries(tools.map((t) => [t.name, t])) as Record<string, any>

/** 驱动一次 write(dryRun 可选),返回 { dryPreview, result, err } */
async function runWrite(tools: Record<string, any>, patches: any[], dryRun = false) {
  try {
    const result = await tools.write.invoke({ patches, ...(dryRun ? { dryRun: true } : {}) })
    return { result, err: undefined as unknown }
  } catch (e) { return { result: '', err: e } }
}

/**
 * 函数级一致性(design D8):dryRun 返回的 clone 与真实写回后的 bind 深比较 —— 不经回执里被截断的字符串。
 * 返回 same = 两侧都成功且相等(应拒的批次两侧同样被拒时 same 也为 true,由调用方另看 live.ok)。
 */
function previewVsLive<T>(mk: () => T, patches: Patch[]) {
  const dryBind = mk()
  const dry = applyPatchesToBind({ bindRef: dryBind as any, patches, schema: schema as any, allowKeys: null, snapshots: [], maxSnapshots: 3, dryRun: true })
  const liveBind = mk()
  const live = applyPatchesToBind({ bindRef: liveBind as any, patches, schema: schema as any, allowKeys: null, snapshots: [], maxSnapshots: 3 })
  const same = dry.ok && live.ok && JSON.stringify((dry as any).clone) === JSON.stringify(liveBind)
  return { dry: dry as any, live: live as any, liveBind, same: !!same }
}

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  console.log('\n[fix-silent-data-loss · 同批 patches 位移(batched-patch-write)]')

  // 场景「先改后删」(规格):set components.1.title + remove components.0 → [{b,NEW},{c}]
  {
    const bind = mkBind()
    const tools = byName(createDataOps({ schema, bind } as any))
    await runWrite(tools, [
      { op: 'set', jsonPath: 'components.1.title', value: 'NEW' },
      { op: 'remove', jsonPath: 'components.0' },
    ])
    const titles = bind.components.map((c: any) => c.title)
    assert(JSON.stringify(titles) === '["NEW","t2"]', '✓ 先改后删:NEW 落在被改的那个元素上(修前兄弟被覆盖为 t2)', JSON.stringify(titles))
    assert(bind.components[0]?.type === 'b' && bind.components[1]?.type === 'c', '✓ 先改后删:元素身份正确(b 留下、c 原样)')
  }

  // 场景「先合并后删」(规格):merge components.1.props + remove components.0 → [{b,props.k},{c}] 且 c.props 不变
  {
    const bind = mkBind()
    const tools = byName(createDataOps({ schema, bind } as any))
    await runWrite(tools, [
      { op: 'merge', jsonPath: 'components.1.props', value: { trackId: 'NEW-ID' } },
      { op: 'remove', jsonPath: 'components.0' },
    ])
    assert(bind.components[0]?.props?.trackId === 'NEW-ID', '✓ 先合并后删:merge 落在目标元素(修前静默丢失)', JSON.stringify(bind.components[0]?.props))
    assert(bind.components[1]?.props?.trackId === undefined, '✓ 先合并后删:兄弟元素的 props 未被覆盖')
  }

  // 场景「先改后移」(规格):[a..e] set components.2.title=X + move components.0→components.4 → [b,{c,X},d,e,a]
  {
    const bind = mkBind5()
    const tools = byName(createDataOps({ schema, bind } as any))
    await runWrite(tools, [
      { op: 'set', jsonPath: 'components.2.title', value: 'X' },
      { op: 'move', jsonPath: 'components.0', value: 'components.4' },
    ])
    const titles = bind.components.map((c: any) => c.title)
    assert(JSON.stringify(titles) === '["t1","X","t3","t4","t0"]', '✓ 先改后移:X 落在 c 上且 a 移到末尾(修前 c 被 d 覆盖)', JSON.stringify(titles))
  }

  // 场景「非法值仍被拒」(规格):set components.1.title=123 + remove components.0 → SCHEMA_INVALID、数据不变
  {
    const bind = mkBind()
    const tools = byName(createDataOps({ schema, bind } as any))
    const { result } = await runWrite(tools, [
      { op: 'set', jsonPath: 'components.1.title', value: 123 },
      { op: 'remove', jsonPath: 'components.0' },
    ])
    // write 被拒不抛异常:返回 ERROR: 结构串(status=error 由 harness 计)
    assert(/SCHEMA_INVALID/.test(result), '✓ 非法值 + 位移:仍被判 SCHEMA_INVALID(修前取到兄弟合法值而放行)')
    assert(JSON.stringify(bind.components.map((c: any) => c.title)) === '["t0","t1","t2"]', '✓ 拒绝后数据不变')
  }

  // 场景「目标在批内随后被删 → 该条跳过」:脏兄弟变体(评审跟进 C-4)—— 兄弟 b 的 title 是脏值 123,
  // 按「终态原路径」或「位移后的兄弟」取值都会读到 123 而误拒;按元素身份取值则目标已删 → 跳过
  {
    const bind: any = mkBind()
    bind.components[1].title = 123
    const r = previewVsLive(() => bind, [
      { op: 'set', jsonPath: 'components.0.title', value: 'NEW' },
      { op: 'remove', jsonPath: 'components.0' },
    ])
    assert(r.live.ok, '✓ 目标随后被删:set 被跳过、不因脏兄弟误报 SCHEMA_INVALID')
    assert(r.same && r.liveBind.components.length === 2 && r.liveBind.components[0]?.type === 'b', '✓ 目标元素已删除', JSON.stringify(r.liveBind.components.map((c: any) => c.type)))
    // merge 键随元素被删 → 同样跳过
    const bind2: any = mkBind()
    bind2.components[1].props.trackId = 123
    const r2 = previewVsLive(() => bind2, [
      { op: 'merge', jsonPath: 'components.0.props', value: { trackId: 'X' } },
      { op: 'remove', jsonPath: 'components.0' },
    ])
    assert(r2.live.ok && r2.liveBind.components.length === 2, '✓ 目标随后被删:merge 被跳过、不因脏兄弟误拒')
  }

  // 场景「dryRun 与落盘一致」(规格):同一批先 dryRun 再真写,预览终态 == 落盘终态
  {
    const bindA = mkBind5()
    const toolsA = byName(createDataOps({ schema, bind: bindA } as any))
    const patches = [
      { op: 'set', jsonPath: 'components.2.title', value: 'X' },
      { op: 'move', jsonPath: 'components.0', value: 'components.4' },
    ]
    const dry = await runWrite(toolsA, patches, true)
    // dryRun 不改 bind:预览终态在返回串的「预览结果:…未实际写入」里
    const previewJson = ((dry.result.match(/预览结果:(.*)。未实际写入/) ?? [])[1] ?? '')
    let preview = ''
    try { preview = JSON.stringify(JSON.parse(previewJson).components.map((c: any) => c.title)) } catch { preview = previewJson.slice(0, 60) }
    const bindB = mkBind5()
    const toolsB = byName(createDataOps({ schema, bind: bindB } as any))
    await runWrite(toolsB, patches)
    const final = JSON.stringify(bindB.components.map((c: any) => c.title))
    assert(preview === final && preview === '["t1","X","t3","t4","t0"]', '✓ dryRun 预览与落盘终态一致', `${preview} vs ${final}`)
  }

  // 对照「顺序正确」(回归保护):remove 先、set 后 → 本就正确
  {
    const bind = mkBind()
    const tools = byName(createDataOps({ schema, bind } as any))
    await runWrite(tools, [
      { op: 'remove', jsonPath: 'components.0' },
      { op: 'set', jsonPath: 'components.1.title', value: 'NEW' },
    ])
    assert(bind.components[1]?.title === 'NEW' && bind.components.length === 2, '✓ 对照:remove 在前 set 在后,行为不变')
  }

  // 对照「同批 set+append 同路径」(e2e ⑧ 家族,setCoveredJps):行为不变
  {
    const bind = mkBind()
    const tools = byName(createDataOps({ schema, bind } as any))
    const { err } = await runWrite(tools, [
      { op: 'set', jsonPath: 'components.1', value: { type: 'b', title: 't1', props: {} } },
      { op: 'remove', jsonPath: 'components.0' },
    ])
    assert(!err && bind.components[0]?.title === 't1' && bind.components[0]?.type === 'b', '✓ 对照:整元素 set + 前删,落盘正确', JSON.stringify(bind.components.map((c: any) => c.title)))
  }

  console.log('\n[fix-silent-data-loss-followups · 静态重基算错的形态(元素身份锚定)]')

  /** 形态用例:期望终态 = 落盘,且 dryRun 预览 == 落盘(逐元素整体深比较,兄弟任何字段被改都算错) */
  const shape = (label: string, mk: () => any, patches: Patch[], expected: (orig: any) => unknown) => {
    const r = previewVsLive(mk, patches)
    const want = JSON.stringify(expected(mk()))
    const got = JSON.stringify(r.liveBind.components)
    assert(r.live.ok, `✓ ${label}:合法批次被接受`, String(r.live.error ?? ''))
    assert(got === want, `✓ ${label}:落盘正确(目标得到请求值、其余元素未被改动)`, `${got} vs ${want}`)
    assert(r.same, `✓ ${label}:dryRun 预览与落盘一致`)
  }
  const pick = (orig: any, type: string, over: Record<string, unknown> = {}) => ({ ...orig.components.find((c: any) => c.type === type), ...over })

  shape('目标自身后移(同数组下标)', mkBind5,
    [{ op: 'set', jsonPath: 'components.1.title', value: 'X' }, { op: 'move', jsonPath: 'components.1', value: 'components.3' }],
    (o) => [pick(o, 'a'), pick(o, 'c'), pick(o, 'd'), pick(o, 'b', { title: 'X' }), pick(o, 'e')])
  shape('目标追加到数组末尾', mkBind,
    [{ op: 'set', jsonPath: 'components.1.title', value: 'X' }, { op: 'move', jsonPath: 'components.1', value: 'components' }],
    (o) => [pick(o, 'a'), pick(o, 'c'), pick(o, 'b', { title: 'X' })])
  shape('目标移到越界下标(必填字段)', mkBind,
    [{ op: 'set', jsonPath: 'components.1.title', value: 'X' }, { op: 'move', jsonPath: 'components.1', value: 'components.9' }],
    (o) => [pick(o, 'a'), pick(o, 'c'), pick(o, 'b', { title: 'X' })])
  shape('目标移到越界下标(可选字段不被抹)', mkBind,
    [{ op: 'set', jsonPath: 'components.1.props.trackId', value: 'X' }, { op: 'move', jsonPath: 'components.1', value: 'components.9' }],
    (o) => [pick(o, 'a'), pick(o, 'c'), pick(o, 'b', { props: { trackId: 'X' } })])
  shape('两位数下标的兄弟位移', () => mkN(12),
    [{ op: 'set', jsonPath: 'components.5.title', value: 'X' }, { op: 'move', jsonPath: 'components.2', value: 'components.10' }],
    (o) => [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 2, 11].map((i) => pick(o, `c${i}`, i === 5 ? { title: 'X' } : {})))
  shape('两位数的目标下标', () => mkN(13),
    [{ op: 'set', jsonPath: 'components.11.title', value: 'X' }, { op: 'move', jsonPath: 'components.2', value: 'components.5' }],
    (o) => [0, 1, 3, 4, 5, 2, 6, 7, 8, 9, 10, 11, 12].map((i) => pick(o, `c${i}`, i === 11 ? { title: 'X' } : {})))
  shape('merge 键随元素追加到末尾', mkBind,
    [{ op: 'merge', jsonPath: 'components.1.props', value: { trackId: 'X' } }, { op: 'move', jsonPath: 'components.1', value: 'components' }],
    (o) => [pick(o, 'a'), pick(o, 'c'), pick(o, 'b', { props: { trackId: 'X' } })])
  shape('merge 键随元素自身后移', mkBind5,
    [{ op: 'merge', jsonPath: 'components.1.props', value: { trackId: 'X' } }, { op: 'move', jsonPath: 'components.1', value: 'components.3' }],
    (o) => [pick(o, 'a'), pick(o, 'c'), pick(o, 'd'), pick(o, 'b', { props: { trackId: 'X' } }), pick(o, 'e')])
  // 现状锁:非法值 + 目标自身后移仍被拒(由 move 的元素校验兜住)
  {
    const r = previewVsLive(mkBind5, [{ op: 'set', jsonPath: 'components.1.title', value: 123 }, { op: 'move', jsonPath: 'components.1', value: 'components.3' }])
    assert(!r.live.ok && /SCHEMA_INVALID/.test(String(r.live.error)) && JSON.stringify(r.liveBind.components.map((c: any) => c.title)) === '["t0","t1","t2","t3","t4"]', '✓ 位移形态下的非法值仍被拒、数据不变')
  }

  // 对象的类数字键(record)不是数组下标:评审探针 A/p7 —— 修后被误拒 / 兄弟键的值被写进来
  {
    const schemaR = z.object({ counts: z.record(z.string(), z.object({ v: z.string() })) })
    const mkR = () => ({ counts: { 0: { v: 'a' }, 1: { v: 'b' }, 2: { v: 'c' } } })
    const runR = (patches: Patch[]) => {
      const dryBind: any = mkR()
      const dry = applyPatchesToBind({ bindRef: dryBind, patches, schema: schemaR, allowKeys: null, snapshots: [], maxSnapshots: 3, dryRun: true })
      const liveBind: any = mkR()
      const live = applyPatchesToBind({ bindRef: liveBind, patches, schema: schemaR, allowKeys: null, snapshots: [], maxSnapshots: 3 })
      return { dry: dry as any, live: live as any, liveBind }
    }
    const a = runR([{ op: 'set', jsonPath: 'counts.2.v', value: 'X' }, { op: 'remove', jsonPath: 'counts.0' }])
    assert(a.live.ok && JSON.stringify(a.liveBind.counts) === '{"1":{"v":"b"},"2":{"v":"X"}}', '✓ record 类数字键:set 不因兄弟键被删而位移(修后被拒)', JSON.stringify([a.live.error, a.liveBind.counts]))
    const b = runR([{ op: 'set', jsonPath: 'counts.1.v', value: 'X' }, { op: 'remove', jsonPath: 'counts.0' }])
    assert(b.live.ok && JSON.stringify(b.liveBind.counts) === '{"1":{"v":"X"},"2":{"v":"c"}}', '✓ record 类数字键:写在自己的键上(修前写成兄弟键的值)', JSON.stringify(b.liveBind.counts))
    const c = runR([{ op: 'merge', jsonPath: 'counts.2', value: { v: 'X' } }, { op: 'remove', jsonPath: 'counts.0' }])
    assert(c.live.ok && JSON.stringify(c.liveBind.counts) === '{"1":{"v":"b"},"2":{"v":"X"}}', '✓ record 类数字键:merge 同款', JSON.stringify(c.liveBind.counts))
  }

  // 祖先被 move(嵌套数组):design 承诺五形态里未落地的两种之一
  {
    const schemaS = z.object({ sections: z.array(z.object({ name: z.string(), blocks: z.array(z.object({ type: z.string(), text: z.string() })) })) })
    const mkS = () => ({ sections: [0, 1, 2, 3].map((s) => ({ name: `s${s}`, blocks: [0, 1].map((b) => ({ type: 'p', text: `s${s}b${b}` })) })) })
    const patches: Patch[] = [{ op: 'set', jsonPath: 'sections.1.blocks.0.text', value: 'X' }, { op: 'move', jsonPath: 'sections.1', value: 'sections.3' }]
    const dryBind: any = mkS()
    const dry = applyPatchesToBind({ bindRef: dryBind, patches, schema: schemaS, allowKeys: null, snapshots: [], maxSnapshots: 3, dryRun: true })
    const liveBind: any = mkS()
    const live = applyPatchesToBind({ bindRef: liveBind, patches, schema: schemaS, allowKeys: null, snapshots: [], maxSnapshots: 3 })
    const want = JSON.stringify([['s0', 's0b0', 's0b1'], ['s2', 's2b0', 's2b1'], ['s3', 's3b0', 's3b1'], ['s1', 'X', 's1b1']])
    const got = JSON.stringify(liveBind.sections.map((s: any) => [s.name, s.blocks[0].text, s.blocks[1].text]))
    assert(live.ok && got === want, '✓ 祖先后移:改到的是自己祖先下的那块(修前写入兄弟 section 的块)', got)
    assert(JSON.stringify((dry as any).clone) === JSON.stringify(liveBind), '✓ 祖先后移:dryRun 预览与落盘一致')
    // 内层嵌套数组:改内层元素 + 删内层前位 + 外层兄弟前移,两层位移叠加
    const p2: Patch[] = [{ op: 'set', jsonPath: 'sections.2.blocks.1.text', value: 'Y' }, { op: 'remove', jsonPath: 'sections.2.blocks.0' }, { op: 'move', jsonPath: 'sections.0', value: 'sections.3' }]
    const live2: any = mkS()
    const r2 = applyPatchesToBind({ bindRef: live2, patches: p2, schema: schemaS, allowKeys: null, snapshots: [], maxSnapshots: 3 })
    const want2 = JSON.stringify([['s1', 's1b0', 's1b1'], ['s2', 'Y'], ['s3', 's3b0', 's3b1'], ['s0', 's0b0', 's0b1']])
    const got2 = JSON.stringify(live2.sections.map((s: any) => [s.name, ...s.blocks.map((b: any) => b.text)]))
    assert((r2 as any).ok && got2 === want2, '✓ 嵌套数组两层位移叠加:落盘正确', got2)
  }

  // 随机批差分门禁(design D2):固定 seed,每批断言 dryRun 预览 == 落盘 == 参考模型(逐元素:没被写到的字段保持原值)
  {
    let seed = 20261225
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    const intn = (n: number) => Math.floor(rnd() * n)
    const total = 400
    let bad = 0, firstBad = ''
    for (let b = 0; b < total; b++) {
      const n = 12 + intn(3)  // 12–14 个元素:保证出现两位数下标
      const mk = () => ({ title: 'p', components: Array.from({ length: n }, (_, i) => ({ type: `c${i}`, title: `t${i}`, props: {} })) })
      const patches: Patch[] = []
      const ref = mk().components.map((c) => ({ ...c, props: { ...c.props } }))  // 参考模型:按语义直接改
      for (let k = 2 + intn(4); k > 0; k--) {
        const len = ref.length
        const i = intn(len)
        const kind = intn(10)
        if (kind <= 3) { const v = `S${b}_${k}`; patches.push({ op: 'set', jsonPath: `components.${i}.title`, value: v }); ref[i].title = v }
        else if (kind <= 5) { const v = `M${b}_${k}`; patches.push({ op: 'merge', jsonPath: `components.${i}.props`, value: { trackId: v } }); ref[i].props.trackId = v }
        else if (kind <= 7) { patches.push({ op: 'remove', jsonPath: `components.${i}` }); ref.splice(i, 1) }
        else {
          const form = intn(3)  // 0 = 数组本身(追加)/ 其余 = 下标(含越界 → clamp 到末尾)
          const to = form === 0 ? 'components' : `components.${intn(len + 3)}`
          patches.push({ op: 'move', jsonPath: `components.${i}`, value: to })
          const [e] = ref.splice(i, 1)  // moveByPath:先删后插,目标下标按移除后的数组解释
          if (form === 0) ref.push(e)
          else ref.splice(Math.min(Number(to.slice('components.'.length)), ref.length), 0, e)
        }
      }
      const r = previewVsLive(mk, patches)
      const got = JSON.stringify(r.liveBind.components)
      const want = JSON.stringify(ref)
      if (!r.live.ok || !r.same || got !== want) { bad++; if (!firstBad) firstBad = JSON.stringify(patches) }
    }
    assert(bad === 0, `✓ 随机批差分:${total} 批「预览 == 落盘 == 参考模型」(评审探针口径:修前 125 批、静态重基修后 23 批不一致)`, `${bad} 批不一致,首个:${firstBad}`)
  }

  // moveByPath 的落点出参(公共导出,加法):锚的维护靠它拿 move 的实际落点,不在别处复述移动语义
  {
    const mkM = () => ({ a: ['x', 'y', 'z'], b: ['p'] })
    const l = { index: -1 }
    const r1 = moveByPath(mkM(), 'a.1', 'a', l)
    assert(r1 === null && l.index === 2, '✓ moveByPath 落点:目标是数组本身(追加)→ 末位下标', String(l.index))
    l.index = -1
    moveByPath(mkM(), 'a.1', 'a.0', l)
    assert(l.index === 0, '✓ moveByPath 落点:目标是下标 → 插入位置', String(l.index))
    l.index = -1
    moveByPath(mkM(), 'a.1', 'a.99', l)
    assert(l.index === 2, '✓ moveByPath 落点:越界下标 → clamp 后的实际位置', String(l.index))
    l.index = -1
    moveByPath(mkM(), 'a.1', 'b', l)
    assert(l.index === 1, '✓ moveByPath 落点:跨数组追加 → 目标数组的末位', String(l.index))
    l.index = -1
    const auto: any = { a: ['x', 'y'], s: {} }
    moveByPath(auto, 'a.0', 's.kids', l)
    assert(l.index === 0 && Array.isArray(auto.s.kids), '✓ moveByPath 落点:自动建的容器 → 首位', JSON.stringify(auto.s))
    l.index = -7
    const err = moveByPath(mkM(), 'a.9', 'a.0', l)   // 源下标越界(不存在的键反而是合法的「自动建容器」目标)
    assert(typeof err === 'string' && l.index === -7, '✓ moveByPath 落点:失败时不写出参', `${err} / ${l.index}`)
  }

  console.log('\n[fix-silent-data-loss-followups · __pgId 跟随元素 / append 回执索引]')

  // __pgId 跟随元素本身(design D3):批内有位移时,「全部写回之后按位置回填」会把 id 配给别的元素 ——
  // 整体替换的元素拿到被删元素的 id、追加的新元素拿到被删元素的 id、甚至与现存元素重复
  {
    const mkPg = async (n: number) => {
      const bind: any = mkN(n)
      const tools = byName(createDataOps({ schema, bind } as any, { pgIdPaths: ['components'] } as any))
      await tools.write.invoke({ patches: [{ op: 'set', jsonPath: 'title', value: 'p' }] })  // 触发一次注入,拿到初始 id
      return { bind, tools, ids: bind.components.map((c: any) => c.__pgId) as string[] }
    }
    const unique = (bind: any) => new Set(bind.components.map((c: any) => c.__pgId)).size === bind.components.length
    const idsOf = (bind: any) => JSON.stringify(bind.components.map((c: any) => `${c.type}:${c.__pgId}`))
    { // 整体替换后前删:改动元素继承被替换者(c1)的 id,而不是前移到同下标的 c0
      const { bind, tools, ids } = await mkPg(3)
      await runWrite(tools, [{ op: 'set', jsonPath: 'components.1', value: { type: 'c1', title: 'NEW', props: {} } }, { op: 'remove', jsonPath: 'components.0' }])
      assert(bind.components[0]?.__pgId === ids[1] && bind.components[1]?.__pgId === ids[2] && unique(bind), '✓ __pgId 跟随元素:整体替换 + 前删,继承被替换者的 id(修前拿到被删元素的 id)', idsOf(bind))
    }
    { // 删末位 + 追加:新元素拿新 id(修前拿到被删元素的 id → 下次委派会检出别人的旧代码)
      const { bind, tools, ids } = await mkPg(3)
      await runWrite(tools, [{ op: 'remove', jsonPath: 'components.2' }, { op: 'append', jsonPath: 'components', value: { type: 'new', title: 'N', props: {} } }])
      assert(bind.components[2]?.type === 'new' && !!bind.components[2]?.__pgId && !ids.includes(bind.components[2].__pgId) && unique(bind), '✓ __pgId 跟随元素:删末位 + 追加,新元素拿新 id', idsOf(bind))
    }
    { // 前删 + 追加:新元素的 id 不与现存元素重复
      const { bind, tools, ids } = await mkPg(3)
      await runWrite(tools, [{ op: 'remove', jsonPath: 'components.0' }, { op: 'append', jsonPath: 'components', value: { type: 'new', title: 'N', props: {} } }])
      assert(unique(bind) && !ids.includes(bind.components[2]?.__pgId), '✓ __pgId 跟随元素:前删 + 追加,不与现存元素重复', idsOf(bind))
    }
    { // move 之后整体替换(按新下标):被替换的是 c0,继承它的 id
      const { bind, tools, ids } = await mkPg(3)
      await runWrite(tools, [{ op: 'move', jsonPath: 'components.0', value: 'components' }, { op: 'set', jsonPath: 'components.2', value: { type: 'c0', title: 'NEW', props: {} } }])
      assert(bind.components[2]?.__pgId === ids[0] && unique(bind), '✓ __pgId 跟随元素:位移后整体替换,继承被替换者的 id(修前按新位置回填成别人的)', idsOf(bind))
    }
    // 注:「整个数组经 patch 整体替换 + 其后 remove/move」的落盘另有一处既有缺陷(写回重复应用,HEAD 上即如此 ——
    // 探针 probes/main/p-container-set.ts H1–H7),不在本 change 规格面内,已另行上报;那种形态下的 id 断言等它修好后再补
    { // 追加与现有元素内容相同的元素:是新元素,拿新 id(修前被「内容相等匹配」认成同一个)
      const { bind, tools, ids } = await mkPg(3)
      await runWrite(tools, [{ op: 'append', jsonPath: 'components', value: { type: 'c0', title: 't0', props: {} } }])
      assert(unique(bind) && !ids.includes(bind.components[3]?.__pgId), '✓ __pgId 跟随元素:追加内容相同的元素也拿新 id、不重复', idsOf(bind))
    }
    { // 无位移:整体替换继承原位的 id(现状)
      const { bind, tools, ids } = await mkPg(3)
      await runWrite(tools, [{ op: 'set', jsonPath: 'components.1', value: { type: 'c1', title: 'NEW', props: {} } }])
      assert(idsOf(bind) === JSON.stringify([`c0:${ids[0]}`, `c1:${ids[1]}`, `c2:${ids[2]}`]), '✓ __pgId 跟随元素:无位移时整体替换继承原位 id(现状不变)', idsOf(bind))
    }
  }

  // append 回执:写回全部结束后按元素引用重算下标(修前按「起始下标到数组末尾」推算:重复、遗漏、批内位移后过期)
  {
    const bind: any = mkN(2)
    const tools = byName(createDataOps({ schema, bind } as any))
    const { result } = await runWrite(tools, [
      { op: 'append', jsonPath: 'components', value: { type: 'n1', title: 'N1', props: {} } },
      { op: 'append', jsonPath: 'components', value: { type: 'n2', title: 'N2', props: {} } },
      { op: 'remove', jsonPath: 'components.0' },
    ])
    assert(JSON.stringify(bind.components.map((c: any) => c.type)) === '["c1","n1","n2"]', '✓ append 回执:同批两次追加再前删,落盘正确', JSON.stringify(bind.components.map((c: any) => c.type)))
    const line = (result.match(/新增元素:(.*)$/) ?? [])[1] ?? '(无落点行)'
    assert(line === 'components[1]; components[2]', '✓ append 回执:每个新元素各一个索引,且是此刻的位置(修前重复/遗漏/过期)', line)
    // 追加的新元素在批内被 move 走:回执给 move 之后的位置
    const bind2: any = mkN(2)
    const tools2 = byName(createDataOps({ schema, bind: bind2 } as any))
    const r2 = await runWrite(tools2, [
      { op: 'append', jsonPath: 'components', value: { type: 'n1', title: 'N1', props: {} } },
      { op: 'move', jsonPath: 'components.2', value: 'components.0' },
    ])
    const line2 = ((r2.result.match(/新增元素:(.*)$/) ?? [])[1] ?? '(无落点行)').split(' (pgId')[0]
    assert(bind2.components[0]?.type === 'n1' && line2 === 'components[0]', '✓ append 回执:新元素在批内被 move 后,索引是移动后的位置', line2)
    // 单次追加的回执格式不变
    const bind3: any = mkN(2)
    const tools3 = byName(createDataOps({ schema, bind: bind3 } as any))
    const r3 = await runWrite(tools3, [{ op: 'append', jsonPath: 'components', value: { type: 'n1', title: 'N1', props: {} } }])
    assert((r3.result.match(/新增元素:(.*)$/) ?? [])[1] === 'components[2]', '✓ append 回执:单次追加格式不变')
  }
}
