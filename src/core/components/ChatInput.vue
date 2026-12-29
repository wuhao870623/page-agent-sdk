<script setup lang="ts">
/**
 * 输入区域(chat-footer):textarea + 发送/停止按钮 + 回退(checkpoint 开启时)+ 图片输入(image-input-vision)。
 * inputText 绑 ctx.inputText(同一 ref,QueuedBar「修改」也写它);send/keydown 走 ctx;
 * loading/stop 走 ctx.chat;canUndo/undo 走 ctx;placeholder/inputRows 走 props(展示配置)。
 * 图片三入口:📎 按钮(file input)+ 拖拽(dragover/drop)+ 粘贴(paste clipboardData)→ ctx.addImageFiles 压缩闸。
 * 快捷指令(ui-quick-wins Q1):quickActions chip 行,点击直接 sendMessage(prompt) 不预填输入框。
 * 元素拖入(ui-quick-wins Q4):onDropElement 声明时 window 捕获 dragstart 记源元素,drop 无文件分流回调。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import IconGlyph from './IconGlyph.vue'
import { useChatContext } from '../composables/chatContext'
import { captureSelectionQuote } from '../tools/quoteInput'
import type { QuickActionItem } from '../sdk/createChatSdk'

const props = defineProps<{
  placeholder: string
  inputRows: number
  /** 挂起门禁期(确认/冲突条挂起):禁发送面(textarea/📎/发送),停止按钮不受影响 —— 死局修方案①,ChatDialog 计算 */
  gatePending?: boolean
  /** 快捷指令 chip 行(点击直接发送 prompt;挂起门禁期/流中禁用) */
  quickActions?: QuickActionItem[]
  /** 拖拽宿主元素回调(与图片通道分流:files 优先;源元素经 window dragstart 捕获,须仍连文档) */
  onDropElement?: (el: Element) => void
  /** 划词自动捕获(page-quote;dialog.autoQuote):输入区被点击时懒捕获宿主选区挂引用 chip。默认关(隐私 opt-in) */
  autoQuote?: boolean
}>()

const ctx = useChatContext()
const { inputText, send, keydown, canUndo, undo, focuses, removeFocus, focusChipClick, icons, messages: m, quote, clearQuote, setQuote } = ctx
const { state, stop, sendMessage, regenerate } = ctx.chat
const { pendingImages, addImageFiles, removePendingImage, imageInputError, compressingImages } = ctx

/**
 * 划词懒捕获(page-quote,dialog.autoQuote 开启时):pointerdown.capture 在焦点转移塌缩选区**之前**
 * 同步执行(focus 事件里选区已没了);捕获不 preventDefault(不吞点击,onDropElement 同款)。
 * 无有效选区(塌缩/空白/锚在 SDK UI 内)captureSelectionQuote 返 null 不打扰 —— 覆盖
 * 「宿主页选中文字 → 点击输入框」流;「选中 → 开抽屉」流由 DialogController.show() 捕获。
 */
/**
 * 引用 chip 的 tooltip:来源(页面标题·小节)+ 完整引用原文。
 * chip 内可见文本是**截断后的引用内容**(确认「选了什么」);来源与全文放这里补充。
 */
const quoteTitleText = (q: { text: string; source?: string }): string => {
  const tip = m.quoteChipTitle // ctx.messages 已是解包对象(模板同款 m.xxx)
  return q.source ? `${q.source}\n\n${q.text}\n\n${tip}` : `${q.text}\n\n${tip}`
}

const maybeCaptureSelection = (): void => {
  if (!props.autoQuote || typeof document === 'undefined') return
  const q = captureSelectionQuote(document)
  if (q) setQuote(q)
}

const fileInput = ref<HTMLInputElement | null>(null)
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const dragOver = ref(false)

/**
 * 输入框高度:默认随内容自适应,顶部横条可拖拽手动调整(底部锚定的对话框里拖右下角向上扩展反直觉,
 * 且原生手柄与发送按钮重叠 → 改为顶部拖拽条:向上拖增高、向下拖降低,双击/键盘恢复自适应)。
 * 手动高度在会话内保持(超出内部滚动);未手动设置时按 scrollHeight 撑高,上限 50vh。
 */
const MAX_INPUT_HEIGHT_RATIO = 0.5
const manualHeight = ref<number | null>(null)
const resizing = ref(false)
const getInputMinHeight = (el: HTMLTextAreaElement): number => {
  const cs = getComputedStyle(el)
  const lineHeight = parseFloat(cs.lineHeight) || 20
  const padTop = parseFloat(cs.paddingTop) || 0
  const padBottom = parseFloat(cs.paddingBottom) || 0
  return Math.ceil(lineHeight * Math.max(1, props.inputRows) + padTop + padBottom)
}
const getInputMaxHeight = (): number => {
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  return Math.max(60, Math.floor(vh * MAX_INPUT_HEIGHT_RATIO))
}
const applyTextareaHeight = (): void => {
  const el = textareaRef.value
  if (!el) return
  const maxHeight = getInputMaxHeight()
  if (manualHeight.value !== null) {
    const h = Math.min(Math.max(manualHeight.value, getInputMinHeight(el)), maxHeight)
    el.style.height = `${h}px`
    el.style.overflowY = el.scrollHeight > h ? 'auto' : 'hidden'
    return
  }
  el.style.height = 'auto'
  const next = Math.min(Math.max(el.scrollHeight, getInputMinHeight(el)), maxHeight)
  el.style.height = `${next}px`
  el.style.overflowY = el.scrollHeight > next ? 'auto' : 'hidden'
}
const resizeTextarea = (): void => { applyTextareaHeight() }
const resetManualHeight = (): void => {
  manualHeight.value = null
  void nextTick(applyTextareaHeight)
}
let resizeStartY = 0
let resizeStartHeight = 0
const onResizeMove = (e: PointerEvent): void => {
  if (!resizing.value || !textareaRef.value) return
  // 向上拖(事件 Y 变小)→ 增加高度;向下拖 → 降低
  const delta = resizeStartY - e.clientY
  const maxHeight = getInputMaxHeight()
  const minHeight = getInputMinHeight(textareaRef.value)
  manualHeight.value = Math.min(Math.max(resizeStartHeight + delta, minHeight), maxHeight)
  applyTextareaHeight()
}
const onResizeEnd = (): void => {
  if (!resizing.value) return
  resizing.value = false
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
  window.removeEventListener('pointercancel', onResizeEnd)
}
const onResizeStart = (e: PointerEvent): void => {
  const el = textareaRef.value
  if (!el) return
  e.preventDefault()
  resizing.value = true
  resizeStartY = e.clientY
  resizeStartHeight = el.getBoundingClientRect().height
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeEnd)
  window.addEventListener('pointercancel', onResizeEnd)
  try { (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId) } catch { /* ignore */ }
}
const onResizeKeydown = (e: KeyboardEvent): void => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  e.preventDefault()
  const el = textareaRef.value
  if (!el) return
  const base = manualHeight.value ?? el.getBoundingClientRect().height
  const delta = e.key === 'ArrowUp' ? 24 : -24
  manualHeight.value = Math.min(Math.max(base + delta, getInputMinHeight(el)), getInputMaxHeight())
  applyTextareaHeight()
}
watch(inputText, () => { void nextTick(resizeTextarea) })
watch(() => props.inputRows, () => { void nextTick(resizeTextarea) })
const onWindowResize = (): void => resizeTextarea()
onMounted(() => {
  resizeTextarea()
  window.addEventListener('resize', onWindowResize)
})

const openFilePicker = (): void => fileInput.value?.click()
const onFileChange = (e: Event): void => {
  const files = (e.target as HTMLInputElement).files
  if (files?.length) void addImageFiles(files)
  ;(e.target as HTMLInputElement).value = '' // 清选择:同名文件可重复添加
}
const onDrop = (e: DragEvent): void => {
  dragOver.value = false
  const files = e.dataTransfer?.files
  if (files?.length) {
    void addImageFiles(files)
    return
  }
  // 无文件 → 元素拖入分流(ui-quick-wins Q4):宿主声明回调 + 源元素仍连文档才回调;否则维持原状忽略
  if (props.onDropElement && lastDraggedEl?.isConnected) {
    props.onDropElement(lastDraggedEl)
    lastDraggedEl = null
  }
}
const onPaste = (e: ClipboardEvent): void => {
  const items = e.clipboardData?.items
  if (!items) return
  const files: File[] = []
  for (const it of items) {
    if (it.kind === 'file' && it.type.startsWith('image/')) {
      const f = it.getAsFile()
      if (f) files.push(f)
    }
  }
  if (files.length) void addImageFiles(files) // 图片粘贴不进 textarea(不触发默认文本插入行为即可,这里只加图)
}

/** 快捷指令点击:直接发送完整 prompt(不预填输入框);挂起门禁期/流中 no-op(与发送按钮 disabled 口径一致) */
const runQuickAction = (qa: QuickActionItem): void => {
  if (props.gatePending || state.loading) return
  sendMessage(qa.prompt)
}

/** 底部刷新按钮(直接重新生成,chat-refresh):空闲 + 无挂起门禁 + 有待重跑的轮。与 hover 消息
 *  操作里的「重新生成」同源 regenerate,但常驻可见 —— 免去「想重新生成只能编辑消息改完重发」的绕路;
 *  尾消息是 user(停止/失败后未答)时 regenerate 不截断直接补答,故有 user 即可重跑。 */
const canRegenerate = computed(() => {
  if (state.loading || props.gatePending) return false
  return state.messages.some((m) => m.role === 'user')
})

// 元素拖入源捕获(ui-quick-wins Q4):drop 的 event.target 是输入框自身拿不到被拖的源元素,
// 故在 window 捕获阶段记 dragstart 目标;dragend/2s 超时清理(拖而不放不残留)。
// 仅 onDropElement 声明时挂监听(零配置零开销);捕获不 preventDefault,不影响宿主既有拖拽行为。
let lastDraggedEl: Element | null = null
let dragCleanupTimer: ReturnType<typeof setTimeout> | null = null
const onWindowDragStart = (e: Event): void => {
  if (!(e.target instanceof Element)) return
  lastDraggedEl = e.target
  if (dragCleanupTimer) clearTimeout(dragCleanupTimer)
  dragCleanupTimer = setTimeout(() => { lastDraggedEl = null }, 2000)
}
const onWindowDragEnd = (): void => { lastDraggedEl = null }
onMounted(() => {
  if (!props.onDropElement) return
  window.addEventListener('dragstart', onWindowDragStart, true)
  window.addEventListener('dragend', onWindowDragEnd, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('dragstart', onWindowDragStart, true)
  window.removeEventListener('dragend', onWindowDragEnd, true)
  window.removeEventListener('resize', onWindowResize)
  if (dragCleanupTimer) clearTimeout(dragCleanupTimer)
})
</script>

<template>
  <div class="chat-footer">
    <button v-if="canUndo" class="undo-foot-btn" :title="m.undoTitle" @click="undo">{{ m.undo }}</button>
    <div
      class="chat-input-wrap"
      :class="{ 'drag-over': dragOver }"
      @pointerdown.capture="maybeCaptureSelection"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="onDrop"
    >
      <!-- 顶部高度拖拽条(替代原生右下角 resize:向上拖增高、向下拖降低,双击恢复自适应) -->
      <div
        class="chat-input-resize"
        :class="{ active: resizing }"
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整输入框高度"
        tabindex="0"
        title="拖动调整输入框高度(向上拖增高;双击恢复自适应)"
        data-test="input-resize"
        @pointerdown="onResizeStart"
        @dblclick="resetManualHeight"
        @keydown="onResizeKeydown"
      ><span class="chat-input-resize-grip"></span></div>
      <!-- 拖拽提示浮层:中心药丸(icon + 文案),容器整体柔和高亮 -->
      <div v-if="dragOver" class="drop-hint">
        <svg class="drop-hint-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4.35-4.35a1.5 1.5 0 0 0-2.12 0L5 20"/></svg>
        {{ m.imageDropHint }}
      </div>
      <!-- 快捷指令行(ui-quick-wins Q1):点击直接发送 prompt(title 提示全文);挂起门禁期/流中禁用 -->
      <div v-if="quickActions?.length" class="quick-actions" data-test="quick-actions">
        <button
          v-for="(qa, i) in quickActions"
          :key="i"
          type="button"
          class="quick-action-chip"
          :disabled="gatePending || state.loading"
          :data-test="`quick-action-${i}`"
          :title="qa.prompt"
          @click="runQuickAction(qa)"
        >{{ qa.icon ? `${qa.icon} ` : '' }}{{ qa.label }}</button>
      </div>
      <!-- chip 区(流式布局,输入容器内顶部:聚焦标签 + 待发送图片 + 待发引用 + 输入错误纵向堆叠,永不遮挡输入文字) -->
      <div v-if="focuses.length || pendingImages.length || quote || imageInputError" class="chip-stack">
        <!-- 聚焦标签(inline chip):聚焦组件精修时显示多 chip(🎯 path,multi-focus)。
             chip 本体点击 → 回调(滚动/高亮组件);✕ 移除单个焦点(全移除=退出精修) -->
        <div v-if="focuses.length" class="focus-chips">
          <span
            v-for="f in focuses"
            :key="f.path"
            class="focus-chip"
            :title="m.focusChipTitlePrefix + f.path + m.focusChipTitleHint"
            @click="focusChipClick(f)"
          >
            <span class="focus-chip-icon"><IconGlyph :icon="icons.focus" /></span><code class="focus-chip-path">{{ f.path }}</code>
            <button type="button" class="focus-chip-x" data-test="focus-clear" :title="m.removeFocus" @click.stop="removeFocus(f.path)">✕</button>
          </span>
        </div>
        <!-- 待发引用 chip(page-quote 划词引用):❝ + **引用内容**(截断;来源进 tooltip);✕ 移除;随下一条消息发出。
             修前优先显示 source(页面标题·小节)—— 划词捕获几乎总有 source,于是 chip 永远只显示「某文档 · 某小节」,
             用户看不出到底选中了哪句话(反馈驱动修复:chip 的职责是「确认选了什么」,来源是次要信息)。 -->
        <div v-if="quote" class="quote-chips" data-test="quote-chips">
          <span class="quote-chip" :title="quoteTitleText(quote)">
            <span class="quote-chip-icon">❝</span><span class="quote-chip-text">{{ quote.text }}</span>
            <button type="button" class="focus-chip-x" data-test="quote-clear" :title="m.quoteRemove" @click.stop="clearQuote()">✕</button>
          </span>
        </div>
        <!-- 待发送图片 chip(image-input-vision):缩略图 + ✕;随下一条消息发出 -->
        <div v-if="pendingImages.length" class="img-chips" data-test="img-chips">
          <span v-for="im in pendingImages" :key="im.id" class="img-chip" :title="im.name || m.imageAlt">
            <img class="img-chip-thumb" :src="im.dataUri" :alt="im.name || m.imageAlt" />
            <button type="button" class="img-chip-x" data-test="img-chip-x" @click="removePendingImage(im.id)">✕</button>
          </span>
        </div>
        <!-- 输入侧图片错误(超限/损坏;4s 自动清) -->
        <div v-if="imageInputError" class="img-error" data-test="img-error">{{ imageInputError }}</div>
      </div>
      <!-- 挂起门禁期禁发提示(gate-pending 死局修):确认/冲突条挂起时输入禁用,引导先处理确认条或停止 -->
      <div v-if="gatePending" class="gate-hint" data-test="gate-hint">{{ m.inputGateHint }}</div>
      <textarea
        ref="textareaRef"
        v-model="inputText"
        class="chat-input"
        :placeholder="placeholder"
        :rows="inputRows"
        :disabled="gatePending"
        @keydown="keydown"
        @paste="onPaste"
      ></textarea>
      <div class="input-actions">
        <span class="send-hint">{{ m.sendHint }}</span>
        <!-- 添加图片(📎):image-input-vision 三入口之一(挂起门禁期同禁 —— 带图消息同样进不了队列) -->
        <button
          class="attach-btn"
          :title="m.attachImageTitle"
          :disabled="gatePending"
          data-test="attach-btn"
          @click="openFilePicker"
        >
          <IconGlyph v-if="icons.attachImage" :icon="icons.attachImage" />
          <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
          </svg>
        </button>
        <input ref="fileInput" type="file" accept="image/*" multiple hidden data-test="attach-input" @change="onFileChange" />
        <!-- 刷新(chat-refresh):直接重新生成最后一条回复,无需编辑消息;与消息 hover 操作的「重新生成」同源 -->
        <button
          v-if="canRegenerate"
          class="regen-btn"
          :title="m.regenerateTitle"
          data-test="regen-btn"
          @click="regenerate"
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" /><path d="M13.7 1.8v2.8h-2.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <button
          class="send-btn"
          :class="{ 'stop-btn': state.loading }"
          :disabled="(!state.loading && !inputText.trim() && !pendingImages.length && !compressingImages) || (gatePending && !state.loading)"
          :title="state.loading ? m.stopTitle : m.sendTitle"
          @click="state.loading ? stop() : send()"
        >
          <svg v-if="state.loading" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <rect x="6" y="6" width="12" height="12" rx="2"></rect>
          </svg>
          <!-- 自定义发送图标(dialog.icons.send;loading 停止方块恒内置) -->
          <IconGlyph v-else-if="icons.send" :icon="icons.send" />
          <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="22" y1="2" x2="11" y2="13"></line>
            <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chat-footer {
  display: flex; align-items: flex-end; gap: 8px;
  padding: 12px 16px;
  padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px));
  flex-shrink: 0;
}
.chat-input-wrap {
  flex: 1; position: relative; min-width: 0;
  /* 边框上移到容器(芯片 + 输入区一体):聚焦/图片/错误行流式排布在输入区内顶部,不再绝对定位盖住文字 */
  border: 1px solid var(--cs-input-border, rgba(var(--cs-primary-rgb, 31, 77, 58), 0.2));
  border-radius: var(--cs-input-radius, 8px);
  background: var(--cs-input-bg, transparent);
  transition: border-color 0.2s, box-shadow 0.2s;
}
.chat-input-wrap:focus-within { border-color: var(--cs-primary); box-shadow: 0 0 0 2px rgba(var(--cs-primary-rgb), 0.1); }
/* 输入框顶部拖拽条:视觉提示 + ns-resize;悬停/拖拽高亮;双击/键盘恢复或微调高度 */
.chat-input-resize {
  position: absolute; top: 1px; left: 50%; transform: translateX(-50%);
  width: 52px; height: 12px; z-index: 4;
  display: flex; align-items: center; justify-content: center;
  cursor: ns-resize; touch-action: none; user-select: none; border-radius: 6px; outline: none;
  opacity: 0.55; transition: opacity 0.15s, background 0.15s;
}
.chat-input-resize:hover, .chat-input-resize:focus-visible, .chat-input-resize.active {
  opacity: 1; background: rgba(var(--cs-primary-rgb, 31, 77, 58), 0.12);
}
.chat-input-resize-grip {
  display: block; width: 28px; height: 3px; border-radius: 2px;
  background: var(--cs-bg-muted, #9ca3af);
}
.chat-input-resize:hover .chat-input-resize-grip, .chat-input-resize.active .chat-input-resize-grip,
.chat-input-resize:focus-visible .chat-input-resize-grip { background: var(--cs-primary, #1f4d3a); }
/* 拖拽态:去虚线框 → 容器主色描边 + 柔和内衬高亮(::after 浮层),提示收敛为中心药丸 */
.chat-input-wrap.drag-over { border-color: var(--cs-primary, #1f4d3a); }
.chat-input-wrap.drag-over::after {
  content: ''; position: absolute; inset: 0; border-radius: inherit;
  background: rgba(var(--cs-primary-rgb, 31, 77, 58), 0.08);
  pointer-events: none; z-index: 2;
}
.drop-hint {
  position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 3;
  display: inline-flex; align-items: center; gap: 5px;
  padding: 5px 12px; border-radius: 999px; white-space: nowrap;
  background: var(--cs-primary, #1f4d3a); color: #fff;
  font-size: 11px; line-height: 1; pointer-events: none;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
  animation: cs-drop-in 0.18s ease-out;
}
.drop-hint-icon { width: 12px; height: 12px; flex-shrink: 0; }
@keyframes cs-drop-in {
  from { opacity: 0; transform: translate(-50%, -50%) scale(0.92); }
  to { opacity: 1; transform: translate(-50%, -50%) scale(1); }
}
/* chip 区:容器内顶部流式堆叠(聚焦 → 图片 → 错误);自然撑高容器,输入文字永不被遮 */
.chip-stack { display: flex; flex-direction: column; gap: 6px; padding: 14px 8px 0; }
/* 快捷指令行(ui-quick-wins Q1):容器内顶部一行 chip,描边轻量形态与聚焦 chip 区分(可点击发起动作) */
.quick-actions { display: flex; flex-wrap: wrap; gap: 4px; padding: 14px 8px 0; }
.quick-action-chip {
  display: inline-flex; align-items: center; gap: 2px;
  padding: 2px 10px; border: 1px solid rgba(var(--cs-primary-rgb, 31, 77, 58), 0.35); border-radius: 10px;
  background: transparent; color: var(--cs-primary, #1f4d3a);
  font-size: 11px; line-height: 1.6; cursor: pointer; max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  transition: background 0.15s, border-color 0.15s;
}
.quick-action-chip:hover:not(:disabled) { background: rgba(var(--cs-primary-rgb, 31, 77, 58), 0.12); border-color: var(--cs-primary, #1f4d3a); }
.quick-action-chip:disabled { opacity: 0.5; cursor: not-allowed; }
.focus-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.focus-chip {
  display: inline-flex; align-items: center; gap: 2px;
  padding: 1px 4px 1px 6px; border-radius: 10px;
  background: rgba(var(--cs-primary-rgb, 31, 77, 58), 0.12);
  color: var(--cs-primary, #1f4d3a);
  font-size: 11px; line-height: 1.6; cursor: pointer;
  max-width: 100%;
}
.focus-chip:hover { background: rgba(var(--cs-primary-rgb, 31, 77, 58), 0.2); }
.focus-chip-icon { font-size: 11px; }
.focus-chip-path { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 160px; }
.focus-chip-x { border: none; background: transparent; color: inherit; cursor: pointer; padding: 0 4px; border-radius: 8px; font-size: 11px; line-height: 1; opacity: 0.55; transition: opacity 0.15s, background 0.15s; }
.focus-chip-x:hover { opacity: 1; background: rgba(var(--cs-err-rgb, 220, 38, 38), 0.15); color: var(--cs-err, #dc2626); }
/* 待发送图片 chip(image-input-vision):缩略图行(流式,随容器撑高;✕ 悬浮右上角) */
.img-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.img-chip { position: relative; width: 44px; height: 44px; border-radius: 8px; overflow: visible; flex-shrink: 0; }
.img-chip-thumb { width: 100%; height: 100%; object-fit: cover; border-radius: 8px; border: 1px solid var(--cs-surface-border, rgba(0,0,0,0.08)); display: block; }
.img-chip-x {
  position: absolute; top: -6px; right: -6px; width: 16px; height: 16px; border-radius: 50%;
  border: none; background: var(--cs-err, #dc2626); color: #fff; font-size: 10px; line-height: 1;
  cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 0;
}
.img-chip-x:hover { opacity: 0.85; }
.img-error { font-size: 11px; color: var(--cs-err, #dc2626); line-height: 1.4; }
/* 待发送引用 chip(page-quote 划词引用):❝ + 来源文本(区别于聚焦 chip 的 mono path,用正文体) */
.quote-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.quote-chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 1px 4px 1px 6px; border-radius: 10px;
  background: rgba(var(--cs-primary-rgb, 31, 77, 58), 0.12);
  color: var(--cs-primary, #1f4d3a);
  font-size: 11px; line-height: 1.6;
  max-width: 100%;
}
.quote-chip-icon { font-size: 11px; opacity: 0.8; }
.quote-chip-text { font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 280px; }
.chat-input {
  display: block; width: 100%; border: none; outline: none; background: transparent; resize: none;
  padding: 14px 12px 38px 12px; font-size: 13px; font-family: inherit; line-height: 1.5; color: var(--cs-bg-text, inherit);
  min-height: 38px; max-height: 50vh; overflow-y: auto;
  overflow-wrap: anywhere; word-break: break-word;
}
.chat-input::placeholder { color: var(--cs-bg-muted, #9ca3af); opacity: 0.7; }
/* 挂起门禁期(gate-pending):输入禁用 + 琥珀提示行(与确认条色系呼应,区别于错误红) */
.chat-input:disabled { opacity: 0.55; cursor: not-allowed; }
.gate-hint {
  padding: 6px 10px 0; font-size: 11px; line-height: 1.5; color: var(--cs-warn, #b45309);
}
.attach-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.attach-btn:disabled:hover { color: var(--cs-bg-muted, #6b7280); background: transparent; }
.input-actions { position: absolute; bottom: 10px; right:  10px; display: flex; align-items: center; gap: 8px; }
.send-hint { font-size: 10px; color: var(--cs-bg-muted, #9ca3af); opacity: 0.6; pointer-events: none; white-space: nowrap; }
.attach-btn,
.regen-btn {
  display: flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; border: none; border-radius: 6px;
  background: transparent; color: var(--cs-bg-muted, #6b7280); cursor: pointer;
  transition: color 0.15s, background 0.15s; flex-shrink: 0;
}
.attach-btn:hover,
.regen-btn:hover { color: var(--cs-primary, #1f4d3a); background: rgba(var(--cs-primary-rgb, 31, 77, 58), 0.08); }
.send-btn {
  display: flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border: none; border-radius: var(--cs-send-radius, 50%);
  background: var(--cs-send-grad, var(--cs-primary)); color: #fff; cursor: pointer;
  transition: opacity 0.2s, transform 0.1s; flex-shrink: 0;
}
.send-btn:hover:not(:disabled) { opacity: 0.9; transform: scale(1.05); }
.send-btn:active:not(:disabled) { transform: scale(0.95); }
.send-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.send-btn.stop-btn { background: #9ca3af; }
.send-btn.stop-btn:hover:not(:disabled) { background: #6b7280; transform: none; }

.undo-foot-btn { flex-shrink: 0; align-self: center; padding: 4px 10px; border: 1px solid var(--cs-surface-border, #e5e7eb); border-radius: 14px; background: var(--cs-surface, #f9fafb); color: var(--cs-bg-muted, #6b7280); font-size: 11px; cursor: pointer; transition: all 0.2s; }
.undo-foot-btn:hover { border-color: var(--cs-primary); color: var(--cs-primary); background: #f0f7f3; }
</style>
