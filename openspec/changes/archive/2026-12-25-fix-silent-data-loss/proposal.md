# Proposal

## Why

2026-12-23 至 24 的全项目评审(`local/review-2026-12-23/REPORT.md`)核实出五条会让用户数据变坏或丢失的缺陷。它们的共同点是全程静默或回执成功,用户和集成方都无感知;每条都有可重跑的复现(评审员脚本,2026-12-24 由我重跑确认),复现脚本已留存到 `local/review-2026-12-23/repro/`。

1. **同批 patches 位移后写错元素**(`src/core/tools/dataOps.ts:319`,报告 #3)。一个批次里先 set / merge 一个元素、再 remove 或 move 它前面的元素时,校验和写回按原路径从终态上取值,取到的是位移过来的兄弟元素。结果是兄弟字段被覆盖、非法值也通过校验,而工具回显和 dryRun 显示的是正确的终态。「删掉第一个组件并改另一个」是模型很自然的批量写法。
2. **verify 把删非末位元素误报为未生效,并诱导模型再删**(`src/core/harness/verify.ts:207`,#4)。写后读回按字面路径判断,不感知数组前移。用户只要删 A,verify 回灌「删除后读回仍有值」,模型再删一次,A、B 都没了。
3. **恢复会话时一次瞬时读失败,原有历史被覆盖**(`src/core/sdk/createChatSdk.ts:2259-2307`,#35)。快照读取抛错后只发一个 observable 事件,接着用同一个会话 id 重建空会话;用户再发一条消息,落盘就把原对话和标题整体覆盖。
4. **并行委派丢终稿**(`src/core/sdk/htmlSubagent.ts:241`,#39)。HTML 结构校验扫的是共享 vfs 里前缀下的全部文件,不是本次委派触达的文件。A 收口时把 B 的半成品当成自己的问题去改,世代号因此把 B 自己的提交判成旧代跳过,B 的最终稿不落地,双方都只看到成功。
5. **并行新建组件丢组件**(`src/core/sdk/componentLock.ts:90` 与提示词,#40)。新建走「写 `components.<数组长度>`」,提示词同时引导「不同组件同轮并行」。两个子 agent 读到同一个长度、写同一个下标,后者替换前者,两边回执都是成功。

## What Changes

- **patches 的取值改为「目标元素的最终位置」**:set / merge 的校验值和写回值按该元素在批内位移之后的位置取,不再按原路径从终态取;目标在批内随后被删时跳过该条。写回顺序、保护字段强制、同路径后续 append 取终值这些现有语义不动。
- **verify 的读回判定对数组位移免疫**:本轮出现过数组元素删除或 move 时,跳过位于数组下标之下的路径的逐路径判定,整体 schema 校验照常;读回不符的回灌改为中性陈述,要求先 read 核实。
- **恢复失败不沿用原会话 id**:快照读取抛错与正常返回「无快照」分流。抛错时(显式 `session.id` 与 `autoResume` 两个入口)改用新的会话 id 建立降级会话,`SESSION_RESTORE_FAILED` 事件携带请求的 id 与实际使用的 id。
- **结构校验只覆盖本次委派触达的文件**;提交因世代号过期被跳过时,把组件名随委派结果回流给主 agent,不再只有 console.warn。
- **新建组件改用追加语义**:提示词、技能文档和注入的追加提示三处,从 `set components.<长度>` 改为 `op:'append'`;write 追加对象到数组时,回执给出新元素的实际索引和 `__pgId`,供后续分块写定位。
- 定级 **patch**:五条都是缺陷修复,没有新增导出、配置项或类型;事件 context 新增两个字段属加法(先例:4.11.2 在 patch 里补 observable)。

## Capabilities

### New Capabilities

- `batched-patch-write`: 同批 patches 的校验、写回与回显一致性 —— 批内元素位移之后,被写的仍是指定的那个元素。
- `write-back-verification`: 写后读回验证 —— 对数组元素位移免疫,不把成功的操作误报成失败。
- `session-restore-safety`: 会话恢复的失败安全 —— 读取失败时绝不让之后的落盘覆盖原有会话。
- `parallel-delegation-isolation`: 并行委派互不干扰 —— 只检查和提交自己触达的文件,新建互不替换,被跳过的提交对主 agent 可见。

### Modified Capabilities

(无。`openspec/specs/page-agent-core.md` 是 legacy 单文件布局,CLI 不识别,无法写可归档的 MODIFIED 增量;它现有的 requirement 没有覆盖这五个行为点。)

## Impact

- **代码**:`src/core/tools/dataOps.ts`(patches 取值与写回、append 回执)、`src/core/harness/verify.ts`、`src/core/sdk/createChatSdk.ts`(两处恢复分支)、`src/core/sdk/htmlSubagent.ts`(结构校验口径、提示词与技能文档里的新建写法)、`src/core/sdk/codeAssetMiddleware.ts`(追加提示、世代跳过回流)、`harness/subagent.ts` 的 `decorateSubagentResult`(消费回流清单)。
- **公共面**:无导出与类型变化。可观察的变化有三处:`SESSION_RESTORE_FAILED` 的 `context` 多出请求 id 与实际 id;write 追加对象时的回执文本多出索引与 `__pgId`;子 agent 提示词里的新建写法。
- **测试**:selftest 新增模块覆盖五条(从留存的复现脚本移植);e2e `storage` 补会话恢复失败不覆盖;并行委派两条按约定跑真 LLM 回归(`parallel` 套件,无 key 自动 skip)。
- **文档**:CHANGELOG;CLAUDE.md 里 patches 写回、verify 读回、会话恢复、结构校验、新建组件五处契约句;usage-guide 中若有 `components.<长度>` 的写法示例需同步;评审报告里五条标注已修。
- **不做**(留在评审报告里,后续批次处理):按元素身份核对读回结果;对被其他在途委派锁住的文件拒改;给新建组件加锁;报告里其余 55 条发现。与 `fix-stall-attribution-and-size-guard` 相互独立,不建议合并。
