# Proposal

## Why

headless 集成方要用自己的界面驱动 SDK 时只有两条路:订阅 `onEvent` 再逐个调 `sdk.*`,或者用 Vue 专用的 `useChat` 拼装。前者拿不到审批请求(事件被过滤)、没有状态变更通知、不知道一轮为什么结束;后者绑定 Vue。内置对话框自己也是直接拿内部 `core` 对象在用,这个缝从未对外公开。2026-12-31 可拓展性评估(`doc/前景规划.md` §6)把「自建 UI 协议」列为 5.1 之后的第一优先:一处协议同时解决三件事 —— 非 Vue 宿主的订阅、框架适配的前置、审批事件可见。

## What Changes

1. **`UiBridge`:界面可用的稳定面**(新公共类型)。把内置对话框实际用到的能力收口成一份契约:只读状态、命令、订阅(`on` 与 `subscribe`)。不暴露内部 `core`。内置对话框改为只经 `UiBridge` 工作,成为它的第一个消费者。
2. **自定义界面挂载 `ui.mount`**:`ui` 增第三形态 —— 带 `mount` 函数的对象(与 `DialogConfig` 交叉)。`sdk.mount()` 解析挂载点后以 `UiMountContext { el, bridge, config, i18n?, streaming, debug }` 调用,`show / hide / unmount` 委托给返回的控制器。主包与 headless 入口都支持。
3. **状态变更订阅 `sdk.subscribe(listener)`**:回调不带载荷,唤醒后读各只读状态;按动画帧合并通知;任何框架可用。
4. **审批通道对自建界面开放**:`approval_request` 可被 `sdk.on('approval_request', handler)` 显式订阅(载荷为只读数据,带 `requestId` 与 `hold`,不带 `resolve`);新增 `sdk.resolveApproval(requestId, approved)` 与只读 `sdk.pendingApprovals`。不带类型的全量监听与构造期 `onEvent` 收到的事件集合不变。
5. **事件补全**:`done` 事件增可选 `reason`(`completed / max_rounds / aborted / budget`)与 `rounds`;集成方工具增进度通道(`defineTool` 的 handler 第二参 `onProgress` 与 `tool_progress` 事件,只给界面消费、不进模型上下文)。
6. **迁移与测试**:5.2.0 纯加法(minor)。不使用新能力时行为与模型请求字节零变化。

## Capabilities

### New Capabilities

- `ui-bridge`:自定义界面挂载(`ui.mount`)、`UiBridge` 作为界面的唯一入口、状态变更订阅。
- `approval-request-channel`:审批请求按类型显式订阅、`resolveApproval` 与待确认列表。
- `run-outcome`:`done` 事件的结束原因与轮数。
- `tool-progress`:集成方工具的进度通道。

### Modified Capabilities

- `approval-resolution-events`:「`approval_request` 维持不外发」改为「可经显式按类型订阅获得,载荷只读」;收口事件 `approval_resolved` 不变。

## Impact

- **公共面(加法/minor)**:新类型 `UiBridge` / `UiMountContext` / `UiController` / `UiCustomMount` / `PendingApprovalInfo` / `ReadableRef`;`ChatSdkOptions.ui` 增第三形态;`ChatSdk` 增 `subscribe`、`resolveApproval`、`pendingApprovals`;`SdkEvent` 增 `approval_request`(仅显式订阅可见)与 `tool_progress` 成员,`done` 增两个可选字段;`defineTool` 的 handler 增可选第二参。无移除、无收紧。
- **代码**:`sdk/createChatSdk.ts`(挂载分流、订阅、审批登记表)、新模块 `sdk/uiBridge.ts`、`sdk/mountChatDialog.ts`(改为消费 `UiBridge`)、`sdk/events.ts`、`harness/approval.ts` 与 `humanConfirm.ts`(请求发出点)、`harness/createAgent.ts`(`done` 产生点、进度透传)、`sdk/defineTool.ts`、`types/*.d.ts`、`index.ts` / `index.headless.ts`。
- **依赖与顺序**:依赖 5.0(`sdk.on(type, handler)`)与 5.1(permission ask 复用同一审批通道);版本顺序在 5.1.0 之后。
- **不在范围**:中间件发自有事件(要改钩子签名,另立 minor);框架适配器、shadow widget、主题与移动端(以本协议的消费者身份另立);表单式征询与运行中改向;公开现有 `DialogMountContext`(会把内部核心对象变成公共面);废弃或改动 Vue `useChat` 路径。
- **风险**:内置对话框改造的回归 → 208 条浏览器用例作等价网;状态订阅的性能 → 按帧合并 + 压力用例;审批请求多方可应答 → 幂等先到先得。
