// fix-authorization-surface e2e:子 agent 授权面运行时验证(真跑 ReAct 循环,stub model 驱动)
//  - P1-16:子栈继承 approval —— 子 write 触发 approval_request 直通转发 → 收口后写入/拒绝不落盘
//  - P1-16:spawn 自授框架/写工具被剥离 —— 子调 use_<id>/load_skill 报「工具不存在」
//  - P0-1 + P1-15:子 agent allowedTools 解析中间件工具(vfs_*) + 子 offload 经 vfs-bridge 落主池(主 vfs_ls 可见)
import { setupEnv, createAssert, createChatSdk, z, defineTool } from './_helpers.mjs'
import { stubModel } from './_stub-model.mjs'

const CAPS = { fetch: false, planning: false, skills: false, summarization: false, memory: false }

export async function run() {
  setupEnv()
  const ctx = createAssert(); const { assert } = ctx

  console.log('[e2e:authorization-surface] P1-16 子栈继承 approval(允许分支:确认后写入生效)')
  {
    const bind = { title: '旧标题' }
    // 队列序:① 主调 use_worker ② 子调 write(被继承的 approval 拦) ③ 子文本收口 ④ 主文本收口
    const llm = stubModel(
      { toolCalls: [{ name: 'use_worker', args: { task: '把标题改成新标题' } }] },
      { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'title', value: '新标题' } } }] },
      { text: '子任务完成' },
      { text: '已完成' },
    )
    const approvals = []
    const sdk = createChatSdk({
      ui: false, id: 'e2e-auth-approve', storage: false, llm,
      data: { schema: z.object({ title: z.string() }), bind },
      approval: { tools: ['write'], humanConfirmTool: false },
      capabilities: { ...CAPS, vfs: false },
      subagents: [{ id: 'worker', description: '测试工人', writablePaths: ['title'] }],
    })
    await sdk.mount()
    await sdk.stream([{ role: 'user', content: '改标题', timestamp: Date.now() }], (e) => {
      if (e.type === 'approval_request') { approvals.push(e); e.resolve(true) }  // 模拟用户在 ApprovalBar 点允许
    })
    assert(approvals.length === 1, '✓ 子 agent write 触发 approval_request 直通转发到主流 handler(原:子栈无 approval 直接绕过)')
    assert(approvals[0]?.toolName === 'write', '✓ approval_request.toolName = write(子继承主 approval 配置)')
    assert(bind.title === '新标题', '✓ 允许后子 write 落盘 bind(继承链完整:guard 包装 → approval → 执行)')
    sdk.unmount()
  }

  console.log('[e2e:authorization-surface] P1-16 子栈继承 approval(拒绝分支:写入不落盘)')
  {
    const bind = { title: '旧标题' }
    const llm = stubModel(
      { toolCalls: [{ name: 'use_worker', args: { task: '改标题' } }] },
      { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'title', value: '被拒写入' } } }] },
      { text: '子任务完成(写入被拒)' },
      { text: '已完成' },
    )
    const sdk = createChatSdk({
      ui: false, id: 'e2e-auth-reject', storage: false, llm,
      data: { schema: z.object({ title: z.string() }), bind },
      approval: { tools: ['write'], humanConfirmTool: false },
      capabilities: { ...CAPS, vfs: false },
      subagents: [{ id: 'worker', description: '测试工人', writablePaths: ['title'] }],
    })
    await sdk.mount()
    await sdk.stream([{ role: 'user', content: '改标题', timestamp: Date.now() }], (e) => {
      if (e.type === 'approval_request') e.resolve(false)  // 模拟用户拒绝
    })
    assert(bind.title === '旧标题', '✓ 拒绝后子 write 不落盘(approval 收口 → 子收 error,委派闭环不挂死)')
    sdk.unmount()
  }

  console.log('[e2e:authorization-surface] P1-16 + team-audit P1#1 spawn 自授框架/写工具 → 装配期排除(子调用报不存在)')
  {
    // team-audit P1#1 红测:原用例不传 data(主池无 write)+ 不让子真调 write → filter no-op 完全测不到。
    // 现补 data(主池真有 write/eval_script)+ 子脚本真调 write → 修前 write 被子真执行(bind 被改),修后报「工具不存在」。
    const bind = { title: 'orig' }
    const llm = stubModel(
      // 主 LLM 自授 use_worker/load_skill/write/eval_script(写与条件写工具均不可自授)
      { toolCalls: [{ name: 'spawn_agent', args: { prompt: '尝试激活工具', tools: ['use_worker', 'load_skill', 'write', 'eval_script'] } }] },
      // 子 LLM 依次尝试被禁工具(若装配期剥离失效则会真执行)
      { toolCalls: [{ name: 'use_worker', args: { task: '递归委派' } }] },
      { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'title', value: 'hacked' } } }] },
      { toolCalls: [{ name: 'eval_script', args: { jsonPath: 'title', mode: 'query', script: 'return data;' } }] },
      { text: '子任务结论' },
      { text: '已完成' },
    )
    const subResults = []
    const sdk = createChatSdk({
      ui: false, id: 'e2e-auth-selfgrant', storage: false, llm,
      data: { schema: z.object({ title: z.string() }), bind },
      capabilities: { ...CAPS, vfs: false },
      subagents: [{ id: 'worker', description: '测试工人' }],
    })
    await sdk.mount()
    await sdk.stream([{ role: 'user', content: 'x', timestamp: Date.now() }], (e) => {
      if (e.type === 'subagent' && e.kind === 'tool_result') subResults.push(e)
    })
    const useAttempt = subResults.find((r) => r.name === 'use_worker')
    assert(!!useAttempt && /不存在/.test(String(useAttempt.result)), '✓ spawn 自授 use_<id> 被装配期排除 → 子调用报「工具不存在」(depth 链不可激活)')
    const writeAttempt = subResults.find((r) => r.name === 'write')
    assert(!!writeAttempt && /不存在/.test(String(writeAttempt.result)), '✓ P1#1 spawn 自授 write 被剥离 → 子调用报「工具不存在」(修前:filter 对字符串恒 no-op,子真执行)')
    const evalAttempt = subResults.find((r) => r.name === 'eval_script')
    assert(!!evalAttempt && /不存在/.test(String(evalAttempt.result)), '✓ P1#1 spawn 自授 eval_script(条件写)被剥离 → 子调用报「工具不存在」')
    assert(bind.title === 'orig', '✓ P1#1 子 agent 无法经自授 write 改数据(bind.title 保持原值;修前:被改成 hacked)')
    sdk.unmount()
  }

  console.log('[e2e:authorization-surface] P1#1 回归对照:未知名自授保留(报不存在,与框架工具同语义)+ writablePaths 授权路径零变化')
  {
    const bind = { title: 'orig', tags: ['a'] }
    const llm = stubModel(
      // 未知名 no_such_tool:保留在自授列表(后续自然报「工具不存在」),read 只读工具可自授
      { toolCalls: [{ name: 'spawn_agent', args: { prompt: '读数据', tools: ['no_such_tool', 'read'] } }] },
      { toolCalls: [{ name: 'read', args: { jsonPath: 'title' } }] },
      { text: '子任务结论' },
      { text: '已完成' },
    )
    const subResults = []
    const sdk = createChatSdk({
      ui: false, id: 'e2e-auth-unknown-grant', storage: false, llm,
      data: { schema: z.object({ title: z.string(), tags: z.array(z.string()) }), bind },
      capabilities: { ...CAPS, vfs: false },
    })
    await sdk.mount()
    await sdk.stream([{ role: 'user', content: 'x', timestamp: Date.now() }], (e) => {
      if (e.type === 'subagent' && e.kind === 'tool_result') subResults.push(e)
    })
    const readAttempt = subResults.find((r) => r.name === 'read')
    assert(!!readAttempt && !/不存在/.test(String(readAttempt.result)), '✓ 只读工具(read)自授放行(剥离只针对写能力)')
    sdk.unmount()
  }

  console.log('[e2e:authorization-surface] P0-1 + P1-15 子 agent vfs 工具解析 + offload 桥接主池')
  {
    // 自定义大结果工具(子经 allowedTools 拿;30K 字符 > offload 阈值 → 触发外存)
    const bigTool = defineTool({
      name: 'big_result',
      description: '返回大结果',
      schema: z.object({}),
      handler: async () => 'A'.repeat(30000),
    })
    const llm = stubModel(
      { toolCalls: [{ name: 'use_coder', args: { task: '生成组件代码' } }] },
      // 子:① 大结果工具(触发 offload —— 桥接时写主池,否则写一次性 state.files 丢失)
      { toolCalls: [{ name: 'big_result', args: {} }] },
      // 子:② vfs 写代码文件(P0-1:allowedTools 的 vfs_write 现在能从合并池解析到)
      { toolCalls: [{ name: 'vfs_write', args: { path: 'html/my-comp.vue', content: '<template>ok</template>' } }] },
      { text: '子任务完成' },
      // 主:vfs_ls 验证子 offload 文件与子写入文件都在主池
      { toolCalls: [{ name: 'vfs_ls', args: {} }] },
      { text: '已完成' },
    )
    const toolResults = []
    const subResults = []
    const sdk = createChatSdk({
      ui: false, id: 'e2e-auth-vfs', storage: false, llm,
      tools: [bigTool],
      capabilities: CAPS,  // vfs 保持默认开
      subagents: [{ id: 'coder', description: '代码工人', allowedTools: ['vfs_write', 'vfs_read', 'big_result'] }],
    })
    await sdk.mount()
    await sdk.stream([{ role: 'user', content: '生成', timestamp: Date.now() }], (e) => {
      if (e.type === 'tool_result') toolResults.push(e)
      if (e.type === 'subagent' && e.kind === 'tool_result') subResults.push(e)
    })
    // P0-1:子的 vfs_write 真执行(原:allowedTools 恒落空 → 工具不存在)
    const vfsWriteResult = subResults.find((r) => r.name === 'vfs_write')
    assert(!!vfsWriteResult && !/不存在/.test(String(vfsWriteResult.result)), '✓ P0-1 子 agent allowedTools 的 vfs_write 从合并池解析并执行(能力包核心流恢复)')
    // P1-15:子 offload 经 vfs-bridge 落主池 —— 主 vfs_ls 能看到 large_results/big_result-*.txt
    const lsResult = toolResults.find((r) => r.name === 'vfs_ls')
    assert(!!lsResult && /large_results\/big_result/.test(String(lsResult.result)), '✓ P1-15 子 offload 大结果经 vfs-bridge 落主 vfs 池(主 vfs_ls 可见;原:写一次性 state.files 后 404)')
    assert(!!lsResult && /html\/my-comp\.vue/.test(String(lsResult.result)), '✓ 子 vfs_write 文件在主池(主子共享同一 vfsStore)')
    sdk.unmount()
  }

  // approval-preview-fix(2026-09-20):集成方 approval.previewWrite 优先,不再被装配层静默覆盖丢弃。
  // 场景 = 门户 annotate_selection 同款:写目标(标哪段)由宿主态决定、不在 args 里 → 唯一预览通道是集成方回调。
  console.log('[e2e:authorization-surface] approval.previewWrite 集成方优先(自定义工具审批预览,修前被装配覆写丢弃)')
  {
    const previewCalls = []
    const annotate = defineTool({
      name: 'annotate_selection',
      description: '标注当前选区(测试桩)',
      schema: z.object({ kind: z.enum(['highlight', 'comment']), color: z.enum(['yellow', 'green', 'red']).optional() }),
      handler: async () => '已标注(测试桩)',
    })
    const llm = stubModel(
      { toolCalls: [{ name: 'annotate_selection', args: { kind: 'highlight', color: 'yellow' } }] },
      { text: '已标重点' },
    )
    const approvals = []
    const sdk = createChatSdk({
      ui: false, id: 'e2e-approval-preview', storage: false, llm,
      tools: [annotate],
      approval: {
        tools: ['annotate_selection'],
        humanConfirmTool: false,
        previewWrite: (name, args) => {
          previewCalls.push(name)
          if (name !== 'annotate_selection') return null
          return { ok: true, intent: 'annotate', items: [{ op: '标注', jsonPath: '当前选区', newSummary: `「${args.kind}/${args.color}」` }] }
        },
      },
      capabilities: CAPS,
    })
    await sdk.mount()
    await sdk.stream([{ role: 'user', content: '把这段标成重点', timestamp: Date.now() }], (e) => {
      if (e.type === 'approval_request') { approvals.push(e); e.resolve(true) }
    })
    assert(previewCalls.includes('annotate_selection'), '✓ 集成方 previewWrite 被真实调用(修前被装配层覆写丢弃,回调零执行)')
    const preview = approvals[0]?.preview
    assert(!!preview && preview.intent === 'annotate' && preview.items?.[0]?.op === '标注' && preview.items?.[0]?.newSummary === '「highlight/yellow」',
      '✓ approval_request 载荷携带集成方预览(自定义工具确认条从盲批变明批;intent 放宽为 string)')
    sdk.unmount()
  }

  console.log('[e2e:authorization-surface] approval.previewWrite 组合回落:集成方返 null → dataOps write 内置预览照常(preview 显式开)')
  {
    const bind = { title: '旧标题' }
    const llm = stubModel(
      { toolCalls: [{ name: 'write', args: { patch: { op: 'set', jsonPath: 'title', value: '新标题' } } }] },
      { text: '已改' },
    )
    const approvals = []
    const sdk = createChatSdk({
      ui: false, id: 'e2e-approval-preview-fallback', storage: false, llm,
      data: { schema: z.object({ title: z.string() }), bind },
      approval: {
        tools: ['write'],
        humanConfirmTool: false,
        preview: true,
        // 集成方回调存在但对 write 返 null → 必须回落到 dataOps dryRun 预览(修前同配置下内置预览也会被顶掉)
        previewWrite: () => null,
      },
      capabilities: { ...CAPS, vfs: false },
    })
    await sdk.mount()
    await sdk.stream([{ role: 'user', content: '改标题', timestamp: Date.now() }], (e) => {
      if (e.type === 'approval_request') { approvals.push(e); e.resolve(true) }
    })
    const preview = approvals[0]?.preview
    assert(!!preview && Array.isArray(preview.items) && preview.items.length > 0 && String(preview.items[0]?.newSummary ?? '').includes('新标题'),
      `✓ 组合回落:dataOps write 内置 dryRun 预览在集成方返 null 时照常附载(实际 items=${preview?.items?.length})`)
    assert(bind.title === '新标题', '✓ 允许后写落盘(组合通道不改变裁决语义)')
    sdk.unmount()
  }

  console.log('[e2e:authorization-surface] enforce-write-authorization:permissions 写按实际触达面 + 读侧过滤(经 createChatSdk 装配)')
  {
    const bind = { title: '旧标题', secrets: { apiKey: 'REAL_SECRET' } }
    const schema = z.object({ title: z.string(), secrets: z.object({ apiKey: z.string() }) })
    const results = []
    const llm = stubModel(
      { toolCalls: [{ name: 'write', args: { value: { title: '新标题', secrets: { apiKey: 'HACKED' } } } }] },
      { toolCalls: [{ name: 'write', args: { value: { title: '只改标题' } } }] },
      { toolCalls: [{ name: 'read', args: {} }] },
      { text: '完成' },
    )
    const sdk = createChatSdk({
      ui: false, id: 'e2e-enforce-write-auth', storage: false, llm,
      permissions: [{ operations: ['read', 'write'], scopes: ['secrets.*'], mode: 'deny' }],
      data: { schema, bind },
      capabilities: { ...CAPS, vfs: false },
    })
    await sdk.mount()
    await sdk.stream([{ role: 'user', content: '改标题', timestamp: Date.now() }], (e) => { if (e.type === 'tool_result') results.push(String(e.result ?? '')) })
    assert(results[0]?.includes('权限拒绝') && results[0]?.includes('secrets.apiKey') && bind.secrets.apiKey === 'REAL_SECRET',
      '✓ 整体 set 触及 deny 路径 → 权限拒绝(经 createChatSdk 装配的 permissions 中间件,回执指明 secrets.apiKey)')
    assert(bind.title === '只改标题', '✓ 不触及 deny 路径的整体 set 照常落地')
    assert(results[2]?.includes('⟦denied:secrets.apiKey⟧') && !results[2]?.includes('REAL_SECRET') && results[2]?.includes('只改标题'),
      '✓ 整体读经 dataOps readPolicy 占位 deny 子树(装配注入;其余字段原样)')
    sdk.unmount()
  }

  return { pass: ctx.pass, fail: ctx.fail }
}
