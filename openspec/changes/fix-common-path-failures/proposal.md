# Proposal

## Why

2026-12 评审的 22 条 P1 里,有 12 条是「常见场景下直接出错或静默失效」,彼此独立、各是局部缺陷,但在已规划的三个 change(数据丢失五条、授权面、不可信执行)里都没有归属。它们共同决定集成方第一次上手会不会踩坑,按评审的建议应作为紧接着的第二批修掉。

每条都有可重跑的复现(评审脚本已归档到 `local/review-2026-12-23/repro/`,2026-12-24 由主会话重跑确认)。

- **`diff_data` 在增删 key 或数组元素后必抛**(报告 #5,`tools/jsonUtils.ts:172`)。`safeStringify(undefined)` 对 `undefined` 取 `.length` 抛 TypeError;差异对比逐端序列化时遇到新增 / 删除的一端必抛。「刚才改了啥」这个最常见的对比场景 100% 出错,模型只收到「工具执行出错」。
- **`createProxyLlm` 用相对路径地址不能工作**(报告 #7,`llm/proxyLlm.ts:111,177`)。没有接入 `normalizeBaseUrl`,文档和随包分发 skill 里的示例地址原样透传,每次调用抛 `Invalid URL`。
- **Anthropic 实例路径的消息整形是死代码**(报告 #45,`sdk/llmResolver.ts:40`)。探测比对的是 `'chat-anthropic'`,安装的版本返回 `'anthropic'`;按仓库注释,压缩后中部 system 消息直达 provider 会被拒。
- **工具调用的参数是非法 JSON 时被当成空回复**(报告 #44,`harness/createAgent.ts` 聚合处)。解析失败的调用被 LangChain 放进 `invalid_tool_calls`,SDK 没有任何分支处理:用户得到空气泡,无报错、无日志、无自纠。
- **轮次中途调 `restore_last_checkpoint` 让本轮回复消失**(报告 #43,`harness/checkpoint.ts:205`)。回退用 `splice` 原地替换与界面共享的消息数组,把本轮的流式占位一并移出。
- **图片 base64 被当文本估 token**(报告 #41,`harness/createAgent.ts:299`)。一张图算出约 12.5 万 token,窗口不超过约 256K 的视觉模型上,只要历史里有图,每一轮都把较长的工具结果截成预览。
- **长会话 trim 之后整轮对话从上下文消失**(报告 #42,`composables/useContextManager.ts:224`)。摘要缓存按「覆盖了多少轮」计数,trim 之后轮数重排,旧摘要被当成仍然全覆盖。
- **浏览器默认配置下用户 skill 刷新后不恢复**(报告 #8,`backends/skillStore.ts:93,119`)。默认的 indexed 后端异步初始化,`list()` 不等就绪就调用而抛错,错误被上层吞掉。
- **`dom_edit` 批中途失败时无法回滚**(报告 #6,`tools/domEdit.ts:270-272`)。已应用的前序操作不入快照栈,回执却说「可用 dom_restore 回滚」,实际撤销的是上一批。
- **生成中排队会丢图片和划词引用**(报告 #9,`composables/useChat.ts:328`、`chatContext.ts:242-251`)。
- **面板里新建的 skill 在当轮会话里内容为空**(报告 #10,`components/SkillPanel.vue:62`)。
- **看过一次大图后宿主页不能滚动**(报告 #11,`components/ImageLightbox.vue:18`)。

## What Changes

12 条各自是局部修复,不引入新机制,按落点分四组:

- **模型调用健壮性**:非法 JSON 的工具参数按一次可恢复的格式错误回灌;Anthropic 实例路径的整形生效;图片消息按视觉成本估 token;轮次中途的回退不丢本轮回复。
- **历史与缓存完整性**:`diff_data` / `history_data` / `query_data` 对缺失值容错;摘要缓存按轮次身份锚定。
- **接入就绪**:代理模式接入相对地址归一;用户 skill 存储的后端调用等就绪;`dom_edit` 批内失败时回滚已应用的部分。
- **对话状态一致性**:排队项携带图片与引用;新建 skill 的内容在提交时取快照;大图查看器只要加过锁就还原滚动。
- 定级 **patch**:均为缺陷修复,无公共面变化。

## Capabilities

### New Capabilities

- `model-call-robustness`: 模型调用链路上四种异常输入与形态的容错。
- `history-and-cache-integrity`: 历史对比与摘要缓存的完整性。
- `integration-readiness`: 代理地址、用户 skill 存储、dom_edit 批回滚这三个首次接入就会遇到的点。
- `conversation-state-consistency`: 排队、新建 skill、大图查看器的界面状态。

### Modified Capabilities

(无。)

## Impact

- **代码**:`tools/jsonUtils.ts`、`tools/domEdit.ts`、`llm/proxyLlm.ts`、`sdk/llmResolver.ts`、`harness/createAgent.ts`、`harness/checkpoint.ts`、`composables/useContextManager.ts`、`backends/skillStore.ts`、`composables/useChat.ts`、`composables/chatContext.ts`、`components/SkillPanel.vue`、`components/ImageLightbox.vue`。
- **行为变化**:都是把「出错 / 静默失效」变成「按预期工作」,另有两条是可观察的新路径 —— 非法的工具参数会多一次模型调用;`dom_edit` 批内失败后页面回到本批之前。
- **测试**:每条把评审复现移植为回归用例,先红后绿;界面三条走 browser E2E。
- **顺序**:与 `fix-silent-data-loss` 改到同一批文件(`createAgent.ts`、`checkpoint.ts`),建议紧随其后;与其余三个 change 相互独立。
