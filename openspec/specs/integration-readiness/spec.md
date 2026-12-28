# integration-readiness Specification

## Purpose

首次接入就会遇到的三个点:代理模式的模型地址、用户 skill 的存储、`dom_edit` 批内失败的处理。它们决定集成方照着文档做能不能直接跑通。

## Requirements

### Requirement: 代理模式接受相对地址

`createProxyLlm` 的 `baseUrl` 是相对路径时 SHALL 被归一为绝对地址(与配置构造路径一致),SHALL NOT 原样透传给底层客户端。

#### Scenario: 文档里的示例地址

- **GIVEN** `createProxyLlm({ apiKey, model, baseUrl: '/api/llm' })`,页面在 `https://host.example/app/`
- **WHEN** 发起一次模型调用
- **THEN** 请求发往 `https://host.example/api/llm/…`,不抛 `Invalid URL`

### Requirement: 用户 skill 存储就绪前不报错

用户 skill 存储的后端尚未就绪时,读取、写入、删除 SHALL 等待就绪后执行,SHALL NOT 抛错。浏览器默认配置下,上一会话创建的 skill 在刷新后 SHALL 恢复。

#### Scenario: 默认配置刷新后恢复

- **GIVEN** 浏览器,默认 skill 存储,不开启会话持久化,上一会话创建过一个 skill
- **WHEN** 刷新页面并挂载
- **THEN** 该 skill 出现在用户 skill 列表里

#### Scenario: 就绪前立即创建

- **GIVEN** 刚挂载,存储后端尚未就绪
- **WHEN** 立即创建一个 skill
- **THEN** 不抛错,刷新后该 skill 仍在

### Requirement: dom_edit 批内失败可回滚

一批操作在中途失败时,回执里关于回滚的说法 SHALL 与实际一致:要么已应用的部分被撤销,要么它们进入快照栈使回滚可用。SHALL NOT 出现「回执说可以回滚、实际回滚的是上一批」。

#### Scenario: 第二条失败

- **GIVEN** 一批两条操作,第一条已应用,第二条因快照超限失败
- **WHEN** 调用 dom_restore
- **THEN** 页面回到这一批之前的状态
