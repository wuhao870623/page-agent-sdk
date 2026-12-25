# Design

## Context

动机见 proposal.md「Why」。本节只列塑造方案的事实(2026-12-24 勘察,均已对源码核实;复现脚本的输出是我重跑的结果):

- **patches 的写回是「字面路径重放」**(`src/core/tools/dataOps.ts`):批内各 patch 先依次应用到 clone 上(`applyPatchToClone`),之后在 clone 上做保护字段强制(`enforcePatches`)和校验(`validateWriteLocally`),最后按 `plan.writeBacks` 在 live 上按原顺序重放(`deleteByPath` / `setByPath` / `moveByPath` / `mergeKeys` / `appendElems`)。重放顺序与 clone 上的应用顺序一致,问题出在 set / merge 的取值:校验与写回都用 `getByPath(clone, jp)`,即终态 clone 上**原路径**的值;原路径在位移后指向的是兄弟元素。现有兜底 `valueAt` 只处理「原路径取到 `undefined`」这一种情况(注释里对应 e2e ⑧ 的「末尾 set + remove 原位」),位移到别的有值元素时不触发。
- **verify 的读回**(`src/core/harness/verify.ts`):`extractWrites` 按字面 `jsonPath` 记录本轮写入(`byPath.set`,同路径后者覆盖前者),move 的 patch 被归为 `edit_data`;check 对 `delete_data` 判「读回仍有值」,对其余判「读回为空」,再做一次整体 schema 校验。它没有任何「本轮发生过数组位移」的信息。
- **会话恢复**(`src/core/sdk/createChatSdk.ts:2259-2307`):`safeLoad` 把「抛错」和「返回 undefined」都收敛成 `undefined`。显式 `session.id` 分支随后用同一个 id 调 `createSession`;`autoResume` 分支则保留 `sessions[0].sessionId` 不动。两个分支之后的落盘都写这个 id。`store.load` 正常返回 `undefined`(会话 meta 存在、快照为空)是合法状态,有专门的 debug 日志。
- **结构校验**(`src/core/sdk/htmlSubagent.ts:238-246`):`createHtmlFormatCheck` 遍历 `state.files`(共享 vfs 的全部文件),只按前缀过滤。code-asset 中间件其实已经在 `state` 上维护了本次委派触达的文件集合(`TOUCHED`),`afterAgent` 的提交也只处理这个集合(加上 `pendingRetry`)。世代号在首次触达某个文件时就自增(`codeAssetMiddleware.ts:333-340`),所以 A 一旦改了 B 的文件,B 自己的提交就会被判成旧代;跳过处只有一行 `console.warn`(`:368-373`)。同一 state 上的 `__pgKeepExternal` 清单已经有回流通道(`runSubagent` 的 `decorateSubagentResult`)。
- **新建组件的写法**:三处都写成「按下标 set」—— html 子 agent 的 system prompt(`htmlSubagent.ts:126`、`:182`)、分块写 code 的说明(`:163`,后续块追加到 `${root}.N.${codeField}`)、code-asset 注入的追加提示(`codeAssetMiddleware.ts:297`,「当前共 N 个」在每次注入时计算)。组件锁只认已存在的组件名(`componentLock.ts:90-104`),新组件名锁不住。`set` 写既有下标是替换语义,`append` 是数组 push。
- **测试面**:selftest 现有 136 个模块文件(编号到 sec-141);e2e `storage.mjs` 覆盖会话恢复;`tests/runtime/real-llm.mjs` 的 `parallel` 套件覆盖并行委派。

## Goals / Non-Goals

**Goals:**

- 五条缺陷都有会在旧代码上确定性变红的回归用例,修后转绿。
- 修法落在既有机制的延长线上,不新增配置项、不新增导出。
- 修完之后,同一条路径上相邻的同类形态不再有静默丢失:预览与落盘一致、被跳过的提交可见。

**Non-Goals:**

- **按元素身份(`__pgId`)核对读回结果**。需要写时刻的身份快照,改动面大;本 change 用「出现过位移就跳过逐路径判定」的保守做法,身份核对登记 deferred。
- **对被其他在途委派锁住的文件拒改**。结构校验收窄之后,跨委派改文件不再被校验反馈诱导;剩下的是模型自发去改,属于 vfs 工具授权面的事,另议。
- **给新建组件加组件锁**。追加语义下新建没有竞争,而且新组件在创建前没有名字可锁。
- **重写 patches 的写回模型**(比如改成 clone 整体回写或三路合并)。只修取值路径这一处。
- **评审报告里其余 55 条发现**。按报告第四节的顺序另立 change。

## Decisions

### D1 · patches:set / merge 的取值路径重基到「目标元素的最终位置」

- **做法**:计划阶段对每个 set / merge 的目标路径,按其后同批的 remove / move 计算它最终落在哪(同数组内删除更靠前的元素则下标前移;目标或其祖先被 move 则改写到目标路径之下;目标在批内随后被删则标记跳过)。校验取值与写回取值都从重基后的路径上读终态 clone。schema 的解析仍用原路径,避免元组这类按下标分型的 schema 被改判。
- **为什么这样写回仍然正确**:重放顺序不变,仍是「先在原路径写入,再由其后的 remove / move 把它带走」。写进原路径的值正是该元素的最终值,所以带到最终位置后与 clone 一致。
- **保护字段不受影响**:保护字段的强制发生在终态 clone 上,重基后读到的正是强制之后的值。这一点是下面备选被否决的原因。
- **保留的现有语义**:同路径之后还有 append 时 set 取终值(`setCoveredJps`)、原路径取到 `undefined` 时的快照回退、dryRun 与回显都基于 clone。
- **备选一(否决)**:位移时改取逐 patch 的快照值。快照取自强制之前的 clone,写回值会丢掉保护字段的还原,需要再实现一套「按步」的强制逻辑。
- **备选二(否决)**:把位移类 patch 排到最后重放。move 之后的 set 可能以 move 的目标路径为路径,重排会改变语义。

> ⚠️ **勘误(2026-12-25 评审)**:这里的静态重基在五种形态下算错 —— 目标自身或祖先同数组后移(下标差一)、两位数下标(插入点用了字符串比较)、move 到追加型目标(存活的元素被整条跳过)、越界下标(合法写被误拒)、record 的类数字键(被当成下标,修前正确的批次变错)。Risks 里承诺的五形态回归只落了三形态,随机批差分 400 批里修后仍有 23 批「预览 ≠ 落盘」。修订见 [`fix-silent-data-loss-followups`](../fix-silent-data-loss-followups/)(其 design D1:改按元素身份锚定,本节做法作废)。

### D2 · verify:出现过位移就跳过逐路径判定

- **做法**:`extractWrites` 把 move 的 patch 单独标记,并保留本轮全部写记录。check 先判断本轮是否存在「数组元素删除或 move」;存在时,所有位于数组下标之下的路径不做逐路径判定,只保留整体 schema 校验。不存在时行为与现状一致。
- **取舍**:这会放过一些真实的「写入未生效」,属于宁漏。写工具自己的成功回执已经确认过一次;相比之下,误报会让模型再删一个元素,代价高得多。
- **文案**:读回不符的反馈从「疑似未生效」改成中性的「读回与预期不符,可能因数组位移或写入被拒,请先 read 核实」,不再暗示重做。
- **备选(否决,登记 deferred)**:按元素身份核对删除 —— 记下被删元素的 `__pgId`,读回时确认它不在数组里。精确,但要在写时刻取身份快照,涉及 verify 之外的接线。

### D3 · 会话恢复:读失败与「无快照」分流,读失败不沿用原 id

- **做法**:`safeLoad` 区分抛错与返回 `undefined`。抛错时,显式 `session.id` 与 `autoResume` 两个入口都改用新生成的会话 id 建立降级会话;`SESSION_RESTORE_FAILED` 的 `context` 带上 `requestedSessionId` 与 `sessionId`。返回 `undefined` 时维持现状。
- **选它的理由**:原会话完全不动;新消息也有地方落;故障是瞬时的话,之后 `switchSession(原 id)` 就能回到原对话。它还顺带覆盖了「存储 5 秒未就绪」的路径:那条路径上的读失败同样不会再用原 id 落盘。
  - ⚠️ **勘误(2026-12-25 评审)**:上一句的后半不成立 —— 「存储 5 秒未就绪」被放行时,读走临时的内存后端、返回空快照而不抛错,显式 `session.id` 仍被沿用;存储就绪后的第一条新消息就覆盖原会话(评审探针 `local/review-2026-12-24/probes/B/p1-session-restore-ready-timeout.ts` 复跑确认)。补齐见 [`fix-silent-data-loss-followups`](../fix-silent-data-loss-followups/) 第 3 组(存储层明确拒绝)。
- **行为变化要明说**:显式传了 `session.id` 且读失败的集成方,拿到的实际会话 id 与请求的不同。事件里两个 id 都给了,可以据此处理。
- **备选一(否决)**:保持原 id,但给会话打「读成功前不落盘」的标记。新消息在故障期间完全不落盘,是另一种静默丢失,而且标记要穿透整个持久化链。
- **备选二(否决)**:直接让初始化失败。与「后端抛错不炸 SDK」的既有承诺冲突。

### D4 · 结构校验只看本次委派触达的文件;世代跳过要回流

- **校验口径**:`createHtmlFormatCheck` 改为遍历 `state` 上的触达集合,与 `afterAgent` 的提交口径对齐(只校验会被提交的文件)。校验反馈不再出现别人的文件,也就不会再诱导 A 去改 B 的半成品。
- **可见性**:提交因世代号过期被跳过时,把组件名写进 state 上的一个清单;`decorateSubagentResult` 读它,在委派结果里加一句「组件 X 的本次成果未提交(已被更新的委派接管)」,同时留 debugLogs。与 `__pgKeepExternal` 的回流通道同构。
- **同族核对**:`htmlRenderCheck.ts:359-375` 的「vfs 缺位的 bind code 组件」口径同样会把兄弟委派新建的组件算进 A 的检查面。它是否会诱导 A 去改别人的组件,需要在实施时读代码确认;会的话同口径收窄并补断言,不会就在 tasks 里写明理由。

### D5 · 新建组件改追加语义,回执给出新元素索引

- **三处写法同步改**:html 子 agent 的 system prompt、分块写 code 的说明、code-asset 注入的追加提示,都从「set `components.<长度>`」改成「append 到 `components`」。
- **回执**:追加对象到数组时,write 的回执给出新元素的实际索引和 `__pgId`。分块写 code 仍然要按路径追加,有了创建时刻的索引,后续块就能稳定定位;并行的兄弟委派只会往后追加,不会移动已有元素,所以这个索引在新建场景下不会失效。
- **不做锁**:追加语义下两个并行新建各占一个新位置,不存在互相替换;组件锁的逻辑不动。
- **提示词改动需要真机验证**:这是对子 agent 行为的引导,改成 append 之后模型是否照做、分块写是否仍能对上索引,要用 `parallel` 真 LLM 套件跑一遍。无 key 的环境下自动 skip,登记到 deferred。

## Risks / Trade-offs

- [重基算错会把错误放大] → 回归用例覆盖同数组删除、move、祖先被 move、目标随后被删、嵌套数组五种形态,并逐个断言落盘与 dryRun 终态相等;现有 3946 项自测全部保留。
- [verify 宁漏会放过真实的未生效] → 只在出现过位移的轮次生效;文案引导模型先 read 核实,真实的未生效仍能被模型自己发现。
- [显式 session.id 读失败后 id 变了] → 事件里同时给出请求的 id 与实际 id;CHANGELOG 与 usage-guide 写明。
- [新建改成 append 后,依赖「set 下标」提示词的存量集成方提示词需要同步] → 这三处写法都在 SDK 内部,集成方自定义的 `systemPrompt` 若也教了下标写法,由 CHANGELOG 的迁移说明提示。
- [append 回执多出索引与 __pgId,回显里暴露 `__pgId`] → `__pgId` 本来就在文件地图里对子 agent 可见(`html/<pgId>.html`),不构成新的泄露面;主 scope 的 read 投影隐藏不受影响。

## Migration Plan

无配置迁移、无数据迁移。发 patch。实施顺序:各组之间没有硬依赖,但第 5 组的文档与计数依赖前四组的最终断言数。

回滚:整体 revert。会话恢复的改动不改变存储格式;降级会话用的是普通的新会话 id,回滚后仍可访问。
