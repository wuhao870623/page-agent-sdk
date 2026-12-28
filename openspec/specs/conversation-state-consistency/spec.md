# conversation-state-consistency Specification

## Purpose

对话界面的状态一致性:排队、新建 skill、大图查看这三处界面状态在时序交错下不丢、不空、不残留。

## Requirements

### Requirement: 排队保留图片与引用

生成中发送的消息进入排队时,SHALL 连同待发的图片与划词引用一起保留,轮到它时完整发出;只发图片不写文字的入队 SHALL NOT 产生空消息。

#### Scenario: 生成中带图入队

- **GIVEN** 正在生成,用户贴了一张图、写了一句话并回车
- **WHEN** 当前轮结束、排队项发出
- **THEN** 这条消息带着那张图进入对话与模型上下文

### Requirement: 新建 skill 当轮可读

面板里新建或编辑的 skill,在当前会话里 SHALL 立即可被加载,内容是提交时的内容;之后的表单输入 SHALL NOT 改变已保存 skill 的内容。

#### Scenario: 刚建就加载

- **GIVEN** 用户在面板里创建了一个 skill 并提交
- **WHEN** 模型调用 load_skill 加载它
- **THEN** 读到提交的内容,不是「未配置内容」

### Requirement: 大图查看后恢复页面滚动

大图查看器关闭或卸载时,SHALL 恢复查看前的页面滚动状态,无论宿主原先是否设置过内联的滚动样式。

#### Scenario: 宿主没有内联样式

- **GIVEN** 宿主页面的 body 没有内联的 overflow 样式
- **WHEN** 打开再关闭一次大图
- **THEN** 页面可以照常滚动
