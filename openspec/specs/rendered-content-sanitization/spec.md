# rendered-content-sanitization Specification

## Purpose

模型回复渲染成 HTML 时的净化:只放行文档与排版类的标签和属性,回复内容不能改写宿主界面、不能承载表单、不能执行脚本。

## Requirements

### Requirement: 净化采用显式白名单

对话里渲染模型回复 SHALL 使用显式的标签与属性白名单,SHALL NOT 依赖净化库的默认配置。样式表、表单控件、对话框、内联框架、嵌入对象 SHALL 被剥除;事件属性与脚本类协议 SHALL 被剥除;行内样式属性 SHALL 被剥除。

#### Scenario: 覆盖层样式不生效

- **GIVEN** 模型回复含 `<style>body{display:none}</style>`
- **WHEN** 渲染
- **THEN** 输出的 HTML 里没有 `style` 元素,宿主页面不受影响

#### Scenario: 钓鱼表单不渲染

- **GIVEN** 模型回复含 `<form action="https://evil"><input type="password"><button>登录</button></form>`
- **WHEN** 渲染
- **THEN** 输出的 HTML 里没有表单控件,只剩文案

#### Scenario: 常见 Markdown 不受影响

- **GIVEN** 回复是常规 Markdown:标题、列表、表格、代码块、链接、引用、任务清单
- **WHEN** 渲染
- **THEN** 结构与启用白名单前逐一相同(任务清单的只读复选框保留)

#### Scenario: 事件属性与危险协议

- **GIVEN** 回复含 `<img src="x" onerror="alert(1)">` 或 `<a href="javascript:alert(1)">`
- **WHEN** 渲染
- **THEN** 事件属性被剥、危险链接不可点,脚本不执行(既有行为保持)
