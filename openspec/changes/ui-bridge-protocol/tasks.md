# Tasks

> 约定:每任务完成即勾选;实施注记写任务行下。本 change 仅规划(2026-12-31 立项;来源:可拓展性评估,`doc/前景规划.md` §6,用户拍板为 5.1 之后的第一优先)。目标 **5.2.0** minor、纯加法;依赖 5.0(`sdk.on(type, handler)`)与 5.1(permission ask 共用审批通道)已发布。不使用新能力时事件集合与模型请求字节零变化。待用户说「开始」再实施。

## 1. UiBridge 与内置对话框改造(内部,零行为变化)

- [ ] 1.1 定义 `UiBridge`、`ReadableRef`、`PendingApprovalInfo` 类型,新模块 `sdk/uiBridge.ts` 的 `createUiBridge`:按 design D1 的逐项对照落全部成员(对核心的薄闭包,不拷贝数据;`pendingApprovals` 先给空列表,第 4 组接上)。验证:单测逐个命令转发到核心同名能力;类型检查确认 `UiBridge` 的键里没有内部对象。
- [ ] 1.2 内置对话框改为只消费 `UiBridge`:`mountChatDialog` 的入参去掉 `core`,私有上下文只留 `el / bridge / config / i18n / debug / streaming / hide / unmount / onUnmounted`;`createChatSdk` 装配处接上 `core → UiBridge`。验证:`tsc` 真错为零(由编译器证明对话框不再依赖核心对象);浏览器全量用例零改通过。

## 2. 自定义挂载 `ui.mount`

- [ ] 2.1 类型 `UiController` / `UiMountContext` / `UiCustomMount`;构造期校验(`mount` 存在但不是函数 → `SdkConfigError`);`mount()` 分流(等初始化、已有控制器则 `show?.()`、解析挂载点、调用 `ui.mount`)、`show / hide / unmount` 委托与引用计数;headless 入口同样生效。验证:新增 e2e 模块 `ui-bridge` —— headless 入口挂载、卸载、重挂各一次;挂载点不存在时 reject;非法 `mount` 报错。

## 3. 状态变更订阅

- [ ] 3.1 `sdk.subscribe` 与 `bridge.subscribe`:按动画帧合并通知、取消函数、实例卸载后不再通知、没有监听器时不建 watch;`getSessionId()` 在通知后读到新值。验证:e2e(流式多片段只产生有限次通知、回调里读到最新消息、取消与卸载后零次);浏览器压力用例的耗时与 5.1 基线比较,劣化不超过一成。

## 4. 审批通道

- [ ] 4.1 待确认登记表与显式投递:在审批与主动征询共用的请求发出处注入登记回调(流式与 `send()` 两条路径都登记);事件分发处增加按 `approval_request` 类型的专用通道,载荷为只读登记项加 `hold`。验证:e2e —— `send()` 路径宿主订阅并应答后工具执行;全量监听与构造期 `onEvent` 仍收不到(`events.mjs:154、200` 两条既有断言零改通过)。
- [ ] 4.2 `sdk.resolveApproval` 与只读 `pendingApprovals`:幂等(第二次返回 false)、未知 id 返回 false 不抛、与内置界面并存先到先得且工具只执行一次、切换 / 重置会话与卸载后清空;5.1 的 permission ask 请求经同一通道可应答。验证:e2e 逐条覆盖。

## 5. 事件补全

- [ ] 5.1 `done` 事件带 `reason` 与 `rounds`:10 个产生点逐一标注(design D5),流式回调、`sdk.on`、`onEvent` 三处同步。验证:e2e 四种结束原因各一条;不读新字段的既有用例零改通过。
- [ ] 5.2 工具进度:`defineTool` 的 handler 第二参 `{ signal, onProgress }`;进度发射器经工具运行配置透传;`tool_progress` 事件只到界面(不写对话历史、不进模型请求),单条截断,流被中止后失效。验证:e2e —— 三条进度到界面且模型下一轮请求不含进度文本;中止后不再外发;不调 `onProgress` 的工具请求形状不变。

## 6. 类型、文档与门禁

- [ ] 6.1 类型与导出:主与 headless 的类型声明同步(`UiBridge` / `UiMountContext` / `UiController` / `UiCustomMount` / `PendingApprovalInfo` / `ReadableRef`、`ChatSdk` 新成员、`SdkEvent` 新成员与 `done` 新字段、`defineTool` 签名)。验证:`test:exports`、`test:types`、`test:types-alignment`(keyof 断言)、`test:types-novue`(类型桩里不出现框架类型)全绿。
- [ ] 6.2 文档与示例:usage-guide 中英的「自建界面」改写为三条路径(内置界面 / `ui.mount` + `UiBridge` / Vue `useChat`),补审批通道、`done` 的结束原因、工具进度;`doc/architecture.md` 事件流一节、`CLAUDE.md`、CHANGELOG `[5.2.0]`(Added,无 Breaking);一个挂在 headless 入口的最小自定义界面示例。验证:示例纳入 e2e 或浏览器用例并能跑通。
- [ ] 6.3 全量门禁与发布准备(遵循发布 checklist,用户确认发布时机):`npm test`、`npm run build && npm run test:e2e`、`npm run test:browser`、types / alignment / novue / exports / size、`check-test-counts`、`openspec validate ui-bridge-protocol --strict`、src `tsc` 真错为零;5.1 的全部既有用例零改通过;version 5.2.0。

## Workflow follow-up

- 归档时把 `approval-resolution-events` 的 MODIFIED 增量同步进主 spec(`approval_request` 由「不外发」改为「可经显式按类型订阅获得」)。
