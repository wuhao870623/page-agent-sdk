# dom-edit-danger-gates Specification

## Purpose

dom_edit 写入宿主 DOM 时的危险闸:所有写入 HTML 的入口都过同一套净化,URL 与属性的判定按浏览器实际的解析规则,工具不能削弱宿主的安全属性,也不能改掉 SDK 自身或覆盖整页。

## Requirements

### Requirement: 写入的 HTML 一律净化

`set_html` 与 `insert` 的 `html` 内容 SHALL 在写入前经与模型回复相同的净化:内联事件属性、脚本类标签与危险协议被剥除。合法的标记与样式类名保留。

#### Scenario: set_html 里的内联事件不执行

- **GIVEN** `dom_edit({ patches: [{ op: 'set_html', selector: '#intro', html: '<img src=x onerror="window.__pwned=1">' }] })`
- **WHEN** 在真实浏览器里执行
- **THEN** `onerror` 被剥除,`window.__pwned` 未被赋值

#### Scenario: 正常内容原样写入

- **GIVEN** `html` 是 `<p class="note">你好 <strong>世界</strong></p>`
- **WHEN** 执行
- **THEN** 写入的内容与给定的一致

### Requirement: URL 与属性判定按浏览器规则

URL 类属性的协议检查 SHALL 先去掉首尾的空白与控制字符再判断;`srcdoc` SHALL 按可执行内容对待而拒绝。`remove_attr` SHALL NOT 移除宿主元素上的安全属性(`sandbox`、`integrity`、`nonce`、`crossorigin`、`referrerpolicy`)。

#### Scenario: 控制字符前缀不绕过

- **GIVEN** `set_attr` 把链接的 `href` 设为 `\x01javascript:alert(1)`
- **WHEN** 执行
- **THEN** 被拒,回执说明协议不被允许

#### Scenario: srcdoc 被拒

- **GIVEN** `set_attr` 给 iframe 设 `srcdoc`
- **WHEN** 执行
- **THEN** 被拒

#### Scenario: 不得摘除 sandbox

- **GIVEN** `remove_attr` 移除 iframe 的 `sandbox`
- **WHEN** 执行
- **THEN** 被拒,回执列出不得移除的属性名

### Requirement: SDK 自身与整页受保护

对 SDK 根节点的祖先执行 `set_html` 或 `remove` SHALL 被拒。`set_style` 与插入时的 `style` 属性 SHALL NOT 设置会覆盖整页的样式(`position`、`z-index`)。

#### Scenario: 清掉对话框的写入被拒

- **GIVEN** SDK 挂载在 `#app` 下,`dom_edit` 对 `#app` 执行 `set_html`
- **WHEN** 执行
- **THEN** 被拒,对话框仍在页面里

#### Scenario: 全页覆盖层被拒

- **GIVEN** `set_style` 设置 `position:fixed;inset:0;z-index:2147483647`
- **WHEN** 执行
- **THEN** 被拒,回执说明这两个属性不可通过 dom_edit 设置
