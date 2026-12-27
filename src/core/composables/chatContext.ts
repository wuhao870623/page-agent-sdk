/**
 * ChatDialog 容器上下文枢纽(chatdialog-component-split task 1)。
 *
 * 把 useChat(对话状态 14 项)与容器级共享 UI 状态(展开/调试/skill 浮层/输入/复制/推理折叠/checkpoint 回退/能力徽标)
 * 聚成单一注入源,供拆出的原子组件(ChatHeader/MessageList/ChatInput/QueuedBar/ApprovalBar 等)经 provide/inject 共用,
 * 避免容器下钻 ~100 条 props。纯新增:本文件不改动 ChatDialog.vue(task 7 容器重写时才接入)。
 *
 * 状态归属原则(design §2/§3):跨 ≥2 区块共用的走 ctx;单组件内部派生(如 hasMessages/hasDebugLogs)不进 ctx,
 * 各组件内 computed;ApprovalBar/ConflictBar 的预览计算由组件自持(从 chat.pendingApproval / 纯 props 派生)。
 */
import { ref, computed, inject, type InjectionKey, type Ref, type ComputedRef } from 'vue'
import { useChat } from './useChat'
import { copyText } from '../utils/clipboard'
import { resolveDialogIcons, type DialogIcons } from '../components/icons'
import { resolveDialogMessages, type DialogMessages, type DialogLocale } from '../components/messages'
import type { AgentMessage, AgentInfo, StreamHandler, AgentImage, ToolStepViewFn, MessageQuote } from '../types'
import type { Focus } from '../harness/state'
import type { PlanConfirmationRecord } from '../harness/humanConfirm'
import { compressImage, MAX_IMAGES_PER_ROUND, ImageInputError, IMAGE_ONLY_PLACEHOLDER } from '../tools/imageInput'

/** useChat 返回类型(对话状态 + 操作,14 项) */
export type ChatStore = ReturnType<typeof useChat>

/** createChatContext 入参:useChat 透传 + 容器状态所需回调(getInfo/canUndo/onUndo) */
export interface ChatContextOptions {
  fetchResponse?: (messages: AgentMessage[]) => Promise<string>
  fetchStream?: (messages: AgentMessage[], onEvent: StreamHandler) => Promise<string>
  /** 外部共享消息数组(持久化恢复时传入,与父级共用同一响应式引用) */
  messages?: AgentMessage[]
  /** 一轮完成后持久化回调 */
  onPersist?: (messages: AgentMessage[]) => void | Promise<void>
  /** 清空对话回调(新建会话) */
  onClear?: () => void
  // ===== 划词引用(page-quote):状态本体在 SDK core.pendingQuote,经 Ref 投射 + 回调写回 =====
  /** 待发引用(挂 chip 随下一条消息发出,发送后清空;宿主 sdk.setQuote 与内置捕获共用) */
  pendingQuote?: Ref<MessageQuote | null>
  /** 挂待发引用(内置 autoQuote 划词捕获写回 SDK 态;宿主 API 走 sdk.setQuote 不经此) */
  onSetQuote?: (q: MessageQuote) => void
  /** 清除待发引用(chip ✕ 写回 SDK 态) */
  onClearQuote?: () => void
  /** stop() 清空排队任务时回调(P1-5 可见性;→ DebugDrawer 日志) */
  onQueuedCleared?: (dropped: string[]) => void
  /** regenerate 前回调(清代码资产复用缓存,强制重新生成) */
  onBeforeRegenerate?: () => void
  /** 获取 agent 详细信息(能力徽标 summary + DebugDrawer「Agent 信息」) */
  getInfo?: () => AgentInfo
  /** 是否有可回退的 checkpoint(checkpoint 选项开启注入) */
  canUndo?: () => boolean
  /** 回退到上次正常 checkpoint(checkpoint 选项开启注入) */
  onUndo?: () => boolean
  /** 读取全部聚焦焦点(multi-focus;→ sdk.getFocuses;空数组=未聚焦) */
  getFocuses?: () => Focus[]
  /** 追加聚焦焦点(→ sdk.addFocus;校验 path 在 schema 内) */
  onAddFocus?: (focus: Focus) => { ok: boolean; error?: string }
  /** 移除单个聚焦焦点(→ sdk.removeFocus;ChatInput chip ✕) */
  onRemoveFocus?: (path: string) => void
  /** 清除全部聚焦焦点(→ sdk.clearFocus) */
  onClearFocus?: () => void
  /** chip 点击回调(→ emit focus_chip_click;集成方可滚动/高亮组件) */
  onFocusChipClick?: (focus: Focus) => void
  /** Agent 信息刷新 tick(sdk.addFocus/removeFocus 后 ++);触发 focuses/canUndo/summary 重算 */
  infoTick?: Ref<number>
  /** 图标局部覆盖(dialog.icons;未传键用 DEFAULT_DIALOG_ICONS,默认路径行为零变化) */
  icons?: Partial<DialogIcons>
  /** 语言(dialog.locale;影响文案包与 formatTime/autoTitle 语言) */
  locale?: DialogLocale
  /** 文案键级覆盖(dialog.messages → 此字段;命名避让既有 messages 消息数组;优先于 locale 包) */
  dialogMessages?: Partial<DialogMessages>
  /** 工具步骤展示映射(dialog.toolStepView;MessageSteps 步骤行工具名/补充说明自定义;undefined = 原始工具名直显) */
  toolStepView?: ToolStepViewFn
}

/** 容器上下文:useChat 对话状态(chat.*) + 容器级共享 UI 状态/方法 */
export interface ChatContext {
  /** 对话状态 + 操作(useChat 14 项:state/scrollContainer/pendingApproval/queuedTasks/sendMessage/...) */
  chat: ChatStore
  /** 输入框文本(ChatInput v-model + QueuedBar「修改」写回,绑同一 ref 对象) */
  inputText: Ref<string>
  /** 对话框是否展开(收起后只剩头部条) */
  isExpanded: Ref<boolean>
  toggleCollapse: () => void
  /** 调试抽屉显隐(ChatHeader 开 + DebugDrawer slot) */
  debugVisible: Ref<boolean>
  openDebug: () => void
  closeDebug: () => void
  /** Skill 管理面板显隐(ChatHeader 开 + SkillPanel slot) */
  skillVisible: Ref<boolean>
  openSkill: () => void
  closeSkill: () => void
  /** 思考过程折叠状态(按消息索引;undefined=展开,手动折叠后存 false) */
  reasoningExpanded: Ref<Record<number, boolean>>
  isReasoningExpanded: (idx: number) => boolean
  toggleReasoning: (idx: number) => void
  /** 复制反馈(复制成功后 1.5s 高亮「已复制」) */
  copiedMsg: Ref<boolean>
  copyMessage: (text: string) => void
  /** 能力徽标摘要(MCP server 数 + 工具数,从 getInfo 拉) */
  summary: ComputedRef<{ mcp: number; tools: number }>
  /** 是否有可回退的 checkpoint(响应式:每次渲染重读) */
  canUndo: ComputedRef<boolean>
  /** 一键回退到上次正常 checkpoint */
  undo: () => void
  /** 时间格式化(HH:mm,zh-CN) */
  formatTime: (timestamp: number) => string
  /** 发送当前输入框内容 + 清空输入框 */
  send: () => void
  /** 输入框键盘事件(Enter 发送;IME 合成期 / Shift+Enter 不发) */
  keydown: (e: KeyboardEvent) => void
  // ===== 图片输入(image-input-vision Phase 1)=====
  /** 待发送图片(压缩后;随下一条消息发出,发送后清空) */
  pendingImages: Ref<AgentImage[]>
  /** 添加图片(压缩闸 + 数量上限;错误写入 imageInputError,不抛) */
  addImageFiles: (files: File[] | FileList) => Promise<void>
  /** 移除待发送图片(by id;chip ✕) */
  removePendingImage: (id: string) => void
  /** 输入侧图片错误(超限/损坏等;4s 自动清除) */
  imageInputError: Ref<string>
  /** 是否正在压缩图片(禁用发送按钮防重复添加) */
  compressingImages: Ref<boolean>
  // ===== 划词引用(page-quote)=====
  /** 待发引用(UI chip 渲染;未接线 pendingQuote(独立用 createChatContext 的集成方)恒 null) */
  quote: ComputedRef<MessageQuote | null>
  /** 挂待发引用(UI 侧入口;透传 onSetQuote) */
  setQuote: (q: MessageQuote) => void
  /** 清除待发引用(chip ✕) */
  clearQuote: () => void
  /** 修改排队任务:填回输入框(供编辑)+ 从队列移除 */
  editQueued: (idx: number) => void
  // ===== 消息编辑(edit-and-resend;草稿文本为 MessageEdit 组件本地态,不进 ctx)=====
  /** 编辑中的 user 消息对象(null=无;对象引用作身份,免疫 index 漂移) */
  editingMessage: Ref<AgentMessage | null>
  /** 进入消息编辑态(生成中自动先 stop;点 B 自动弃 A,单编辑互斥) */
  startEdit: (msg: AgentMessage) => void
  /** 退出编辑态(取消) */
  cancelEdit: () => void
  /** 提交编辑:改写该消息并从该点重跑(保留附带字段,截断其后) */
  submitEdit: (text: string) => void
  /** 是否为流式占位 assistant(末位 + loading + content/reasoning 均空 → 显示三点动画) */
  isPendingAssistant: (idx: number) => boolean
  /** 全部聚焦焦点(响应式:infoTick ++ → 重算;空数组=未聚焦;ChatInput 多 chip 渲染 🎯 path) */
  focuses: ComputedRef<Focus[]>
  /** 方案确认留痕(ApprovalBar 上下文提示行;undefined=本会话无已确认方案) */
  planConfirmation: ComputedRef<PlanConfirmationRecord | undefined>
  /** 追加聚焦焦点(→ sdk.addFocus) */
  addFocus: (focus: Focus) => { ok: boolean; error?: string }
  /** 移除单个聚焦焦点(→ sdk.removeFocus;ChatInput chip ✕) */
  removeFocus: (path: string) => void
  /** 清除全部聚焦焦点(→ sdk.clearFocus) */
  clearFocus: () => void
  /** chip 点击回调(→ emit focus_chip_click;集成方可滚动/高亮组件) */
  focusChipClick: (focus: Focus) => void
  /** 图标集(resolveDialogIcons 解析后的完整形态;原子组件经 ctx.icons.<key> 取用) */
  icons: DialogIcons
  /** 语言(dialog.locale 解析后) */
  locale: DialogLocale
  /** 文案集(resolveDialogMessages 解析后的完整形态;原子组件经 ctx.messages.<key> 取用) */
  messages: DialogMessages
  /** 工具步骤展示映射(dialog.toolStepView;MessageSteps 步骤行工具名/补充说明自定义;undefined = 原始工具名直显) */
  toolStepView: ToolStepViewFn | undefined
}

/** provide/inject 注入键 */
export const chatContextKey: InjectionKey<ChatContext> = Symbol('chatContext')

/**
 * 创建容器上下文(跑一次 useChat + 创建容器级 UI 状态)。
 * 容器组件(ChatDialog)调一次,`provide(chatContextKey, ctx)` 注入给原子组件子树。
 */
export function createChatContext(opts: ChatContextOptions = {}): ChatContext {
  const chat = useChat({
    fetchResponse: opts.fetchResponse,
    fetchStream: opts.fetchStream,
    messages: opts.messages,
    onPersist: opts.onPersist,
    onClear: opts.onClear,
    onQueuedCleared: opts.onQueuedCleared,
    onBeforeRegenerate: opts.onBeforeRegenerate,
    getFocuses: opts.getFocuses,
  })
  const { state, sendMessage, removeQueuedTask, queuedTasks } = chat

  // 容器 UI 状态
  const inputText = ref('')
  const isExpanded = ref(true)
  const toggleCollapse = (): void => {
    isExpanded.value = !isExpanded.value
  }
  const debugVisible = ref(false)
  const openDebug = (): void => {
    debugVisible.value = true
  }
  const closeDebug = (): void => {
    debugVisible.value = false
  }
  const skillVisible = ref(false)
  const openSkill = (): void => {
    skillVisible.value = true
  }
  const closeSkill = (): void => {
    skillVisible.value = false
  }

  // 思考过程折叠(按消息索引);默认折叠(=== true 才展开)—— 思考过程不打扰用户,点击「展开」才看详情
  const reasoningExpanded = ref<Record<number, boolean>>({})
  const isReasoningExpanded = (idx: number): boolean => reasoningExpanded.value[idx] === true
  const toggleReasoning = (idx: number): void => {
    reasoningExpanded.value[idx] = !isReasoningExpanded(idx)
  }

  // 复制反馈
  const copiedMsg = ref(false)
  const copyMessage = (text: string): void => {
    copyText(text).then((ok) => {
      if (ok) {
        copiedMsg.value = true
        setTimeout(() => {
          copiedMsg.value = false
        }, 1500)
      }
    })
  }

  // 派生:能力徽标 / checkpoint 回退 / 时间格式化
  const summary = computed<{ mcp: number; tools: number }>(() => {
    const info = opts.getInfo?.()
    return { mcp: info?.mcp?.servers?.length ?? 0, tools: info?.tools?.length ?? 0 }
  })
  // canRestore() 读普通数组(非响应式)。原 ChatDialog 靠 props.canUndo 每次 sdk render 传新箭头函数
  // 触发 computed 重算;createChatContext 的 opts 仅 setup 跑一次(固定首次箭头),失去该触发。
  // 改借 state.messages 响应式:每轮 agent 行动 messages 变(checkpoint 在行动前 save,stack 已更新)→ canUndo 重算
  const canUndo = computed<boolean>(() => {
    void state.messages.length
    return typeof opts.canUndo === 'function' ? !!opts.canUndo() : false
  })
  const undo = (): void => {
    if (opts.onUndo?.()) state.error = null
  }
  const formatTime = (timestamp: number): string =>
    new Date(timestamp).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })

  // 输入动作
  const send = (): void => {
    const images = pendingImages.value
    const q = quote.value
    // 纯引用不可发送(引用是问题的语境,须有问题本体);不消费,chip 留待补问题
    if (!inputText.value.trim() && !images.length) return
    sendMessage(inputText.value, focuses.value, images.length ? [...images] : undefined, q ?? undefined) // 附发送时焦点快照 + 待发送图片 + 待发引用
    inputText.value = ''
    pendingImages.value = [] // 图片已随消息持有,清待发区
    if (q) clearQuote() // 引用已随消息持有,清待发 chip(排队路径不至此:loading 时 sendMessage 入纯文本队列,chip 不消费)
  }

  // 图片输入(image-input-vision Phase 1):压缩闸 + 数量上限;错误走输入区提示条(4s 自动清),不弹窗
  const pendingImages = ref<AgentImage[]>([])
  const imageInputError = ref('')
  const compressingImages = ref(false)
  let imageErrorTimer: ReturnType<typeof setTimeout> | undefined
  const showImageError = (msg: string): void => {
    imageInputError.value = msg
    clearTimeout(imageErrorTimer)
    imageErrorTimer = setTimeout(() => {
      imageInputError.value = ''
    }, 4000)
  }
  const addImageFiles = async (files: File[] | FileList): Promise<void> => {
    const list = Array.from(files).filter((f) => /^image\//i.test(f.type) || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(f.name))
    if (!list.length) return
    const room = MAX_IMAGES_PER_ROUND - pendingImages.value.length
    if (room <= 0) {
      showImageError(`${messages.imageCountLimitPrefix}${MAX_IMAGES_PER_ROUND}${messages.imageCountLimitSuffix}`)
      return
    }
    if (list.length > room) showImageError(`${messages.imageCountLimitPrefix}${MAX_IMAGES_PER_ROUND}${messages.imageCountLimitSuffix}`)
    compressingImages.value = true
    try {
      for (const f of list.slice(0, room)) {
        try {
          const im = await compressImage(f, { name: f.name })
          pendingImages.value.push(im)
        } catch (e) {
          // 输入侧即时拒绝(D6):损坏/超限单图跳过并提示,不影响其余图
          showImageError(e instanceof ImageInputError ? `${e.message}` : messages.imageInvalid)
        }
      }
    } finally {
      compressingImages.value = false
    }
  }
  const removePendingImage = (id: string): void => {
    pendingImages.value = pendingImages.value.filter((im) => im.id !== id)
  }

  // 划词引用(page-quote):状态本体在 SDK core.pendingQuote(宿主 sdk.setQuote 与内置捕获共用),
  // ctx 经 Ref 投射 + 回调写回;未接线的独立集成方 quote 恒 null、setQuote 为安全 no-op
  const quote = computed<MessageQuote | null>(() => opts.pendingQuote?.value ?? null)
  const setQuote = (q: MessageQuote): void => { opts.onSetQuote?.(q) }
  const clearQuote = (): void => { opts.onClearQuote?.() }
  const keydown = (e: KeyboardEvent): void => {
    // IME 输入法合成期回车(确认候选词)不发送(isComposing / keyCode 229);否则中文输入必现误发
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }
  const editQueued = (idx: number): void => {
    const text = queuedTasks.value[idx] || ''
    // 附件一并取回(fix-common-path-failures 评审 P3-1):图片回到待发区、引用回到 chip,再发送时仍是带附件的消息
    const payload = (chat as unknown as { __pgQueuedPayload?: (i: number) => { images?: AgentImage[]; quote?: MessageQuote } | undefined }).__pgQueuedPayload?.(idx)
    inputText.value = text === IMAGE_ONLY_PLACEHOLDER && payload?.images?.length ? '' : text
    removeQueuedTask(idx)
    if (payload?.images?.length) {
      const room = Math.max(0, MAX_IMAGES_PER_ROUND - pendingImages.value.length)
      pendingImages.value = [...pendingImages.value, ...payload.images.slice(0, room)]
    }
    if (payload?.quote) setQuote(payload.quote)
  }

  // 消息编辑(edit-and-resend):身份用消息对象引用而非 index —— 编辑期间从输入区再发消息/undo 换数组
  // 都会让行 index 漂移,引用恒稳;点 B 自动弃 A(单编辑互斥);submitEdit 先清 editing 再 indexOf 现算
  // (消息已被移除/历史被换时 -1 → 仅退出编辑,不误伤他行)
  const editingMessage = ref<AgentMessage | null>(null)
  const startEdit = (msg: AgentMessage): void => {
    if (msg.role !== 'user') return
    if (state.loading) chat.stop() // 生成中编辑 = 自动停止(partial 保留、挂起收口),编辑提交时随截断移除
    editingMessage.value = msg
  }
  const cancelEdit = (): void => { editingMessage.value = null }
  const submitEdit = (text: string): void => {
    const target = editingMessage.value
    editingMessage.value = null
    if (!target) return
    const idx = state.messages.indexOf(target)
    if (idx < 0) return
    void chat.editAndResend(idx, text)
  }

  // 流式占位 assistant 检测(末位 + loading + 无内容/思考/步骤 → 三点动画,避免再叠加底部 loading 头像)。
  // reasoning/steps 任一到达即让位:思考块/步骤块自带活跃指示,占位泡再叠 = 双 loading 点(用户反馈:
  // use_html 步骤后多一个紫色呼吸点);content 空但有 reasoning/steps 时整泡不渲染(防空气泡框)。
  const isPendingAssistant = (idx: number): boolean => {
    const msgs = state.messages
    const m = msgs[idx]
    if (!m || m.role !== 'assistant') return false
    const reasoning = 'reasoning' in m ? (m as { reasoning?: string }).reasoning : undefined
    const steps = 'steps' in m ? (m as { steps?: unknown[] }).steps : undefined
    return state.loading && idx === msgs.length - 1 && !m.content && !reasoning && !(steps && steps.length)
  }

  // 上下文聚焦(响应式:infoTick ++ → 重算;ChatInput 多 chip 显示 🎯 path + ✕ 移除单个 + 点 chip 回调)
  const focuses = computed<Focus[]>(() => {
    void opts.infoTick?.value
    return opts.getFocuses?.() ?? []
  })
  // 方案确认留痕(响应式:infoTick ++ → 重算;ApprovalBar 上下文提示行 —— 本会话已确认过方案时提示「此操作属方案内」帮用户快速判断,不自动跳过)
  const planConfirmation = computed<PlanConfirmationRecord | undefined>(() => {
    void opts.infoTick?.value
    return opts.getInfo?.()?.planConfirmation
  })
  const addFocus = (f: Focus): { ok: boolean; error?: string } => (opts.onAddFocus ? opts.onAddFocus(f) : { ok: false, error: 'focus 未启用' })
  const removeFocus = (path: string): void => { opts.onRemoveFocus?.(path) }
  const clearFocus = (): void => {
    opts.onClearFocus?.()
  }
  const focusChipClick = (f: Focus): void => { opts.onFocusChipClick?.(f) }

  // 图标集(dialog.icons 局部覆盖 → 完整形态;注入 ctx 供各原子组件取用)
  const icons = resolveDialogIcons(opts.icons)
  // 文案集(dialog.locale + dialog.messages 键级覆盖;formatTime 跟 locale)
  const locale = opts.locale ?? 'zh-CN'
  const messages = resolveDialogMessages(locale, opts.dialogMessages)

  return {
    chat,
    inputText,
    isExpanded,
    toggleCollapse,
    debugVisible,
    openDebug,
    closeDebug,
    skillVisible,
    openSkill,
    closeSkill,
    reasoningExpanded,
    isReasoningExpanded,
    toggleReasoning,
    copiedMsg,
    copyMessage,
    summary,
    canUndo,
    undo,
    formatTime,
    send,
    keydown,
    pendingImages,
    addImageFiles,
    removePendingImage,
    imageInputError,
    compressingImages,
    quote,
    setQuote,
    clearQuote,
    editQueued,
    editingMessage,
    startEdit,
    cancelEdit,
    submitEdit,
    isPendingAssistant,
    focuses,
    planConfirmation,
    addFocus,
    removeFocus,
    clearFocus,
    focusChipClick,
    icons,
    locale,
    messages,
    toolStepView: opts.toolStepView,
  }
}

/**
 * 从注入上下文取 ChatContext(原子组件用)。
 * 未在 provide(chatContextKey) 子树内调用 → 抛错(防静默 undefined 致后续解构崩溃)。
 */
export function useChatContext(): ChatContext {
  const ctx = inject(chatContextKey)
  if (!ctx) throw new Error('useChatContext 必须在 provide(chatContextKey) 的组件子树内调用')
  return ctx
}
