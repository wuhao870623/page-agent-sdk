import { z } from 'zod'
import { createWriteBackCheck } from '../../harness/verify';
import { createInitialState as createState } from '../../harness/state'

import type { TestCtx } from './_ctx'

// createWriteBackCheck(写后读回验证,单主对象)
export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx;
  console.log('\n[createWriteBackCheck]')
  {
    // 单对象:整体 schema 挂 '' 键;写操作用 jsonPath 定位子路径
    const schemas = { '': z.object({ theme: z.enum(['light', 'dark']), count: z.number().int() }) }
    const mkAi = (toolCalls: any[]) => ({ tool_calls: toolCalls, content: '' }) as any

    // 1. 无写操作 → ok
    let bind: any = { theme: 'dark', count: 0 }
    let check = createWriteBackCheck({ window: bind, schemas })
    let r = await check({ messages: [mkAi([])], state: createState() })
    assert(r.ok === true, '本轮无写操作 → ok 放行')

    // 2. edit 后读回符合 schema → ok
    bind = { theme: 'dark', count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])], state: createState() })
    assert(r.ok === true, 'edit 后读回符合 schema → ok')

    // 3. edit 后读回为空 → feedback(未生效)
    bind = { theme: undefined, count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])], state: createState() })
    const fb3 = r.feedback
    assert(r.ok === false && !!fb3 && /读回与预期不符/.test(fb3), 'edit 后读回为空 → feedback(未生效)')

    // 4. edit 后读回不符合 schema → feedback(theme='red' 不在 enum,整体 schema 校验失败)
    bind = { theme: 'red', count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])], state: createState() })
    const fb4 = r.feedback
    assert(r.ok === false && !!fb4 && /不符合 schema/.test(fb4), 'edit 后读回不符合 schema → feedback')

    // 5. delete 后读回 undefined → ok(删除成功)
    bind = { theme: undefined, count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { jsonPath: 'theme' }, del: true } }])], state: createState() })
    assert(r.ok === true, 'delete 后读回空 → ok(删除成功)')

    // 6. delete 后读回仍有值 → feedback(未删干净)
    bind = { theme: 'dark', count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { jsonPath: 'theme' }, del: true } }])], state: createState() })
    const fb6 = r.feedback
    assert(r.ok === false && !!fb6 && /读回与预期不符/.test(fb6), 'delete 后读回仍有值 → feedback(未删干净)')

    // 7. write 整体写(set)后读回符合 schema → ok
    bind = { theme: 'dark', count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: {} }])], state: createState() })
    assert(r.ok === true, 'set 整体写后读回符合 schema → ok')

    // 8. 写被合法拒绝 → 不误报(ok)。structure-tool-outcomes 起成败读 ToolMessage 的 outcome
    //    (createAgent 写在 additional_kwargs.__pgOutcome);自建消息没有 outcome 时按 ERROR: 前缀派生
    const mkTool = (callId: string, content: string, outcome?: { ok: boolean }) => ({ tool_call_id: callId, content, ...(outcome ? { additional_kwargs: { __pgOutcome: outcome } } : {}) }) as any
    bind = { theme: undefined, count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({
      messages: [
        mkAi([{ id: 'c1', name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }]),
        mkTool('c1', 'ERROR: {"error":"SCHEMA_INVALID","message":"值不符合 enum"}'),   // 无 outcome → 按 ERROR: 前缀派生为失败
        mkAi([]),
      ],
      state: createState(),
    })
    assert(r.ok === true, '写被合法拒绝(SCHEMA_INVALID ERROR: 回执)→ 不误报"未生效"')

    // 8b. 守卫族拒绝(subtreeGuard / codeField 守卫 / 组件锁 / 占位夹带)→ 同为失败不误报
    //     (团队审查 2026-08-24:4.9.2 前 verify 把守卫拦截当「疑似未生效」回灌,与守卫 hint 的自救指引互相打架;
    //      structure-tool-outcomes 起不再靠 13 词正则,守卫短路结果带 status 'error' → outcome.ok=false)
    for (const rej of [
      ['NEED_NARROW_READ:该路径内容此前以摘要占位返回(内容未见),写前先窄读真实值', { ok: false }],
      ['ERROR: {"code":"PLACEHOLDER_LEAK","message":"写入值包含摘要占位符"}', undefined],
      ['CUSTOM_CODE_DELEGATION:已存在代码组件的 code 字段请委派 use_html', { ok: false }],
      ['COMPONENT_LOCKED:该组件有委派在途,主写暂缓', { ok: false }],
    ] as Array<[string, { ok: boolean } | undefined]>) {
      bind = { theme: undefined, count: 0 }
      check = createWriteBackCheck({ window: bind, schemas })
      r = await check({
        messages: [
          mkAi([{ id: 'c1', name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }]),
          mkTool('c1', rej[0], rej[1]),
          mkAi([]),
        ],
        state: createState(),
      })
      assert(r.ok === true, `守卫族拒绝(${rej[0].slice(0, 24)}…)→ 不误报"未生效"(与守卫指引不打架)`)
    }

    // 9. edit 在更早轮、最近一轮是 read → 仍验证该 edit(扫描所有写,非仅最近一轮)
    bind = { theme: undefined, count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({
      messages: [
        mkAi([{ id: 'c1', name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }]),
        mkTool('c1', '已 write(edit) 主数据(1 个 patch)。当前值:{"theme":"dark"}'),
        mkAi([{ id: 'c2', name: 'read', args: { jsonPath: 'count' } }]),
        mkTool('c2', '0'),
        mkAi([]),
      ],
      state: createState(),
    })
    const fb9 = r.feedback
    assert(r.ok === false && !!fb9 && /读回与预期不符/.test(fb9), 'edit 在更早轮、最近是 read → 仍验证该 edit')

    // 10. root 选项优先于 window:单对象 data 模式 bind 不挂 window,经 root 读回
    let bind2: any = { theme: 'dark', count: 0 }
    check = createWriteBackCheck({ root: bind2, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])], state: createState() })
    assert(r.ok === true, 'root 选项优先于 window:edit 后读回符合 schema → ok')

    // 11. root getter:适配 sdk.setData 运行时替换 bind(每次 check 取最新)
    let liveBind: any = { theme: 'dark', count: 0 }
    check = createWriteBackCheck({ root: () => liveBind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])], state: createState() })
    assert(r.ok === true, 'root getter:edit 后读回符合 schema → ok')
    // 替换 bind 后,旧 bind 的写不在新 bind 上 → 读回为空 → feedback(验证 getter 取的是最新 bind)
    liveBind = { theme: undefined, count: 0 }
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])], state: createState() })
    const fb11 = r.feedback
    assert(r.ok === false && !!fb11 && /读回与预期不符/.test(fb11), 'root getter 替换 bind 后:旧写在新 bind 上读回为空 → feedback')

    // 12. root 省略 → 回退 window(旧 windowProps 模式向后兼容)
    const w: any = { theme: 'dark', count: 0 }
    check = createWriteBackCheck({ window: w, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])], state: createState() })
    assert(r.ok === true, 'root 省略 → 回退 window(向后兼容)')

    // H2: write 高层工具的 patch/patches 路径提取(原 bug:extractWrites 只取 args.jsonPath →
    // patch/patches 真实路径全丢,批量 N 条只在 root "" 校验 1 次;与 #76 同根)
    // write patch:提取 patch.jsonPath,读回该子路径校验(而非只在 root 整体校验)
    bind = { theme: undefined, count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { op: 'set', jsonPath: 'theme' } } }])], state: createState() })
    const fbH2a = r.feedback
    assert(r.ok === false && !!fbH2a && /读回与预期不符/.test(fbH2a), 'H2: write patch → 提取 patch.jsonPath 读回(原 bug:路径丢 → 漏校验)')

    // write patches 批量:每条 patch 路径独立提取(theme 读回空 → feedback;原 bug:N 条只提取 path="" )
    bind = { theme: undefined, count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patches: [{ op: 'set', jsonPath: 'theme' }, { op: 'set', jsonPath: 'count' }] } }])], state: createState() })
    const fbH2b = r.feedback
    assert(r.ok === false && !!fbH2b && /读回与预期不符/.test(fbH2b), 'H2: write patches 批量 → 每条路径独立校验(原 bug:N 条只在 root 校验 1 次)')

    // write del:op 归一化为 delete_data → 删后读回空 = ok
    bind = { theme: undefined, count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { jsonPath: 'theme' }, del: true } }])], state: createState() })
    assert(r.ok === true, 'H2: write del → op 归一化 delete_data,删后读回空 → ok')

    // write del 后读回仍有值 → feedback(证明 op=delete_data 判断对 write del 生效)
    bind = { theme: 'dark', count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { patch: { jsonPath: 'theme' }, del: true } }])], state: createState() })
    const fbH2c = r.feedback
    assert(r.ok === false && !!fbH2c && /读回与预期不符/.test(fbH2c), 'H2: write del 后读回仍有值 → feedback(op=delete_data 判断生效)')

    // write 整体 set(无 patch/patches)→ path="" op=set_data,读回 root 校验
    bind = { theme: 'dark', count: 0 }
    check = createWriteBackCheck({ window: bind, schemas })
    r = await check({ messages: [mkAi([{ name: 'write', args: { value: { theme: 'dark', count: 0 } } }])], state: createState() })
    assert(r.ok === true, 'H2: write 整体 set → path="" 读回 root 校验 → ok')
  }
}
