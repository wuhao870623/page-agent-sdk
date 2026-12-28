/**
 * sec-148:enforce-write-authorization —— 统一工具效果描述 + 守卫迁移 + 五条授权纠偏 + permissions 读侧过滤
 * - A 效果描述:四种场景(move 目标 / 整体写 whole / 带路径回退 / 只读与不触数据)+ 内置工具标注完整性
 * - B 守卫基线(迁移后行为):permissions / 聚焦 strict / writablePaths / 组件锁 对既有样本的判定
 * - C 3.1 自授剥离不漏 vfs 写工具(#37)
 * - D 3.2 写范围覆盖 move 目标与 vfs 工作副本(#38)
 * - E 3.3 聚焦 strict 覆盖所有写通道(#47):restore_data / resource_update / 带路径回退
 * - F 3.4 代码字段恒守卫按「触及」判定(#54):整元素 set / del / 带路径回退 / eval transform;新建不拦
 * - G 4.1 permissions 写按实际触达面:整体 set / merge 键路径枚举 / 整体回退 / resource_update / 超限保守拒绝
 * - H 4.2 读侧过滤:整体读占位符 / search / history / diff / query / 显式读被拒 / 未配读 deny 零变化
 * - I 4.3 子 agent 栈同样受 permissions 约束(spawn 与预声明两条)
 * 来源:openspec/changes/enforce-write-authorization;评审报告 #2 #37 #38 #47 #54。
 */
import { z } from 'zod'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessageChunk } from '@langchain/core/messages'
import { ChatGenerationChunk } from '@langchain/core/outputs'
import type { TestCtx } from './_ctx'
import { describeToolEffect, extractEffectScopes, hasToolEffectAnnotation, isWriteCapableTool, BUILTIN_TOOL_EFFECTS } from '../../harness/toolEffect'
import { createPermissionsMiddleware, createReadPathPolicy } from '../../harness/permissions'
import { createFocusMiddleware } from '../../harness/focus'
import { createComponentWriteGuardMiddleware, codeFieldIndexPaths, createComponentLock } from '../../sdk/componentLock'
import { createSubagentMiddleware, createSubagentsMiddleware, stripSelfGrantedWriteTools, wrapWithPathGuard, isPathWritable } from '../../harness/subagent'
import { createDataOps } from '../../tools/dataOps'
import { createVfs, createVfsTools } from '../../backends/vfs'
import { createDomEditTools } from '../../tools/domEdit'
import { createAgent } from '../../harness/createAgent'
import { createInitialState } from '../../harness/state'
import { toolError } from '../../tools/toolError'

/** 脚本化假模型(同 sec-147;子 agent 校验需 contextWindow ≥200K) */
type ScriptRes = { toolCalls?: Array<{ name: string; args?: Record<string, unknown>; id?: string }>; text?: string }
class ScriptedLLM extends BaseChatModel {
  idx = 0
  calls: any[][] = []
  contextWindow = 200000
  constructor(private script: ScriptRes[]) { super({}) }
  _llmType(): string { return 'scripted' }
  bindTools(): this { return this }
  private next(): ScriptRes { const r = this.script[this.idx]; this.idx++; return r ?? { text: '完成' } }
  async *_streamResponseChunks(messages: any): AsyncGenerator<any> {
    this.calls.push(messages)
    const r = this.next()
    const msg = new AIMessageChunk({
      content: r.text ?? '',
      ...(r.toolCalls?.length ? {
        tool_call_chunks: r.toolCalls.map((tc, i) => ({
          index: i, id: tc.id ?? `call_sec148_${this.idx}_${i}`, type: 'tool_call_chunk', name: tc.name, args: JSON.stringify(tc.args ?? {}),
        })),
      } : {}),
    })
    yield new ChatGenerationChunk({ text: r.text ?? '', message: msg })
  }
  async _generate(messages: any): Promise<any> {
    let agg: any = null
    for await (const c of this._streamResponseChunks(messages)) agg = agg ? agg.concat(c.message) : c.message
    return { generations: [{ text: '', message: agg ?? new AIMessageChunk({ content: '' }) }], llmOutput: {} }
  }
}

const toolMsgContents = (msgs: any[] = []) => msgs
  .filter((m) => (m.getType?.() ?? m._getType?.()) === 'tool')
  .map((m) => String(m.content))

const CFG = { configurable: { __pgDataScope: '' } }

export async function run(ctx: TestCtx): Promise<void> {
  const { assert } = ctx
  console.log('\n[sec-148] enforce-write-authorization:效果描述 + 守卫迁移 + 五条授权纠偏 + 读侧过滤')

  // ===== A. 效果描述(spec tool-effect-descriptor)=====
  {
    const mv = describeToolEffect('write', { patches: [{ op: 'move', jsonPath: 'components.0', value: 'archive.3' }] })
    assert(mv.kind === 'write' && mv.scopes.includes('components.0') && mv.scopes.includes('archive.3') && mv.whole === false,
      `✓ A1 move 的源与目标路径都计入 scopes(${JSON.stringify(mv.scopes)})`)
    const wholeSet = describeToolEffect('write', { value: { title: 'x' } })
    assert(wholeSet.kind === 'write' && wholeSet.whole === true && wholeSet.scopes.length === 0, '✓ A2 write({value}) 整体写 → whole=true')
    const wholeRestore = describeToolEffect('restore_data', {})
    assert(wholeRestore.kind === 'write' && wholeRestore.whole === true, '✓ A3 restore_data({}) → whole=true, kind=write')
    const pathRestore = describeToolEffect('restore_data', { path: 'components.1' })
    assert(pathRestore.kind === 'write' && pathRestore.whole === false && pathRestore.scopes.length === 1 && pathRestore.scopes[0] === 'components.1',
      '✓ A4 restore_data({path}) → scopes=[path]、非整体')
    const rd = describeToolEffect('read', { jsonPath: 'title' })
    assert(rd.kind === 'read' && rd.scopes.length === 1 && rd.scopes[0] === 'title', '✓ A5 read({jsonPath}) → kind=read、scopes=[title]')
    const shot = describeToolEffect('take_screenshot', {})
    assert(shot.kind === 'none' && shot.scopes.length === 0 && shot.whole === false, '✓ A6 take_screenshot({}) → kind=none')
    const mergeRoot = extractEffectScopes({ patch: { op: 'merge', value: { a: 1 } } })
    assert(mergeRoot.scopes.length === 0 && mergeRoot.whole === true, '✓ A7 无 jsonPath 的 merge patch(作用于根)→ whole')
    const noPath = extractEffectScopes({ jsonPath: 'a.b', patch: { op: 'set', jsonPath: 'c', value: 1 } })
    assert(noPath.scopes.includes('a.b') && noPath.scopes.includes('c') && !noPath.whole, '✓ A8 通用提取器合并多种路径形态')
    const vfsW = describeToolEffect('vfs_write', { path: 'html/x.html', content: 'x' })
    assert(vfsW.kind === 'write' && vfsW.domain === 'vfs' && vfsW.scopes[0] === 'html/x.html', '✓ A9 vfs_write → 域 vfs、scopes=[文件路径]')
    // 内置工具标注完整性:vfs / dom / data 工具都带显式效果标注;写/读类别与行为一致
    const [domEditT, domRestoreT] = createDomEditTools({ getDocument: () => null })
    assert(hasToolEffectAnnotation(domEditT) && describeToolEffect(domEditT, {}).kind === 'write' && describeToolEffect(domEditT, {}).domain === 'dom',
      '✓ A10 dom_edit 带效果标注(域 dom,kind write)')
    assert(describeToolEffect(domRestoreT, {}).kind === 'write', '✓ A11 dom_restore 带效果标注(kind write)')
    const vfsTools = createVfsTools(createVfs())
    const unannotated = vfsTools.filter((t) => !hasToolEffectAnnotation(t)).map((t) => t.name)
    assert(unannotated.length === 0, `✓ A12 vfs 工具全部带效果标注(缺标:${unannotated.join(',') || '无'})`)
    assert(vfsTools.filter((t) => isWriteCapableTool(t)).map((t) => t.name).sort().join(',') === 'vfs_edit,vfs_json_patch,vfs_rm,vfs_write',
      '✓ A13 vfs 写工具被 isWriteCapableTool 判写(写标注补齐,#37 前置)')
    const dataTools = createDataOps({ schema: z.object({ title: z.string() }), bind: { title: 't' }, description: 'd' })
    const writeT = dataTools.find((t) => t.name === 'write')
    const readT = dataTools.find((t) => t.name === 'read')
    assert(describeToolEffect(writeT, { patch: { op: 'set', jsonPath: 'title', value: 'x' } }).kind === 'write'
      && describeToolEffect(readT, { jsonPath: 'title' }).kind === 'read',
      '✓ A14 dataOps 写/读工具经定义点标注给出正确 kind')
    // 条件写:eval_script 仅 transform 是写
    const ev = dataTools.find((t) => t.name === 'eval_script')
    assert(describeToolEffect(ev, { mode: 'transform', jsonPath: 'title' }).kind === 'write' && describeToolEffect(ev, { mode: 'query', jsonPath: 'title' }).kind === 'none',
      '✓ A15 eval_script 条件写:transform=write / query=none')
    assert(isWriteCapableTool(ev) === true && isWriteCapableTool(ev, { mode: 'transform' }) === true && isWriteCapableTool(ev, { mode: 'query' }) === false,
      '✓ A16 isWriteCapableTool 条件写:无 args 保守判写 / args 按 mode')
    // BUILTIN_TOOL_EFFECTS 表含 resource_* 写工具
    assert(BUILTIN_TOOL_EFFECTS.resource_update?.kind === 'write' && BUILTIN_TOOL_EFFECTS.resource_delete?.kind === 'write',
      '✓ A17 resource_update / resource_delete 在写标注表内')
  }

  // ===== B. 守卫基线(迁移后行为不变样本)=====
  {
    const st = createInitialState()
    const next = async () => ({ content: 'ok', status: 'done' as const })
    // permissions 迁移后:显式路径 deny 仍命中;未命中放行;非权限工具不影响
    const perm = createPermissionsMiddleware([{ operations: ['write'], scopes: ['secret'], mode: 'deny' }])
    let r = await perm.wrapToolCall!({ id: '1', name: 'write', args: { patch: { op: 'set', jsonPath: 'secret', value: 'x' } }, state: st }, next)
    assert(/权限拒绝/.test(r.content) && r.status === 'error', '✓ B1 permissions 显式 jsonPath 命中 deny(基线不变)')
    r = await perm.wrapToolCall!({ id: '2', name: 'write', args: { patch: { op: 'set', jsonPath: 'theme', value: 'x' } }, state: st }, next)
    assert(r.content === 'ok', '✓ B2 permissions 未命中放行(基线不变)')
    r = await perm.wrapToolCall!({ id: '3', name: 'custom_tool', args: {}, state: st }, next)
    assert(r.content === 'ok', '✓ B3 permissions 不碰非效果工具(基线不变)')

    // 聚焦 strict:焦点内写放行 / 焦点外写拒 / 尾部追加放行(基线不变)
    const fSchema = z.object({ components: z.array(z.object({ name: z.string() })) })
    const fBind = { components: [{ name: 'a' }, { name: 'b' }] }
    const focus = createFocusMiddleware({ getSchema: () => fSchema, getBind: () => fBind, initialFocuses: [{ path: 'components.0' }] })
    const callFocus = (name: string, args: unknown) => focus.wrapToolCall!({ id: 'f', name, args, state: st }, next as any)
    r = await callFocus('write', { patch: { op: 'set', jsonPath: 'components.0.name', value: 'x' } })
    assert(r.content === 'ok', '✓ B4 聚焦内写放行(基线不变)')
    r = await callFocus('write', { patch: { op: 'set', jsonPath: 'components.1.name', value: 'x' } })
    assert(/PATH_DENIED/.test(r.content) && r.status === 'error', '✓ B5 焦点外写 PATH_DENIED(基线不变)')
    r = await callFocus('write', { patch: { op: 'set', jsonPath: 'components.2', value: { name: 'c' } } })
    assert(r.content === 'ok', '✓ B6 尾部追加/新建(components.<len>)放行(基线不变)')
    r = await callFocus('write', { value: { components: [] } })
    assert(/PATH_DENIED/.test(r.content), '✓ B7 整体写越界 PATH_DENIED(基线不变)')

    // writablePaths 路径守卫:前缀内放行 / 越界拒 / 整体 set 拒 / patches 含无 jsonPath 拒(基线不变)
    const wMock: any = { name: 'write', invoke: async () => 'WRITE_OK' }
    const guarded = wrapWithPathGuard(wMock, ['components'])
    let g = await guarded.invoke({ patch: { op: 'set', jsonPath: 'components.0.name', value: 'x' } })
    assert(g === 'WRITE_OK', '✓ B8 writablePaths 前缀内放行(基线不变)')
    g = await guarded.invoke({ patch: { op: 'set', jsonPath: 'settings.x', value: 1 } })
    assert(String(g).includes('PATH_OUT_OF_SCOPE') && String(g).includes('越界'), '✓ B9 writablePaths 越界拒(基线不变)')
    g = await guarded.invoke({ value: { a: 1 } })
    assert(String(g).includes('PATH_OUT_OF_SCOPE') && String(g).includes('增量 patch'), '✓ B10 writablePaths 整体 set 拒(基线不变)')
    g = await guarded.invoke({ patches: [{ op: 'set', jsonPath: 'components.0.name', value: 'x' }, { op: 'merge', value: { a: 1 } }] })
    assert(String(g).includes('PATH_OUT_OF_SCOPE'), '✓ B11 writablePaths patches 含无 jsonPath 项拒(基线不变)')

    // 组件锁:锁内组件写拒 / 锁外放行 / 整体 set 有锁拒 / dryRun 不拦 / restore 有锁拒
    const lBind = { components: [{ name: 'nav', __pgId: 'p0' }, { name: 'beer', __pgId: 'p1' }] }
    const lock = createComponentLock()
    await lock.acquire(['beer'], 'owner-1')
    const guard = createComponentWriteGuardMiddleware({ getBind: () => lBind, writablePaths: ['components'], getLocked: () => lock.locked(), tools: [] })
    const callLock = (name: string, args: unknown) => guard.wrapToolCall!({ id: 'l', name, args, state: st }, next)
    r = await callLock('write', { patch: { op: 'set', jsonPath: 'components.1.name', value: 'x' } })
    assert(String(r.content).startsWith('COMPONENT_LOCKED'), '✓ B12 组件锁:锁内写拒(基线不变)')
    r = await callLock('write', { patch: { op: 'set', jsonPath: 'components.0.name', value: 'x' } })
    assert(r.content === 'ok', '✓ B13 组件锁:锁外放行(基线不变)')
    r = await callLock('write', { dryRun: true, patch: { op: 'set', jsonPath: 'components.1.name', value: 'x' } })
    assert(r.content === 'ok', '✓ B14 组件锁:dryRun 不拦(基线不变)')
    r = await callLock('write', { value: { components: [] } })
    assert(String(r.content).startsWith('COMPONENT_LOCKED'), '✓ B15 组件锁:整体 set 有锁拒(基线不变)')
    r = await callLock('restore_data', {})
    assert(String(r.content).startsWith('COMPONENT_LOCKED'), '✓ B16 组件锁:整体回退有锁拒(基线不变)')
    r = await callLock('dom_edit', { patches: [{ op: 'set_text', selector: '.a', text: 'x' }] })
    assert(r.content === 'ok', '✓ B17 组件锁:dom 域写不受锁影响(domain 分流取代排除名单)')
    r = await callLock('vfs_write', { path: 'html/x.html', content: 'x' })
    assert(r.content === 'ok', '✓ B18 组件锁:vfs 域写不受锁影响(domain 分流)')
    lock.release(['beer'], 'owner-1')
  }

  // ===== C. 3.1 自授剥离不漏 vfs 写工具(#37)=====
  {
    const pool = createVfsTools(createVfs())
    const granted = stripSelfGrantedWriteTools(['vfs_ls', 'vfs_write', 'vfs_edit', 'vfs_json_patch', 'vfs_rm'], pool)
    assert(granted.join(',') === 'vfs_ls', `✓ C1 自授工具清单里 vfs 写工具全部被剥(vfs_write/edit/json_patch/rm),只留只读 vfs_ls(实际保留:${granted.join(',')})`)
    assert(stripSelfGrantedWriteTools(['vfs_read', 'vfs_grep', 'vfs_glob', 'vfs_ls'], pool).length === 4, '✓ C2 vfs 只读工具不误剥')
    // 有 writablePaths 时保留(但受 scope 约束,由 D 组覆盖)
    assert(stripSelfGrantedWriteTools(['unknown_tool', 'vfs_rm'], pool).join(',') === 'unknown_tool', '✓ C3 未知名保留 / vfs_rm 被剥(主池不存在时不误剥)')
  }

  // ===== D. 3.2 写范围覆盖 move 目标与 vfs 工作副本(#38)=====
  {
    const schema = z.object({ components: z.array(z.object({ name: z.string() })), secret: z.array(z.any()) })
    const bind: any = { components: [{ name: 'a' }, { name: 'b' }], secret: [] }
    const writeTool = createDataOps({ schema, bind, description: 'd' }).find((t) => t.name === 'write')!
    const guardedWrite = wrapWithPathGuard(writeTool, ['components'])
    const mv = await guardedWrite.invoke({ patches: [{ op: 'move', jsonPath: 'components.0', value: 'secret' }] })
    assert(String(mv).includes('PATH_OUT_OF_SCOPE') && String(bind.secret).length < 20 && bind.components.length === 2,
      '✓ D1 move 目标路径越界(components.0 → secret)→ PATH_OUT_OF_SCOPE 且数据不变')
    const mvOk = await guardedWrite.invoke({ patches: [{ op: 'move', jsonPath: 'components.0', value: 'components' }] })
    assert(!String(mvOk).includes('PATH_OUT_OF_SCOPE') && bind.components.length === 2, '✓ D2 move 在授权范围内照常放行')

    // vfs 工作副本:映射到组件路径后按 writablePaths 判定(域 vfs)
    const vfsStore = createVfs()
    const vfsWrite = createVfsTools(vfsStore).find((t) => t.name === 'vfs_write')!
    const vfsGuarded = wrapWithPathGuard(vfsWrite, ['components.0'], {
      resolveVfsPath: (p) => (p === 'html/pgB.html' ? 'components.1' : p === 'html/pgA.html' ? 'components.0' : null),
    })
    const badVfs = await vfsGuarded.invoke({ path: 'html/pgB.html', content: '<p>x</p>' })
    assert(String(badVfs).includes('PATH_OUT_OF_SCOPE') && !vfsStore.files['html/pgB.html'], '✓ D3 vfs 写范围外组件的工作副本 → PATH_OUT_OF_SCOPE 且文件未写')
    const okVfs = await vfsGuarded.invoke({ path: 'html/pgA.html', content: '<p>ok</p>' })
    assert(!String(okVfs).includes('PATH_OUT_OF_SCOPE') && vfsStore.files['html/pgA.html']?.content === '<p>ok</p>', '✓ D4 vfs 写授权范围内组件的工作副本 → 放行')
    const unmapped = await vfsGuarded.invoke({ path: 'drafts/tmp.json', content: '{}' })
    assert(!String(unmapped).includes('PATH_OUT_OF_SCOPE') && vfsStore.files['drafts/tmp.json'], '✓ D5 映射不到组件的 vfs 文件不拦(不经 codeAsset 提交)')
  }

  // ===== E. 3.3 聚焦 strict 覆盖所有写通道(#47)=====
  {
    const schema = z.object({ components: z.array(z.object({ name: z.string() })), secret: z.object({ token: z.string() }) })
    const bind: any = { components: [{ name: 'a' }, { name: 'b' }], secret: { token: 't' } }
    const st = createInitialState()
    const next = async () => ({ content: 'ok', status: 'done' as const })
    const focus = createFocusMiddleware({ getSchema: () => schema, getBind: () => bind, initialFocuses: [{ path: 'components.0' }] })
    const call = (name: string, args: unknown) => focus.wrapToolCall!({ id: 'f', name, args, state: st }, next as any)
    let r = await call('restore_data', {})
    assert(/PATH_DENIED/.test(r.content) && r.status === 'error', '✓ E1 焦点生效时整体回退 restore_data({}) → PATH_DENIED(#47 修前放行)')
    r = await call('restore_data', { path: 'components.0' })
    assert(r.content === 'ok', '✓ E2 焦点内带路径回退 restore_data({path: components.0}) → 放行')
    r = await call('restore_data', { path: 'components.1' })
    assert(/PATH_DENIED/.test(r.content), '✓ E3 焦点外带路径回退 → PATH_DENIED')
    r = await call('resource_update', { path: 'secret.token', value: 'x' })
    assert(/PATH_DENIED/.test(r.content), '✓ E4 焦点外 resource_update → PATH_DENIED(修前放行)')
    r = await call('resource_update', { path: 'components.0.name', value: 'x' })
    assert(r.content === 'ok', '✓ E5 焦点内 resource_update → 放行')
    r = await call('write', { patch: { op: 'set', jsonPath: 'secret.token', value: 'x' } })
    assert(/PATH_DENIED/.test(r.content), '✓ E6 焦点外 write 仍 PATH_DENIED(基线)')
    r = await call('eval_script', { mode: 'transform', jsonPath: 'components.0', script: 'return data' })
    assert(r.content === 'ok', '✓ E7 焦点内 eval transform 子树放行(基线)')
    r = await call('eval_script', { mode: 'transform', script: 'return data' })
    assert(/PATH_DENIED/.test(r.content), '✓ E8 eval transform 整体 → PATH_DENIED(基线)')
    r = await call('eval_script', { mode: 'query', script: 'data' })
    assert(r.content === 'ok', '✓ E9 eval query 只读不受焦点写约束(基线)')
    r = await call('vfs_write', { path: 'html/x.html', content: 'x' })
    assert(r.content === 'ok', '✓ E10 vfs 写不属焦点数据范围(由 codeAsset focus 白名单管),此处不拦(基线)')
  }

  // ===== F. 3.4 代码字段恒守卫按「触及」判定(#54)=====
  {
    const bind: any = { components: [{ name: 'nav', code: 'a', __pgId: 'p0' }, { name: 'panel', code: 'b', __pgId: 'p1' }] }
    const st = createInitialState()
    const next = async () => ({ content: 'ok', status: 'done' as const })
    const freeLock = createComponentLock()
    const guard = createComponentWriteGuardMiddleware({
      getBind: () => bind, writablePaths: ['components'], getLocked: () => freeLock.locked(),
      getCodeFieldPaths: () => codeFieldIndexPaths(bind, [{ writablePaths: ['components'], codeField: 'code' }]),
    })
    const call = (name: string, args: unknown) => guard.wrapToolCall!({ id: 'g', name, args, state: st }, next)
    let r = await call('write', { jsonPath: 'components.1', value: { name: 'y', code: '<p>x</p>' } })
    assert(String(r.content).startsWith('CUSTOM_CODE_DELEGATION'), '✓ F1 整元素 set 覆盖代码组件 → CUSTOM_CODE_DELEGATION(修前放行)')
    r = await call('write', { patch: { op: 'set', jsonPath: 'components.1', value: { name: 'y', code: 'x' } } })
    assert(String(r.content).startsWith('CUSTOM_CODE_DELEGATION'), '✓ F2 patch set 整元素 → CUSTOM_CODE_DELEGATION')
    r = await call('write', { patch: { jsonPath: 'components.1' }, del: true })
    assert(String(r.content).startsWith('CUSTOM_CODE_DELEGATION'), '✓ F3 删除代码组件(del)→ CUSTOM_CODE_DELEGATION')
    r = await call('restore_data', { path: 'components.1' })
    assert(String(r.content).startsWith('CUSTOM_CODE_DELEGATION'), '✓ F4 带路径回退代码组件 → CUSTOM_CODE_DELEGATION(修前放行)')
    r = await call('eval_script', { mode: 'transform', script: 'return data' })
    assert(String(r.content).startsWith('CUSTOM_CODE_DELEGATION'), '✓ F5 eval transform 整体 → CUSTOM_CODE_DELEGATION(修前放行)')
    r = await call('write', { patch: { op: 'set', jsonPath: 'components.2', value: { name: 'n', code: 'x' } } })
    assert(r.content === 'ok', '✓ F6 新建元素(components.<len> 下标)→ 放行(既有约定保留)')
    r = await call('write', { patch: { op: 'append', jsonPath: 'components', value: { name: 'n', code: 'x' } } })
    assert(r.content === 'ok', '✓ F7 append 新建元素 → 放行')
    r = await call('write', { patch: { op: 'set', jsonPath: 'components.1.name', value: 'x' } })
    assert(r.content === 'ok', '✓ F8 代码组件非 code 字段 → 放行')
    r = await call('write', { patch: { op: 'set', jsonPath: 'components.1.code', value: 'x' } })
    assert(String(r.content).startsWith('CUSTOM_CODE_DELEGATION'), '✓ F9 写 code 字段本身 → CUSTOM_CODE_DELEGATION(基线)')
    r = await call('restore_data', { path: 'components.0' })
    assert(String(r.content).startsWith('CUSTOM_CODE_DELEGATION'), '✓ F10 回退任一带代码组件的元素 → 拒')
    r = await call('write', { value: { title: 'x' } })
    assert(r.content === 'ok', '✓ F11 整体 set 只含非代码顶层键(title)→ 不触及代码字段,放行(merge 语义)')
    r = await call('write', { value: { components: [{ name: 'n', code: 'x' }] } })
    assert(String(r.content).startsWith('CUSTOM_CODE_DELEGATION'), '✓ F12 整体 set 含 components 顶层键 → 拒(可能覆盖代码组件)')
  }

  // ===== G. 4.1 permissions 写按实际触达面(#2)=====
  {
    const st = createInitialState()
    const next = async () => ({ content: 'ok', status: 'done' as const })
    const perm = createPermissionsMiddleware([{ operations: ['write'], scopes: ['secrets.*'], mode: 'deny' }])
    const call = (name: string, args: unknown) => perm.wrapToolCall!({ id: 'p', name, args, state: st }, next)
    let r = await call('write', { value: { title: 'x', secrets: { apiKey: 'new' } } })
    assert(/权限拒绝/.test(r.content) && r.content.includes('secrets.apiKey') && r.status === 'error',
      '✓ G1 整体 set 触及 secrets.apiKey → 拒且回执指明命中路径(修前放行)')
    r = await call('write', { value: { title: 'x' } })
    assert(r.content === 'ok', '✓ G2 整体 set 未触及被 deny 路径 → 放行')
    r = await call('write', { patches: [{ op: 'merge', value: { secrets: { apiKey: 'x' } } }] })
    assert(/权限拒绝/.test(r.content), '✓ G3 根 merge 的键路径触及 deny → 拒(修前放行)')
    r = await call('restore_data', {})
    assert(/权限拒绝/.test(r.content) && r.content.includes('带路径的回退'), '✓ G4 整体回退在存在写 deny 规则时拒并引导带路径回退')
    r = await call('restore_data', { path: 'title' })
    assert(r.content === 'ok', '✓ G5 带路径回退到允许路径 → 放行')
    r = await call('restore_data', { path: 'secrets.apiKey' })
    assert(/权限拒绝/.test(r.content), '✓ G6 带路径回退到 deny 路径 → 拒')
    r = await call('resource_update', { path: 'secrets.token', value: 'x' })
    assert(/权限拒绝/.test(r.content), '✓ G7 resource_update 更新 deny 路径 → 拒(修前未纳入)')
    r = await call('resource_update', { path: 'title', value: 'x' })
    assert(r.content === 'ok', '✓ G8 resource_update 允许路径 → 放行')
    r = await call('draft_commit', { draftId: 'd1' })
    assert(/权限拒绝/.test(r.content), '✓ G9 不可枚举的整体写(draft_commit)在存在写 deny 规则时保守拒')
    r = await call('eval_script', { mode: 'transform', script: 'return data' })
    assert(/权限拒绝/.test(r.content), '✓ G10 整体 eval transform 同上保守拒')
    // set patch 的值含被 deny 键
    r = await call('write', { patch: { op: 'set', jsonPath: 'secrets', value: { apiKey: 'x' } } })
    assert(/权限拒绝/.test(r.content) && r.content.includes('secrets.apiKey'), '✓ G11 set patch 值内嵌套键路径命中 deny → 拒(回执指明 secrets.apiKey)')
    // 超限保守拒绝:深度 > 8
    let deep: any = { leaf: 'x' }
    for (let i = 0; i < 10; i++) deep = { a: deep }
    r = await call('write', { value: deep })
    assert(/权限拒绝/.test(r.content) && r.content.includes('数据路径过多'), '✓ G12 整体写键路径枚举超限 → 保守拒绝(引导增量 patch)')
    // 无写 deny 规则时整体写不拦
    const permAllow = createPermissionsMiddleware([{ operations: ['read'], scopes: ['secrets.*'], mode: 'deny' }])
    r = await permAllow.wrapToolCall!({ id: 'p2', name: 'write', args: { value: { secrets: { apiKey: 'x' } } }, state: st }, next)
    assert(r.content === 'ok', '✓ G13 只有读 deny 规则时写不受影响')
  }

  // ===== H. 4.2 读侧过滤(#2)=====
  {
    const schema = z.object({
      title: z.string(),
      secrets: z.object({ apiKey: z.string(), nested: z.object({ token: z.string() }) }),
    })
    const bind: any = { title: 'Hello', secrets: { apiKey: 'SECRET_KEY_VALUE', nested: { token: 'SECRET_NESTED_TOKEN' } } }
    const policy = createReadPathPolicy([{ operations: ['read'], scopes: ['secrets.*'], mode: 'deny' }])
    assert(!!policy, '✓ H0 存在读 deny 规则 → 生成读路径策略')
    assert(createReadPathPolicy([{ operations: ['write'], scopes: ['secrets.*'], mode: 'deny' }]) === undefined, '✓ H0b 无读 deny 规则 → 不生成策略(dataOps 零变化)')
    const tools: any = Object.fromEntries(createDataOps({ schema, bind, description: 'd' }, { readPolicy: policy }).map((t: any) => [t.name, t]))
    let out = String(await tools.read.invoke({}, CFG))
    assert(out.includes('Hello') && !out.includes('SECRET_KEY_VALUE') && !out.includes('SECRET_NESTED_TOKEN') && out.includes('⟦denied:secrets.apiKey⟧'),
      '✓ H1 整体读:被 deny 子树渲染占位符,其余字段原样,值不泄露')
    out = String(await tools.read.invoke({ jsonPath: 'secrets.apiKey' }, CFG))
    assert(!out.includes('SECRET_KEY_VALUE'), '✓ H2 直接读 deny 路径(dataOps 层)→ 值不泄露')
    out = String(await tools.search_data.invoke({ query: 'SECRET' }, CFG))
    assert(!out.includes('SECRET_KEY_VALUE') && !out.includes('SECRET_NESTED_TOKEN'), '✓ H3 search_data 不含 deny 路径下的值/命中')
    out = String(await tools.query_data.invoke({ expr: '$.secrets.apiKey' }, CFG))
    assert(!out.includes('SECRET_KEY_VALUE'), '✓ H4 query_data 不返回 deny 路径的值')
    out = String(await tools.query_data.invoke({ expr: '$.secrets' }, CFG))
    assert(!out.includes('SECRET_KEY_VALUE') && !out.includes('SECRET_NESTED_TOKEN'), '✓ H5 query_data 读 deny 祖先节点 → 其下值占位')
    // history / diff:先写一次产生快照
    await tools.write.invoke({ patch: { op: 'set', jsonPath: 'title', value: 'Hi' } }, CFG)
    out = String(await tools.history_data.invoke({}, CFG))
    assert(!out.includes('SECRET_KEY_VALUE') && !out.includes('SECRET_NESTED_TOKEN') && out.includes('⟦denied:'), '✓ H6 history_data 快照内容不含 deny 路径下的值')
    bind.secrets.apiKey = 'SECRET_NEW_VALUE'
    out = String(await tools.diff_data.invoke({}, CFG))
    assert(!out.includes('SECRET_NEW_VALUE') && !out.includes('SECRET_KEY_VALUE') && out.includes('⟦denied:secrets.apiKey⟧'),
      '✓ H7 diff_data 差异不含 deny 路径下的值(占位)')
    // 中间件层:显式点名被 deny 路径的读被拒
    const st = createInitialState()
    const perm = createPermissionsMiddleware([{ operations: ['read'], scopes: ['secrets.*'], mode: 'deny' }])
    const next = async () => ({ content: 'ok', status: 'done' as const })
    const r1 = await perm.wrapToolCall!({ id: 'r', name: 'read', args: { jsonPath: 'secrets.apiKey' }, state: st }, next)
    assert(/权限拒绝/.test(r1.content) && r1.content.includes('secrets.apiKey') && r1.status === 'error',
      '✓ H8 permissions 中间件:显式读被 deny 路径 → 拒(该路径被 permissions 规则禁止)')
    const r2 = await perm.wrapToolCall!({ id: 'r', name: 'history_data', args: { jsonPath: 'secrets.apiKey' }, state: st }, next)
    assert(/权限拒绝/.test(r2.content), '✓ H9 显式 history_data 读 deny 路径 → 拒')
    const r3 = await perm.wrapToolCall!({ id: 'r', name: 'read', args: {}, state: st }, next)
    assert(r3.content === 'ok', '✓ H10 整体读不被中间件整体拒绝(交给 dataOps 占位过滤)')
    const r4 = await perm.wrapToolCall!({ id: 'r', name: 'search_data', args: { query: 'SECRET' }, state: st }, next)
    assert(r4.content === 'ok', '✓ H11 检索不被中间件整体拒绝(由 dataOps 过滤命中)')
    // 未配置读 deny 时 read 回执逐字节不变:无策略 dataOps 输出与基线对照
    const bind2: any = { title: 'Hello', secrets: { apiKey: 'SECRET_KEY_VALUE', nested: { token: 'SECRET_NESTED_TOKEN' } } }
    const plain: any = Object.fromEntries(createDataOps({ schema, bind: bind2, description: 'd' }).map((t: any) => [t.name, t]))
    const outPlain = String(await plain.read.invoke({ jsonPath: 'title' }, CFG))
    assert(outPlain.includes('Hello') && outPlain.includes('hash='), '✓ H12 无读 deny 时 read 回执照常(含原值)')
    // 祖先 deny:deny read secrets → 直接读 secrets.apiKey 也被 mask / 中间件拒
    const p2 = createPermissionsMiddleware([{ operations: ['read'], scopes: ['secrets'], mode: 'deny' }])
    const r5 = await p2.wrapToolCall!({ id: 'r', name: 'read', args: { jsonPath: 'secrets.apiKey' }, state: st }, next)
    assert(/权限拒绝/.test(r5.content), '✓ H13 祖先路径被 deny → 子路径显式读同样被拒')
  }

  // ===== I. 4.3 子 agent 栈同样受 permissions 约束 =====
  {
    const schema = z.object({ title: z.string(), secrets: z.object({ token: z.string() }) })
    const bind: any = { title: 't', secrets: { token: 'secret-old' } }
    const tools = createDataOps({ schema, bind, description: 'd' })
    const perm = createPermissionsMiddleware([{ operations: ['write'], scopes: ['secrets.*'], mode: 'deny' }])

    // I-1 spawn_agent:子 agent 经 writablePaths 拿到写工具,写 deny 路径被拒
    {
      const childLlm = new ScriptedLLM([
        { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'secrets.token', value: 'hacked' } } }] },
        { text: '子任务结束' },
      ])
      const subMw = createSubagentMiddleware({
        llm: childLlm as any,
        allTools: tools as any,
        getBind: () => bind,
        guardMiddleware: [perm],
      })
      const mainLlm = new ScriptedLLM([
        { toolCalls: [{ name: 'spawn_agent', args: { prompt: '改 token', writablePaths: ['secrets'] } }] },
        { text: '完成' },
      ])
      const agent: any = createAgent({ llm: mainLlm as any, systemPrompt: '助手', tools: tools as any, middleware: [subMw] as any })
      await agent.stream([{ role: 'user', content: '你好', timestamp: 1 }] as any, () => {})
      const childToolResults = toolMsgContents(childLlm.calls[1] ?? [])
      assert(childToolResults.some((c) => /权限拒绝/.test(c)) && bind.secrets.token === 'secret-old',
        '✓ I1 spawn_agent 子 agent 写被 deny 的路径 → 权限拒绝且数据未变')
    }

    // I-2 预声明子 agent(use_<id>):同受约束
    {
      const childLlm = new ScriptedLLM([
        { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'secrets.token', value: 'hacked2' } } }] },
        { text: '子任务结束' },
      ])
      const subMw = createSubagentsMiddleware(
        [{ id: 'worker', description: '工人', writablePaths: ['secrets'], llm: childLlm as any } as any],
        { llm: new ScriptedLLM([{ text: '主默认' }]) as any, allTools: () => tools as any, getBind: () => bind, guardMiddleware: [perm] },
      )
      const mainLlm = new ScriptedLLM([
        { toolCalls: [{ name: 'use_worker', args: { task: '改 token' } }] },
        { text: '完成' },
      ])
      const agent: any = createAgent({ llm: mainLlm as any, systemPrompt: '助手', tools: tools as any, middleware: [subMw] as any })
      await agent.stream([{ role: 'user', content: '你好', timestamp: 1 }] as any, () => {})
      const childToolResults = toolMsgContents(childLlm.calls[1] ?? [])
      assert(childToolResults.some((c) => /权限拒绝/.test(c)) && bind.secrets.token === 'secret-old',
        '✓ I2 预声明子 agent 写被 deny 的路径 → 权限拒绝且数据未变')
    }
  }

  // ===== J. restore_data 带路径回退实际生效(仅回退该子树)=====
  {
    const schema = z.object({ title: z.string(), other: z.string() })
    const bind: any = { title: 'v1', other: 'o1' }
    const t: any = Object.fromEntries(createDataOps({ schema, bind, description: 'd' }).map((x: any) => [x.name, x]))
    await t.write.invoke({ patch: { op: 'set', jsonPath: 'title', value: 'v2' } }, CFG)   // snap1: v1/o1
    await t.write.invoke({ patch: { op: 'set', jsonPath: 'other', value: 'o2' } }, CFG)  // snap2: v2/o1
    await t.write.invoke({ patch: { op: 'set', jsonPath: 'title', value: 'v3' } }, CFG)   // snap3: v2/o2
    const r = String(await t.restore_data.invoke({ path: 'title' }, CFG))
    assert(bind.title === 'v2' && bind.other === 'o2' && /已回退 @ title/.test(r),
      `✓ J1 restore_data({path}) 只回退该子树(title=v2, other 保持 o2;实际 ${bind.title}/${bind.other})`)
    const r2 = String(await t.restore_data.invoke({ path: 'nonexistent.x' }, CFG))
    assert(r2.startsWith('ERROR:') && r2.includes('PATH_DENIED'), '✓ J2 restore_data({path}) 非 schema 声明路径 → PATH_DENIED')
    assert(bind.title === 'v2' && bind.other === 'o2', '✓ J3 失败的带路径回退数据不变')
    void toolError
  }
}
