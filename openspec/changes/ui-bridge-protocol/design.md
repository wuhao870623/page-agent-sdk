# Design

## Context

动机见 proposal.md。这里是落地所需的现状(4.35 代码,行号为实测):

- **内置对话框直接拿内部核心对象**。`mountChatDialog(ctx: DialogMountContext)` 的入参带 `core: AgentCore`(`createChatSdk.ts:283-300`),当初的取舍是「core 直接传入,避免在 ctx 枚举 30+ props 致漂移」。对话框实际用到的能力约 35 项:`messages / sessions / pendingConflict / pendingQuote / infoTick / debugLogs`、流式与发送、会话切换与导入导出、冲突与引用与聚焦与技能、回退、诊断、留痕(`mountChatDialog.ts:38-170`)。
- **审批请求到不了自建界面**。`approval_request` 只随流式回调到达,且被事件分发处过滤(`events.ts:23`);待确认状态是 `useChat` 的局部 ref(`useChat.ts:96、232-246`),`resolveApproval` 只在 `UseChatReturn` 上。`send()` 路径的请求没有任何接收方,30 秒自动拒。
- **状态没有订阅原语**。对外状态是响应式引用(`messages` 数组、`sessions`、`pendingConflict`),类型声明用 `{ value }` 桩;`sessionId` 是核心上的普通属性。变更只能靠轮询或逐个事件推断。
- **结束原因要拼多路信号**。`done` 事件只有 `{ type, content }`,在 `createAgent.ts` 有 10 个产生点(994、1054、1093、1160、1253、1445、1467、1493、1508、1514)。仓内没有对 `done` 做全等断言的用例。
- **工具没有进度通道**。`defineTool` 的 handler 只收 `args`;工具函数的第二个入参是运行配置,`createAgent.ts:866、879` 已传入 `{ configurable: callConfig }`,委派内的信号就走这里。
- **headless 入口没有界面**。`mount()` 在未注入内置 mounter 时直接返回(`createChatSdk.ts` 的 mount 分支)。
- **等价网**:29 个 spec、208 条浏览器用例覆盖内置对话框的全部交互;e2e `events.mjs:154、200` 断言全量监听收不到 `approval_request`。
- **依赖**:5.0 的 `sdk.on(type, handler)`;5.1 的 permission ask 抽出共享的 `requestApproval` 助手并复用同一审批通道。

## Goals / Non-Goals

**Goals:**
- 自建界面只依赖一份稳定的契约(`UiBridge`),内部核心对象可自由演进。
- 内置对话框成为这份契约的第一个消费者,行为逐条不变。
- 任何框架都能挂载自己的界面、订阅状态、应答审批。
- 不使用新能力时,事件集合与模型请求字节零变化。

**Non-Goals:**
- 中间件发自有事件:要改钩子签名,另立 minor。
- 废弃或改动 Vue `useChat` 拼装路径:它继续可用。
- 框架适配器、shadow widget、主题与移动端:它们是本协议的消费者,另立 change。
- 表单式征询与运行中改向。
- 公开现有 `DialogMountContext`:那会把内部核心对象变成公共面。

## Decisions

### D1 · `UiBridge` 的形状

```ts
/** 只读响应式引用:与类型声明里既有的内联桩同形,不引入框架类型 */
type ReadableRef<T> = { readonly value: T }

interface UiBridge {
  // 只读状态(读 .value;变化经 subscribe 得到通知)
  readonly messages: ReadableRef<AgentMessage[]>
  readonly sessions: ReadableRef<SessionMeta[]>
  readonly pendingConflict: ReadableRef<PendingConflict | null>
  readonly pendingApprovals: ReadableRef<readonly PendingApprovalInfo[]>
  readonly pendingQuote: ReadableRef<MessageQuote | null>
  readonly infoTick: ReadableRef<number>
  readonly debugLogs: ReadableRef<DebugLog[]>
  readonly usage: TokenUsage
  getSessionId(): string
  // 命令
  send(message: string, options?: SendOptions): Promise<string>
  stream(messages: AgentMessage[], onEvent: StreamHandler, signal?: AbortSignal): Promise<string>
  stop(): void
  resetSession(): void
  switchSession(sessionId?: string): Promise<string>
  deleteSession(sessionId: string): Promise<void>
  exportSession(sessionId?: string): Promise<Record<string, unknown>>
  importSession(data: unknown): Promise<{ sessionId: string }>
  persist(): Promise<void>                 // 落盘当前轮(等价内置界面的 onPersist)
  undo(): boolean
  canUndo(): boolean
  resolveConflict(action: ConflictResolution['action']): void
  resolveApproval(requestId: number, approved: boolean | string | ApprovalGrantResolve): boolean
  resolveProposal(id: string, outcome: 'applied' | 'discarded', detail?: string): boolean
  resolveAction(name: string, outcome: 'applied' | 'discarded', detail?: string): boolean
  setQuote(text: string, source?: string, anchor?: MessageQuote['anchor']): void
  clearQuote(): void
  getFocuses(): Focus[]
  setFocus(focus: Focus): { ok: boolean; error?: string }
  addFocus(focus: Focus): { ok: boolean; error?: string }
  removeFocus(path: string): void
  clearFocus(): void
  addSkill(skill: SkillSpec): void
  removeSkill(name: string): boolean
  listUserSkills(): string[]
  getUserSkill(name: string): { name: string; description: string; content: string } | undefined
  getSkillContent(name: string): string | undefined
  log(stage: string, data?: Record<string, unknown>): void   // 界面侧留痕,进 debugLogs
  emit(event: SdkEvent): void                                 // 界面交互事件(如 focus_chip_click)
  clearCodeReuse(): void
  getInfo(): AgentInfo
  exportDiagnostics(): string
  // 订阅
  on(handler: SdkEventHandler): () => void
  on<T extends SdkEvent['type']>(type: T, handler: (e: Extract<SdkEvent, { type: T }>) => void): () => void
  subscribe(listener: () => void): () => void
}
```

- **成员从哪来**:就是内置对话框今天实际用到的那些,命令名尽量与 `sdk.*` 同名。
- **为什么是「只读引用 + 通知」而不是「快照载荷」**:流式回复每个片段都会改 `messages`;每次变化做一份深快照等于每片段拷贝一遍历史。读 `.value` 不花钱,通知按帧合并即可。
- **为什么不直接公开核心对象**:`AgentCore` 有 60 多个成员和内部字段,公开它等于把内部结构冻结成公共面。
- **怎么保证不再漂移**:`mountChatDialog` 的入参从 `core: AgentCore` 改为 `bridge: UiBridge`,由编译器把关 —— 以后对话框要用新能力,必须有意识地加进契约。
- **实现**:新模块 `sdk/uiBridge.ts` 的 `createUiBridge(...)`,全部是对核心的薄闭包,不拷贝数据;`messages` 就是同一个响应式数组。
- **`sessionId` 用取值函数**:它在核心上不是响应式属性;切换会话必然刷新 `sessions`(既有自动刷新),订阅者被通知后读 `getSessionId()`。

**逐项对照**(内置对话框今天从 `core` 读什么 → 契约里的哪个成员):

| 内置对话框今天读的 | `UiBridge` 成员 |
|---|---|
| `core.stream`(流式与非流式请求) | `stream` |
| `core.messages` | `messages.value` |
| `core.agent.debugLogs`(读取、清空、追加) | `debugLogs`、`log` |
| `core.getInfo()`、`core.exportDiagnostics()` | 同名 |
| `core.checkpoint.restore()`、`canRestore()` | `undo()`、`canUndo()` |
| `core.afterRound()` 加 `core.store.flush()` | `persist()` |
| `core.resetSession()`、`clearCodeReuse()` | 同名 |
| `core.pendingConflict`、`resolveConflict(action)` | `pendingConflict`、`resolveConflict` |
| `core.infoTick` | `infoTick` |
| skills 控制器的 `getContent`、`addSkill`、`removeSkill`、`listUserSkills`、`getUserSkill` | `getSkillContent` 与同名命令 |
| `core.sessions`、`sessionId`、`switchSession`、`deleteSession`、`exportSession`、`importSession`、`ctx.runSerial` | `sessions`、`getSessionId()`、同名命令(`switchSession` 内部已串行) |
| `core.pendingQuote`、`setQuote`、`clearQuote` | 同名 |
| 焦点的读与设、`core.emit(focus_chip_click)`、会话切换失败时的 `core.emit(error)` | `getFocuses` 与同名命令、`emit` |
| `ctx.dialogCfg`、`ctx.i18n`、`ctx.debug`、`ctx.streaming` | 不经 bridge,仍在挂载上下文里 |
| `ctx.hide`、`ctx.unmount`、`ctx.onDialogUnmounted` | 内置 mounter 的私有上下文;自定义界面改调 `sdk.hide()` / `sdk.unmount()` |

### D2 · 自定义挂载 `ui.mount`

```ts
interface UiController { unmount(): void; show?(): void; hide?(): void }
interface UiMountContext { el: HTMLElement; bridge: UiBridge; config: DialogConfig; i18n?: I18nOptions; streaming: boolean; debug: boolean }
interface UiCustomMount extends DialogConfig { mount(ctx: UiMountContext): UiController }
// ChatSdkOptions.ui?: false | DialogConfig | UiCustomMount
```

- **判定**:`ui` 是对象且 `mount` 是函数即自定义挂载;`mount` 存在但不是函数,构造期抛 `SdkConfigError`(`path:'ui.mount'`)。
- **挂载**:`sdk.mount(override)` 等初始化完成;已有控制器则调 `show?.()`;解析挂载点(找不到就 reject,文案同内置界面);调 `ui.mount(ctx)` 并保存控制器。
- **委托**:`sdk.show()` / `hide()` 调控制器的 `show?.()` / `hide?.()`(没实现则 no-op)。
- **卸载**:`sdk.unmount()` 先做既有收口(中止在途流、冲突按保留外部、摘监听),再调 `controller.unmount()`,随即置空并减引用计数。自定义界面没有退出动画约定:需要动画的界面自己在 `unmount` 里处理,引用计数不等它。
- **headless 入口**:自定义挂载不依赖内置 mounter,所以两条入口都生效。
- **shareContext**:同一 `id` 的多个实例共享核心,各自有自己的 bridge 与界面;一个实例卸载只减引用计数。
- **备选(未采用)**:把 `mount` 做成 `sdk.mount(el, mounter)` 的参数。那样每次挂载都要传,且与 `ui` 的其余配置分家。

### D3 · 状态变更订阅

- 被跟踪的状态:`messages`(深层)、`sessions`、`pendingConflict`、`pendingApprovals`、`pendingQuote`、`infoTick`、`debugLogs`。
- 实现:响应式 `watch`(深层,渲染后触发)只置一个标志;下一动画帧统一调用监听器 —— 同一帧内流式的多次片段只通知一次。没有监听器时不建 watch,零开销。
- 取消函数移除该监听器;实例卸载时移除它的全部监听器;核心销毁时停 watch。watch 属于核心(状态属于核心),监听器属于实例。

### D4 · 审批通道

- **登记点**:在审批与主动征询共用的请求发出处(5.1 抽出的 `requestApproval` 助手)注入一个登记回调。这样流式与 `send()` 两条路径都会登记 —— 今天只有流式回调能收到事件。
- **登记项**:`PendingApprovalInfo { requestId, toolName, args, preview?, remember?, source?, requestedAt }`,只读;`resolve` 与 `hold` 由登记处内部持有。
- **投递**:只投给 `sdk.on('approval_request', handler)` 显式注册的监听器,载荷是登记项加 `hold`。事件分发处增加按类型的专用通道;不带类型的全量监听与构造期 `onEvent` 的过滤保持不变,e2e `events.mjs:154、200` 两条断言继续成立。
- **为什么只给显式订阅**:全量监听常被拿去做日志与埋点,突然多出一种带工具参数的事件类型是意外行为;显式订阅也延续了「不让集成方误触」的原意 —— 载荷里没有 `resolve`,唯一出路是 `resolveApproval`。
- **收口**:`sdk.resolveApproval(requestId, approved)` 查登记项并调其 `resolve`,返回是否生效。中间件已有「只收口一次」守卫,所以多方并存时先到先得,后来者返回 false;`approval_resolved` 照旧外发。
- **`hold`**:只能取消无响应自动拒计时,不能裁决。既没人调 `hold` 也没人应答时,仍是既有的 30 秒(或 `features.approval.timeoutMs`)自动拒。
- **生命周期**:切换 / 重置会话与卸载会中止全部在途流,挂起请求随中止信号收口,登记项移除。
- **内置界面不动**:它仍走流式事件里的 `resolve` 直接收口。为了统一而改它,要拿 208 条用例覆盖的路径去冒险,不值。

### D5 · `done` 的结束原因

- 10 个产生点逐一标注:中止(含空内容收口)为 `aborted`;预算闸为 `budget`;轮次耗尽(含收尾文案与兜底文案)为 `max_rounds`;其余为 `completed`。`rounds` 是本次运行的模型调用次数。
- 只增可选字段。流式回调、`sdk.on`、`onEvent` 三处同步带上。

### D6 · 工具进度

- `defineTool` 的 handler 可收第二参 `{ signal, onProgress }`:从工具函数的第二个入参(运行配置)里取委派内的中止信号,以及本 change 新增的进度发射器。
- `onProgress(delta)` 外发 `{ type:'tool_progress', id, name, delta }` 到当前流的 `onEvent` 与 `sdk.on`。不写对话历史、不进模型请求;单条进度文本截断。看门狗照常覆盖;流被中止后发射器失效。
- 直接用底层 `tool()` 构造的工具不经 `defineTool`,需要时读运行配置里的同一通道。

## Risks / Trade-offs

- 内置对话框改造引入回归 → 以 29 个 spec、208 条浏览器用例作等价网,全部零改通过才算完成。
- 状态订阅的深层 watch 在长会话里有成本 → 按帧合并、无监听器不建 watch;压力用例耗时与 5.1 基线对比。
- `done` 多两个字段,外部若有全等断言会受影响 → 仓内零命中;迁移说明里写明。
- 审批请求在 `send()` 路径变得可应答 → 未订阅时行为不变(仍是超时自动拒)。
- 同一请求多方可应答 → 先到先得,且收口事件会通知其余各方。

## Migration Plan

5.2.0 minor,版本顺序在 5.1.0 之后。无配置迁移、无破坏性变化。文档:`doc/usage-guide.md` 的「自建界面」一节改写为三条路径(内置界面 / `ui.mount` + `UiBridge` / Vue `useChat`),并补审批通道、`done` 的结束原因、工具进度。

## Open Questions

- `tool_progress` 单条进度的截断上限:实施时对齐 debugLogs 的单条守卫口径即可,不影响规格与任务。
- 自定义挂载将来是否需要「卸载前动画」约定:等第一个需要退出动画的自定义界面出现再定。
