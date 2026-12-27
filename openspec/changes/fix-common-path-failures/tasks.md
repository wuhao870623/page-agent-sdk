# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。12 条互不依赖,组内顺序自由;每条都是「先红后绿」。回归用例取自 `local/review-2026-12-23/repro/`(括号里标了来源),移植成直接驱动被测模块的用例。

## 1 · 模型调用健壮性

- [x] 1.1 非法 JSON 的工具参数回灌自纠(#44,来源 `repro/agent-loop/repro.mts` R1):聚合时读 `invalid_tool_calls`,按设计 D1 复用格式自纠。验证:修前单轮空回复、零 error 事件、debugLogs 为空(红);修后模型收到回灌并继续;连续非法时按预算耗尽收口并留痕。
  - 实施注记(2026-12-26):与设计 D1 的两处必要补充 —— ① 回灌前把那条空 `AIMessage` 清洗成说明性文本:OpenAI 转换器在 `tool_calls` 为空时会回放 `additional_kwargs.tool_calls`(原始非法调用)→ 下一轮请求带悬空 tool_calls(400);Anthropic 侧得到空 text 块。② 合法与非法并存时把非法调用补成**同 id 的合成 tool_call**(args `{}`),否则 ToolMessage 没有对应的 tool_call;执行处不真调工具。可观测面为加法:`inspect().gates.format_retry`(与 DSML 文本自纠共用)、observable `INVALID_TOOL_ARGS_EXHAUSTED`、debugLogs `invalid_tool_args_exhausted` / `invalid_tool_args_result`。 **独立评审跟进(2026-12-26,A/B 两位只读评审员 + 主会话逐条探针复核)**:① SDK 的回灌文案被 gateChain 当成「用户最新指令」—— 问句场景里自纠成功后零工具门禁误触发 ×2 + 假 `ZERO_TOOL_GATE_EXHAUSTED`,多烧 2 次模型调用(DSML 路径修前同病);现四处格式自纠回灌统一走 `sdkFeedback()`(标 `additional_kwargs.__pgSdkFeedback`),门禁定位指令时跳过(模型调用 5 → 3)。② 清洗 AIMessage 前移到零工具分支开头:被截断的参数同样落 `invalid_tool_calls`,排在后面的截断回灌分支原先留下的原始调用会被 OpenAI 回放悬空(400)。③ 混合形态的合成调用先发 `tool_call` 事件(否则 UI 无可见步骤,并行时 error 结果会退回匹配到合法调用的步骤上)。④ 重试耗尽时内置对话框为空轮(说明文案只走 `done` 事件)—— useChat 的 `done` 分支在占位为空时写入说明文案。
- [x] 1.2 Anthropic 实例路径的整形生效(#45,来源 `repro/sdk-assembly/repro3.mts` P1):探测兼容两种返回值,主模型构造与 `setLlm` 两条路径都过整形(设计 D2)。验证:新增用例「实例路径与配置路径发给客户端的消息角色序列相同」;修前整形标记未打上(红),修后打上。
  - 实施注记:探测兼容 `_llmType() === 'anthropic'`(`@langchain/anthropic` 1.5.4 实测)与 `'chat-anthropic'`(旧版);主模型实例路径(`mainLlm`)与 `setLlm(实例)` 都过整形。e2e 用真实 `ChatAnthropic` 类断言三条路径的 `mid system reaching provider` 由 1 → 0。 **评审跟进**:整形下沉到 `createAgent` 入口(构造 + `setLlm`)—— 原先只补了主模型两条路径,子 agent 自带的实例(`subagents[i].llm` / `createHtmlSubagent({ llm })`)漏掉,子栈一压缩该委派此后每次模型调用都被拒;e2e 增子 agent 实例用例。
- [x] 1.3 图片按张估 token(#41,来源 `repro/agent-loop/repro.mts` R3、`repro/context/repro.ts` T5):抽统一的占用估算,三处调用点改用(设计 D3)。验证:带图的 128K 窗口场景下工具结果不再被截(修前 2196 → 179 字符,红);纯文本历史的三处估算与此前逐一相同。
  - 实施注记:`estimateContentTokens` + `DEFAULT_IMAGE_TOKENS = 1600`(`utils/modelCaps.ts`,模块内使用,未进包入口);声明了尺寸的图片按面积档位 (w*h)/750 夹 [85, 6000]。裁剪里「短结果不压」的 400 字符预览判定行仍按字符串长度(非计量),不受影响。
- [x] 1.4 轮次中途回退不丢本轮回复(#43,来源 `repro/concurrency/repro.mts` R3):按设计 D4 只替换本轮之前的历史。验证:修后轮次结束时消息里有本轮回复、落盘也含;不在轮次中时回退行为与现状一致。
  - 实施注记:「轮次进行中」= 自动 checkpoint 中间件在途(模块级 `inTurnManagers` WeakSet —— beforeModel 存档时置入、afterAgent 移除,含早退路径)。不经该中间件的回退(automation 致命错误后的 `checkpointMgr.restore()`、`checkpoint: { auto: false }`)保持整体替换的现有语义。

## 2 · 历史与缓存完整性

- [x] 2.1 `diff_data` / `history_data` / `query_data` 对缺失值容错(#5,来源 `repro/dataops-write/r2-diff.ts`、`r2c.ts`、`r2b-pgleak.ts`):`safeStringify` 对 `undefined` 返回明确标记;差异的快照一侧过读取投影(设计 D6)。验证:新增 key、删除数组元素后的差异正常返回(修前抛 TypeError,红);快照里没有的路径返回明确提示;差异里不出现 `__pgId`。
  - 实施注记:`diffObjects` 的两个入参都先深拷贝再投影 —— 读取投影会就地剥 `__pg*`,直接投影会改到快照本体。
- [x] 2.2 摘要缓存跟随裁剪(#42,来源 `repro/context/repro-t1.ts`):按设计 D5 在裁剪时下调覆盖计数。验证:裁剪后第二次压缩,新滚入摘要的轮次能在输出里找到(修前缺失,红);无裁剪时缓存命中行为不变。
  - 实施注记:按设计 D5 用减法(`notifyHistoryTrimmed(removedRounds)` 经 `createSummarizationMiddleware` 控制面透传,`createChatSdk.trimMemoryMessages` 在 splice 后调用);减到 ≤ 0 丢弃缓存。 **评审跟进**:① 竞态 —— 启动于裁剪之前、裁剪之后才返回的后台摘要仍会按旧轮数落缓存;加 `trimGen` 使其作废(去掉守卫时新用例为红:策略 `llm_summary(cached)`)。② 历史被重排的路径不止头部裁剪 —— `editAndResend` 截断重跑后旧时间线的 LLM 摘要被当全覆盖复用(比丢轮更隐蔽:捏造历史);缓存加轮次签名 `keys`,`compress` 用前逐位比对,对不上即丢弃。设计 D5「裁剪只从头部删,减法就够」的前提不成立,故在减法之上加签名校验(不改轮次数据结构)。

## 3 · 接入就绪

- [x] 3.1 代理模式接入相对地址归一(#7,来源 `repro/security-build/proxy-llm-relative-baseurl.mts`):`createProxyLlm` 两种模式都走 `normalizeBaseUrl`。验证:修前两种模式都抛 `Invalid URL`、fetch 零调用(红);修后请求发往归一后的地址。
  - 实施注记:proxy / direct 两种模式与 proxy 缺省兜底 `/` 都经 `normalizeBaseUrl` 补 origin;selftest sec-146 用桩 fetch 断言三种形态都发往归一后的地址。
- [x] 3.2 用户 skill 存储等就绪(#8,来源 `repro/persistence/repro-skillstore-race.mts`):后端的读、写、删都先等就绪。验证:`storage:false`、`local`、`session` 三种配置下挂载后 skill 列表都恢复(修前为空,红);挂载后立即创建不抛错,刷新后仍在。
  - 实施注记(与设计的补充):恢复用户 skill 的就绪等待加 5s 上限(与会话存储 ready 的 race 同口径)。`list()` 改为等就绪后,IDB open 被其他标签页锁住时 `initDone` / `mount()` 会永挂(e2e 实测 unsettled top-level await)—— 超时跳过本次恢复并留痕。 **评审跟进**:恢复改合并而非整体替换 —— `list()` 等就绪后,挂载未完成时 `addSkill` 加进内存的 skill 会被持久化列表覆盖掉(e2e 慢速假 IDB 用例:修后 `["old-skill","fresh-skill"]`)。
- [x] 3.3 `dom_edit` 批内失败可回滚(#6,来源 `repro/host-tools/r2-domedit-partial.mts`、`r2b-domedit-wrong-restore.mts`):按设计 D7 把已应用部分入栈、回执说实话、补留痕。验证:第二条失败后 `dom_restore` 回到本批之前(修前回滚的是上一批,红);`onEdit` 与 debugLogs 有记录。
  - 实施注记:第一条就失败时回执改为「页面无改动」,不入栈、不触发 `onEdit`(设计只写了中途失败);`onEdit({ applied: i })` 同时驱动 debugLogs 留痕与 `selfPageEditPending`(页面读失效)。 **评审跟进**:无新问题;`onEdit({ applied: i })` 同时驱动 debugLogs 留痕与页面读失效已由评审核实。

## 4 · 对话状态一致性(界面三条走 browser E2E)

- [x] 4.1 排队保留图片与引用(#9,来源 `repro/ui/02-queue-drops-images-quote.mts`):按设计 D8。验证:生成中带图入队,发出时消息带图(修前图片数 0,红);纯图入队不产生空消息。
  - 实施注记:`queuedTasks` 的公共类型不变(仍是 `Ref<string[]>`,展示文本);附件存平行的内部数组 `queuedPayloads`,撤销 / 停止 / 重置同步清理。队列项仍只显示文本。 **评审跟进**:点 ✎ 编辑排队项时附件原先随 `removeQueuedTask` 被丢掉 —— 经 useChat 的内部通道 `__pgQueuedPayload`(不进公共类型)取回到输入区;索引对齐用例收紧为「下一条也带图且拿到的是自己的图」。
- [x] 4.2 新建 skill 当轮可读(#10,来源 `repro/ui/01-skill-panel-getcontent.mjs`)。验证:提交后立即加载读到提交的内容(修前为空,红);之后在表单里打新草稿不影响已保存的内容。
  - 实施注记:提交时取内容字符串快照;browser e2e 断言 `load_skill` 回执含提交内容、后续未提交的草稿不串入。
- [x] 4.3 大图查看后恢复页面滚动(#11,来源 `repro/ui/05-lightbox-scroll-lock.mjs`)。验证:宿主 body 无内联 overflow 时,打开再关闭后可滚动(修前仍为 hidden,红);打开态下卸载同样还原。
  - 实施注记:以「是否加过锁」为准;打开态重复置真不重记原值(否则会把自己设的 `hidden` 当宿主原值)。browser e2e 覆盖关闭与打开态下卸载两条路径。

## 5 · 文档、计数与门禁

- [x] 5.1 `CHANGELOG.md`:Fixed 12 条(每条一句修前实测);计数箭头。`doc/usage-guide.md` 与 `.en.md`:如有「diff_data 用于对比增删」之类的说明,核对与现状一致;`createProxyLlm` 的示例保持相对地址(修后可用)。`CLAUDE.md`:对应契约句(格式自纠覆盖非法工具参数、图片 token 估算口径、检查点回退在轮次中的语义)。验证:中英文档同步。
  - 实施注记:`CHANGELOG.md` [Unreleased];`doc/usage-guide.md` 与 `.en.md` 中英同步(`createProxyLlm` 两处旧字段名 `proxyUrl` → `baseUrl`);`CLAUDE.md` 四处契约句(格式自纠覆盖非法工具参数 / Anthropic 实例路径整形 / 图片按视觉成本估 token / 轮次中途 checkpoint 回退 + skillStore 就绪)。同批应要求把 README 中英与使用手册重写为精简版(见 CHANGELOG)。
- [x] 5.2 评审报告标注:`local/review-2026-12-23/REPORT.md` 的 #5、#6、#7、#8、#9、#10、#11、#41、#42、#43、#44、#45 标注已修;`openspec/deferred.md` 更新 `deferred.md:578`(摘要缓存条目,评审判为定级偏低)。验证:`openspec validate fix-common-path-failures --strict` 通过。
  - 实施注记:评审报告 12 条已标注;`openspec/deferred.md` 的摘要缓存条目销账(注明修复落点);`openspec validate fix-common-path-failures --strict` 通过。
- [x] 5.3 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`(browser 套件独占跑)。验证:各命令退出码 0,计数与 CLAUDE.md 一致。
  - 实施注记(2026-12-26 实测):selftest 4223 / 0、e2e 1431 / 0、browser 198 passed + 1 skipped(独占跑 1.2min)、exports 25 / 0、size 27 / 0、types / types-alignment / types-novue 全过、`check-test-counts` 一致、源码 tsc 真错 0。 评审修复后最终门禁(2026-12-26):build ✓ / selftest 4241 / 0 / e2e 1436 / 0 / browser 198 passed + 1 skipped(独占跑 1.2min)/ exports 25 / size 27 / 类型四道全过(中途 types-alignment 红过一次:`setLlm` 里整形函数返回类型含 null,已加类型收窄)/ 计数对账一致 / 源码 tsc 真错 0 / `npm pack --dry-run` 25 个文件无禁入项。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」询问用户是否发布;发 patch。
- 发布后归档:确认 `openspec archive` 把四个新 capability 落到 `openspec/specs/`,并从 `openspec/changes/README.md` 移除条目。
