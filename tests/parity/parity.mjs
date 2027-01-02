#!/usr/bin/env node
// tests/parity/parity.mjs —— 对拍基线(parity golden,OpenSpec v5-api-config-redesign 任务 0.2)
//
// 目的:5.0 重写配置面(66 个顶层键收成 18 个)之前,用当前 dist 产物对一组代表性配置采集「派生物」
//      (工具池/中间件序/首轮 system 文本/绑定工具序/能力解析/inspect 子对象/事件序列/默认值),
//      迁移完成后用同一脚本再采一遍逐字段比较,证明「功能不减」。
//
// 2027-01-02 补盲(5.0 阶段 1「归一化先行」验收):数值限额(maxToolRounds/maxRetries/maxParallelTools/toolTimeoutMs/
//      roundTokenBudget/streamStallMs/maxMemoryRounds/maxSnapshots/checkpoint.maxCheckpoints/approval.timeoutMs/vfs.maxBytes)与
//      辅助模型参数(summaryLlm/summaryTemperature/summaryMaxTokens/summaryTimeoutMs/titleLlm/decision*/subagent.*)在 inspect()
//      里没有反射面,原 45 个配置看不到 —— 新增 15 个「运行时行为」场景把它们采进基线(见 CONFIGS 末尾与 README)。
//
// 用法:
//   node tests/parity/parity.mjs --capture [--out <文件>]      采集并写出 JSON(默认 tests/parity/golden-<version>.json)
//   node tests/parity/parity.mjs --compare [--golden <文件>]   重新采集并与基线逐 JSON 路径比较;有不在豁免清单里的差异 → 退出码 1
//   node tests/parity/parity.mjs --capture --only a,b --merge-into <golden>
//                                                              只采指定配置,并把它们的条目并入现有基线(configNames 末尾追加;
//                                                              其余条目原样保留 —— 用于「新场景基线必须采自重构前构建」)
//   可选:--dist <目录>     从另一份 dist 产物采集(默认 ../../dist;main/headless 两个产物都从该目录动态 import)
//        --only <name,name>  只跑指定配置(调试用);--verbose 打印每步耗时;--allowed <文件> 覆盖豁免清单路径
//
// 确定性:全部 ui:false + 固定 id + 确定性桩模型(复用 tests/e2e/_stub-model.mjs 子类化记录请求);
//        id/会话 id/时间戳/耗时/缓存字节等一律排除(见 EXCLUDED_KEYS 与 README)。新场景里凡「等到某条件成立」一律轮询
//        (waitFor),不用固定 sleep;时长类只记布尔,HTTP 桩端口不进基线。
// 不采集时间戳;基线只记 sdkVersion(取自 package.json)+ 配置清单。
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AIMessageChunk } from '@langchain/core/messages'
import { StubChatModel } from '../e2e/_stub-model.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const DEFAULT_GOLDEN = join(HERE, `golden-${pkg.version}.json`)
const ALLOWED_PATH = join(HERE, 'allowed-diffs.json')
const DEFAULT_DIST = join(ROOT, 'dist')

// dist 产物按 --dist 动态加载(main = 主入口,注入 UI 的那份;headless = /headless 子路径);默认目录行为与静态 import 一致
let MAIN = null
let HEADLESS = null
async function loadDist(dir) {
  const u = (f) => pathToFileURL(join(dir, f)).href
  MAIN = await import(u('page-agent-sdk.js'))
  HEADLESS = await import(u('page-agent-sdk.headless.js'))
}

// ───────────────────────── 环境桩(node 无 DOM) ─────────────────────────
// 与 tests/e2e/_helpers.mjs setupEnv 同款,另补 location/title 让 pageContext 段有确定内容
function setupEnv() {
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
      addEventListener() {}, removeEventListener() {},
      app: {},
      location: { href: 'https://parity.example/guide', hash: '', pathname: '/guide' },
    }
  }
  if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
      addEventListener() {}, removeEventListener() {}, visibilityState: 'visible',
      title: 'Parity Guide Page',
      location: { href: 'https://parity.example/guide', hash: '', pathname: '/guide' },
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha1 = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 12)

// ───────────────────────── 确定性归一化 ─────────────────────────
/** 一律排除的键(随机 id / 会话 id / 时间戳 / 耗时 / 依赖写入时序的字节数) */
const EXCLUDED_KEYS = new Set([
  'sessionId', 'taskId', 'startedAt', 'durationMs', 'timestamp', 'ts', 'at',
  'lastErrorAt', 'lastSyncAt', 'lastPullAt', 'createdAt', 'lastAccessed', 'updatedAt',
  'cacheBytes', // server-sync 本地缓存已用字节:随会话 JSON(含时间戳)长度浮动
])
const isZodLike = (v) => v && typeof v === 'object' && (typeof v.safeParse === 'function' || v._def || v._zod)
function normalize(v) {
  if (Array.isArray(v)) return v.map(normalize)
  if (v && typeof v === 'object') {
    if (isZodLike(v)) return '[zod]'
    if (typeof v.then === 'function') return '[promise]'
    const o = {}
    for (const [k, val] of Object.entries(v)) {
      if (EXCLUDED_KEYS.has(k)) continue
      if (typeof val === 'function' || typeof val === 'symbol') continue
      const n = normalize(val)
      if (n === undefined) continue
      o[k] = n
    }
    return o
  }
  if (typeof v === 'function') return '[fn]'
  if (typeof v === 'number' && !Number.isFinite(v)) return String(v)
  return v
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('') : String(c ?? ''))
const msgType = (m) => m?._getType?.() ?? m?.type ?? m?.role ?? '?'

/** 绑定工具的指纹(模型可见面:名字 + description 哈希 + 参数 schema 哈希) */
function toolFingerprint(t) {
  let schemaHash = null
  try {
    const s = t?.schema ?? t?.argsSchema
    const json = s ? (isZodLike(s) ? MAIN.z.toJSONSchema(s) : s) : null
    schemaHash = json ? sha1(JSON.stringify(json)) : null
  } catch { schemaHash = 'unserializable' }
  return { name: t?.name, descHash: t?.description ? sha1(t.description) : null, schemaHash }
}

// ───────────────────────── 桩模型(记录请求) ─────────────────────────
/**
 * 主模型桩:按预设队列响应并记录每个请求(system 全文 / 绑定工具 / 消息角色序列)。
 * opts.trackBound:createAgent 对 llm.bindTools() 的返回值单独走一条路径(收口综合用裸 llm),开 proxy 标记后每个请求记
 *   bound 布尔(末次请求「不绑工具」才看得到 maxToolRounds 耗尽后的收口形态);默认关 → bindTools 返回 this(与原行为一致)。
 * 队列额外形态:{ text, stallMs } → 先吐一个 chunk 再停住 stallMs(测 streamStallMs 看门狗;超过阈值由看门狗切断)。
 */
class Recorder extends StubChatModel {
  constructor(responses, opts = {}) {
    // maxRetries:0 → 内层 AsyncCaller(SDK 装配期读 caller.maxRetries>0 会 warn「内外叠乘」)
    super(responses, { maxRetries: 0 })
    // modelCaps 读实例 .maxOutputTokens(非 .maxTokens):过 low-caps 基线,免装配 warn 刷屏
    this.maxOutputTokens = 32768
    this.requests = []
    this.lastBound = null
    this.trackBound = !!opts.trackBound
    this._boundPending = 0
    this.boundFlags = [] // 与 requests 平行:该请求是否经「绑工具」路径发出(trackBound 关时恒 null)
  }
  bindTools(tools) {
    this.lastBound = (tools ?? []).map(toolFingerprint)
    if (!this.trackBound) return this
    const self = this
    // 透明代理:只有 stream/invoke 打标,其余属性原样透传(this 仍是本实例,内部状态读取不受影响)
    return new Proxy(self, {
      get(target, prop, receiver) {
        if (prop === 'stream' || prop === 'invoke') return (...args) => { self._boundPending++; return target[prop](...args) }
        return Reflect.get(target, prop, receiver)
      },
    })
  }
  async *_streamResponseChunks(messages, _opts, _runm) {
    const bound = this.trackBound ? this._boundPending > 0 : null
    if (this._boundPending > 0) this._boundPending--
    this.requests.push(snapshotRequest(messages, this.lastBound, this.requests.length === 0))
    if (this.requests.length === 1) this.first = this.requests[0]
    this.boundFlags.push(bound)
    const next = this.responses[this.index]
    if (next && next.stallMs) {
      const resp = this._next() // 消费队列(calls 计数与基类一致)
      const text = resp.text ?? ''
      yield { text, message: new AIMessageChunk({ content: text }) }
      await sleep(resp.stallMs) // 停住:间隔看门狗应先于这里到点切断
      return
    }
    yield* super._streamResponseChunks(messages, _opts, _runm)
  }
}

function snapshotRequest(messages, bound, fullBound) {
  const sys = messages.find((m) => msgType(m) === 'system')
  // ToolMessage 不带 name:经 tool_call_id 回查同批 AI 消息的 tool_calls 取名
  const idToName = new Map()
  for (const m of messages) for (const tc of m?.tool_calls ?? []) if (tc?.id) idToName.set(tc.id, tc.name)
  const systemText = sys ? textOf(sys.content) : null
  return {
    ...(fullBound ? { systemText, boundTools: bound } : { systemText }), // 首个请求:全文+全量绑定(供 firstRequest);modelRequests 落盘前剥离重复
    systemTextHash: systemText === null ? null : sha1(systemText),
    systemTextLen: systemText === null ? null : systemText.length,
    boundCount: bound ? bound.length : 0,
    boundHash: bound ? sha1(JSON.stringify(bound)) : null,
    messages: messages.map((m) => {
      const t = msgType(m)
      const o = { type: t }
      if (t === 'tool') { o.name = m.name ?? idToName.get(m.tool_call_id) ?? null; o.content = textOf(m.content) }
      else if (t === 'human') { o.content = textOf(m.content).slice(0, 300); if (m.additional_kwargs?.__pgSdkFeedback) o.sdkFeedback = true }
      else if (t === 'ai') { o.content = textOf(m.content).slice(0, 300); o.toolCalls = (m.tool_calls ?? []).map((tc) => ({ name: tc.name, id: tc.id ?? null })) }
      return o
    }),
  }
}

// ───────────────────────── 本地 HTTP 桩(辅助模型) ─────────────────────────
/**
 * 辅助模型(summaryLlm / titleLlm / 压缩决策 / subagent.llm)传配置对象时 SDK 会真构造 ChatOpenAI 发 HTTP;
 * 这里起随机端口的本地 server 按请求的 system 文本分类应答,并记录每个请求的稳定参数。
 * 端口 / 时间一律不进记录;时长类只记「应答前是否被客户端断开」布尔。
 *  - title   → 固定文本(JSON)                      - summary → 固定摘要文本(JSON;summaryDelayMs 可延迟应答测超时)
 *  - decision→ 第一次回 inspect_context 的 tool_calls,末条消息角色是 tool 时回决策 JSON(JSON)
 *  - 其余    → 子 agent(createAgent stream 路径)→ SSE 固定文本
 */
const STUB_TITLE_TEXT = 'parity 固定标题'
const DECISION_JSON = '{"keepRounds":4,"summarize":{"mode":"index"},"reason":"parity 固定决策"}'
const SUBAGENT_TEXT = '子代理固定结论'
function createLlmStub({ summaryDelayMs = 0 } = {}) {
  const requests = []
  let pending = 0 // 在途请求数(等桩侧全部落定用)
  let summaryCount = 0
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      pending++
      let b = {}
      try { b = JSON.parse(body) } catch { /* 非 JSON 体照常回一个固定应答 */ }
      const msgs = Array.isArray(b.messages) ? b.messages : []
      const sysText = msgs.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n')
      const kind = sysText.includes('压缩决策助手') ? 'decision'
        : sysText.includes('生成一个简短的中文标题') || sysText.includes('Generate a short English title') ? 'title'
          : sysText.includes('对话历史压缩助手') ? 'summary'
            : 'subagent'
      const rec = {
        kind,
        model: b.model ?? null,
        temperature: b.temperature ?? null,
        maxTokens: b.max_tokens ?? null,
        maxCompletionTokens: b.max_completion_tokens ?? null,
        stream: b.stream === true,
        toolNames: (b.tools ?? []).map((t) => t?.function?.name ?? t?.name).filter(Boolean),
        roles: msgs.map((m) => m.role),
        systemHash: sysText ? sha1(sysText) : null,
        systemLen: sysText ? sysText.length : null,
        humanHash: sha1(msgs.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n')),
        abortedBeforeResponse: false,
      }
      requests.push(rec)
      let timer
      const closeWatch = () => {
        // 应答前连接被客户端关闭(超时 abort):记布尔;迟到的延迟应答作废
        if (!res.writableEnded) rec.abortedBeforeResponse = true
        if (timer) clearTimeout(timer)
        pending--
      }
      res.on('close', closeWatch)
      const respond = () => {
        if (res.destroyed || res.writableEnded) return
        const base = { id: 'chatcmpl-parity', object: 'chat.completion', created: 0, model: b.model ?? 'parity' }
        const content = kind === 'title' ? STUB_TITLE_TEXT
          : kind === 'summary' ? `PARITY_SUMMARY_DIGEST_${++summaryCount}`
            : kind === 'subagent' ? SUBAGENT_TEXT : null
        if (b.stream === true) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n`)
          res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        let message
        if (kind === 'decision') {
          message = msgs[msgs.length - 1]?.role === 'tool'
            ? { role: 'assistant', content: DECISION_JSON }
            : { role: 'assistant', content: null, tool_calls: [{ id: 'call_dec_parity_1', type: 'function', function: { name: 'inspect_context', arguments: '{}' } }] }
        } else message = { role: 'assistant', content }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ...base, choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
      }
      if (kind === 'summary' && summaryDelayMs > 0) timer = setTimeout(respond, summaryDelayMs)
      else respond()
    })
  })
  return {
    server,
    requests,
    get baseUrl() { return `http://127.0.0.1:${server.address().port}` },
    /** 等「至少 minRequests 个请求已到达」且在途请求全部落定(应答写完或客户端断开);send 返回时请求可能还在路上,先等到达再等落定 */
    async waitIdle(minRequests = requests.length, timeoutMs = 5000) {
      const t0 = Date.now()
      while (requests.length < minRequests || pending > 0) {
        if (Date.now() - t0 > timeoutMs) throw new Error(`[parity] HTTP 桩请求未在预算内落定(到达 ${requests.length}/${minRequests},在途 ${pending})`)
        await sleep(10)
      }
    },
  }
}
async function listen(server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
}

// ───────────────────────── inspect() 投影 ─────────────────────────
function projectSubagents(list) {
  return (list ?? []).map((s) => ({
    id: s.id,
    description: s.description,
    keys: Object.keys(s).sort(),
    writablePaths: s.writablePaths ?? null,
    allowedTools: s.allowedTools ?? null,
    thinkingMode: s.thinkingMode ?? null,
    thinkingApplied: s.thinkingApplied ?? null,
    systemPromptHash: s.systemPrompt ? sha1(s.systemPrompt) : null,
    toolNames: Array.isArray(s.tools) ? s.tools.map((t) => (t?.name ?? (Array.isArray(t?.id) ? t.id[t.id.length - 1] : String(t)))) : null,
  }))
}
function projectHistory(list) {
  return (list ?? []).map((h) => ({ task: h.task, label: h.label, status: h.status, resultPreview: h.resultPreview ?? null, steps: (h.steps ?? []).map((s) => ({ kind: s.kind, name: s.name ?? null })) }))
}
const normProposalId = (id) => (typeof id === 'string' ? id.replace(/^(prop-\d+)-.*$/, '$1') : id)
function projectInfo(info) {
  const sub = info.subagent ?? {}
  const out = normalize({
    model: info.model ?? null,
    systemPromptHash: info.systemPrompt ? sha1(info.systemPrompt) : null,
    systemPromptLen: info.systemPrompt ? info.systemPrompt.length : null,
    tools: info.tools.map((t) => ({ name: t.name, source: t.source ?? null, descHash: t.description ? sha1(t.description) : null })),
    skills: info.skills,
    data: info.data ? { description: info.data.description ?? null, schemaTopKeys: MAIN.getSchemaTopKeys(info.data.schema) ?? [] } : null,
    contextPreset: info.contextPreset ?? null,
    compression: info.compression ?? null,
    memory: info.memory,
    middleware: info.middleware,
    planPhase: info.planPhase ?? null,
    verify: info.verify ?? null,
    mcp: info.mcp ?? null,
    checkpoints: info.checkpoints ? { enabled: info.checkpoints.enabled, auto: info.checkpoints.auto, list: info.checkpoints.list.map((c) => ({ id: c.id, label: c.label ?? null, messageCount: c.messageCount })) } : null,
    storage: info.storage ? {
      backend: info.storage.backend, sync: info.storage.sync, degraded: info.storage.degraded, pendingSync: info.storage.pendingSync,
      lastError: info.storage.lastError ?? null, remoteAvailable: info.storage.remoteAvailable ?? null, syncConflicts: info.storage.syncConflicts ?? null,
    } : null,
    subagent: {
      enabled: sub.enabled, maxDepth: sub.maxDepth, maxParallel: sub.maxParallel, timeoutMs: sub.timeoutMs, allowedTools: sub.allowedTools ?? null,
      subagents: projectSubagents(sub.subagents),
      active: projectHistory(sub.active),
      history: projectHistory(sub.history),
      lockedComponents: sub.lockedComponents ?? null,
    },
    // 提案 id 含随机后缀(prop-1-xxxxxx):归一为序号前缀
    proposals: info.proposals ? normalize({ pending: (info.proposals.pending ?? []).map((p) => ({ ...p, id: normProposalId(p.id) })), applied: info.proposals.applied, discarded: info.proposals.discarded, lastResolved: info.proposals.lastResolved ? { ...info.proposals.lastResolved, id: normProposalId(info.proposals.lastResolved.id) } : null }) : null,
    hostWatch: info.hostWatch ?? null,
    approvals: info.approvals ?? null,
    actions: info.actions ?? null,
    todos: info.todos,
    mission: info.mission ?? null,
    planConfirmation: info.planConfirmation ?? null,
    workingMemory: info.workingMemory ?? null,
    focus: info.focus ?? null,
    focuses: info.focuses ?? null,
    systemSegments: info.systemSegments ?? null,
    gates: info.gates ?? null,
    context: info.context ?? null,
    lastCompression: info.lastCompression ?? null,
    staleReadsInvalidated: info.staleReadsInvalidated ?? null,
    hostReadsInvalidated: info.hostReadsInvalidated ?? null,
    injectionSuspicions: info.injectionSuspicions ?? null,
    llmRetries: info.llmRetries ?? null,
    llmCallFailures: info.llmCallFailures ?? null,
  })
  return out
}

// ───────────────────────── 事件收集 ─────────────────────────
const evtLabel = (e) => {
  const n = e.toolName ?? e.name
  return (e.type === 'tool_call' || e.type === 'tool_result' || e.type === 'approval_request' || e.type === 'approval_resolved' || e.type === 'action_resolved') && n ? `${e.type}:${n}` : e.type
}
/** 事件的稳定字段(供新场景 hookDetail 用):type/name/code/status/via/severity/kind;message/context/durationMs 可能含毫秒与随机 id,不取 */
function evtDetail(e) {
  const d = { type: e.type }
  const n = e.toolName ?? e.name
  if (n) d.name = n
  for (const k of ['code', 'status', 'via', 'severity', 'kind']) if (e[k] !== undefined) d[k] = e[k]
  return d
}

// ───────────────────────── console 捕获 ─────────────────────────
function captureConsole(fn) {
  const lines = []
  const orig = { warn: console.warn, info: console.info, error: console.error }
  const wrap = (lvl) => (...a) => {
    const s = a.map((x) => (typeof x === 'string' ? x : (() => { try { return JSON.stringify(x) } catch { return String(x) } })())).join(' ')
    if (/\[page-agent-sdk/.test(s)) lines.push(`${lvl}${s}`)
    // 非 SDK 日志照常透传(避免吞掉真错误)
    else orig[lvl === 'E:' ? 'error' : lvl === 'I:' ? 'info' : 'warn'](...a)
  }
  console.warn = wrap('W:'); console.info = wrap('I:'); console.error = wrap('E:')
  const restore = () => { console.warn = orig.warn; console.info = orig.info; console.error = orig.error }
  return { lines, restore }
}

// ───────────────────────── 配置集 ─────────────────────────
// 延迟构建:条目引用 MAIN 的导出(z / defineTool / createHtmlSubagent…),须在 loadDist 之后
let CONFIGS = null
function getConfigs() {
  if (CONFIGS) return CONFIGS
  const { z, defineTool, defineSkill, createHtmlSubagent, createRagSubagent, createMemoryBackend, createSyncedBackend, createServerSyncStorage } = MAIN
  const MIN_CAPS = { fetch: false, planning: false, skills: false, vfs: false, summarization: false, memory: false, subagent: false }
  const DATA = (bind, extra = {}) => ({ schema: z.object({ title: z.string(), count: z.number(), ...extra }), bind, description: '示例数据' })
  const CODE_DATA = { schema: z.object({ components: z.array(z.object({ name: z.string(), code: z.string() })) }), bind: { components: [] }, description: '组件列表' }
  const FAKE_LLM_CFG = { apiKey: 'sk-parity', baseUrl: 'http://parity.invalid', model: 'parity-tiny' }
  const PROPOSAL_CONTENT = '# 标题\n\n正文段落。'
  const USER = '请处理这条固定指令'

  const writeTitle = (value) => ({ toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'title', value } } }] })
  const readTitle = { toolCalls: [{ name: 'read', args: { jsonPath: 'title' } }] }
  const TEXT = { text: '已完成。' }

  /** 辅助模型配置对象:指向本地 HTTP 桩(端口随机,不进基线) */
  const stubCfg = (stub, extra = {}) => ({ apiKey: 'sk-parity', baseUrl: stub.baseUrl, model: 'parity-aux', ...extra })
  /** 新场景共用的 extra 投影:请求级「绑工具 / 收口提示 / 轮次预算提示」布尔 + 事件稳定字段 */
  const requestFlags = (rec) => ({
    boundFlags: rec.boundFlags,
    systemHints: rec.requests.map((r) => r.systemText === null ? null : ({
      wrapUp: r.systemText.includes('工具调用次数已达上限'),
      roundBudget: /轮次预算(提醒|告急)/.test(r.systemText),
    })),
  })
  const now = () => performance.now()

  /** 每项:name / description / options(桩实例注入 llm;可为 (ctx) => options 以引用 HTTP 桩地址)/ run / before / after / settleMs
   *  新增可选(只有新场景传,原 45 个配置的记录形状不变):
   *  - recorder: { trackBound } 主模型桩选项;stub: { summaryDelayMs } 起本地 HTTP 桩(不传不起)
   *  - run.rounds: send 轮数(默认 1);run.afterRound(sdk, ctx, i):每轮 send 后的等待/断言钩子;run.expectReject:stream 路径预期 reject(记 streamError)
   *  - before(sdk, ctx)(可 async);settle(sdk, ctx) 替代固定 settleMs 的落定等待;extra(sdk, ctx) → 追加进记录的顶层字段 */
  CONFIGS = [
  { name: 'default', description: '不传 capabilities/data/storage(全默认;autoTitle 默认开 → 第二请求为标题生成)', responses: [TEXT] },
  { name: 'minimal', description: 'e2e MIN_CAPS 七能力全关', options: { capabilities: MIN_CAPS }, responses: [TEXT] },
  { name: 'minimal-data-write', description: 'MIN_CAPS + data;read→write(vfs 关:大结果不外存)', options: { capabilities: MIN_CAPS, storage: false, data: DATA({ title: '旧', count: 1 }) }, responses: [readTitle, writeTitle('新标题'), TEXT] },
  { name: 'page-assistant', description: 'dataOps:false + domInspect + pageContext,无 data(页面内容助手身份)', options: { capabilities: { dataOps: false, domInspect: true, pageContext: true }, storage: false }, responses: [TEXT] },
  { name: 'data-basic', description: 'data + 默认能力;read→write(写驱动过期读失效默认开)', options: { storage: false, data: DATA({ title: '旧', count: 1 }) }, responses: [readTitle, writeTitle('新标题'), TEXT] },
  { name: 'data-no-stale-invalidation', description: '同 data-basic 但 staleReadInvalidation:false(旧 read 结果不置占位)', options: { storage: false, data: DATA({ title: '旧', count: 1 }), staleReadInvalidation: false }, responses: [readTitle, writeTitle('新标题'), TEXT] },
  { name: 'html-auto', description: 'schema 含 components[].code → 装配期自动装配 HTML 子 agent(info 留痕)', options: { storage: false, data: CODE_DATA }, responses: [TEXT] },
  { name: 'html-explicit', description: '显式 createHtmlSubagent({ writablePaths })', options: { storage: false, data: CODE_DATA, subagents: [createHtmlSubagent({ writablePaths: ['components'] })] }, responses: [TEXT] },
  { name: 'rag', description: 'createRagSubagent({ retriever: 桩 })', options: { storage: false, subagents: [createRagSubagent({ retriever: async () => [] })] }, responses: [TEXT] },
  { name: 'verify-true', description: 'capabilities.verify:true 单独使用(4.35 构造期 TypeError;4.36.0 起正常构造并启用默认写后读回检查)', options: { storage: false, capabilities: { verify: true }, data: DATA({ title: '旧', count: 1 }) }, responses: [TEXT] },
  { name: 'verify-true-with-options', description: 'capabilities.verify:true + verify:{}(4.35 时代唯一能跑的形态;4.36.0 起与 verify-true 行为相同)', options: { storage: false, capabilities: { verify: true }, verify: {}, data: DATA({ title: '旧', count: 1 }) }, responses: [TEXT] },
  { name: 'verify-custom', description: 'verify:{ check: 自定义, maxAttempts:1 }', options: { storage: false, verify: { check: async () => ({ ok: true, feedback: '' }), maxAttempts: 1 }, data: DATA({ title: '旧', count: 1 }) }, responses: [TEXT] },
  { name: 'automation', description: 'capabilities.automation:true + 三预算键(tokenBudget/timeBudgetMs/maxAutoRetries)', options: { storage: false, capabilities: { automation: true }, tokenBudget: 500000, timeBudgetMs: 120000, maxAutoRetries: 0 }, responses: [TEXT] },
  { name: 'approval-tools', description: 'approval:{ tools:["write"] };桩调 write → stream 回调里允许', options: { storage: false, data: DATA({ title: '旧', count: 1 }), approval: { tools: ['write'] } }, responses: [writeTitle('审批后'), TEXT], run: { via: 'stream', approval: 'approve' } },
  { name: 'approval-confirm-reject', description: 'approval:{ confirm: 自定义判定 };桩调 write → stream 回调里拒绝', options: { storage: false, data: DATA({ title: '旧', count: 1 }), approval: { confirm: (name) => name === 'write' } }, responses: [writeTitle('会被拒'), TEXT], run: { via: 'stream', approval: 'reject' } },
  { name: 'approval-remember', description: 'approval:{ remember:true }(一次性授权入口;不调工具)', options: { storage: false, data: DATA({ title: '旧', count: 1 }), approval: { remember: true } }, responses: [TEXT] },
  { name: 'human-confirm-off', description: 'humanConfirm:false(不装 request_human_confirmation)', options: { storage: false, humanConfirm: false }, responses: [TEXT] },
  { name: 'approval-human-tool-off', description: 'approval:{ humanConfirmTool:false }', options: { storage: false, approval: { humanConfirmTool: false } }, responses: [TEXT] },
  { name: 'subagent-off-predeclared', description: 'capabilities.subagent:false + subagents:[worker](4.35 实测:预声明被整体忽略,无 use_worker、inspect.subagents=[])', options: { storage: false, capabilities: { subagent: false }, subagents: [{ id: 'worker', description: '测试工人', writablePaths: ['title'] }], data: DATA({ title: '旧', count: 1 }) }, responses: [TEXT] },
  { name: 'focus', description: 'setFocus({ path:"title" }) 后运行(焦点段进 system;focuses 反射)', options: { storage: false, data: DATA({ title: '旧', count: 1 }) }, responses: [TEXT], before: (sdk) => sdk.setFocus({ path: 'title', label: '标题' }) },
  { name: 'focus-off', description: 'capabilities.focus:false(无 set_focus 等工具)', options: { storage: false, capabilities: { focus: false }, data: DATA({ title: '旧', count: 1 }) }, responses: [TEXT] },
  { name: 'dom-edit', description: 'domInspect + domEdit(dom_edit/dom_restore 装配)', options: { storage: false, capabilities: { domInspect: true, domEdit: true } }, responses: [TEXT] },
  { name: 'draft-write', description: 'capabilities.draftWrite:true(draft_write/draft_commit)', options: { storage: false, capabilities: { draftWrite: true }, data: DATA({ title: '旧', count: 1 }) }, responses: [TEXT] },
  { name: 'checkpoint', description: 'checkpoint:true(自动 checkpoint + 回滚工具)', options: { storage: false, checkpoint: true }, responses: [TEXT] },
  { name: 'proposals', description: 'proposals:{ read, onProposal };桩调 read_content → propose_content', options: { storage: false, proposals: { read: () => ({ content: PROPOSAL_CONTENT, label: 'note.md' }), onProposal: () => '已送审,等待用户裁决' } },
    responses: [{ toolCalls: [{ name: 'read_content', args: {} }] }, { toolCalls: [{ name: 'propose_content', args: { summary: '末尾新增一段', baseHash: MAIN.hashContent(PROPOSAL_CONTENT), content: PROPOSAL_CONTENT + '\n\n新增一段。' } }] }, TEXT] },
  { name: 'actions', description: 'actions:{ save, propose(deferredWrite) };桩调两动作,运行后 resolveAction', options: { storage: false, actions: { save: { description: '保存草稿', run: () => 'saved' }, propose: { description: '提交提案(待确认)', run: () => 'queued', deferredWrite: true } } },
    responses: [{ toolCalls: [{ name: 'save', args: {} }] }, { toolCalls: [{ name: 'propose', args: {} }] }, TEXT], after: (sdk) => sdk.resolveAction('propose', 'applied', '用户已应用') },
  { name: 'permissions', description: 'permissions:[{ write deny $.secret }];桩写被拒路径', options: { storage: false, data: DATA({ title: '旧', count: 1, secret: 'x' }), permissions: [{ operations: ['write'], scopes: ['$.secret'], mode: 'deny' }] },
    responses: [{ toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'secret', value: 'hacked' } } }] }, TEXT] },
  { name: 'custom-tool-and-skill', description: 'defineTool + defineSkill(用户工具/技能进池顺序)', options: { storage: false, tools: [defineTool({ name: 'parity_echo', description: '回显文本', schema: z.object({ text: z.string() }), handler: async ({ text }) => text })], skills: [defineSkill({ name: 'parity-skill', description: '示例技能', getContent: () => '# 技能正文' })] }, responses: [TEXT] },
  { name: 'custom-middleware', description: '自定义中间件(augmentPrompt 固定段)', options: { storage: false, middleware: [{ name: 'parity-mw', beforeAgent: async () => {}, afterAgent: async () => {}, augmentPrompt: () => '【parity 中间件段】固定注入文本' }] }, responses: [TEXT] },
  { name: 'images-describe', description: 'images:{ describe: 桩 } + domInspect(take_screenshot 装配条件成立)', options: { storage: false, capabilities: { domInspect: true }, images: { describe: async () => '一张测试图' } }, responses: [TEXT] },
  { name: 'i18n-en', description: 'i18n:{ locale:"en-US" }(模型可见文本切英文)', options: { storage: false, i18n: { locale: 'en-US' } }, responses: [TEXT] },
  { name: 'preset-conservative', description: 'contextPreset:"conservative"', options: { storage: false, contextPreset: 'conservative' }, responses: [TEXT] },
  { name: 'preset-aggressive', description: 'contextPreset:"aggressive"', options: { storage: false, contextPreset: 'aggressive' }, responses: [TEXT] },
  { name: 'preset-complex', description: 'contextPreset:"complex"', options: { storage: false, contextPreset: 'complex' }, responses: [TEXT] },
  { name: 'agent-compression', description: 'capabilities.agentCompression:true(需 summarization)', options: { storage: false, capabilities: { agentCompression: true } }, responses: [TEXT] },
  { name: 'context-rounds-mode', description: 'contextOptions 轮数模式 { contextWindow:0, windowRounds:1, summaryThresholdRounds:2 }', options: { storage: false, contextOptions: { contextWindow: 0, windowRounds: 1, summaryThresholdRounds: 2 } }, responses: [TEXT] },
  { name: 'host-watch', description: 'hostWatch:true(node 特性探测降级;inspect().hostWatch 反射)', options: { storage: false, hostWatch: true }, responses: [TEXT] },
  { name: 'storage-off', description: 'storage:false(inspect().storage 为 undefined)', options: { storage: false }, responses: [TEXT] },
  { name: 'storage-memory', description: 'storage:"memory"', options: { storage: 'memory' }, responses: [TEXT] },
  { name: 'storage-synced', description: 'createSyncedBackend({ primary, mirror })(两个内存后端)', options: { storage: { backend: createSyncedBackend({ primary: createMemoryBackend(), mirror: createMemoryBackend(), dbName: 'parity-synced' }), dbName: 'parity-synced', maxBytes: Infinity, debounceMs: 0 } }, responses: [TEXT], settleMs: 250 },
  { name: 'storage-server-sync', description: 'createServerSyncStorage({ server: 内存后端, cache:"memory" })', options: { storage: createServerSyncStorage({ server: createMemoryBackend(), cache: 'memory', dbName: 'parity-server' }) }, responses: [TEXT], settleMs: 300 },
  { name: 'limits', description: '一组 limits/数值覆盖(轮次/重试/预算/超时/压缩细参/conflict/并行)', options: { storage: false, data: DATA({ title: '旧', count: 1 }),
    maxToolRounds: 7, maxPlanRevisions: 2, maxRetries: 1, maxMemoryRounds: 5, maxSnapshots: 5, maxParallelTools: 2,
    roundTokenBudget: 90000, streamStallMs: 5000, streamMaxDurationMs: 60000, toolTimeoutMs: 3000,
    conflictPolicy: 'overwrite', conflictWatchFields: ['title'], schemaHint: { maxKeys: 5, maxChars: 800 },
    summaryTemperature: 0.1, summaryMaxTokens: 512, summaryTimeoutMs: 3000, decisionTimeoutMs: 2000, decisionMaxTokens: 256,
    vfs: { poolBytes: { largeResults: 1024 } }, skillStorage: false, debug: false },
    responses: [readTitle, writeTitle('新标题'), TEXT] },
  { name: 'summary-title-llm-config', description: 'summaryLlm / titleLlm 传配置对象(autoTitle:false 避免真实 HTTP)', options: { storage: false, summaryLlm: { ...FAKE_LLM_CFG, model: 'parity-summary' }, titleLlm: { ...FAKE_LLM_CFG, model: 'parity-title' }, autoTitle: false }, responses: [TEXT] },
  { name: 'planning-todos', description: '默认能力;桩 write_todos → update_todo(completed)→ 文本收口(规划门禁链)', options: { storage: false },
    responses: [{ toolCalls: [{ name: 'write_todos', args: { todos: [{ id: 't1', content: '任务一', status: 'pending' }] } }] }, { toolCalls: [{ name: 'update_todo', args: { id: 't1', status: 'completed', evidence: '已完成' } }] }, TEXT] },
  { name: 'custom-system-prompt', description: '自定义 systemPrompt(appendReliableWriteRules 默认追加)+ augmentSystem 动态段', options: { storage: false, data: DATA({ title: '旧', count: 1 }), systemPrompt: '你是 parity 自定义助手。', augmentSystem: () => '【动态段】固定文本' }, responses: [TEXT] },

  // ═══════════ 以下 15 个:2027-01-02 补盲(数值限额 / 辅助模型参数;基线采自重构前 1af9ad1 的构建)═══════════
  // 辅助模型:summaryLlm / titleLlm 配置对象 → HTTP 桩;maxMemoryRounds:1 连发 3 轮触发裁剪(摘要请求 fire-and-forget,
  // 每轮后轮询等「摘要落地」再发下一轮 —— 否则下一轮裁剪把模板占位当 prevSeg,终态随时序而变);标题生成首轮后异步(轮询等落盘)
  { name: 'aux-summary-title', description: 'summaryLlm/titleLlm 配置对象(不同 model)+ summaryTemperature:0.1 / summaryMaxTokens:512;maxMemoryRounds:1 三轮触发裁剪;autoTitle 标题请求(storage:memory)',
    stub: {}, recorder: { trackBound: true },
    options: (ctx) => ({ storage: 'memory', summaryLlm: stubCfg(ctx.stub, { model: 'parity-summary' }), titleLlm: stubCfg(ctx.stub, { model: 'parity-title' }), summaryTemperature: 0.1, summaryMaxTokens: 512, maxMemoryRounds: 1 }),
    responses: [TEXT, TEXT, TEXT],
    run: { via: 'send', rounds: 3, afterRound: async (sdk, ctx, i) => {
      if (i === 0) await ctx.waitFor(() => sdk.sessions.value?.[0]?.title === STUB_TITLE_TEXT, 'LLM 标题落盘')
      if (i === 1) await ctx.waitFor(() => String(sdk.messages[0]?.content ?? '').includes('PARITY_SUMMARY_DIGEST_1'), '第 2 轮裁剪摘要落地')
      if (i === 2) await ctx.waitFor(() => String(sdk.messages[0]?.content ?? '').includes('PARITY_SUMMARY_DIGEST_2'), '第 3 轮裁剪摘要落地')
    } },
    extra: async (_sdk, ctx) => { await ctx.stub.waitIdle(3); return { auxRequests: ctx.stub.requests, sessionsAfter: ctx.sessionsTitles(), boundFlags: ctx.rec.boundFlags, hookDetail: ctx.hookDetail } },
  },
  // 压缩决策:轮数模式阈值 2 → 第 3 轮开头触发 decide(inspect_context 工具循环两次请求;决策内联 await,无需额外等待)
  { name: 'aux-decision', description: 'capabilities.agentCompression + summaryLlm 配置对象 + decisionMaxTokens:256 / decisionTimeoutMs:2000;轮数模式(windowRounds:1, summaryThresholdRounds:2)第 3 轮触发决策(inspect_context 两段)',
    stub: {}, recorder: { trackBound: true },
    options: (ctx) => ({ storage: false, capabilities: { agentCompression: true }, summaryLlm: stubCfg(ctx.stub, { model: 'parity-decision' }), decisionMaxTokens: 256, decisionTimeoutMs: 2000, contextOptions: { contextWindow: 0, windowRounds: 1, summaryThresholdRounds: 2 } }),
    responses: [TEXT, TEXT, TEXT],
    run: { via: 'send', rounds: 3 },
    extra: async (_sdk, ctx) => { await ctx.stub.waitIdle(2); return { auxRequests: ctx.stub.requests, boundFlags: ctx.rec.boundFlags, hookDetail: ctx.hookDetail } },
  },
  // 摘要超时:桩对摘要请求延迟 800ms,summaryTimeoutMs:200 → 客户端先断开(桩侧记「应答前断开」),模板占位保留
  { name: 'aux-timeout', description: 'summaryTimeoutMs:200 + 桩对摘要请求延迟 800ms → 客户端超时断开(桩观察「应答前断开」);裁剪模板占位保留、未被 LLM 摘要替换',
    stub: { summaryDelayMs: 800 }, recorder: { trackBound: true },
    options: (ctx) => ({ storage: false, summaryLlm: stubCfg(ctx.stub, { model: 'parity-summary' }), summaryMaxTokens: 512, summaryTimeoutMs: 200, maxMemoryRounds: 1 }),
    responses: [TEXT, TEXT],
    run: { via: 'send', rounds: 2, afterRound: async (_sdk, ctx, i) => { if (i === 1) await ctx.stub.waitIdle(1) } },
    extra: (sdk, ctx) => ({ auxRequests: ctx.stub.requests, summaryDigestApplied: String(sdk.messages[0]?.content ?? '').includes('PARITY_SUMMARY_DIGEST'), boundFlags: ctx.rec.boundFlags, hookDetail: ctx.hookDetail }),
  },
  // 轮次耗尽:maxToolRounds:2 恒调 read → 第 3 次请求是收口综合(裸模型不绑工具 + system 含「工具调用次数已达上限」)+ REACT_CALL_LIMIT_EXCEEDED
  { name: 'limits-tool-rounds', description: 'maxToolRounds:2,桩恒调 read:第 3 次请求为收口综合(不绑工具 + system 含「工具调用次数已达上限」)+ REACT_CALL_LIMIT_EXCEEDED',
    recorder: { trackBound: true },
    options: { storage: false, data: DATA({ title: '旧', count: 1 }), maxToolRounds: 2 },
    responses: [readTitle, readTitle, TEXT],
    extra: (_sdk, ctx) => ({ ...requestFlags(ctx.rec), hookDetail: ctx.hookDetail }),
  },
  // 轮次预算提醒:maxToolRounds:10 连调 7 次 → 第 8 次请求 system 注入「轮次预算提醒:已用 7/10 轮」(70% 档)
  { name: 'limits-round-budget-hint', description: 'maxToolRounds:10,桩连调 read 7 次:第 8 次请求 system 注入「轮次预算提醒:已用 7/10 轮」(70% 档提示)',
    recorder: { trackBound: true },
    options: { storage: false, data: DATA({ title: '旧', count: 1 }), maxToolRounds: 10 },
    responses: [readTitle, readTitle, readTitle, readTitle, readTitle, readTitle, readTitle, TEXT],
    extra: (_sdk, ctx) => ({ ...requestFlags(ctx.rec), hookDetail: ctx.hookDetail }),
  },
  // 重试:maxRetries:1,首响应 503(retry.ts:5xx 可重试)→ 退避重试一次成功;llmRetries=1 / llmCallFailures=0(退避 waitMs 含抖动,不记)
  { name: 'limits-retry', description: 'maxRetries:1,桩首响应 503 → 退避重试一次成功;llmRetries=1 / llmCallFailures=0(模型请求 2 次)',
    recorder: { trackBound: true },
    options: { storage: false, maxRetries: 1 },
    responses: [{ throw: Object.assign(new Error('upstream 503'), { status: 503 }) }, TEXT],
    extra: (_sdk, ctx) => ({ ...requestFlags(ctx.rec), hookDetail: ctx.hookDetail }),
  },
  // 并行 + 看门狗:maxParallelTools:2 两个 sleep 工具区间重叠(布尔);parity_hang 永不 settle → toolTimeoutMs:300 看门狗回执
  { name: 'limits-parallel-timeout', description: 'maxParallelTools:2 + toolTimeoutMs:300;两个 defineTool sleep 工具并行(执行区间重叠)+ parity_hang 永不 settle → 看门狗超时回执',
    recorder: { trackBound: true },
    options: (ctx) => {
      ctx.local.sleeps = [] // 两个 sleep 工具的执行区间(只用来算「是否重叠」布尔,毫秒数不进记录)
      const sleepTool = (tag) => defineTool({ name: `parity_sleep_${tag}`, description: `睡 150ms(${tag})`, schema: z.object({}), handler: async () => { const s = now(); await sleep(150); ctx.local.sleeps.push({ tag, start: s, end: now() }); return `slept ${tag}` } })
      const hang = defineTool({ name: 'parity_hang', description: '永不返回', schema: z.object({}), handler: () => new Promise(() => {}) })
      return { storage: false, maxParallelTools: 2, toolTimeoutMs: 300, tools: [sleepTool('a'), sleepTool('b'), hang] }
    },
    responses: [{ toolCalls: [{ name: 'parity_sleep_a', args: {} }, { name: 'parity_sleep_b', args: {} }] }, { toolCalls: [{ name: 'parity_hang', args: {} }] }, TEXT],
    extra: (_sdk, ctx) => {
      const sl = ctx.local.sleeps
      const [a, b] = sl
      return { ...requestFlags(ctx.rec), sleepsRecorded: sl.map((s) => s.tag), sleepsOverlap: !!(a && b && a.start < b.end && b.start < a.end), hookDetail: ctx.hookDetail }
    },
  },
  // 流停滞:streamStallMs:300 走 sdk.stream,桩先吐一个 chunk 再停 800ms → reject StreamStalledError(status 408)
  { name: 'limits-stall', description: 'streamStallMs:300 走 sdk.stream,桩先吐一个 chunk 再停 800ms → reject(StreamStalledError, status 408);事件序列',
    recorder: { trackBound: true },
    options: { storage: false, streamStallMs: 300 },
    responses: [{ text: '先吐一段固定文本', stallMs: 800 }],
    run: { via: 'stream', expectReject: true },
    extra: (_sdk, ctx) => ({ ...requestFlags(ctx.rec), streamError: ctx.streamError, hookDetail: ctx.hookDetail }),
  },
  // 轮 token 预算:roundTokenBudget:100000,桩两次响应各带 usage 80000 → 第 3 轮开头 ROUND_TOKEN_BUDGET_EXCEEDED 中断(模型请求 2 次)
  { name: 'limits-round-token-budget', description: 'roundTokenBudget:100000,桩两次响应各带 usage(total 80000)→ 第 3 轮开头 ROUND_TOKEN_BUDGET_EXCEEDED 中断;usage 累计',
    recorder: { trackBound: true },
    options: { storage: false, data: DATA({ title: '旧', count: 1 }), roundTokenBudget: 100000 },
    responses: [{ ...readTitle, usage: { prompt_tokens: 60000, completion_tokens: 20000, total_tokens: 80000 } }, { ...readTitle, usage: { prompt_tokens: 60000, completion_tokens: 20000, total_tokens: 80000 } }, TEXT],
    extra: (_sdk, ctx) => ({ ...requestFlags(ctx.rec), hookDetail: ctx.hookDetail }),
  },
  // 审批超时:approval.timeoutMs:300 走 send(无应答方)→ 到期自动拒(approval_resolved via timeout + APPROVAL_AUTO_REJECTED + 回执);data 不变
  { name: 'approval-timeout', description: 'approval:{ tools:["write"], timeoutMs:300 } 走 send(无应答方)→ 到期自动拒:approval_resolved(via timeout)+ APPROVAL_AUTO_REJECTED + 回执文案;data 终值不变',
    recorder: { trackBound: true },
    options: { storage: false, data: DATA({ title: '旧', count: 1 }), approval: { tools: ['write'], timeoutMs: 300 } },
    responses: [writeTitle('自动拒后'), TEXT],
    extra: (_sdk, ctx) => ({ ...requestFlags(ctx.rec), dataAfter: ctx.bind ? { ...ctx.bind } : null, hookDetail: ctx.hookDetail }),
  },
  // 子 agent 模型分层:subagent.llm 配置对象(须声明 contextWindow ≥200K)+ temperature/maxTokens/systemPrompt/allowedTools/maxDepth/maxParallel/timeoutMs;桩调 spawn_agent
  { name: 'subagent-model', description: 'subagent:{ llm 配置对象, temperature:0.2, maxTokens:100, systemPrompt, allowedTools:["read"], maxDepth:2, maxParallel:3, timeoutMs:5000 } + 桩调 spawn_agent:子 agent 请求(SSE)参数/绑定工具/system 哈希 + inspect().subagent',
    stub: {}, recorder: { trackBound: true },
    options: (ctx) => ({ storage: false, data: DATA({ title: '旧', count: 1 }), subagent: { llm: stubCfg(ctx.stub, { model: 'parity-sub', contextWindow: 200000, maxOutputTokens: 32768 }), temperature: 0.2, maxTokens: 100, systemPrompt: 'parity 子代理身份', allowedTools: ['read'], maxDepth: 2, maxParallel: 3, timeoutMs: 5000 } }),
    responses: [{ toolCalls: [{ name: 'spawn_agent', args: { prompt: '子任务固定描述' } }] }, TEXT],
    extra: async (_sdk, ctx) => { await ctx.stub.waitIdle(1); return { auxRequests: ctx.stub.requests, boundFlags: ctx.rec.boundFlags, hookDetail: ctx.hookDetail } },
  },
  // checkpoint 上限:checkpoint:{ maxCheckpoints:2 } 连发 3 轮 → inspect().checkpoints.list 只留 #2 #3
  { name: 'checkpoint-max', description: 'checkpoint:{ maxCheckpoints:2 } 连发 3 轮 → checkpoints.list 只留 2 条(#2 #3)', options: { storage: false, checkpoint: { maxCheckpoints: 2 } }, responses: [TEXT, TEXT, TEXT], run: { via: 'send', rounds: 3 } },
  // 快照上限:maxSnapshots:2 连写 3 次 → history_data({id:1}) 已淘汰(SNAPSHOT_NOT_FOUND)、history_data({id:3}) 内容(list 回执含墙钟时间,不采)
  { name: 'snapshots-max', description: 'maxSnapshots:2,连写 3 次后 history_data({id:1}) 已被淘汰 → SNAPSHOT_NOT_FOUND;history_data({id:3}) 查第 3 次写前内容',
    options: { storage: false, data: DATA({ title: '旧', count: 1 }), maxSnapshots: 2 },
    responses: [writeTitle('v1'), writeTitle('v2'), writeTitle('v3'), { toolCalls: [{ name: 'history_data', args: { id: 1 } }] }, { toolCalls: [{ name: 'history_data', args: { id: 3 } }] }, TEXT],
  },
  // vfs 上限:maxBytes 是 LRU 淘汰上限(非硬拒):initialFiles 两份 + 写第三份超总量 → 最旧两份被淘汰(vfs_read 404 / vfs_ls 只剩新文件);
  // poolBytes.userFiles 200KB → 300KB 写入 VFS_POOL_LIMIT_EXCEEDED(回执里的 MB 数由 toFixed(2) 得出,确定)
  { name: 'vfs-max-bytes', description: 'vfs:{ initialFiles 两份, maxBytes:300, poolBytes.userFiles:200KB }:vfs_read → vfs_write 触发总量 LRU 淘汰 → vfs_read 404 + vfs_ls 只剩新文件;超池上限 vfs_write → VFS_POOL_LIMIT_EXCEEDED',
    options: { storage: false, vfs: { initialFiles: { 'notes/a.txt': 'a'.repeat(200), 'notes/b.txt': 'b'.repeat(200) }, maxBytes: 300, poolBytes: { userFiles: 200 * 1024 } } },
    responses: [
      { toolCalls: [{ name: 'vfs_read', args: { path: 'notes/a.txt' } }] },
      { toolCalls: [{ name: 'vfs_write', args: { path: 'notes/c.txt', content: 'c'.repeat(150) } }] },
      { toolCalls: [{ name: 'vfs_read', args: { path: 'notes/a.txt' } }] },
      { toolCalls: [{ name: 'vfs_ls', args: {} }] },
      { toolCalls: [{ name: 'vfs_write', args: { path: 'notes/big.txt', content: 'X'.repeat(300 * 1024) } }] },
      TEXT,
    ],
  },
  // 会话标题:session.title 进会话 meta;首轮后规则标题(首条 user 截取)覆盖(autoTitle:false 不走 LLM)
  { name: 'session-title', description: "session:{ title:'自定义标题' } + storage:memory:挂载后会话列表标题为配置值;首轮后被规则标题(首条 user 截取)覆盖(autoTitle:false)",
    options: { storage: 'memory', session: { title: '自定义标题' }, autoTitle: false },
    responses: [TEXT],
    before: async (sdk, ctx) => { await ctx.waitFor(() => (sdk.sessions.value ?? []).length > 0, '会话列表刷新'); ctx.local.titlesBefore = ctx.sessionsTitles() },
    // 首轮后规则标题只写 store meta,不刷新响应式列表 → 以 listSessions()(store 权威态)读终值
    extra: async (sdk, ctx) => ({ sessionTitlesBefore: ctx.local.titlesBefore ?? null, sessionTitlesAfter: (await sdk.listSessions()).map((s) => s.title ?? null) }),
  },
  // 缺陷修复(4.36.0):contextOptions:false —— 文档承诺「关闭 summarization 中间件」,4.35 及之前构造期抛 TypeError(false is not iterable)。
  // 4.35 基线里记到的是 constructError;4.36.0 基线从发布构建重采,记的是修后的中间件序列
  { name: 'context-false', description: 'contextOptions:false(4.36.0 起按文档关闭 summarization 中间件,其余默认中间件照常;4.35 构造期 TypeError)', options: { storage: false, contextOptions: false }, responses: [TEXT] },
  ]
  return CONFIGS
}

// ───────────────────────── 单配置采集 ─────────────────────────
async function captureConfig(cfg, verbose) {
  const t0 = Date.now()
  const rec = new Recorder(cfg.responses, cfg.recorder)
  const consoleCap = captureConsole()
  let sdk
  let stub = null
  // 每次采集独立的场景上下文(local 给 options 函数里创建的工具存运行时记录;hookDetail 记事件稳定字段)
  const ctx = { rec, stub: null, local: {}, hookDetail: [], streamError: null, waitFor, sessionsTitles: () => [] }
  try {
    if (cfg.stub) { stub = createLlmStub(cfg.stub); await listen(stub.server); ctx.stub = stub }
    const userOpts = typeof cfg.options === 'function' ? cfg.options(ctx) : (cfg.options ?? {})
    const opts = { ui: false, id: `parity-${cfg.name}`, llm: rec, ...userOpts }
    ctx.bind = opts.data?.bind ?? null
    try {
      sdk = MAIN.createChatSdk(opts)
    } catch (e) {
      // 构造期抛错也是基线行为(如 4.35 的 capabilities.verify:true 单独使用、contextOptions:false):如实记录,不中断整批。
      // 当前构建若在这里崩,记录里会多出 constructError 并与基线逐路径比较 → 未豁免差异 → 退出码 1,回归照样显形。
      // (补盲改造时这一段曾被去掉,采集直接中止;2027-01-02 补回。)外层 finally 负责恢复 console、关 HTTP 桩
      return { name: cfg.name, description: cfg.description, constructError: { name: e?.name ?? 'Error', message: String(e?.message ?? e) }, capabilityKeys: Object.keys(opts.capabilities ?? {}).sort(), resolvedCapabilities: MAIN.resolveCapabilities(opts.capabilities ?? {}) }
    }
    await sdk.mount()
    const info0 = sdk.inspect()
    const before = projectInfo(info0)
    const resolvedCaps = MAIN.resolveCapabilities(opts.capabilities ?? {})
    const resolvedCtx = MAIN.resolveContextOptions({ contextPreset: opts.contextPreset, contextOptions: opts.contextOptions }, info0.compression?.contextWindow ?? 0)
    ctx.sessionsTitles = () => (sdk.sessions.value ?? []).map((s) => s.title ?? null)
    await cfg.before?.(sdk, ctx)
    const hookEvents = []
    let streamEvents = null
    const off = sdk.hook((e) => { hookEvents.push(evtLabel(e)); ctx.hookDetail.push(evtDetail(e)) })
    const run = cfg.run ?? { via: 'send' }
    try {
      if (run.via === 'stream') {
        streamEvents = []
        await sdk.stream([{ role: 'user', content: USER_TEXT, timestamp: 1 }], (e) => {
          streamEvents.push(evtLabel(e))
          if (e.type === 'approval_request') { e.hold?.(); e.resolve(run.approval === 'reject' ? false : true) }
        })
      } else {
        // 多轮 send:每轮后可经 run.afterRound 等待/断言(摘要落地等异步副作用)
        const rounds = run.rounds ?? 1
        for (let i = 0; i < rounds; i++) {
          await sdk.send(USER_TEXT)
          await run.afterRound?.(sdk, ctx, i)
        }
      }
    } catch (e) {
      // 只有声明了 expectReject 的场景才把 reject 当作采集对象(记 name/status,不记含毫秒的 message);其余照常上抛
      if (!(run.expectReject && e instanceof Error)) throw e
      ctx.streamError = { rejected: true, name: e.name, status: e.status ?? null }
    }
    // autoTitle 首轮后 fire-and-forget 调主桩 → 等一个宏任务窗口让标题请求/落盘落定(确定性);新场景可用 settle 自定义等待
    if (cfg.settle) await cfg.settle(sdk, ctx)
    else await sleep(cfg.settleMs ?? 80)
    cfg.after?.(sdk)
    await sleep(20)
    off()
    const after = projectInfo(sdk.inspect())
    const first = rec.first ?? null
    const record = {
      name: cfg.name,
      description: cfg.description,
      resolvedCapabilities: resolvedCaps,
      resolvedContextOptions: normalize(resolvedCtx),
      capabilityKeys: Object.keys(opts.capabilities ?? {}).sort(),
      before,
      firstRequest: first ? { systemText: first.systemText, boundToolNames: (first.boundTools ?? []).map((t) => t.name), boundTools: first.boundTools ?? [], messageTypes: first.messages.map((m) => m.type) } : null,
      run: { via: run.via, approval: run.approval ?? null, hookEvents, streamEvents },
      after,
      modelRequests: rec.requests.map(({ systemText: _st, boundTools: _bt, ...rest }, i) => (i === 0 ? rest : { ...rest, systemText: _st })),
      usage: normalize(sdk.usage ?? null),
      messages: normalize(sdk.messages ?? []),
      consoleLines: consoleCap.lines,
    }
    // 新场景的追加字段(原 45 个配置不传 extra,记录形状逐字不变)
    if (cfg.extra) Object.assign(record, normalize(await cfg.extra(sdk, ctx)))
    if (verbose) console.error(`  [parity] ${cfg.name} ${Date.now() - t0}ms req=${rec.requests.length}${stub ? ` http=${stub.requests.length}` : ''}`)
    return record
  } finally {
    consoleCap.restore()
    if (stub) { stub.server.close(); stub.server.closeAllConnections?.() }
    try { sdk?.unmount() } catch { /* 忽略卸载噪声 */ }
  }
}

/** 轮询等待条件成立(10ms 步长);超时抛错让采集失败显形,而不是把未落定态写进基线 */
async function waitFor(pred, label, timeoutMs = 5000) {
  const t0 = Date.now()
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`[parity] 等待「${label}」超时(${timeoutMs}ms)`)
    await sleep(10)
  }
}

const USER_TEXT = '请处理这条固定指令'

async function captureHeadless() {
  const rec = new Recorder([{ text: '已完成。' }])
  const sdk = HEADLESS.createChatSdk({ ui: false, id: 'parity-headless', storage: false, llm: rec })
  await sdk.mount()
  const info = sdk.inspect()
  const out = {
    exportsCount: Object.keys(HEADLESS).length,
    tools: info.tools.map((t) => ({ name: t.name, source: t.source ?? null })),
    middleware: info.middleware,
    resolvedCapabilities: HEADLESS.resolveCapabilities({}),
  }
  sdk.unmount()
  return out
}

// ───────────────────────── 采集 / 比较 ─────────────────────────
async function captureAll({ only, verbose } = {}) {
  setupEnv()
  const all = getConfigs()
  const list = only ? all.filter((c) => only.includes(c.name)) : all
  const configs = {}
  for (const cfg of list) configs[cfg.name] = await captureConfig(cfg, verbose)
  const headless = only ? null : await captureHeadless()
  return {
    sdkVersion: pkg.version,
    capturedFrom: { main: 'dist/page-agent-sdk.js', headless: 'dist/page-agent-sdk.headless.js' },
    configNames: list.map((c) => c.name),
    headless,
    configs,
  }
}

function flatten(v, path, out) {
  if (v && typeof v === 'object' && Array.isArray(v)) { if (v.length === 0) out[path] = '[]'; v.forEach((x, i) => flatten(x, `${path}[${i}]`, out)) }
  else if (v && typeof v === 'object') { const ks = Object.keys(v); if (ks.length === 0) out[path] = '{}'; for (const k of ks) flatten(v[k], path ? `${path}.${k}` : k, out) }
  else out[path] = v
}
function diffJson(a, b) {
  const fa = {}, fb = {}
  flatten(a, '', fa); flatten(b, '', fb)
  const diffs = []
  for (const k of Object.keys(fa)) {
    if (!(k in fb)) diffs.push({ kind: 'removed', path: k, before: fa[k], after: undefined })
    else if (JSON.stringify(fa[k]) !== JSON.stringify(fb[k])) diffs.push({ kind: 'changed', path: k, before: fa[k], after: fb[k] })
  }
  for (const k of Object.keys(fb)) if (!(k in fa)) diffs.push({ kind: 'added', path: k, before: undefined, after: fb[k] })
  return diffs
}
/** 豁免路径 → 正则:`*` 匹配单段(不含 . [ ]),`**` 匹配任意段 */
function allowPattern(path) {
  const re = path.split('**').map((seg) => seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.\\[\\]]+')).join('.*')
  return new RegExp(`^${re}$`)
}
function loadAllowed(file) {
  const p = file ? resolve(file) : ALLOWED_PATH
  if (!existsSync(p)) return []
  const raw = JSON.parse(readFileSync(p, 'utf8'))
  const list = Array.isArray(raw) ? raw : (raw.allowed ?? [])
  return list.map((e) => (typeof e === 'string' ? { path: e } : e))
}
function isAllowed(diff, allowed) {
  return allowed.some((a) => {
    if (a.kind && a.kind !== diff.kind) return false
    return allowPattern(a.path).test(diff.path)
  })
}
const show = (v) => { const s = JSON.stringify(v); return s === undefined ? 'undefined' : s.length > 160 ? s.slice(0, 157) + '…' : s }
const serialize = (data) => JSON.stringify(data, null, 1) + '\n'

/**
 * 把本次(--only)采集的配置条目并入现有基线:configNames 末尾追加新名字、configs 追加条目,其余(sdkVersion/capturedFrom/headless/旧条目)
 * 原样保留。写回前校验:旧文件能被同一序列化器逐字节还原(否则拒绝合并 —— 保证「旧条目逐字节不变」可验证);写回后逐条深比较旧条目。
 */
function mergeInto(goldenPath, data) {
  const raw = readFileSync(goldenPath, 'utf8')
  const golden = JSON.parse(raw)
  if (serialize(golden) !== raw) throw new Error(`[parity] 基线 ${goldenPath} 无法逐字节往返序列化(非本脚本写出的格式),拒绝合并`)
  const oldNames = golden.configNames.slice()
  const oldConfigs = oldNames.map((n) => golden.configs[n])
  const added = [], replaced = []
  for (const name of data.configNames) {
    if (!golden.configNames.includes(name)) { golden.configNames.push(name); added.push(name) }
    else replaced.push(name)
    golden.configs[name] = data.configs[name]
  }
  // 校验一:旧条目序列化逐字节不变
  oldNames.forEach((n, i) => {
    if (JSON.stringify(golden.configs[n], null, 1) !== JSON.stringify(oldConfigs[i], null, 1)) throw new Error(`[parity] 合并改变了旧条目 ${n}`)
  })
  // 校验二:configNames = 旧清单(同序)+ 新名字;headless/sdkVersion/capturedFrom 未动
  if (JSON.stringify(golden.configNames.slice(0, oldNames.length)) !== JSON.stringify(oldNames)) throw new Error('[parity] 合并改变了旧 configNames 顺序')
  writeFileSync(goldenPath, serialize(golden))
  // 校验三:重新读盘,旧条目深比较 + 顶层字段不变
  const back = JSON.parse(readFileSync(goldenPath, 'utf8'))
  const diffs = diffJson({ ...golden, configNames: oldNames, configs: Object.fromEntries(oldNames.map((n) => [n, golden.configs[n]])) },
    { ...back, configNames: back.configNames.slice(0, oldNames.length), configs: Object.fromEntries(oldNames.map((n) => [n, back.configs[n]])) })
  if (diffs.length) throw new Error(`[parity] 合并后回读与预期不一致:${diffs.length} 处`)
  console.log(`[parity] 已并入 ${goldenPath}:新增 ${added.length} 条(${added.join(', ')});覆盖 ${replaced.length} 条(${replaced.join(', ') || '无'});旧 ${oldNames.length} 条逐字节不变 ✓;现共 ${back.configNames.length} 条`)
}

function parseArgs(argv) {
  const out = { capture: false, compare: false, only: null, verbose: false, dist: DEFAULT_DIST }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--capture') out.capture = true
    else if (a === '--compare') out.compare = true
    else if (a === '--out') out.out = argv[++i]
    else if (a === '--golden') out.golden = argv[++i]
    else if (a === '--allowed') out.allowed = argv[++i]
    else if (a === '--only') out.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '--dist') out.dist = resolve(argv[++i])
    else if (a === '--merge-into') out.mergeInto = argv[++i]
    else if (a === '--verbose' || a === '-v') out.verbose = true
    else { console.error(`未知参数:${a}`); process.exit(2) }
  }
  if (!out.capture && !out.compare) { console.error('用法:parity.mjs (--capture [--out f] [--merge-into g] | --compare [--golden f] [--allowed f]) [--dist dir] [--only a,b] [-v]'); process.exit(2) }
  if (out.mergeInto && !out.capture) { console.error('--merge-into 须与 --capture 搭配'); process.exit(2) }
  return out
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!existsSync(join(args.dist, 'page-agent-sdk.js'))) { console.error(`[parity] dist 目录无产物:${args.dist}`); process.exit(2) }
  await loadDist(args.dist)
  const configs = getConfigs()
  const goldenPath = args.golden ? resolve(args.golden) : DEFAULT_GOLDEN
  if (args.only) for (const n of args.only) if (!configs.some((c) => c.name === n)) { console.error(`--only 含未知配置:${n}`); process.exit(2) }
  const t0 = Date.now()
  const data = await captureAll(args)
  const json = serialize(data)
  if (args.capture) {
    if (args.mergeInto) {
      const mp = resolve(args.mergeInto)
      if (!existsSync(mp)) { console.error(`[parity] --merge-into 目标不存在:${mp}`); process.exit(2) }
      mergeInto(mp, data)
    } else {
      const out = args.out ? resolve(args.out) : DEFAULT_GOLDEN
      writeFileSync(out, json)
      console.log(`[parity] 已写出 ${out}(${data.configNames.length} 配置,${(json.length / 1024).toFixed(0)} KB,${Date.now() - t0}ms;dist=${args.dist})`)
    }
  }
  if (args.compare) {
    if (!existsSync(goldenPath)) { console.error(`[parity] 基线不存在:${goldenPath}(先 --capture)`); process.exit(2) }
    const golden = JSON.parse(readFileSync(goldenPath, 'utf8'))
    const diffs = diffJson(golden, data).filter((d) => d.path !== 'sdkVersion') // 版本号必变,不算差异
    const allowed = loadAllowed(args.allowed)
    const hit = diffs.filter((d) => isAllowed(d, allowed))
    const rest = diffs.filter((d) => !isAllowed(d, allowed))
    console.log(`[parity] 比较 ${goldenPath}(基线 ${golden.sdkVersion})vs 当前采集(${pkg.version},dist=${args.dist}):${diffs.length} 处差异,${hit.length} 处在豁免清单,${rest.length} 处未豁免`)
    for (const d of rest.slice(0, 200)) console.log(`  ✗ [${d.kind}] ${d.path}\n      基线: ${show(d.before)}\n      当前: ${show(d.after)}`)
    if (rest.length > 200) console.log(`  … 另有 ${rest.length - 200} 处`)
    for (const d of hit) console.log(`  ○ [${d.kind}] ${d.path}(已豁免)`)
    process.exit(rest.length ? 1 : 0)
  }
  process.exit(0)
}

main().catch((e) => { console.error('[parity] 采集失败:', e); process.exit(3) })
