/**
 * 共享 HTML 净化(contain-untrusted-execution D3):模型回复 Markdown 与 dom_edit 写入的 HTML 同一份显式白名单。
 *
 * 背景(评审核实 #13/#12):原 useMarkdown 沿用 DOMPurify 默认白名单(`<style>`/`<form>`/`<input>`/`<dialog>`
 * 与行内 style 全放行),被注入的回复可零脚本做假登录覆盖层或隐藏宿主页面;dom_edit 的 set_html/insert.html
 * 则完全不净化。现在只放行文档与排版类标签/属性:样式表、表单控件、对话框、内联框架、嵌入对象、事件属性、
 * 脚本类协议与行内 style 一律剥除。
 *
 * 任务清单例外:GFM 任务清单渲染成 `<input type="checkbox" disabled>`,整体禁 input 会让清单丢复选框 ——
 * 用 DOMPurify 钩子只放行「type=checkbox 且 disabled」的 input,其余 input 仍剥。
 * 纯函数入口 `sanitizeHtmlFragment`;node(无 DOM)下 DOMPurify 返回空串(与既有 sanitize 行为一致)。
 */
import DOMPurify from 'dompurify'

/** 显式标签白名单(文档结构 + 行内排版 + 链接/图片 + 折叠块;无 style/form/button/dialog/iframe/对象/链接标签) */
export const SANITIZE_ALLOWED_TAGS: string[] = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'blockquote',
  'pre', 'code', 'span', 'div',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup', 'kbd', 'abbr',
  'a', 'img', 'details', 'summary', 'figure', 'figcaption',
  'section', 'article', 'header', 'footer',
  'input', // 仅任务清单复选框(下方钩子过滤其余 input)
]

/** 显式属性白名单(data-code/data-lang 为 code-block 复制/预览交互依赖;不放行 style 与任何 on*) */
export const SANITIZE_ALLOWED_ATTR: string[] = [
  'href', 'src', 'alt', 'title', 'class', 'lang', 'id',
  'start', 'type', 'checked', 'disabled', 'colspan', 'rowspan', 'align', 'open',
  'data-code', 'data-lang', 'target', 'rel',
]

/** DOMPurify 配置:显式白名单;禁用 data- 与 aria- 属性通配放行(只保留白名单里列出的 data 属性) */
export const SANITIZE_CONFIG: Record<string, unknown> = {
  ALLOWED_TAGS: SANITIZE_ALLOWED_TAGS,
  ALLOWED_ATTR: SANITIZE_ALLOWED_ATTR,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
}

let hookInstalled = false
function ensureCheckboxHook(): void {
  if (hookInstalled) return
  hookInstalled = true
  try {
    DOMPurify.addHook('afterSanitizeAttributes', (node: any) => {
      if (node?.tagName === 'INPUT') {
        const type = String(node.getAttribute?.('type') ?? '').toLowerCase()
        const disabled = node.hasAttribute?.('disabled')
        if (type !== 'checkbox' || !disabled) node.remove?.()
      }
    })
  } catch {
    // node 无 DOM(DOMPurify 非完整实例):sanitize 返回空串,钩子非必需
  }
}

/** 净化一段 HTML 片段(模型回复与 dom_edit set_html/insert.html 共用):显式白名单 + 任务清单复选框例外 */
export function sanitizeHtmlFragment(html: string): string {
  ensureCheckboxHook()
  return DOMPurify.sanitize(html, SANITIZE_CONFIG)
}
