/**
 * sec-155 — normalizeOptions 归一化(v5-api-config-redesign 任务 1.0「归一化先行」)自测
 *
 * 表驱动锁定:66 个顶层键 + 主要嵌套键的落点与默认值(默认值逐条抄自 4.x 代码,出处写在用例名里);
 * ResolvedCapabilities 与 resolveCapabilities 同源;依赖强制关;verify 意图推断与 enabled 优先级;
 * approval 安装矩阵;humanConfirm 合成;subagent 两种关闭;storage 四形态;contextOptions 与预设合并;
 * 空配置 {} 与全量配置各一例。另含静态门禁:下游六片源码白名单之外零直读 options.<键> / opts.<键>。
 *
 * 本阶段铁律是零行为变化:这里锁的全是「4.x 现状」,不是 5.0 的新语义。
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { TestCtx } from './_ctx'
import {
  DEFAULT_MAX_MEMORY_ROUNDS,
  decideStorage,
  isChatModel,
  normalizeOptions,
  resolveModelCapsFor,
  type NormalizedOptions,
} from '../../sdk/normalizeOptions'
import { resolveCapabilities, CAPABILITIES, type ResolvedCapabilities } from '../../capabilities'
import { resolveStorage, resolveDialogConfig } from '../../sdk/optionsResolver'
import { resolveContextOptions, CONTEXT_PRESETS, PRESET_PRESERVE } from '../../sdk/contextPreset'
import { DEFAULT_CAPS, MIN_CONTEXT_WINDOW } from '../../utils/modelCaps'
import { DEFAULT_STREAM_STALL_MS, DEFAULT_STREAM_MAX_DURATION_MS } from '../../utils/stallTimeout'
import { isChatModel as isChatModelReExported } from '../../sdk/llmResolver'

/* eslint-disable @typescript-eslint/no-explicit-any */
const read = (f: string): string => readFileSync(resolve(process.cwd(), f), 'utf8')

/** 按点分路径取值(数组下标写成数字段) */
const get = (o: any, path: string): any => path.split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), o)
const json = (v: unknown): string => JSON.stringify(v)
const eqJson = (a: unknown, b: unknown): boolean => json(a) === json(b)

/** 实例形态桩(invoke + stream 两个函数即被 isChatModel 认作实例) */
function stubInstance(extra: Record<string, unknown> = {}): any {
  return { invoke: async () => ({ content: '' }), stream: async function* () {}, ...extra }
}

export async function run(ctx: TestCtx) {
  const { assert } = ctx

  // =====================================================================
  // 0. 纯函数形态:不抛、幂等、对残缺输入容错;isChatModel 单一来源(llmResolver 再导出)
  // =====================================================================
  {
    const a = normalizeOptions({} as any)
    const b = normalizeOptions({} as any)
    assert(a && b && typeof a === 'object', '✓ normalizeOptions({}) → 返回对象不抛')
    assert(eqJson(a, b), '✓ normalizeOptions → 同输入两次结果逐字节相同(纯函数)')
    assert(normalizeOptions(undefined as any).assembly.useDataOps === true, '✓ normalizeOptions(undefined) → 容错(只读字段填缺省),不抛')
    assert(normalizeOptions({ llm: undefined } as any).model.isInstance === false, '✓ llm 缺失 → 容错(isInstance false;原 4.x 在 low-caps 块抛 TypeError,属类型非法输入)')
    assert(isChatModelReExported === isChatModel, '✓ llmResolver.isChatModel 与 normalizeOptions.isChatModel 同一函数(再导出保公共面)')
    assert(isChatModel(stubInstance()) && !isChatModel({ apiKey: 'k' }) && !isChatModel(undefined), '✓ isChatModel → invoke+stream 两函数才是实例')
  }

  // =====================================================================
  // 1. 空配置 {} 的全部默认值(出处逐条写在用例名)
  // =====================================================================
  {
    const n = normalizeOptions({} as any)
    assert(n.id === undefined && n.container === undefined, '✓ {} → id / container 保持 undefined(随机 id + 告警留在 _createChatSdk,原 L2649)')
    assert(n.model.input === undefined && n.model.isInstance === false && n.model.config === undefined && n.model.instance === undefined, '✓ {} → model 槽位:无输入、非实例')
    assert(n.model.caps.contextWindow === DEFAULT_CAPS.contextWindow && n.model.caps.maxOutputTokens === DEFAULT_CAPS.maxOutputTokens, '✓ {} → model.caps 落 DEFAULT_CAPS 32K/4K(未知模型保守缺省,modelCaps.ts)')
    assert(n.model.caps.vision === false && n.model.caps.thinking === false, '✓ {} → model.caps.vision / thinking 缺省 false(保守不猜)')
    assert(n.model.imageContentFormat === 'openai', '✓ {} → imageContentFormat 缺省 openai(createAgent 解构缺省同值)')
    assert(typeof n.model.lowCapsHint === 'string' && n.model.lowCapsHint.includes('能力低于推荐基线') && n.model.lowCapsHint.includes('(未命名)'), '✓ {} → lowCapsHint 有提示(32K/4K 低于 200K/32K 基线,模型名缺省「(未命名)」;装配期 warn 一次)')
    assert(n.prompt.system === undefined && n.prompt.appendWriteRules === true && n.prompt.augment === undefined, '✓ {} → prompt.system/augment 空;appendWriteRules 默认 true(options.ts「默认 true」)')
    assert(n.data.config === undefined && n.data.schemaHint === undefined && n.data.maxSnapshots === undefined, '✓ {} → data 无声明:schemaHint / maxSnapshots 透传 undefined(缺省由 createDataOps 取)')
    assert(n.data.conflict.policy === 'ask' && eqJson(n.data.conflict.watchFields, []), '✓ {} → conflict.policy 默认 ask(buildCore conflictMgr 闭包 `?? \'ask\'`);watchFields [](buildCore guard `?? []`,dataOps `?? []` 同义)')
    assert(n.data.onAudit === undefined, '✓ {} → onAudit undefined(未传且非 debug,原 `options.debug ? 包装 : undefined`)')
    assert(n.session.id === undefined && n.session.autoResume === true && n.session.title === undefined, '✓ {} → session.id/title 空;autoResume 默认 true(resolveAndLoad `!== false`)')
    assert(n.session.shareContext === false && n.session.autoTitle === true && n.session.titleModel === undefined, '✓ {} → shareContext false;autoTitle 默认 true(sessionLifecycle `!== false`);titleModel 链空')
    assert(eqJson(n.storage, { kind: 'memory' }), '✓ {} → storage {kind:memory}(缺省内存会话,resolveStorage 首行)')
    assert(n.skillStorage.enabled === true && n.skillStorage.config === undefined && n.skillStorage.id === undefined, '✓ {} → skillStorage 开、无配置、无 ctx 时 id undefined')
    assert(normalizeOptions({} as any, { agentId: 'a1' }).skillStorage.id === 'agent::a1', '✓ {} + ctx.agentId → skillStorage.id 缺省 `agent::<agentId>`(buildCore 原模板串)')
    assert(normalizeOptions({} as any, { agentId: '' }).skillStorage.id === 'agent::', '✓ ctx.agentId 为空串 → skillStorage.id 仍是 `agent::`(4.x `options.id ?? makeId()` 不吞空串,agentId 照样拼模板串;只判 undefined 不判真值)')
    assert(normalizeOptions({ skillStorage: { id: 'sk-x' } } as any, { agentId: '' }).skillStorage.id === 'sk-x', '✓ skillStorage.id 显式给定 → 优先于 agentId 缺省(含 agentId 为空串时)')
    assert(eqJson(n.capabilities, resolveCapabilities(undefined)), '✓ {} → capabilities === resolveCapabilities(undefined)(20 开关默认:13 开 7 关)')
    assert(n.features.staleReadInvalidation === undefined, '✓ {} → staleReadInvalidation 透传 undefined(harness 默认 true)')
    assert(n.features.vfs.enabled === true && n.features.vfs.initialFiles === undefined && n.features.vfs.maxBytes === undefined && n.features.vfs.poolBytes === undefined, '✓ {} → vfs 开(caps.vfs 默认 true)、三配置透传 undefined')
    assert(n.features.dom.inspect === false && n.features.dom.edit === false && n.features.dom.screenshot === undefined, '✓ {} → dom.inspect/edit 默认关(opt-in),screenshot 配置透传')
    assert(eqJson(n.features.verify, { enabled: false, maxAttempts: 2, check: undefined, adversarial: false, intent: false, capExplicitOff: false, explicitlyDisabled: false }), '✓ {} → verify 全关;maxAttempts 默认 2(buildCore `?? 2`)')
    assert(eqJson(n.features.checkpoint, { enabled: false, auto: true, maxCheckpoints: undefined }), '✓ {} → checkpoint 关;auto 默认 true(`!cp || … auto !== false`)')
    assert(n.features.hostWatch === null, '✓ {} → hostWatch null(未配置 = 不装 watcher)')
    assert(n.features.automation.enabled === false && n.features.automation.tokenBudget === undefined && n.features.automation.timeBudgetMs === undefined && n.features.automation.maxAutoRetries === undefined, '✓ {} → automation 关,三预算键透传')
    assert(n.features.humanConfirmation === true, '✓ {} → humanConfirmation 默认 true(humanConfirm 不传也开)')
    assert(n.context.preset === 'auto' && eqJson(n.context.tuning, {}), '✓ {} → context.preset 默认 auto(contextPreset.ts);tuning {}')
    assert(eqJson(n.context.resolved, resolveContextOptions({}, DEFAULT_CAPS.contextWindow)), '✓ {} → context.resolved === resolveContextOptions(预设 auto, caps.contextWindow)')
    assert(n.context.resolved.contextWindow === DEFAULT_CAPS.contextWindow && n.context.resolved.enableLLMSummary === true, '✓ {} → resolved.contextWindow 回落模型窗口;enableLLMSummary 兜底 true')
    assert(n.context.enableTrimLlm === true, '✓ {} → enableTrimLlm true(buildCore `enableLLMSummary !== false`)')
    assert(eqJson(n.context.trimPreserve, PRESET_PRESERVE.auto), '✓ {} → trimPreserve = PRESET_PRESERVE.auto([schema_data, read])')
    assert(n.context.maxMemoryRounds === DEFAULT_MAX_MEMORY_ROUNDS && DEFAULT_MAX_MEMORY_ROUNDS === 30, '✓ {} → maxMemoryRounds 默认 30(createChatSdk DEFAULT_MAX_MEMORY_ROUNDS)')
    assert(eqJson(n.context.summary, { model: undefined, modelExplicit: false, temperature: 0.3, maxTokens: 2048, timeoutMs: 15000 }), '✓ {} → summary 默认 0.3 / 2048 / 15000(llmResolver buildSummaryLlmInvoke 三处 `??`)')
    assert(eqJson(n.context.decision, { timeoutMs: 6000, maxTokens: 2048 }), '✓ {} → decision 默认 6000 / 2048(buildCompressDecisionInvoke 两处 `??`)')
    assert(n.limits.maxToolRounds === undefined && n.limits.maxPlanRevisions === undefined && n.limits.maxRetries === undefined && n.limits.maxParallelTools === undefined && n.limits.toolTimeoutMs === undefined, '✓ {} → limits 五键透传 undefined(缺省由 harness 取:30 / 5 / 2 / 1 / 120s)')
    assert(n.limits.roundTokenBudget === 0, '✓ {} → roundTokenBudget 默认 0(createAgent 调用处 `?? 0`)')
    assert(n.limits.stream.stallMs === DEFAULT_STREAM_STALL_MS && n.limits.stream.stallMs === 90_000, '✓ {} → stream.stallMs 默认 90s(DEFAULT_STREAM_STALL_MS)')
    assert(n.limits.stream.maxDurationMs === DEFAULT_STREAM_MAX_DURATION_MS && n.limits.stream.maxDurationMs === 1_800_000, '✓ {} → stream.maxDurationMs 默认 1800s(DEFAULT_STREAM_MAX_DURATION_MS)')
    assert(n.approval.present === false && n.approval.install === false && n.approval.remember === false && n.approval.preview === false, '✓ {} → approval 未配置:present/install/remember/preview 全 false')
    assert(n.approval.noRespMs === 30_000 && n.approval.timeoutMs === undefined, '✓ {} → approval.noRespMs 默认 30000(buildCore approvalNoRespMs 三元兜底);timeoutMs 透传')
    assert(n.subagent.spawn === true && eqJson(n.subagent.allowedTools, []), '✓ {} → subagent.spawn 默认 true(`enabled !== false`);allowedTools [](buildCore `?? []`)')
    assert(n.subagents === undefined, '✓ {} → subagents 保持 undefined(装配语义:不建预声明中间件;空数组才建)')
    assert(eqJson(n.ui, { enabled: true, streaming: true, dialog: {} }), '✓ {} → ui 开(`ui !== false`)、streaming 默认 true(_createChatSdk `?? true`)、dialog {}(resolveDialogConfig)')
    assert(n.i18n === undefined && n.locale === undefined && n.en === false, '✓ {} → i18n/locale 空,en false')
    assert(n.debug === undefined && n.onEvent === undefined, '✓ {} → debug/onEvent 透传 undefined')
    assert(eqJson(n.tools, []) && eqJson(n.skills, []) && eqJson(n.permissions, []) && eqJson(n.middleware, []) && eqJson(n.actions, {}), '✓ {} → tools/skills/permissions/middleware 缺省 [],actions 缺省 {}(各处 `|| []` / `?? {}`)')
    assert(n.memory.enabled === true && n.memory.source === undefined, '✓ {} → memory 开(caps.memory 默认 true),source 空')
    assert(n.proposals === undefined && n.mcp === undefined && n.images === undefined, '✓ {} → proposals/mcp/images 透传 undefined')
    assert(n.assembly.useDataOps && n.assembly.usePlanning && n.assembly.useMission && n.assembly.useWorkingMemory && n.assembly.useSkills && n.assembly.useMemory && n.assembly.useSubagent && n.assembly.useContextInspector, '✓ {} → assembly 八个默认开 use* 为 true')
    assert(!n.assembly.useDraft && !n.assembly.useAutomation && !n.assembly.useVerify && !n.assembly.useCheckpoint, '✓ {} → assembly 四个 opt-in use* 为 false')
    assert(n.assembly.useFocus === true && n.assembly.dataOpsActive === false, '✓ {} → useFocus(caps.focus && caps.dataOps)true;dataOpsActive false(无 data 声明)')
    assert(n.assembly.visualCapable === false && n.assembly.screenshotCapable === false && n.assembly.hasActions === false && n.assembly.hasProposals === false, '✓ {} → visualCapable/screenshotCapable/hasActions/hasProposals false')
    assert(n.assembly.proposalReadName === null && n.assembly.proposalWriteName === null, '✓ {} → 提案工具名 null(未配 proposals)')
    assert(n.assembly.hostReadActionNames.size === 0 && n.assembly.deferredWriteActionNames.size === 0, '✓ {} → 两个语义标记集为空')
    assert(n.assembly.checkpointAuto === true && n.assembly.verifyMaxAttempts === 2 && n.assembly.imageContentFormat === 'openai', '✓ {} → assembly.checkpointAuto / verifyMaxAttempts / imageContentFormat 默认')
  }

  // =====================================================================
  // 2. 66 个顶层键 + 主要嵌套键的落点(表驱动;same = 引用透传,json = 值相等)
  // =====================================================================
  {
    const check = (name: string, raw: any, path: string, expect: unknown, mode: 'same' | 'json' | 'eq' = 'eq') => {
      // 路径以 " typeof" 结尾 → 断言值的类型(函数/对象等形态而非内容)
      const wantTypeof = path.endsWith(' typeof')
      const v = get(normalizeOptions(raw as any, { agentId: 'agt' }), wantTypeof ? path.slice(0, -7) : path)
      const got = wantTypeof ? typeof v : v
      const ok = mode === 'same' ? v === expect : mode === 'json' ? eqJson(v, expect) : got === expect
      assert(ok, `✓ 键落点 → ${name}:${path} = ${mode === 'same' ? '(同引用)' : json(expect)}`)
    }
    // 1 container
    check('container', { container: '#x' }, 'container', '#x')
    const el = { tag: 'div' }
    check('container(元素)', { container: el }, 'container', el, 'same')
    // 2 ui
    check('ui:false', { ui: false }, 'ui.enabled', false)
    check('ui:true', { ui: true }, 'ui.enabled', true)
    check("ui:'default'", { ui: 'default' }, 'ui.enabled', true)
    // 3 llm
    const inst = stubInstance({ contextWindow: 250_000, vision: true, model: 'm-x' })
    check('llm 实例', { llm: inst }, 'model.input', inst, 'same')
    check('llm 实例 → isInstance', { llm: inst }, 'model.isInstance', true)
    check('llm 实例自有 contextWindow 进 caps', { llm: inst }, 'model.caps.contextWindow', 250_000)
    check('llm 实例自有 vision 进 caps', { llm: inst }, 'model.caps.vision', true)
    check('llm 实例 .model 作 name', { llm: inst }, 'model.name', 'm-x')
    const cfgObj = { apiKey: 'k', model: 'deepseek-v4', provider: 'anthropic' as const }
    check('llm 配置', { llm: cfgObj }, 'model.config', cfgObj, 'same')
    check('llm 配置 → 非实例', { llm: cfgObj }, 'model.isInstance', false)
    check('llm 配置 provider anthropic → imageContentFormat', { llm: cfgObj }, 'model.imageContentFormat', 'anthropic')
    check('llm 配置查表 deepseek-v4 → 1M 窗口', { llm: cfgObj }, 'model.caps.contextWindow', 1_048_576)
    check('llm 实例路径 imageContentFormat 恒 openai', { llm: inst }, 'model.imageContentFormat', 'openai')
    // 4 id
    check('id', { id: 'stable' }, 'id', 'stable')
    // 5 storage(四形态见 §8)
    check('storage', { storage: 'local' }, 'storage', { kind: 'backend', backend: 'local' }, 'json')
    // 6 session
    check('session.id', { session: { id: 's1' } }, 'session.id', 's1')
    check('session.autoResume:false', { session: { autoResume: false } }, 'session.autoResume', false)
    check('session.title', { session: { title: 'T' } }, 'session.title', 'T')
    // 7 shareContext
    check('shareContext', { shareContext: true }, 'session.shareContext', true)
    // 8 systemPrompt
    check('systemPrompt', { systemPrompt: '你是 X' }, 'prompt.system', '你是 X')
    // 9 appendReliableWriteRules
    check('appendReliableWriteRules:false', { appendReliableWriteRules: false }, 'prompt.appendWriteRules', false)
    // 10 augmentSystem
    const aug = () => 'seg'
    check('augmentSystem', { augmentSystem: aug }, 'prompt.augment', aug, 'same')
    // 11 tools
    const tools = [{ name: 't' }] as any
    check('tools', { tools }, 'tools', tools, 'same')
    // 12 actions
    const actions = { save: { description: 'd', run: async () => 'ok' } } as any
    check('actions', { actions }, 'actions', actions, 'same')
    check('actions → hasActions', { actions }, 'assembly.hasActions', true)
    // 13 skills
    const skills = [{ name: 's', description: 'd', getContent: () => '' }] as any
    check('skills', { skills }, 'skills', skills, 'same')
    // 14 skillStorage
    const ss = { backend: 'local' as const, id: 'shared' }
    check('skillStorage 对象', { skillStorage: ss }, 'skillStorage.config', ss, 'same')
    check('skillStorage.id 显式', { skillStorage: ss }, 'skillStorage.id', 'shared')
    check('skillStorage:false', { skillStorage: false }, 'skillStorage.enabled', false)
    // 15 memory
    const memFn = () => 'M'
    check('memory 函数', { memory: memFn }, 'memory.source', memFn, 'same')
    check('memory 字符串', { memory: 'M' }, 'memory.source', 'M')
    check('memory 关(capabilities.memory:false)', { memory: 'M', capabilities: { memory: false } }, 'memory.enabled', false)
    // 16 data
    const schema = { safeParse: () => ({ success: true }) } as any
    const bind = { a: 1 }
    const data = { schema, bind } as any
    check('data → config 透传 schema', { data }, 'data.config.schema', schema, 'same')
    check('data → description 缺省「主数据对象」', { data }, 'data.config.description', '主数据对象')
    check('data → description 显式', { data: { ...data, description: 'D' } }, 'data.config.description', 'D')
    check('data → dataOpsActive', { data }, 'assembly.dataOpsActive', true)
    // 17 schemaHint
    check('schemaHint', { schemaHint: { maxKeys: 3 } }, 'data.schemaHint', { maxKeys: 3 }, 'json')
    // 18 permissions
    const perms = [{ tool: 'write', paths: ['$.secret'], action: 'deny' }] as any
    check('permissions', { permissions: perms }, 'permissions', perms, 'same')
    // 19 middleware
    const mws = [{ name: 'x' }] as any
    check('middleware', { middleware: mws }, 'middleware', mws, 'same')
    // 20 vfs(三嵌套键)
    check('vfs.initialFiles', { vfs: { initialFiles: { a: 'b' } } }, 'features.vfs.initialFiles', { a: 'b' }, 'json')
    check('vfs.maxBytes', { vfs: { maxBytes: 123 } }, 'features.vfs.maxBytes', 123)
    check('vfs.poolBytes', { vfs: { poolBytes: { drafts: 9 } } }, 'features.vfs.poolBytes', { drafts: 9 }, 'json')
    // 21 maxSnapshots
    check('maxSnapshots', { maxSnapshots: 5 }, 'data.maxSnapshots', 5)
    // 22 conflictPolicy
    check('conflictPolicy', { conflictPolicy: 'overwrite' }, 'data.conflict.policy', 'overwrite')
    // 23 conflictWatchFields
    check('conflictWatchFields', { conflictWatchFields: ['title', '*'] }, 'data.conflict.watchFields', ['title', '*'], 'json')
    // 24 onAudit
    const onAudit = () => {}
    check('onAudit', { onAudit }, 'data.onAudit', onAudit, 'same')
    check('onAudit 缺省 + debug → console 包装', { debug: true }, 'data.onAudit typeof', 'function')
    // 25 maxMemoryRounds
    check('maxMemoryRounds', { maxMemoryRounds: 5 }, 'context.maxMemoryRounds', 5)
    // 26 debug
    check('debug', { debug: true }, 'debug', true)
    // 27-32 limits 透传
    check('maxToolRounds', { maxToolRounds: 12 }, 'limits.maxToolRounds', 12)
    check('maxPlanRevisions', { maxPlanRevisions: 2 }, 'limits.maxPlanRevisions', 2)
    check('maxRetries', { maxRetries: 0 }, 'limits.maxRetries', 0)
    check('streamStallMs', { streamStallMs: 1000 }, 'limits.stream.stallMs', 1000)
    check('streamStallMs:0 关', { streamStallMs: 0 }, 'limits.stream.stallMs', 0)
    check('streamMaxDurationMs', { streamMaxDurationMs: 2000 }, 'limits.stream.maxDurationMs', 2000)
    check('toolTimeoutMs', { toolTimeoutMs: 0 }, 'limits.toolTimeoutMs', 0)
    // 33 tokenBudget / 36 timeBudgetMs / 37 maxAutoRetries → automation
    check('tokenBudget', { tokenBudget: 999 }, 'features.automation.tokenBudget', 999)
    check('timeBudgetMs', { timeBudgetMs: 888 }, 'features.automation.timeBudgetMs', 888)
    check('maxAutoRetries(登记不消费)', { maxAutoRetries: 2 }, 'features.automation.maxAutoRetries', 2)
    check('automation.enabled 仍只看 capabilities.automation', { tokenBudget: 999 }, 'features.automation.enabled', false)
    // 34 roundTokenBudget
    check('roundTokenBudget', { roundTokenBudget: 777 }, 'limits.roundTokenBudget', 777)
    // 35 staleReadInvalidation
    check('staleReadInvalidation:false', { staleReadInvalidation: false }, 'features.staleReadInvalidation', false)
    check('staleReadInvalidation:true', { staleReadInvalidation: true }, 'features.staleReadInvalidation', true)
    // 38 maxParallelTools
    check('maxParallelTools', { maxParallelTools: 3 }, 'limits.maxParallelTools', 3)
    // 39/40 contextWindow / maxOutputTokens → decl 并进 caps
    check('contextWindow 顶层 → decl', { contextWindow: 500_000 }, 'model.decl.contextWindow', 500_000)
    check('contextWindow 顶层 → caps', { contextWindow: 500_000 }, 'model.caps.contextWindow', 500_000)
    check('maxOutputTokens 顶层 → caps', { maxOutputTokens: 60_000 }, 'model.caps.maxOutputTokens', 60_000)
    check('顶层 contextWindow 压过 llm.contextWindow', { llm: { apiKey: 'k', contextWindow: 300_000 }, contextWindow: 500_000 }, 'model.caps.contextWindow', 500_000)
    check('llm.contextWindow 压过查表', { llm: { apiKey: 'k', model: 'deepseek-v4', contextWindow: 300_000 } }, 'model.caps.contextWindow', 300_000)
    // 41 images
    const images = { describe: async () => 'd' } as any
    check('images', { images }, 'images', images, 'same')
    check('images.describe → visualCapable(无 vision)', { images }, 'assembly.visualCapable', true)
    // 42 screenshot
    check('screenshot', { screenshot: { renderer: (() => '') as any } }, 'features.dom.screenshot typeof', 'object')
    // 43 capabilities(见 §3)
    check('capabilities 最小集 → useDataOps false', { capabilities: { dataOps: false } }, 'assembly.useDataOps', false)
    // 44 subagent(11 嵌套键)
    const sub = { enabled: false, allowedTools: ['read'], systemPrompt: 'S', temperature: 0.1, maxTokens: 99, skills: [{ name: 'k', description: 'd', getContent: () => '' }] as any, llm: { apiKey: 'k2' }, maxDepth: 2, maxParallel: 5, timeoutMs: 1000, thinkingMode: 'deep' as const }
    check('subagent.enabled:false → spawn', { subagent: sub }, 'subagent.spawn', false)
    check('subagent.allowedTools', { subagent: sub }, 'subagent.allowedTools', ['read'], 'json')
    check('subagent.systemPrompt', { subagent: sub }, 'subagent.systemPrompt', 'S')
    check('subagent.temperature', { subagent: sub }, 'subagent.temperature', 0.1)
    check('subagent.maxTokens', { subagent: sub }, 'subagent.maxTokens', 99)
    check('subagent.skills', { subagent: sub }, 'subagent.skills', sub.skills, 'same')
    check('subagent.llm → model', { subagent: sub }, 'subagent.model', sub.llm, 'same')
    check('subagent.maxDepth', { subagent: sub }, 'subagent.maxDepth', 2)
    check('subagent.maxParallel', { subagent: sub }, 'subagent.maxParallel', 5)
    check('subagent.timeoutMs', { subagent: sub }, 'subagent.timeoutMs', 1000)
    check('subagent.thinkingMode', { subagent: sub }, 'subagent.thinkingMode', 'deep')
    // 45 subagents
    const subs = [{ id: 'w', description: 'd' }] as any
    check('subagents', { subagents: subs }, 'subagents', subs, 'same')
    const emptySubs: any[] = []
    check('subagents:[] 保持空数组(非 undefined)', { subagents: emptySubs }, 'subagents', emptySubs, 'same')
    // 46 verify(组合见 §5)
    check('verify.check', { verify: { check: ((() => ({ ok: true })) as any) } }, 'features.verify.check typeof', 'function')
    // 47 humanConfirm(见 §7)
    check('humanConfirm:false', { humanConfirm: false }, 'features.humanConfirmation', false)
    // 48 approval(矩阵见 §6)
    check('approval.tools', { approval: { tools: ['write'] } }, 'approval.tools', ['write'], 'json')
    check('approval.previewWrite', { approval: { previewWrite: (() => null) as any } }, 'approval.previewWrite typeof', 'function')
    check('approval.humanConfirmTool 透传', { approval: { humanConfirmTool: true } }, 'approval.humanConfirmTool', true)
    // 49 checkpoint
    check('checkpoint:true → enabled/auto', { checkpoint: true }, 'features.checkpoint', { enabled: true, auto: true, maxCheckpoints: undefined }, 'json')
    check('checkpoint 对象', { checkpoint: { maxCheckpoints: 3, auto: false } }, 'features.checkpoint', { enabled: true, auto: false, maxCheckpoints: 3 }, 'json')
    // 50 mcp
    const mcp = [{ name: 'm', url: 'http://x' }] as any
    check('mcp', { mcp }, 'mcp', mcp, 'same')
    // 51/52 contextOptions / contextPreset(见 §9)
    check('contextPreset', { contextPreset: 'complex' }, 'context.preset', 'complex')
    // 53 summaryLlm
    const sumLlm = { apiKey: 's' }
    check('summaryLlm → context.summary.model', { llm: { apiKey: 'k' }, summaryLlm: sumLlm }, 'context.summary.model', sumLlm, 'same')
    check('summaryLlm 未传 → 回落主模型', { llm: sumLlm }, 'context.summary.model', sumLlm, 'same')
    check('summaryLlm → modelExplicit', { summaryLlm: sumLlm }, 'context.summary.modelExplicit', true)
    // 54 titleLlm
    const titLlm = { apiKey: 't' }
    check('titleLlm → session.titleModel(优先)', { llm: { apiKey: 'k' }, summaryLlm: sumLlm, titleLlm: titLlm }, 'session.titleModel', titLlm, 'same')
    check('titleLlm 未传 → 回落 summaryLlm', { llm: { apiKey: 'k' }, summaryLlm: sumLlm }, 'session.titleModel', sumLlm, 'same')
    check('titleLlm/summaryLlm 都未传 → 回落 llm', { llm: titLlm }, 'session.titleModel', titLlm, 'same')
    // 55 autoTitle
    check('autoTitle:false', { autoTitle: false }, 'session.autoTitle', false)
    // 56-59 摘要与决策调参
    check('summaryTemperature', { summaryTemperature: 0.9 }, 'context.summary.temperature', 0.9)
    check('summaryMaxTokens', { summaryMaxTokens: 1024 }, 'context.summary.maxTokens', 1024)
    check('summaryTimeoutMs', { summaryTimeoutMs: 1 }, 'context.summary.timeoutMs', 1)
    check('decisionTimeoutMs', { decisionTimeoutMs: 2 }, 'context.decision.timeoutMs', 2)
    check('decisionMaxTokens', { decisionMaxTokens: 3 }, 'context.decision.maxTokens', 3)
    // 60 onEvent
    const onEvent = () => {}
    check('onEvent', { onEvent }, 'onEvent', onEvent, 'same')
    // 61 streaming
    check('streaming:false', { streaming: false }, 'ui.streaming', false)
    // 62 dialog
    const dlg = { title: 'T', drawer: true }
    check('dialog', { dialog: dlg }, 'ui.dialog', dlg, 'same')
    check('ui.dialog 与 resolveDialogConfig 同值', { dialog: dlg }, 'ui.dialog', resolveDialogConfig({ dialog: dlg } as any), 'same')
    // 63 i18n
    const i18n = { locale: 'en-US' as const, messages: { statusDone: 'ok' } }
    check('i18n', { i18n }, 'i18n', i18n, 'same')
    check('i18n.locale → locale', { i18n }, 'locale', 'en-US')
    check('i18n.locale en-US → en', { i18n }, 'en', true)
    check('i18n 缺省 → en false', {}, 'en', false)
    // 64 hostWatch
    check('hostWatch:true → {url:true}', { hostWatch: true }, 'features.hostWatch', { url: true }, 'json')
    const hw = { pushState: true, debounceMs: 10 }
    check('hostWatch 对象透传', { hostWatch: hw }, 'features.hostWatch', hw, 'same')
    check('hostWatch:false → null', { hostWatch: false }, 'features.hostWatch', null, 'eq')
    // 65 proposals
    const props = { read: () => null, onProposal: () => '', toolName: 'p2', readToolName: 'r2' } as any
    check('proposals', { proposals: props }, 'proposals', props, 'same')
    check('proposals → hasProposals', { proposals: props }, 'assembly.hasProposals', true)
    check('proposals.toolName → proposalWriteName', { proposals: props }, 'assembly.proposalWriteName', 'p2')
    check('proposals.readToolName → proposalReadName', { proposals: props }, 'assembly.proposalReadName', 'r2')
    check('proposals 缺省工具名', { proposals: { read: () => null, onProposal: () => '' } as any }, 'assembly.proposalReadName', 'read_content')
    check('proposals 缺省写工具名', { proposals: { read: () => null, onProposal: () => '' } as any }, 'assembly.proposalWriteName', 'propose_content')
    check('proposals.readToolName 空串 → `||` 回缺省(非 ??)', { proposals: { read: () => null, onProposal: () => '', readToolName: '' } as any }, 'assembly.proposalReadName', 'read_content')
    assert(normalizeOptions({ proposals: { read: () => null, onProposal: () => '', readToolName: 'r2' } as any }).assembly.hostReadActionNames.has('r2'), '✓ proposals.readToolName → 进 hostReadActionNames(S2 失效面)')
    // actions 语义标记
    const acts2 = { a: { description: 'd', run: async () => '', readsHostState: true }, b: { description: 'd', run: async () => '', deferredWrite: true } } as any
    const nSem = normalizeOptions({ actions: acts2 } as any)
    assert(nSem.assembly.hostReadActionNames.size === 1 && nSem.assembly.hostReadActionNames.has('a'), '✓ actions.readsHostState → hostReadActionNames = {a}')
    assert(nSem.assembly.deferredWriteActionNames.size === 1 && nSem.assembly.deferredWriteActionNames.has('b'), '✓ actions.deferredWrite → deferredWriteActionNames = {b}')
  }

  // =====================================================================
  // 3. capabilities 与 resolveCapabilities 同源(注册表是唯一规则;这里不另写一份)
  // =====================================================================
  {
    const same = (caps: any, label: string) => {
      const n = normalizeOptions({ capabilities: caps } as any)
      const rc = resolveCapabilities(caps)
      assert(eqJson(n.capabilities, rc), `✓ ResolvedCapabilities === resolveCapabilities(caps) → ${label}`)
      assert(Object.keys(n.capabilities).length === CAPABILITIES.length, `✓ capabilities 键数 = 注册表 ${CAPABILITIES.length} → ${label}`)
    }
    same(undefined, '缺省')
    same({ dataOps: false, fetch: false, planning: false, missionAnchor: false, workingMemory: false, focus: false, skills: false, vfs: false, summarization: false, memory: false, subagent: false, inspectEnv: false, contextInspector: false }, 'MIN_CAPS 全关')
    same({ draftWrite: true }, 'draftWrite:true')
    same({ domInspect: true, domEdit: true }, 'domInspect + domEdit')
    same({ verify: true }, 'verify:true')
    same({ agentCompression: true, summarization: false }, 'agentCompression + summarization:false')
    const n = normalizeOptions({ capabilities: { dataOps: false } } as any)
    assert(!n.assembly.useDataOps && !n.assembly.dataOpsActive && n.assembly.useFocus === false, '✓ capabilities.dataOps:false → useDataOps / dataOpsActive / useFocus 全 false(focus 工具装配门)')
    assert(n.features.dom.inspect === false && n.features.vfs.enabled === true && n.memory.enabled === true && n.assembly.useSubagent === true, '✓ capabilities 子键分流到 features/assembly/memory(vfs/memory/subagent 默认开)')
    const n2 = normalizeOptions({ capabilities: { domInspect: true, skills: false, memory: false, vfs: false, subagent: false } } as any)
    assert(n2.features.dom.inspect === true && n2.assembly.useSkills === false && n2.memory.enabled === false && n2.features.vfs.enabled === false && n2.assembly.useSubagent === false, '✓ capabilities 五开关各自落点(dom.inspect / useSkills / memory.enabled / vfs.enabled / useSubagent)')
  }

  // =====================================================================
  // 4. 依赖未满足 → 强制关(4.x resolveCapabilities 的 requires 二轮;5.0 才改自动补齐)
  // =====================================================================
  {
    const n = normalizeOptions({ capabilities: { draftWrite: true, dataOps: false } } as any)
    assert(n.capabilities.draftWrite === false && n.assembly.useDraft === false, '✓ draftWrite:true + dataOps:false → 强制关(requires dataOps + vfs)')
    const n2 = normalizeOptions({ capabilities: { draftWrite: true, vfs: false } } as any)
    assert(n2.capabilities.draftWrite === false, '✓ draftWrite:true + vfs:false → 强制关')
    const n3 = normalizeOptions({ capabilities: { domEdit: true } } as any)
    assert(n3.capabilities.domEdit === false && n3.features.dom.edit === false, '✓ domEdit:true 未开 domInspect → 强制关(requires domInspect)')
    const n4 = normalizeOptions({ capabilities: { domEdit: true, domInspect: true } } as any)
    assert(n4.capabilities.domEdit === true && n4.features.dom.edit === true && n4.features.dom.inspect === true, '✓ domEdit + domInspect 同开 → 都开')
    const n5 = normalizeOptions({ capabilities: { agentCompression: true, summarization: false } } as any)
    assert(n5.capabilities.agentCompression === false, '✓ agentCompression + summarization:false → 强制关')
    const n6 = normalizeOptions({ capabilities: { draftWrite: true } } as any)
    assert(n6.capabilities.draftWrite === true && n6.assembly.useDraft === true, '✓ draftWrite:true(依赖默认开)→ 开')
    assert(normalizeOptions({ capabilities: { verify: 'yes' as any } } as any).capabilities.verify === false, '✓ opt-in 开关非严格 true 不开(`=== true`)')
    assert(normalizeOptions({ capabilities: { dataOps: 0 as any } } as any).capabilities.dataOps === true, '✓ opt-out 开关非严格 false 不关(`!== false`)')
  }

  // =====================================================================
  // 5. verify:意图推断与 enabled 优先级(4.x 原样;verify:{} 本阶段仍是「关」)
  // =====================================================================
  {
    type V = NonNullable<NormalizedOptions['features']['verify']>
    const v = (raw: any): V => normalizeOptions(raw as any).features.verify
    const full = (x: V): string => json(x)
    assert(full(v({})) === json({ enabled: false, maxAttempts: 2, check: undefined, adversarial: false, intent: false, capExplicitOff: false, explicitlyDisabled: false }), '✓ verify 未传 → 关')
    assert(v({ verify: {} }).enabled === false && v({ verify: {} }).intent === false, '✓ verify:{} → 关、无意图(4.x 现状;5.0 改为开)')
    assert(v({ capabilities: { verify: true } }).enabled === true && v({ capabilities: { verify: true } }).intent === false, '✓ capabilities.verify:true 单独 → 开(caps 路径,无意图)')
    assert(v({ capabilities: { verify: true } }).maxAttempts === 2 && v({ capabilities: { verify: true } }).check === undefined, '✓ capabilities.verify:true → maxAttempts 2、check 缺省由 createVerifyBackCheck 兜')
    assert(v({ capabilities: { verify: true }, verify: {} }).enabled === true, '✓ capabilities.verify:true + verify:{} → 开(parity verify-true-with-options)')
    assert(v({ verify: { check: () => ({ ok: true }) } }).enabled === true && v({ verify: { check: () => ({ ok: true }) } }).intent === true, '✓ verify.check → 意图开(无需 capabilities.verify)')
    assert(v({ verify: { maxAttempts: 3 } }).enabled === true && v({ verify: { maxAttempts: 3 } }).maxAttempts === 3, '✓ verify.maxAttempts:3 → 意图开,取 3')
    assert(v({ verify: { adversarial: true } }).enabled === true && v({ verify: { adversarial: true } }).adversarial === true, '✓ verify.adversarial:true → 意图开,adversarial true')
    assert(v({ verify: { maxAttempts: 0 } }).enabled === false && v({ verify: { maxAttempts: 0 } }).intent === false, '✓ verify.maxAttempts:0 → 0 falsy 不算意图、enabled 关(4.x 静默关;5.0 改报错)')
    assert(v({ capabilities: { verify: true }, verify: { maxAttempts: 0 } }).enabled === false && v({ capabilities: { verify: true }, verify: { maxAttempts: 0 } }).intent === false, '✓ capabilities.verify:true + maxAttempts:0 → caps 开但 maxAttempts<=0 关')
    assert(v({ capabilities: { verify: true }, verify: { enabled: false } }).enabled === false, '✓ capabilities.verify:true + verify.enabled:false → enabled:false 优先级最高')
    assert(v({ capabilities: { verify: false }, verify: { check: () => ({ ok: true }) } }).enabled === false && v({ capabilities: { verify: false }, verify: { check: () => ({ ok: true }) } }).capExplicitOff === true, '✓ capabilities.verify 显式 false + verify.check → 不自动开(capExplicitOff)')
    assert(v({ capabilities: { verify: false }, verify: { maxAttempts: 3 } }).enabled === false, '✓ capabilities.verify 显式 false + verify.maxAttempts → 不自动开')
    assert(v({ verify: { enabled: false, check: () => ({ ok: true }) } }).explicitlyDisabled === true && v({ verify: { enabled: false, check: () => ({ ok: true }) } }).enabled === false, '✓ verify.enabled:false → explicitlyDisabled(装配期 warn 的排除条件)')
    assert(v({ capabilities: { verify: true }, verify: { enabled: false, maxAttempts: 0 } }).enabled === false, '✓ caps 开 + enabled:false + maxAttempts:0 → 关(三重叠加)')
  }

  // =====================================================================
  // 6. approval 安装矩阵 + 无响应时长归一(4.x buildCore 原样)
  // =====================================================================
  {
    const ap = (raw: any) => normalizeOptions(raw as any).approval
    assert(ap({}).present === false && ap({}).install === false, '✓ approval 未传 → present/install false')
    assert(ap({ approval: {} }).present === true && ap({ approval: {} }).install === false, '✓ approval:{} → present 但不安装(4.x 现状;5.0 改为装 + 全放行 + 警告)')
    assert(ap({ approval: { tools: [] } }).install === true, '✓ approval.tools:[] → 安装(tools !== undefined,含空数组)')
    assert(ap({ approval: { tools: ['write'] } }).install === true, '✓ approval.tools:[write] → 安装')
    assert(ap({ approval: { confirm: () => false } }).install === true, '✓ approval.confirm → 安装')
    assert(ap({ approval: { remember: true } }).install === true && ap({ approval: { remember: true } }).remember === true, '✓ approval.remember:true → 安装、remember true')
    assert(ap({ approval: { remember: false } }).install === false && ap({ approval: { remember: false } }).remember === false, '✓ approval.remember:false → 不安装(=== true 判)')
    assert(ap({ approval: { timeoutMs: 5000 } }).install === false && ap({ approval: { timeoutMs: 5000 } }).noRespMs === 5000, '✓ 只有 timeoutMs → 不安装;noRespMs 取显式正值')
    assert(ap({ approval: { preview: true } }).install === false && ap({ approval: { preview: true } }).preview === true, '✓ 只有 preview → 不安装;preview true(=== true 判)')
    assert(ap({ approval: { previewWrite: () => null } }).install === false, '✓ 只有 previewWrite → 不安装')
    assert(ap({ approval: { humanConfirmTool: false } }).install === false, '✓ 只有 humanConfirmTool → 不安装')
    assert(ap({}).noRespMs === 30_000, '✓ approval.timeoutMs 未传 → noRespMs 30000(无 UI 路径 30s 自动拒)')
    assert(ap({ approval: { timeoutMs: 0 } }).noRespMs === 30_000, '✓ approval.timeoutMs:0 → noRespMs 30000(既非正也非负,落兜底;4.x 现状,5.0 统一为不超时)')
    assert(ap({ approval: { timeoutMs: Infinity } }).noRespMs === 0, '✓ approval.timeoutMs:Infinity → noRespMs 0(关)')
    assert(ap({ approval: { timeoutMs: -1 } }).noRespMs === 0, '✓ approval.timeoutMs:-1 → noRespMs 0(关)')
    assert(ap({ approval: { timeoutMs: Number.NaN } }).noRespMs === 0, '✓ approval.timeoutMs:NaN → 非有限 → noRespMs 0')
    assert(ap({ approval: { timeoutMs: 5000 } }).timeoutMs === 5000, '✓ approval.timeoutMs 原值透传(中间件 `timeoutMs ?? noRespMs` 用)')
    assert(ap({ approval: { tools: ['write'], confirm: () => true, remember: true } }).install === true, '✓ 三条件任一 → 安装')
  }

  // =====================================================================
  // 7. humanConfirm 合成(humanConfirm !== false 且 approval 存在时 humanConfirmTool !== false)
  // =====================================================================
  {
    const hc = (raw: any) => normalizeOptions(raw as any).features.humanConfirmation
    assert(hc({}) === true, '✓ 默认 → humanConfirmation true')
    assert(hc({ humanConfirm: false }) === false, '✓ humanConfirm:false → false')
    assert(hc({ approval: { humanConfirmTool: false } }) === false, '✓ approval.humanConfirmTool:false → false')
    assert(hc({ approval: { humanConfirmTool: true } }) === true, '✓ approval.humanConfirmTool:true → true')
    assert(hc({ approval: {} }) === true, '✓ approval 存在但未写 humanConfirmTool → true(默认 true)')
    assert(hc({ humanConfirm: true, approval: { humanConfirmTool: false } }) === false, '✓ humanConfirm:true + humanConfirmTool:false → false(AND)')
    assert(hc({ humanConfirm: false, approval: { humanConfirmTool: true } }) === false, '✓ humanConfirm:false + humanConfirmTool:true → false(AND)')
    assert(hc({ humanConfirm: false, approval: { tools: ['write'] } }) === false, '✓ humanConfirm:false 与审批安装与否无关 → false')
  }

  // =====================================================================
  // 8. storage 四形态 + resolveStorage / resolveDialogConfig 公共入口与归一同源
  // =====================================================================
  {
    assert(eqJson(decideStorage(undefined), { kind: 'memory' }), '✓ decideStorage(undefined) → memory')
    assert(eqJson(decideStorage(false), { kind: 'off' }), '✓ decideStorage(false) → off')
    assert(eqJson(decideStorage('indexed'), { kind: 'backend', backend: 'indexed' }), '✓ decideStorage(indexed) → backend')
    assert(eqJson(decideStorage({ backend: 'local', dbName: 'x' }), { kind: 'config', config: { backend: 'local', dbName: 'x' } }), '✓ decideStorage(对象) → config')
    assert(eqJson(decideStorage({ enabled: false, backend: 'local' }), { kind: 'off' }), '✓ decideStorage({enabled:false,…}) → off')
    assert(eqJson(normalizeOptions({ storage: false } as any).storage, { kind: 'off' }), '✓ storage:false → off')
    assert(eqJson(normalizeOptions({ storage: 'session' } as any).storage, { kind: 'backend', backend: 'session' }), "✓ storage:'session' → backend session")
    assert(eqJson(normalizeOptions({ storage: { enabled: false } } as any).storage, { kind: 'off' }), '✓ storage:{enabled:false} → off')
    assert(eqJson(normalizeOptions({ storage: { backend: 'local' } } as any).storage, { kind: 'config', config: { backend: 'local' } }), '✓ storage 对象 → config')
    assert(resolveStorage(false) === null && resolveStorage({ enabled: false }) === null, '✓ resolveStorage 公共入口:off 形态 → null(与 decideStorage 同源)')
    assert(resolveStorage('memory') !== null && typeof resolveStorage('memory')?.save === 'function', '✓ resolveStorage 公共入口:memory 后端 → 有 store')
    assert(resolveStorage(undefined) !== null, '✓ resolveStorage 公共入口:未传 → 内存会话 store(3.9+ 缺省)')
    const dlg = { title: 'x' }
    assert(resolveDialogConfig({ dialog: dlg } as any) === dlg && eqJson(resolveDialogConfig({} as any), {}), '✓ resolveDialogConfig 公共入口:dialog 透传 / 缺省 {}(与 ui.dialog 同规则)')
  }

  // =====================================================================
  // 9. contextOptions 与预设合并、轮数上限、摘要/决策调参
  // =====================================================================
  {
    const llm = { apiKey: 'k', contextWindow: 300_000 }
    const n1 = normalizeOptions({ llm, contextPreset: 'conservative' } as any)
    assert(eqJson(n1.context.resolved, resolveContextOptions({ contextPreset: 'conservative' }, 300_000)), "✓ contextPreset conservative → resolved === resolveContextOptions(同参)")
    assert(n1.context.resolved.summaryThresholdRatio === 0.7 && n1.context.resolved.recallTopK === 2 && n1.context.resolved.enableLLMSummary === false, '✓ conservative 预设值:阈值 0.7 / Top-2 / 关 LLM 摘要')
    assert(n1.context.enableTrimLlm === false, '✓ conservative → enableTrimLlm false(trim 异步 LLM 增强不触发)')
    assert(eqJson(n1.context.trimPreserve, PRESET_PRESERVE.conservative), '✓ conservative → trimPreserve [schema_data]')
    const n2 = normalizeOptions({ llm, contextPreset: 'conservative', contextOptions: { recallTopK: 7, enableLLMSummary: true } } as any)
    assert(n2.context.resolved.recallTopK === 7 && n2.context.resolved.enableLLMSummary === true && n2.context.resolved.summaryThresholdRatio === 0.7, '✓ contextOptions 细参覆盖预设个别字段,其余保留预设')
    assert(n2.context.enableTrimLlm === true, '✓ contextOptions.enableLLMSummary:true 覆盖 conservative 的 false')
    assert(n2.context.resolved.contextWindow === 300_000, '✓ resolved.contextWindow 回落模型窗口(llm.contextWindow)')
    const n3 = normalizeOptions({ llm, contextOptions: false } as any)
    assert(eqJson(n3.context.tuning, {}) && n3.context.resolved.summaryThresholdRatio === 0.5, '✓ contextOptions:false → tuning {},预设仍生效(压缩阈值等照预设解析)')
    // 4.36.0 缺陷修复:文档承诺「false 关闭 summarization 中间件」(doc/context-management.md、集成 skill 选项表);修前该取值不影响能力位、
    // 而 trimPreserve 取到 false,buildCore 的 new Set(false) 在构造期抛 TypeError —— 从未真正可用。现在归一到能力注册表(与 summarization:false 同义)
    assert(n3.capabilities.summarization === false, '✓ contextOptions:false → capabilities.summarization 归一为 false(4.36.0 起按文档关闭 summarization 中间件)')
    const n3Ref = normalizeOptions({ llm } as any)
    const capDiff = Object.keys(n3Ref.capabilities).filter((k) => n3Ref.capabilities[k] !== n3.capabilities[k])
    assert(capDiff.join() === 'summarization', `✓ contextOptions:false → 只动 summarization 一个能力位,其余与不传时逐项相同(实际差异:${capDiff.join() || '无'})`)
    assert(eqJson(n3.context.trimPreserve, PRESET_PRESERVE.auto) && Array.isArray(n3.context.trimPreserve), '✓ contextOptions:false → trimPreserve 回落预设保留集(数组;4.36.0 前取到 false)')
    assert(new Set(n3.context.trimPreserve).size > 0, '✓ contextOptions:false → new Set(trimPreserve) 可构造(修前抛 false is not iterable)')
    assert(normalizeOptions({ llm, contextOptions: false, capabilities: { summarization: true } } as any).capabilities.summarization === false, '✓ contextOptions:false + 显式 capabilities.summarization:true → false 优先(文档:关闭压缩)')
    assert(normalizeOptions({ llm, contextOptions: false, capabilities: { agentCompression: true } } as any).capabilities.agentCompression === false, '✓ contextOptions:false + agentCompression:true → summarization 关则 agentCompression 随 requires 强制关')
    const n4 = normalizeOptions({ llm, contextOptions: { preserveLastToolResults: ['q'] } } as any)
    assert(eqJson(n4.context.trimPreserve, ['q']), '✓ contextOptions.preserveLastToolResults 覆盖预设保留集')
    const n5 = normalizeOptions({ llm, contextOptions: { contextWindow: 0, windowRounds: 1, summaryThresholdRounds: 2 } } as any)
    assert(n5.context.resolved.contextWindow === 0 && n5.context.resolved.windowRounds === 1 && n5.context.resolved.summaryThresholdRounds === 2, '✓ 轮数模式:contextWindow:0 是显式值,`userOpts.contextWindow ?? 模型窗口` 不吞 0;轮数两键透传')
    const n6 = normalizeOptions({ llm, contextPreset: 'complex' } as any)
    assert(eqJson(n6.context.trimPreserve, ['schema_data', 'read', 'query_data', 'search_data']), '✓ complex 预设 → trimPreserve 扩 query/search')
    assert(normalizeOptions({} as any).context.maxMemoryRounds === 30 && normalizeOptions({ maxMemoryRounds: 0 } as any).context.maxMemoryRounds === 0, '✓ maxMemoryRounds 默认 30;0 透传(关闭)')
    const n7 = normalizeOptions({ llm, summaryLlm: { apiKey: 's' }, summaryTemperature: 0, summaryMaxTokens: 1, summaryTimeoutMs: 0 } as any)
    assert(n7.context.summary.temperature === 0 && n7.context.summary.maxTokens === 1 && n7.context.summary.timeoutMs === 0, '✓ 摘要调参 0 值透传(`??` 不吞 0)')
  }

  // =====================================================================
  // 10. subagent 两种关闭(capabilities.subagent 全关 / subagent.enabled:false 只关自由 spawn)
  // =====================================================================
  {
    const a = normalizeOptions({ capabilities: { subagent: false }, subagents: [{ id: 'w', description: 'd' }] as any } as any)
    assert(a.assembly.useSubagent === false && a.subagent.spawn === true, '✓ capabilities.subagent:false → useSubagent false;spawn 不受影响(两开关独立)')
    assert(Array.isArray(a.subagents) && a.subagents.length === 1, '✓ capabilities.subagent:false → subagents 列表照常透传(装配层据此忽略)')
    const b = normalizeOptions({ subagent: { enabled: false } } as any)
    assert(b.assembly.useSubagent === true && b.subagent.spawn === false, '✓ subagent.enabled:false → 只关自由 spawn(spawn false),useSubagent 仍 true(use_ 委派照常)')
    const c = normalizeOptions({ subagent: {} } as any)
    assert(c.subagent.spawn === true, '✓ subagent:{} → spawn true')
    const d = normalizeOptions({ capabilities: { subagent: false }, subagent: { enabled: false } } as any)
    assert(d.assembly.useSubagent === false && d.subagent.spawn === false, '✓ 两开关同关 → 都 false')
  }

  // =====================================================================
  // 11. 模型 caps 来源链 / setLlm 与装配期的 4.x 不对称(原样保留)
  // =====================================================================
  {
    const inst = stubInstance({ contextWindow: 260_000, maxOutputTokens: 50_000, vision: true, modelName: 'claude-3' })
    const init = resolveModelCapsFor(inst, {}, { instanceCaps: true })
    const setl = resolveModelCapsFor(inst, {}, { instanceCaps: false })
    assert(init.contextWindow === 260_000 && init.maxOutputTokens === 50_000 && init.vision === true, '✓ 装配期:实例自有 contextWindow/maxOutputTokens/vision 进 caps')
    assert(setl.contextWindow === DEFAULT_CAPS.contextWindow, '✓ setLlm 路径:不读实例自有 contextWindow(4.x 不对称原样;顶层声明仍可覆盖)')
    assert(resolveModelCapsFor(inst, { contextWindow: 400_000 }, { instanceCaps: false }).contextWindow === 400_000, '✓ setLlm 路径:顶层 contextWindow 声明生效')
    const viaName = resolveModelCapsFor(stubInstance({ modelName: 'claude-3-haiku' }), {}, { instanceCaps: true })
    assert(viaName.contextWindow === 200_000 && viaName.vision === true, '✓ 实例 .modelName 查表:claude-3-haiku → 200K / vision')
    assert(viaName.contextWindow >= MIN_CONTEXT_WINDOW, '✓ 查表窗口过最小窗口闸(≥200K)')
    const cfgLlm = { apiKey: 'k', model: 'gpt-4o', vision: false, contextWindow: 111_111 }
    const nc = normalizeOptions({ llm: cfgLlm } as any)
    assert(nc.model.caps.vision === false && nc.model.caps.contextWindow === 111_111, '✓ 配置显式 vision:false / contextWindow 压过查表(声明优先)')
    assert(nc.model.requestMaxTokens === 16_384 && typeof nc.model.lowCapsHint === 'string', '✓ 配置无 maxTokens → requestMaxTokens 取表命中上限(gpt-4o 16K);显式窗口 111K 低于 200K 基线 → 有提示')
    const big = normalizeOptions({ llm: { apiKey: 'k', model: 'deepseek-v4' } } as any)
    assert(big.model.requestMaxTokens === 393_216 && big.model.lowCapsHint === null, '✓ deepseek-v4:1M/384K 达基线 → lowCapsHint null')
    const small = normalizeOptions({ llm: { apiKey: 'k', model: 'unknown-model' } } as any)
    assert(typeof small.model.lowCapsHint === 'string' && small.model.lowCapsHint.includes('能力低于推荐基线'), '✓ 未知模型 32K/4K → lowCapsHint 文案(装配期 warn)')
    assert(normalizeOptions({ llm: { apiKey: 'k' } } as any).model.name === undefined, '✓ 配置无 model → name undefined(查表不命中)')
  }

  // =====================================================================
  // 12. 全量配置一例(每个分组至少一键有值,确认互不串扰)
  // =====================================================================
  {
    const everything = {
      container: '#root', ui: false, llm: { apiKey: 'k', model: 'deepseek-v4', provider: 'anthropic' as const }, id: 'full',
      storage: { backend: 'local' as const, dbName: 'db' }, session: { id: 's', autoResume: false, title: 'T' }, shareContext: true,
      systemPrompt: 'SP', appendReliableWriteRules: false, augmentSystem: () => 'A',
      tools: [{ name: 'u' }] as any, actions: { save: { description: 'd', run: async () => 'ok', readsHostState: true, deferredWrite: true } } as any,
      skills: [{ name: 'k', description: 'd', getContent: () => '' }] as any, skillStorage: { backend: 'session' as const },
      memory: 'M', data: { schema: { safeParse: () => ({ success: true }) } as any, bind: { x: 1 }, description: 'D', resources: [] } as any,
      schemaHint: { maxKeys: 2, maxChars: 200 }, permissions: [{ tool: 'write', paths: ['$.a'], action: 'deny' }] as any, middleware: [{ name: 'mw' }] as any,
      vfs: { initialFiles: { f: '1' }, maxBytes: 10, poolBytes: { drafts: 5 } }, maxSnapshots: 7, conflictPolicy: 'keep_external' as const, conflictWatchFields: ['x'], onAudit: () => {},
      maxMemoryRounds: 9, debug: true, maxToolRounds: 11, maxPlanRevisions: 4, maxRetries: 1, streamStallMs: 2000, streamMaxDurationMs: 3000, toolTimeoutMs: 4000,
      tokenBudget: 10, roundTokenBudget: 20, staleReadInvalidation: false, timeBudgetMs: 30, maxAutoRetries: 2, maxParallelTools: 2, contextWindow: 1_000_000, maxOutputTokens: 1000,
      images: { describe: async () => 'd' } as any, screenshot: { renderer: (() => '') as any },
      capabilities: { domInspect: true, domEdit: true, draftWrite: true, verify: true, automation: true, agentCompression: true, pageContext: true, skills: false, memory: false, focus: false },
      subagent: { enabled: false, maxDepth: 3, timeoutMs: 0, thinkingMode: 'deep' as const, llm: { apiKey: 'sub' } },
      subagents: [{ id: 'w', description: 'd' }] as any, verify: { maxAttempts: 4, adversarial: true }, humanConfirm: true,
      approval: { tools: ['write'], remember: true, timeoutMs: 7000, preview: true, previewWrite: () => null }, checkpoint: { maxCheckpoints: 2, auto: false },
      mcp: [{ name: 'm', url: 'http://x' }] as any, contextOptions: { recallTopK: 9 }, contextPreset: 'aggressive' as const,
      summaryLlm: { apiKey: 'sum' }, titleLlm: { apiKey: 'tit' }, autoTitle: false, summaryTemperature: 0.5, summaryMaxTokens: 512, summaryTimeoutMs: 2500, decisionTimeoutMs: 3500, decisionMaxTokens: 42,
      onEvent: () => {}, streaming: false, dialog: { drawer: true, drawerWidth: 300 }, i18n: { locale: 'en-US' as const }, hostWatch: { pushState: true }, proposals: { read: () => null, onProposal: () => '' } as any,
    }
    const n = normalizeOptions(everything as any, { agentId: 'agt' })
    assert(n.id === 'full' && n.container === '#root' && n.ui.enabled === false && n.ui.streaming === false && n.ui.dialog.drawer === true, '✓ 全量 → 身份/UI 组落点正确')
    assert(n.model.isInstance === false && n.model.caps.contextWindow === 1_000_000 && n.model.caps.maxOutputTokens === 1000 && n.model.imageContentFormat === 'anthropic', '✓ 全量 → 模型:顶层声明压配置、provider 决定图片格式')
    assert(n.storage.kind === 'config' && n.skillStorage.id === 'agent::agt' && n.skillStorage.config?.backend === 'session', '✓ 全量 → 存储配置对象;skillStorage 缺省 id + 透传 backend')
    assert(n.session.shareContext && !n.session.autoResume && !n.session.autoTitle && n.session.titleModel === everything.titleLlm && n.context.summary.model === everything.summaryLlm, '✓ 全量 → 会话组 + 标题/摘要模型链')
    assert(n.prompt.system === 'SP' && n.prompt.appendWriteRules === false && n.prompt.augment === everything.augmentSystem, '✓ 全量 → 提示组')
    assert(n.data.config?.description === 'D' && n.data.conflict.policy === 'keep_external' && eqJson(n.data.conflict.watchFields, ['x']) && n.data.maxSnapshots === 7, '✓ 全量 → 数据组')
    assert(n.features.dom.inspect && n.features.dom.edit && n.assembly.useDraft && n.assembly.useAutomation && n.assembly.useVerify && n.assembly.verifyMaxAttempts === 4 && n.features.verify.adversarial, '✓ 全量 → opt-in 四能力全开(draftWrite 依赖满足;verify 走 caps + maxAttempts 4)')
    assert(n.assembly.useSkills === false && n.memory.enabled === false && n.assembly.useFocus === false && n.assembly.useSubagent === true && n.subagent.spawn === false, '✓ 全量 → skills/memory/focus 关;subagent 两开关独立(enabled:false 只关 spawn)')
    assert(n.features.automation.enabled && n.features.automation.tokenBudget === 10 && n.features.automation.timeBudgetMs === 30, '✓ 全量 → automation 三键')
    assert(n.features.checkpoint.enabled && !n.features.checkpoint.auto && n.features.checkpoint.maxCheckpoints === 2, '✓ 全量 → checkpoint 对象')
    assert(n.approval.install && n.approval.remember && n.approval.noRespMs === 7000 && n.approval.preview && n.features.humanConfirmation, '✓ 全量 → 审批安装 + 参数')
    assert(n.context.preset === 'aggressive' && n.context.resolved.recallTopK === 9 && n.context.resolved.summaryThresholdRatio === 0.3 && n.context.maxMemoryRounds === 9, '✓ 全量 → 预设 aggressive 细参 recallTopK 9;maxMemoryRounds 9')
    assert(n.context.summary.temperature === 0.5 && n.context.summary.maxTokens === 512 && n.context.summary.timeoutMs === 2500 && n.context.decision.timeoutMs === 3500 && n.context.decision.maxTokens === 42, '✓ 全量 → 摘要/决策调参')
    assert(n.limits.maxToolRounds === 11 && n.limits.stream.stallMs === 2000 && n.limits.stream.maxDurationMs === 3000 && n.limits.roundTokenBudget === 20 && n.limits.maxParallelTools === 2, '✓ 全量 → 限额组')
    assert(n.en && n.locale === 'en-US' && n.features.hostWatch?.pushState === true && n.assembly.hasProposals && n.assembly.hasActions && n.assembly.hostReadActionNames.has('save') && n.assembly.deferredWriteActionNames.has('save'), '✓ 全量 → i18n/hostWatch/proposals/actions 语义标记')
    assert(n.debug === true && n.mcp === everything.mcp && n.proposals === everything.proposals && n.images === everything.images && n.middleware === everything.middleware && n.permissions === everything.permissions, '✓ 全量 → 直通面引用不变')
    assert(n.assembly.visualCapable && n.assembly.screenshotCapable && n.assembly.dataOpsActive && n.subagents === everything.subagents, '✓ 全量 → 装配派生(images.describe + domInspect → 截图可装;data 声明 → dataOpsActive)')
  }

  // =====================================================================
  // 13. 静态门禁:下游六片源码白名单之外零直读 options.<键> / opts.<键>
  // =====================================================================
  runGateSelfTest(assert)
  await runStaticGate(assert)
}

// ----------------------------------------------------------------------
// 静态门禁:读源码 → 去注释/字符串 → 找直读 → 白名单过滤;另查 ChatSdkOptions 类型的形参透传入口
// ----------------------------------------------------------------------
const SLICES = [
  'src/core/sdk/createChatSdk.ts',
  'src/core/sdk/llmResolver.ts',
  'src/core/sdk/sessionLifecycle.ts',
  'src/core/sdk/optionsResolver.ts',
  'src/core/sdk/contextPreset.ts',
  'src/core/sdk/promptBuilder.ts',
  'src/core/toolsets.ts',
  'src/core/harness/usageHints.ts',
]

/** 键级白名单:文件 → { 键: 理由 }。键 '(bare)' = 整对象作实参透传(只允许 normalizeOptions 自身)。 */
const WHITELIST: Record<string, Record<string, string>> = {
  'src/core/sdk/createChatSdk.ts': {
    id: 'agentId = options.id ?? makeId() 与 if (!options.id) warn:随机 id 生成 + 告警是有副作用的步骤,须在归一化之前执行(skillStorage 缺省 id 以 agentId 为输入);仅 _createChatSdk 入口这两处',
  },
}

/**
 * 透传入口白名单:文件 → { 函数名: 理由 }。
 * 六片里形参类型为 ChatSdkOptions 的函数只允许出现在这里,且形参名在其文件里零成员访问 / 可选链 / 下标 / 展开 / 解构 /
 * 整对象作实参(唯一例外:交给 normalizeOptions)。与 WHITELIST 同样不得留死条目。
 * 不按名字扫(options/opts)而按类型扫,是为了堵「形参叫 raw 就绕过」的盲区。
 */
const RAW_PARAM_ENTRIES: Record<string, Record<string, string>> = {
  'src/core/sdk/createChatSdk.ts': {
    _createChatSdk: 'SDK 入口:归一化之前先用 raw.id 定 agentId(随机 id + 告警是副作用步骤),再把整对象交给 normalizeOptions;options.id 两处另在键级白名单',
  },
  'src/core/sdk/llmResolver.ts': {
    resolveLlm: '公共导出(index.ts 再导出,签名不可改),内部整对象交给 normalizeOptions',
    buildCompressDecisionInvoke: '测试缝(sec-64 直调只给 summaryLlm/decision* 键),内部整对象交给 normalizeOptions',
  },
  'src/core/sdk/optionsResolver.ts': {
    resolveDialogConfig: '公共导出(index.ts 再导出,签名不可改),内部整对象交给 normalizeOptions',
  },
}

/**
 * 去块注释 / 行注释 / 字符串 / 模板字符串 / 正则字面量,保留换行以定位行号。
 * 模板字符串的 ${表达式} 回到代码态(栈记嵌套;表达式内的 { } 按深度配对后才回到模板态);
 * 正则字面量按「前一个有效字符不是标识符 / ) / ]」的惯例识别,字符类 [..] 内的 / 不算结束。
 */
function stripCommentsAndStrings(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  type Mode = 'code' | 'line' | 'block' | 'single' | 'double' | 'template' | 'regex'
  let mode: Mode = 'code'
  const tplDepth: number[] = [] // 每个 ${ 表达式的花括号深度(栈长 = 模板嵌套层数)
  let regexClass = false          // 正则字符类 [ ... ] 内
  let lastSig = ''                // 代码态最近一个有效字符(识别正则 vs 除法)
  const regexLead = new Set(['', '\n', ' ', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '>'])
  while (i < n) {
    const c = src[i]
    const d = i + 1 < n ? src[i + 1] : ''
    if (mode === 'code') {
      if (c === '/' && d === '/') { mode = 'line'; i += 2; continue }
      if (c === '/' && d === '*') { mode = 'block'; i += 2; continue }
      if (c === "'") { mode = 'single'; out += ' '; i++; continue }
      if (c === '"') { mode = 'double'; out += ' '; i++; continue }
      if (c === '`') { mode = 'template'; out += ' '; i++; continue }
      if (c === '/' && regexLead.has(lastSig) && !/[\w$)\].]/.test(lastSig)) { mode = 'regex'; regexClass = false; out += ' '; i++; continue }
      if (c === '{') { if (tplDepth.length) tplDepth[tplDepth.length - 1]++; out += c; lastSig = c; i++; continue }
      if (c === '}') {
        if (tplDepth.length && tplDepth[tplDepth.length - 1] === 0) { tplDepth.pop(); mode = 'template'; out += ' '; i++; continue }
        if (tplDepth.length) tplDepth[tplDepth.length - 1]--
        out += c; lastSig = c; i++; continue
      }
      if (!/\s/.test(c)) lastSig = c
      out += c; i++; continue
    }
    if (mode === 'line') { if (c === '\n') { mode = 'code'; out += '\n'; lastSig = '\n' } i++; continue }
    if (mode === 'block') { if (c === '*' && d === '/') { mode = 'code'; i += 2 } else { if (c === '\n') out += '\n'; i++ } continue }
    if (mode === 'single' || mode === 'double') {
      if (c === '\\') { i += 2; continue }
      if ((mode === 'single' && c === "'") || (mode === 'double' && c === '"')) { mode = 'code'; out += ' '; lastSig = '"'; i++; continue }
      if (c === '\n') out += '\n'
      i++; continue
    }
    if (mode === 'template') {
      if (c === '\\') { i += 2; continue }
      if (c === '`') { mode = 'code'; out += ' '; lastSig = '"'; i++; continue }
      if (c === '$' && d === '{') { mode = 'code'; tplDepth.push(0); out += ' '; i += 2; continue }
      if (c === '\n') out += '\n'
      i++; continue
    }
    // regex
    if (c === '\\') { i += 2; continue }
    if (c === '\n') { out += '\n'; i++; continue } // 未闭合正则跨行(语法错)也保行号
    if (c === '[') regexClass = true
    if (c === ']') regexClass = false
    if (c === '/' && !regexClass) { mode = 'code'; out += ' '; lastSig = '"'; i++; continue }
    i++
  }
  return out
}

interface Hit { file: string; line: number; key: string; snippet: string }

/** 在去注释/字符串后的源码里找 `idents` 这些标识符的直读形态(成员 / 可选链 / 下标 / 展开 / 简写 / 解构 / 整对象作实参) */
function findDirectReadsIn(file: string, stripped: string, idents: string[]): Hit[] {
  const alt = idents.map((x) => x.replace(/\$/g, '\\$')).join('|')
  const hits: Hit[] = []
  const lineOf = (idx: number) => stripped.slice(0, idx).split('\n').length
  const push = (idx: number, key: string) => hits.push({ file, line: lineOf(idx), key, snippet: stripped.slice(Math.max(0, idx - 30), idx + 40).replace(/\s+/g, ' ').trim() })
  for (const m of stripped.matchAll(new RegExp(`\\b(${alt})\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) push(m.index!, m[2]) // 成员 / 可选链
  for (const m of stripped.matchAll(new RegExp(`\\b(${alt})\\s*\\[`, 'g'))) push(m.index!, '(index)')                                // 下标
  for (const m of stripped.matchAll(new RegExp(`\\.\\.\\.\\s*(${alt})\\b`, 'g'))) push(m.index!, '(spread)')                        // 展开
  for (const m of stripped.matchAll(new RegExp(`[{,]\\s*(${alt})\\s*[,}]`, 'g'))) push(m.index!, '(shorthand)')                     // 对象字面量简写
  for (const m of stripped.matchAll(new RegExp(`=\\s*(${alt})\\s*[,;\\n)]`, 'g'))) push(m.index!, '(destructure)')                  // 解构
  for (const m of stripped.matchAll(new RegExp(`([A-Za-z_$][\\w$.]*)?\\s*\\(\\s*(${alt})\\s*[,)]`, 'g'))) {           // 整对象作首位实参
    const callee = m[1] ?? ''
    if (callee === 'normalizeOptions') continue
    const before = stripped.slice(Math.max(0, m.index! - 40), m.index!)
    if (/\bfunction\s*$/.test(before) || /\bfunction\s+[A-Za-z_$][\w$]*\s*$/.test(before)) continue // 函数声明形参表不算
    push(m.index!, '(arg)')
  }
  for (const m of stripped.matchAll(new RegExp(`,\\s*(${alt})\\s*[,)]`, 'g'))) push(m.index!, '(arg)')                                 // 非首位实参
  return hits
}
const findDirectReads = (file: string, src: string): Hit[] => findDirectReadsIn(file, stripCommentsAndStrings(src), ['options', 'opts'])

/** 找出形参类型为 ChatSdkOptions 的声明:形参名 + 所在函数名 */
function findRawTypedParams(stripped: string): Array<{ name: string; fn: string; idx: number }> {
  const out: Array<{ name: string; fn: string; idx: number }> = []
  for (const m of stripped.matchAll(/\b([A-Za-z_$][\w$]*)\s*\??\s*:\s*ChatSdkOptions\b/g)) {
    const before = stripped.slice(Math.max(0, m.index! - 300), m.index!)
    const fns = [...before.matchAll(/function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)]
    const f2 = [...before.matchAll(/([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:function\b|\()/g)]
    const c1 = fns.length ? fns[fns.length - 1].index! + fns[fns.length - 1][0].length : -1
    const c2 = f2.length ? f2[f2.length - 1].index! + f2[f2.length - 1][0].length : -1
    const fn = c1 < 0 && c2 < 0 ? '(anonymous)' : c1 > c2 ? fns[fns.length - 1][1] : f2[f2.length - 1][1]
    out.push({ name: m[1], fn, idx: m.index! })
  }
  return out
}

/** 阶段 A 期间为 false(下游仍直读);阶段 B 六片全部切完后置 true 常开 —— 以后有人加回一处直读,`npm test` 即红 */
const STATIC_GATE_ARMED = true

async function runStaticGate(assert: (c: any, m: string) => void) {
  if (!STATIC_GATE_ARMED) return
  const foundEntries = new Set<string>()
  for (const file of SLICES) {
    const full = resolve(process.cwd(), file)
    if (!existsSync(full)) { assert(false, `✓ 静态门禁 → ${file} 存在`); continue }
    const src = readFileSync(full, 'utf8')
    const stripped = stripCommentsAndStrings(src)
    // ① 名字扫(options / opts):白名单键之外零直读
    const hits = findDirectReadsIn(file, stripped, ['options', 'opts'])
    const allow = WHITELIST[file] ?? {}
    const bad = hits.filter((h) => !(h.key in allow))
    assert(bad.length === 0, `✓ 静态门禁 → ${file} 白名单外零直读(命中 ${hits.length} 处,白名单 ${hits.length - bad.length} 处${bad.length ? ';越界:' + bad.map((h) => `L${h.line} ${h.key} 「${h.snippet}」`).join(' | ') : ''})`)
    // ② 类型扫:形参类型为 ChatSdkOptions 的函数只允许登记过的透传入口;其形参名零成员访问(键级白名单内除外),且只能整对象交给 normalizeOptions
    const raws = findRawTypedParams(stripped)
    const registered = RAW_PARAM_ENTRIES[file] ?? {}
    for (const r of raws) {
      foundEntries.add(`${file}::${r.fn}`)
      assert(r.fn in registered, `✓ 静态门禁 → ${file} 的 ChatSdkOptions 形参 "${r.name}" 所在函数 ${r.fn}() 是登记的透传入口`)
      const pHits = findDirectReadsIn(file, stripped, [r.name]).filter((h) => !(h.key in allow))
      assert(pHits.length === 0, `✓ 静态门禁 → 透传形参 ${file}:${r.fn}(${r.name}) 零成员访问/展开/解构/非归一实参${pHits.length ? ';越界:' + pHits.map((h) => `L${h.line} ${h.key} 「${h.snippet}」`).join(' | ') : ''}`)
      assert(new RegExp(`normalizeOptions\\(\\s*${r.name.replace(/\$/g, '\\$')}\\b`).test(stripped), `✓ 静态门禁 → 透传入口 ${file}:${r.fn} 把整对象交给了 normalizeOptions(${r.name})`)
    }
    const extraFns = raws.map((r) => r.fn).filter((fn) => !(fn in registered))
    assert(extraFns.length === 0, `✓ 静态门禁 → ${file} 的 ChatSdkOptions 形参全部在登记名单内(共 ${raws.length} 处${extraFns.length ? ';未登记:' + extraFns.join(',') : ''})`)
  }
  // 两张白名单都不得留死条目:每个登记键至少命中一次 / 每个登记函数在源码里真实存在
  for (const [file, keys] of Object.entries(WHITELIST)) {
    const found = new Set(findDirectReads(file, readFileSync(resolve(process.cwd(), file), 'utf8')).map((h) => h.key))
    for (const k of Object.keys(keys)) assert(found.has(k), `✓ 静态门禁 → 键级白名单条目 ${file}:${k} 仍有对应直读(非死条目)`)
  }
  for (const [file, fns] of Object.entries(RAW_PARAM_ENTRIES)) {
    assert(SLICES.includes(file), `✓ 静态门禁 → 透传白名单文件 ${file} 在受检六片内`)
    for (const fn of Object.keys(fns)) assert(foundEntries.has(`${file}::${fn}`), `✓ 静态门禁 → 透传白名单条目 ${file}:${fn} 在源码里真实存在(非死条目)`)
  }
  // 归一函数与公共再导出自身不进六片(normalizeOptions.ts 读 raw 是它的职责)
  assert(!SLICES.includes('src/core/sdk/normalizeOptions.ts'), '✓ 静态门禁 → normalizeOptions.ts 不在受检六片内(它是读 raw 的唯一位置)')
  // normalizeOptions 不进根导出(内部模块)
  const idx = read('src/core/index.ts')
  assert(!/export\s*\{[^}]*\bnormalizeOptions\b/.test(idx) && !/from '\.\/sdk\/normalizeOptions'/.test(idx), '✓ 静态门禁 → normalizeOptions 未进根导出(内部模块,不进公共面)')
  const idxH = read('src/core/index.headless.ts')
  assert(!/normalizeOptions/.test(idxH), '✓ 静态门禁 → headless 入口亦不导出 normalizeOptions')
}

/** 门禁自检:检测器本身要可信 —— 合成源码里七类直读都要抓到,注释/字符串/函数声明形参/normalizeOptions(options) 不误报;透传入口检查有反例 */
function runGateSelfTest(assert: (c: any, m: string) => void) {
  const synthetic = [
    'const a = options.debug',                       // 成员访问
    'const b = opts?.x',                             // 可选链
    'const c = options["k"]',                        // 下标
    'const d = { ...opts }',                         // 展开
    'const e = { agentId, options, emit }',          // 简写透传
    'const { llm } = options',                       // 解构
    'buildCore(options, agentId)',                   // 整对象作首位实参
    'f(a, opts)',                                    // 整对象作非首位实参
    '// options.comment 与 opts.note 在注释里',        // 注释 → 不算
    'const s = "options.string 与 opts.str"',         // 字符串 → 不算
    'const t = `x ${options.tpl} y`',                // 模板表达式里 → 算
    'normalizeOptions(options, { agentId })',        // 归一入口 → 放行
    'function g(options: ChatSdkOptions, m?: X) {}', // 函数声明形参 → 不算
    'const u = a / b / c',                           // 除法不是正则 → 不误吞(若误判会把下一行吞进「正则」)
    'const re = /["\\/]/.test(options.regex)',       // 正则字面量后的成员访问 → 算(第 15 行)
  ].join('\n')
  const stripped = stripCommentsAndStrings(synthetic)
  const hits = findDirectReadsIn('synthetic.ts', stripped, ['options', 'opts'])
  const keys = hits.map((h) => h.key)
  assert(keys.length === 11, `✓ 门禁自检 → 合成源码命中 11 处(buildCore(options, …) 被首位/非首位两模式各记一次,重复无害;实际 ${keys.length}:${keys.join(',')})`)
  assert(['debug', 'x', 'tpl', 'regex'].every((k) => keys.includes(k)), '✓ 门禁自检 → 成员访问 / 可选链 / 模板内 / 正则后 四类都抓到')
  assert(['(index)', '(spread)', '(shorthand)', '(destructure)'].every((k) => keys.includes(k)), '✓ 门禁自检 → 下标 / 展开 / 简写 / 解构 四类都抓到')
  assert(keys.filter((k) => k === '(arg)').length === 3 && hits.filter((h) => h.key === '(arg)').some((h) => h.snippet.includes('f(a, opts)')), '✓ 门禁自检 → 整对象作实参 抓到(首位与非首位;buildCore 双记一次)')
  assert(!hits.some((h) => h.line === 12) && !hits.some((h) => h.line === 13), '✓ 门禁自检 → normalizeOptions(options)(L12)与函数声明形参(L13)放行')
  assert(hits.some((h) => h.line === 15 && h.key === 'regex'), '✓ 门禁自检 → 除法行(L14)未被当成正则起点,L15 的成员访问照常抓到')
  assert(stripped.split('\n').length === synthetic.split('\n').length, '✓ 门禁自检 → stripper 保行数(行号定位可靠)')
  assert(stripped.includes('options.debug') && stripped.includes('options.tpl') && !stripped.includes('options.comment') && !stripped.includes('options.string'), '✓ 门禁自检 → stripper 只剥注释/字符串,代码态成员访问保留')
  // 透传入口检查:按类型扫形参
  const raws = findRawTypedParams(stripped)
  assert(raws.length === 1 && raws[0].name === 'options' && raws[0].fn === 'g', `✓ 门禁自检 → 按类型扫到 ChatSdkOptions 形参(options @ g),实际 ${JSON.stringify(raws.map((r) => [r.name, r.fn]))}`)
  const bad1 = stripCommentsAndStrings('export function f(raw: ChatSdkOptions) { return raw.llm }')
  const r1 = findRawTypedParams(bad1)
  assert(r1.length === 1 && r1[0].name === 'raw' && r1[0].fn === 'f', '✓ 门禁自检(反例)→ function f(raw: ChatSdkOptions) 被识别为 ChatSdkOptions 形参')
  assert(findDirectReadsIn('x.ts', bad1, [r1[0].name]).some((h) => h.key === 'llm'), '✓ 门禁自检(反例)→ f(raw) 里的 raw.llm 成员访问被抓到(名字不在 options/opts 也有盲区 → 按类型扫补上)')
  const bad2 = stripCommentsAndStrings('export function resolveLlm(raw: ChatSdkOptions) { return { ...raw } }')
  const r2 = findRawTypedParams(bad2)
  assert(r2[0].fn === 'resolveLlm' && findDirectReadsIn('x.ts', bad2, ['raw']).some((h) => h.key === '(spread)'), '✓ 门禁自检(反例)→ 登记过的函数名若把透传形参 spread 出去也被抓到')
  const ok3 = stripCommentsAndStrings('export function resolveLlm(options: ChatSdkOptions) { return resolveLlmNormalized(normalizeOptions(options)) }')
  const r3 = findRawTypedParams(ok3)
  assert(r3[0].name === 'options' && r3[0].fn === 'resolveLlm' && findDirectReadsIn('x.ts', ok3, ['options']).length === 0 && /normalizeOptions\(\s*options\b/.test(ok3), '✓ 门禁自检(正例)→ 整对象只交给 normalizeOptions 的透传入口零命中且被认定已交给归一函数')
  const bad4 = stripCommentsAndStrings('const h = (raw: ChatSdkOptions) => raw["llm"]')
  const r4 = findRawTypedParams(bad4)
  assert(r4[0].fn === 'h' && findDirectReadsIn('x.ts', bad4, ['raw']).some((h2) => h2.key === '(index)'), '✓ 门禁自检(反例)→ 箭头函数 const h = (raw: ChatSdkOptions) => raw["llm"] 抓到下标访问,函数名解析为 h')
  const bad5 = stripCommentsAndStrings('const { llm } = raw\nfunction q(raw: ChatSdkOptions) { const x = raw }')
  const r5 = findRawTypedParams(bad5)
  assert(r5[0].fn === 'q' && findDirectReadsIn('x.ts', bad5, ['raw']).some((h3) => h3.key === '(destructure)'), '✓ 门禁自检(反例)→ const x = raw 解构/别名式透传被抓到')
}
