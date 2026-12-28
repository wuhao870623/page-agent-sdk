# CLAUDE.md

本文件为 Claude(及兼容 Agent)在本仓库工作时的项目指引,请先通读再动手。
**架构细节**(流程图/数据槽深潜/能力全景/鲁棒性契约)在 `doc/architecture.md`(①-⑮);本文件只留不可违背的契约与操作知识。改某模块前先读对应 doc 章节。

## 项目概述

`page-agent-sdk`(npm 包名,仓库目录仍名 `zhuanti-agent`)是**框架无关的 JS SDK**:对话框形态挂载到任意网页,内置 ReAct 模式 Tool-Calling Agent,通过自定义 tool 读写宿主页面数据(属性注册表 + schema 校验)、GET 抓取文档,具备 planning / skills / 内存工作区 / context 管理能力。

**定位:规范化的 JSON 操作 Agent** —— 给 AI 一个结构化、安全的 JSON 操作通道(范围控制 + schema 校验 + jsonPath 增量 patch + 快照回退),区别于「让 AI 直接输出 JSON 字符串」的不可控方式。采用**自研 Deep Agents 风格 harness**(不引入 LangGraph/langchain 整包)。

- 构建产物:`dist/page-agent-sdk.{js,umd.cjs,iife.js,css}` + `dist/page-agent-sdk.headless.js`(`/headless` 子路径,纯核心不含 UI)+ `dist/page-agent-sdk.legacy.js`(`/legacy` 子路径,**es2017 全量打包**,webpack≤4 宿主 `await import()` 懒加载;包根 `legacy.js`/`style.css` 物理转发文件 —— webpack4 enhanced-resolve 不认 exports map);类型声明 `types/index.d.ts` + `types/headless.d.ts`(**手动维护**);入口 `src/core/index.ts`(主,注入 UI)+ `src/core/index.headless.ts`(headless,不注入)+ `legacy.js`(根转发,webpack4 目录解析目标)

## Agent 身份

通用「JSON 操作助手」(dataOps 场景)。systemPrompt 由 `createChatSdk({ systemPrompt })` 注入,不硬编码业务身份。
- **默认 systemPrompt(4.16 能力感知)**:用户不传时按能力选身份 —— dataOps(有 data 声明)→ `DEFAULT_SYSTEM_PROMPT`(JSON 操作助手:身份 + 能力概述 + `systemPromptHelpers.reliableWriteRules`,`---` 分隔);dataOps:false + domInspect → 「页面内容助手」(read_page/get_dom/dom_search/dom_info 能力面 + 引用块引导 + **作答车道**(answer-intent-lanes,2026-09-20 真机 dump 驱动:三车道 A 页面事实 / B 概念术语·页上没有也必须直接解释〔「本页未提及,以下是通用解释」〕/ C 求观点经验·页面没写不构成不答的理由 + 出处密度收敛〔只页面断言标出处,miss 压一句〕;`systemPromptHelpers.answerLanes(+En)` 同源导出,自定义身份宿主〔文档问答类〕拼装复用 —— 修单车道 grounding 把概念解释压成 RAG miss 报告、求观点压成页内引文索引;**页面断言门禁不动**,只放开不引用页面的作答);take_screenshot 行仅实装配时出现);双无 → 通用兜底(与 createAgent 兜底同文案)。用户传了完全覆盖。`appendReliableWriteRules` 默认 `true`:自定义 systemPrompt 末尾自动追加写入规则(**dataOps:false 时不追加** —— 勿教池里不存在的写入工具,确需自行拼 reliableWriteRules);设 `false` 关闭(用默认 prompt 时无效,默认已含)。`createAgent` 层兜底 `'你是一个智能助手。'` **输出纪律(4.19,真机驱动)**:页面分支默认身份 + `page-analysis` skill「输出纪律」段明确禁四类无用内容 —— 过程叙述(「我先读一下页面」)/ 元话术(「先给结论」「依据是」)/ 方法论自述(解释结论怎么推出来的)/ 预告套话(「下面分三点」「综上」),出处用最简形式(句末括注「(§小节名)」);此前 SDK 只管「不猜测」不管「不啰嗦」
- **职责分工(重要)**:内置工具用法(read/write/get/set/patch/snapshot/query/search/eval 等)由 `usageHints` 中间件按能力开关自动注入运行时 prompt,**集成方 systemPrompt 只写业务知识**(身份、字段含义、业务流程、技能引用),不要重复声明工具语法。**动态组件说明/按运行时状态注入**走 `augmentSystem({ state, data })` 钩子(每轮调,setData 后 data 自动同步),见 `doc/system-prompt.md` B6 段。**⚠️ 幂等契约(4.18,S1)**:augmentSystem / 自定义 augmentPrompt 同一轮内会被调多次(toLC/replaceSystem/收口综合/inspect 内省),只有随请求那次生效 —— 回调必须幂等、禁推进状态/消费一次性标志(会被丢弃调用吞掉,内容永不送达),跨轮状态在整轮结束推进(`sdk.hook` done/message_update);SDK 自身 token 预算提示曾踩同族坑(4.18 修,`tokenBudgetHintText` 纯函数持续注入)

## 技术栈

- **框架**:Vue 3.5(打包进 SDK,对外框架无关;非 peer);**构建**:Vite 8 库模式;**语言**:TypeScript 7
- **AI**:LangChain **浏览器子包**(`@langchain/openai` + `@langchain/core` + `@langchain/anthropic` optional),兼容 OpenAI 协议(默认)+ Anthropic 协议(`LLMConfig.provider:'anthropic'` 动态 import 走 Claude 原生协议);`llm` 可传 `BaseChatModel` 实例或 `LLMConfig`。**不引 langchain 整包/LangGraph**
- **MCP**:`@modelcontextprotocol/sdk`(optional peerDep,动态 import;浏览器仅 http/sse/websocket 远程 transport)
- **校验**:zod 4;**Markdown**:`marked` + `highlight.js` + `dompurify`(打包进库,仅主包);**滚动条**:`overlayscrollbars` v2(主滚动面 overlay 自定义滚动条,仅主包)

## 常用命令

```bash
npm run dev       # 本地开发(端口 3000;被占则自动换)
npm run build     # 库模式构建到 dist/(lib + headless + iife 三产物)
npm run preview   # 预览构建产物
npm run test          # 自测(tsx 跑 src/__tests__/selftest.ts,4777 项断言)
npm run test:e2e      # 集成层 e2e(node 跑构建产物 dist,1500 项;tests/e2e/<module>.mjs 按模块拆分)
npm run test:browser  # 浏览器 E2E(Playwright + mock LLM 双协议拦截,204 项;tests/browser/<demo>.spec.ts)
npm run test:node-real  # node 真 LLM 冒烟(server-companion P0:headless dist 双协议 read→write→restore;无 key 自动 skip)
```

## 环境配置

AI 配置通过 `.env`(前缀 `VITE_`):`VITE_AI_API_KEY` / `VITE_AI_BASE_URL` / `VITE_AI_MODEL` / `VITE_AI_TEMPERATURE`(操作大 JSON 建议低温 0.3)/ `VITE_AI_MAX_TOKENS` / `VITE_AI_SYSTEM_PROMPT`(必须单行)。Anthropic 协议另用 `VITE_ANTHROPIC_API_KEY` / `VITE_ANTHROPIC_BASE_URL` / `VITE_ANTHROPIC_MODEL`(rag-demo 走此组;dev 可经 vite 代理 `location.origin/llm` → 网关(目标随 .env 同步,现为 openhubs),**baseUrl 必须绝对 URL** —— @anthropic-ai/sdk buildURL 直接 `new URL(baseURL+path)`,相对路径抛 Invalid URL)。识图端点 `VITE_VISION_URL`(images-demo 的 describe 调用,analyze 形态 `{image:base64,mime}` → `{data:{description}}`;**内部接口地址只进本地 .env 勿入库**)。凭据只进 `.env`(gitignore),不进代码/仓库。

上下文压缩策略不经 `.env`,由 `createChatSdk({ contextOptions, summaryLlm, maxMemoryRounds, contextPreset })` 显式配置。

## 目录结构

```
src/core/                       # 通用 SDK 核心(框架无关)
├── harness/                    # 自研 agent harness:createAgent ReAct 循环 + 中间件
│   ├── (骨架) createAgent/middleware/state/errors/retry/budget/pool/serialRunner/checkpoint/humanConfirm
│   └── (能力) todos/skills/memory/permissions/summarization/subagent/verify/usageHints/focus/mission/workingMemory/resourcesPin/contextInspector
├── sdk/                        # createChatSdk 入口(_createChatSdk 内部工厂 + mountChatDialog 可注入 UI,依赖反转)
│   └── defineTool/promptBuilder/llmResolver/conflictManager/optionsResolver/events/contextPreset/ragSubagent/htmlSubagent/toolRegistry/options(类型段 F1)/sessionLifecycle(会话族 F2)/toolAssembly(装配岛 F3)
├── tools/                      # 纯函数:dataOps/fetchDoc/dataSlotQuery/jsonUtils/schemaUtils/resources/sandbox/domTool/domEdit/envTool/htmlValidate/htmlSanitize/toolError
├── toolsets.ts · backends/{vfs,storage,skillStore}.ts · mcp/{client,connectAll}.ts(MCP 全连接编排 F3) · llm/{proxyLlm,constructLlm}.ts
├── composables/                # useChat/useContextManager/useMarkdown/contextIndex/chatContext(provide/inject)
├── components/                 # ChatDialog(组合容器:provide ctx + 9 区块 slot)+ MessageContent/CodePreview/DebugDrawer/ChatHeader/ChatInput/QueuedBar/ApprovalBar/ConflictBar/FocusBar/SkillPanel/message/*
└── presets.ts · types/index.ts · index.ts(主入口,注入 UI)· index.headless.ts(headless)
examples/                       # 各 demo(minimal/page/complex/nested/dynamic/subagent/human-confirm/planner/toolsets/animation/multi-agent/proxy/customize/rag(四模式:memory/子agent mock/子agent+MCP/MCP直连)/html-page/proposals(内容提案-评审-应用:textarea 真相源+diff 面板)/actions(宿主动作:params 校验+deferredWrite 草稿-裁决回传 resolveAction+ACTION_FAILED 失败通道)/images(图片输入:纯文本主模型 describe 转述旁路)/quick-ask-demo(选区一次性问答:headless 无历史 + quote 注入 + 记录落宿主)/headless/eval-demo(eval-toolkit 回归面板:跑一轮/存基线/对比))每个自带 index.html + main.ts;node/(server-companion 冒烟脚本,非浏览器 demo)
doc/                            # architecture.md(①-⑮ 架构细节)+ README.md(索引)+ usage-guide/context-management/system-prompt
demo/plain.html                 # 框架无关集成示例
skills/                         # 分发给使用者的 Agent Skill(入 npm 包 files)
```

## 架构要点

> 只列不变量;细节与流程图见 `doc/architecture.md`(数据槽深潜 §⑭、能力全景与鲁棒性 §⑮、压缩策略 `doc/context-management.md`)。

### 自研 harness
- `createAgent`:ReAct 循环 + 可插拔中间件,不绑定具体工具/能力。新增能力做成**中间件或工具注入**,勿硬编码进 `createAgent`
- 中间件契约:`beforeAgent`/`wrapModelCall`/`beforeModel`/`afterModel`/`wrapToolCall`/`afterAgent`/`beforeReturn` + `augmentPrompt`/`compressInput`/`tools`。**before 类正序、after 类逆序、wrap 类洋葱**
- 装载序:`usageHints → todos → skills → vfs → summarization → memory → permissions → verify → subagent → 用户自定义`(pin 段 mission/workingMemory/focus/resourcesPin 全 Infinity 尾随,靠声明序)

### 数据槽操作(详见 architecture.md §④⑭)
- **零桥接**:工具直接读写 `bind`(reactive);改数据必经写工具(范围 + schema 校验 + 自动快照 + 自动乐观锁)
- **schema 白名单**(ZodObject):顶层 key 白名单;读统一 `projectBySchemaDeep` 深投影(未声明不泄露);写 `isPathAllowed` 逐段校验;整体 set = merge 语义(未声明保留防误删);**path 级局部校验(path-scoped-validation)**:write 只校验被写子树(union-tolerant 任一 option 命中即过 / append 只校验新增元素 / remove 只查父容器结构约束),兄弟节点脏数据不株连(script:"" 事故根因);写回 = 逐 patch 外科手术式(局部 parse 值重放,未触达子树原样保留);strip/原型污染防线 per-path 平移(声明节点未声明键照拒,开放节点 record/any/unknown/passthrough 放行留痕);根级 refine 不在 write 时执行(notices 留痕,全局约束走 verify);`write del` 意图无校验(现状锁定)
- **乐观锁契约**(3.32 opt-in 翻转):`read` 附 `hash=xxx`(乐观锁标识);**自动检测默认不开** —— `conflictWatchFields`(白名单,任意深度字段名,位置不敏感)声明后仅监听字段值变动触发冲突;`['*']` 通配 = 旧版全字段检测(editor_fangzhou 实测宿主每秒回写 minHeight 类元数据噪声驱动翻转;autoLock 已废弃);hash 不匹配 → 挂起 `sdk.pendingConflict` → `resolveConflict('keep_external'|'overwrite'|'restore')`;**per-scope 基线**(子不污染主);**同 scope 连续写永不互相冲突**;**并发写互锁(4.1+,C 形态)**:`maxParallelTools>1 && conflictWatchFields 武装` 相与时 dataOps 闭包级 async mutex(单锁 bind 域,主×子共享闭包)串行化全部写工具 `[取 effHash → handleConflict → commit → setBaseline]` 段(9 个 commit 位:write set/edit+patches/del/draft_commit/eval transform 三模式(**4.9.1 补齐**)+ restore_data/resource_update(**4.11.2 补齐** B10,修前旁路互锁;restore 空栈/查找一并入锁防并行抢跑误报 NO_SNAPSHOT;controller.updateResource 同步签名无法持锁留注记);effHash 在 acquire 后取保 N1 时序)—— 后写锁内取前写刷新后基线,**陈旧基线同轮双写从「后者静默覆盖」变「前者落地 + 后者被裁决恢复点校验显式拦下」**;ask 挂起拆段放锁(防饥饿,兄弟写照常)+ 裁决恢复点单发校验(锚 = 裁决者所见 hash,非 effHash —— 对 effHash 校验会把每次 overwrite 裁决都打回自我否决;**restore 裁决同款校验 4.11.2 补齐 B11**,另 ConflictInfo.snapshotId 真实锚定 + 锚 miss 显式 SNAPSHOT_STALE + 裁决分支 setBaseline 补 per-call scope);overwrite 裁决吸收基线 + restore 裁决补基线刷新;**并行双冲突自动收口留痕 4.11.2**(prev 被 keep_external 收口 → observable `CONFLICT_PREV_AUTO_RESOLVED` + debugLogs);串行/未武装直通 no-op(conflictWatchFields 仍是唯一旋钮,未武装并行「后写覆盖」为既有明文语义);**abort→keep_external 联动全入口**(stream/send/batch,flow-robustness P0#2;conflictManager.set 另接受可选 signal race,按 id 比对防 ref 深代理);**conflictPolicy**(3.29,默认 `'ask'` 挂起等人工 / `'overwrite'` agent 强制覆盖不挂起 / `'keep_external'` 自动保留外部):宿主与 agent 争同一份数据、无人值守场景声明 overwrite 防流程永挂;自动裁决仍外发 conflict 事件(`autoResolved` 标记)
- **高层 read/write**:`read` 多路径/裁剪/分页;`write` 四意图(set/patch/**patches 原子任一失败回滚**/del;patch op 枚举 set/remove/merge/append(数组 push **或字符串尾接** —— 大 code 分块写入:先 set 首块再 append 逐块拼接,单次输出脱离 max_tokens 上限,4.1+;**同批 set+append/多 append 同路径 4.9 修**:校验取 clone 批内累积终值 + set 终值已含 append 效果不再重放 —— 修前 live 非字符串时次块被静默丢弃/裸 chunk 撞 min 误拒/双写 AAABBB→AAABBBBBB 三形态)/**move**(value=目标路径字符串,数组元素同数组重排/跨数组移动一步原子))+ `dryRun`;`query_data` 批量 `queries`(4.6 W1:2-10 条一次取回,与 expr 互斥同传按 queries,逐条与单次输出同构、单条失败不整批);快照 per-path 栈 + `restore_data`(**选择性回退 4.9.1**:受保护字段 freeze/verbatim 与快照差异时保留宿主现值不回退 —— 快照存 bind 真值,整体回退会洗回旧值借 restore 绕 freeze;元素对应优先 __pgId 锚定跨调序正确,元素已删/无值保留快照值 + 警示宁旧勿错;**整体校验降级留痕 4.9.2 A3**:safeParse 失败改 audit 留痕放行 —— 快照是历史活态兄弟脏数据株连合法回退,schema 变更场景经 controller.set 清栈证死不可达,SNAPSHOT_SCHEMA_INVALID 移除)+ `history_data`(**deepClone 环防御 4.1+**:环数据抛可诊断错误含环路径 `$.a.b`,非「Converting circular structure」零线索;checkpoint save 克隆失败跳过本轮快照 + warn,不再 reject beforeModel 炸整轮);`eval_script` Worker 沙箱;`draft_*` opt-in(大 JSON 建议 maxToolRounds 20-30)。**写路径成本收敛(3.25.1)**:同调用 hash 单算(`commitBaseline`,基线+消息复用)+ codeAsset 改前态单拷贝(beforeBind 复用为快照条目,restore 防御性深拷贝兜底),1MB 单写 median -12~-22%;**不变量:冲突检查 hash 恒实时计算,禁跨调用缓存**(人工直改 reactive bind 不经 SDK 写路径,脏标记失明 → keep_external 失效)
- **patches 位移取值按元素身份锚定(4.30 数据丢失批,#3;评审跟进由静态重基改写)**:apply 循环里为每条 set/merge 记锚 `WriteAnchor {holder,key}`(目标的父容器在 clone 内的引用 + 键),其后 remove/move/整体 set 应用时同步维护(下标平移 / 改挂到落点 / 失效);批内含 remove/move 时校验值与写回值直接读锚指向的元素,**不做路径算术** —— 静态重基是 `moveByPath` 语义的第二份实现,首版即五种形态算错(目标自身后移差一 / 两位数下标的插入点字符串比较 / 追加型目标被当成「元素消失」整条跳过 / 越界下标取空误拒 / record 类数字键被当下标);目标随后被删 → 该条跳过;批内无位移走原路径直读(零行为变化)。move 落点经 `moveByPath` 可选出参 `landing` 回传,勿在别处复述「先删后插 / clamp / 追加」语义。**随机批差分门禁**(sec-142 元素级 400 批 + sec-145 整体替换 / 嵌套数组 / 跨边界移动 / 字符串追加 / merge 800 批,三方比较「预览 == 落盘 == 不依赖 SDK 的参考实现」)—— 改写回 / 校验取值逻辑必跑,新形态先加进生成器。**终值覆盖(fix-covered-patch-replay)**:set / merge / append 的写回值是那块数据的全批终值,重放之后 live 上那块就是终态 —— 应用循环里登记「终值对象」(及其子树里的对象,`WeakSet` 快速否定 + 命中后按引用精确确认),其后的 patch 若只改动终值子树内部(含两端都在里面的 move)则写回时不重放;叶子上的 set 与 merge 的原始值键按**槽位**算(之后同槽位的字符串追加已在终值里;字符串追加自己只带片段、不是终值来源);跨边界 move 只重放一半(源在终值里 → 只插不删,元素取 move 那一刻的深拷贝、落点取 `moveByPath` 出参;目标在终值里 → 只删不插),插入动作与 `moveByPath` 共用 `placeMovedElement`(模块内导出,不进包入口)。append 的目标类型按**应用时刻**判定(修前按终态原路径现判,叶子随元素位移后字符串追加被当成数组追加而丢失),字符串追加的终值按锚读。身份锚在**所有**批次里都传给校验(目标被同批后面的整体替换覆盖掉的 set / merge 直接跳过,不再按原路径取空而误拒)。写路径性能口径:3000 条叶子 set 约 30ms,3000 条整体替换元素 + 3000 条字符串追加约 260ms。`__pgId` 回填同口径:patch 写回按原序重放,**整体替换发生的那一刻就地继承**(`internalOnReplace`,此刻的位置对应就是元素身份),其后随同一个对象被 remove/move 带走,全部写回后只补新 id(修前事后按位置兜底:替换的元素 / 追加的新元素拿到被删或前移元素的 id,甚至与现存元素重复);append 回执下标写回结束后按元素引用重算
- **工具面恒全暴露**(3.31 移除 `toolMode`/`interceptors`;4.0 legacy-crud-dedup 移除 get/set/edit/delete_data 四件;4.9 移除 `describe_data` 与 read 不传 jsonPath 等价、真 LLM 基线连续三版 0 调用):`createDataOps` 直出 9 工具,无呈现模式筛选;usageHints 无档位,提示词只随能力开关变化;受保护资源 freeze/verbatim(占位符只在读写边界替换,bind 恒持原值;**freeze 锚定「值」不锚定「数组位置」(freeze-move 豁免 2026-08-28)** —— 调序(move op/整数组 set)时保护字段原值随元素整体位移放行,注册表同步重锚定(commitReanchors 持久迁移,防调序后路径过期误报);值被改/元素被删照拦,仅同数组位移豁免(跨数组不豁免);**含保护字段的容器整体清空/替换显式拒** —— 回填分支按「容器仍在→回填 / merge 根键未传→skip 不捏造 / 根键在场链断→FROZEN_FIELD 带出路」三路,修「set components=[] 捏造骨架→SCHEMA_INVALID 不提保护→模型 15 轮摸路」+ merge 模式骨架覆盖原数组的静默丢失;resource_delete/list 对静态 freeze 给定向文案不误导);**vfs 四池** LRU + 大结果外存(**当轮创建恒保护 2026-09-09**:`setProtectedRefs` 记 invoke 起点水位,`updatedAt ≥ 水位` 的 large_results 同轮 LRU 豁免 —— 修前单轮连续大整读会把本轮早前 offload 淘汰致同轮 vfs_read 404;OOM 1.5x 仍强删;未注入引用集零行为变化)
- **code-as-data-asset 扩展(3.0,createHtmlSubagent 单模式触发)**:`__pgId` 无感注入(schema extend → safeParse 不剥离 + read 投影隐藏 `__pg*` + 写 `isPathAllowed` 拒 `__pg*` 段,框架 afterWrite 独占补;**checkout 入口幂等补齐宿主路径组件** —— 宿主自定义工具原生流程加的组件不经 SDK write,无 __pgId 会让 checkout/文件地图/commit 全链路失明〔2026-08-21 editor 诊断:「说干完了实际没写入」根因〕);**主 scope read 大文本摘要**(标记字段如 `code` → `<code Nkb>`,子 scope 完整);**两条 data 写路径** —— ① LLM write 工具(经完整契约:schema/乐观锁/快照栈/path guard)② 框架钩子(afterAgent commit 直改 bind,快路径,仅 code 字段豁免 write 契约,不进快照栈 + `recomputeBaseline` 防主 agent autoLock 误冲突)。**internalAfterWrite = 全写路径收敛点(4.5.0 补全)**:write 四意图/draft_commit/eval transform 三模式全走;`DataOpsOptions.sandboxRunner` 内部测试缝(node 无 Worker)详见子 agent 段「能力包」

### 记忆与上下文管理(详见 architecture.md §⑥⑮ + context-management.md)
- `summarization`(compressInput 不改原数组)与 `trimMemoryMessages`(OOM 裁剪)独立;`maxMemoryRounds >= summaryThresholdRounds`;**llmCache epoch(4.5.0)**:LLM 摘要前缀缓存单例闭包,switchSession/resetSession 经控制面 `reset()` 清缓存 + epoch 翻转(在飞摘要 .then 不匹配丢弃;只清缓存不 epoch = 假修),防会话 A 摘要泄进会话 B 压缩
- 压缩不丢关键信息:description 快照注入 + `preserveLastToolResults` + 写成功附 path + `reliableWriteRules`;压缩 LLM 摘要异步化(模板先行零阻塞 + 后台前缀缓存)
- 健壮性:窗口 ≥200K 硬约束;三闸阈值跟随 `setLlm`;overflow → 激进 trim → 重试 → 仍超抛;vfs 引用保护;系统段预算 25%;mission/workingMemory/focus 跨刷新持久化;`agentCompression` opt-in(decide 6s 超时降级静态);**压缩估算恒 wire 口径(4.9.2,仅计 content)** —— 历史 steps 工具结果/reasoning 跨 invoke 不重发(toLC 只发 content),触发/窗口切分/inspect_context 共用 `estimateRoundWireTokens`;公开 `estimateMessageTokens`/`estimateRoundTokens` 保持对象体量口径;OOM 硬防线独立(对真实 LC 请求消息实测)。**图片按视觉成本估 token(fix-common-path-failures 1.3)** —— `estimateContentTokens`(modelCaps):字符串按字符;数组型内容有图片段时文本段按字符、图片段按 `DEFAULT_IMAGE_TOKENS` 1600(声明了尺寸按面积档位 (w*h)/750 夹 [85,6000]),无图片段的数组/纯文本沿用旧口径(JSON 序列化按字符,逐一不变);逐轮裁剪 / 激进裁剪 / `analyzeContext` 三处同改
- **stale-read-invalidation 写驱动过期读失效(3.42,默认开)**:单次 invoke 窗口内本批成功写(writeGate 四重门槛:writeCapable args-aware + 非 dryRun + 非 throw + 非 `ERROR:` 字符串)之后,被击中路径(等值/祖先/后代;remove/move/del 追加父数组防索引错位)的旧 read/query/search ToolMessage 替换为失效占位(钉原读路径引窄读 + 引用写结果新值/hash 反 thrash;query/search 分语「重跑」;del 不引用不撒谎);同批串行序写后读不失效,`maxParallelTools>1` 同批全失效;`query_data` 按 expr/queries 逐条静态前缀并集定界(批量 queries 为 4.6 W1 新面)、`search_data` 恒 root;resource_* 排除;workingMemory 联动写后刷新 lastHashes(hash 为 base36,原 `[0-9a-f]` 正则漏 g-z 已修);`staleReadInvalidation:false` 主/子一致关闭;委派写/集成方直改 bind/宿主 actions **不在失效面**(明示盲区,兜底=状态询问门禁);debugLogs `stage:'stale_read_invalidated'` + `inspect().staleReadsInvalidated` 会话累计;多组件写任务 `maxToolRounds` 默认 30、轮次预算感知两档提示(3.43:70% 起持续提醒/剩 ≤2 轮告急,注入 system 不污染历史)

### 规划与任务锚定
- `write_todos`(整表替换)+ `update_todo`(增量),一轮内不可混用;`maxPlanRevisions`(默认 5,只计 write_todos 修订次数、调研轮不计)防反复改计划死循环,超限后 update_todo 仅拒改计划形态(content/parentId/deps/criteria)、status/evidence 进度跟踪放行;复杂度判断由 LLM 做
- **evidence 审计门禁**(evidence-audit-gate,默认开,收口门禁链 gateChain.ts 内):A1 = usageHints 无条件教「标 completed 附 evidence: 实际写入 jsonPath」+ 完结门禁回灌文案追加「已完成但 evidence 空」rider(只搭车零新触发);A2 = 本 invoke 内翻转 completed 的 todos × evidence 含 path 形态 × 会话累计写路径集(effectiveWritePaths 全量展开,整体写=ROOT 全覆盖)零重叠 → 三出口回灌(改真路径/改回 pending/如实说明),预算 ≤2 独立池超限放行 + `AUDIT_GATE_EXHAUSTED`;wrap-up 轮次耗尽路径零 LLM 补跑(`AUDIT_EVIDENCE_SUSPECT`);描述性证据不核(宁漏勿误);委派流明示盲区
- **完结门禁**(默认开,无开关):todos 有未完成项却欲纯文本收尾 → 回灌「双出口」反馈(已完成→update_todo 标记 / 未完成→继续)续跑,≤2 次防死循环;豁免问号收尾(向用户征询)与空 todos;挂循环条件层(transitional 后;beforeReturn 因 maxVerifyAttempts 默认 0 不跑被否决);防「拆 3 项做 1 项就收口」的莫名中断。**收口门禁族已抽 gateChain.ts**(transitional→完结→evidence 审计→零工具→状态询问→EXHAUSTED 五层判定/文案/预算集中一处;**EXHAUSTED 口径对齐 4.11.2**:完结门禁耗尽补 `COMPLETION_GATE_EXHAUSTED` observable〔修前静默放行〕+ 零工具 EXHAUSTED 补句尾问号豁免〔回灌耗尽后模型改为征询不再误报谎报〕+ 三类 gate observable 统一进 debugLogs〔修前只 onEvent〕;transitional 句尾问号豁免 4.1+ 与完结/零工具口径对齐 + **用户问句意图豁免(2026-09-02)** —— 用户末条是问句时纯文本作答合法不回灌(nested-demo 实测:说明表格含「write/写入」被判行动叙述,回灌逼出未被要求的页面改动;detectActionImperative 尾语气词豁免同补么嘛) —— 方案征询「你选哪套?」不回灌,不与方案先行 RHC 冲突);完结门禁豁免子 agent 栈(html 子 agent planning=true 装 todos,旧「子栈无 todos」假设不成立)
- **零工具收尾门禁**(imperative-zero-tool-gate,默认开无开关):完结门禁只盯 todos,「拆 0 说做完」(不建 todos 直接谎报已完成)绕过它 —— 三要素 AND(操作祈使句〔首子句 16 字窗口动词锚定 + 只读反例/问句/免操作词/示例词(示例|例子|示范|样例,4.11.2 窗口级)豁免〕+ 本轮零等效写〔writeCapable 口径 + use_/spawn 委派计等效写,**被拒委派(返回 ERROR: 回灌如 COMPONENT_BUSY)不算等效写但事实清单如实标注「其中 N 次被拒未生效」,4.9.1**〕+ 纯文本非问句收尾)→ 回灌**事实清单**(harness 本地统计:工具计数/成功写路径/write×0/todos 完成度,机制供给事实防嘴硬)+ 三出口;出口①机械化(收口含 jsonPath/组件 id 不二次回灌);**出口③机械化(2026-09-09)**:`declaresNoAction` 诚实未做声明豁免(否定完成态「未…修改/已按要求停止/无法完成」+ 无完成态断言词 → 不回灌、EXHAUSTED 不误报;RHC 拒绝后如实收口不再烧满预算,混合声明不豁免);预算 ≤2 超限放行 + `ZERO_TOOL_GATE_EXHAUSTED` observable;子 agent 不装(`CreateAgentOptions.__pgIsSubagent`);debugLogs `stage:'zero_tool_gate'`;与 resumeNotice 双保险
- **问句意图守卫**(默认开,无开关):正则三档启发式(句尾问号 / 疑问词+吗呢**么嘛** + 裸「能|可以|会|行」/ 查询词「是什么|怎么用|有哪些」)逐消息定性(nested-demo 实测「你能修改嵌套层级么」漏判驱动补齐,2026-09-02),命中注入「先答勿做」pin 段(`PIN_SEGMENT_NAMES` 白名单保跨压缩/预算裁剪存活);只递信号不阻断工具,裁决归 LLM(文案带「除非同条消息明确要求操作」逃生门);防长对话问句被历史轨迹拖着误路由成操作(「这是啥组件」→ use_html 事故)
- **Mission**(默认开):会话级目标锚定,启发式 capture(宁漏不误)+ `send({mission})`;pin 段天然跨压缩
- **workingMemory**(默认开):捕获 read/query/search 的 locatedPaths + read hash(LRU ≤10),防压缩后重复检索/凭记忆写致 autoLock 误冲突
- **Focus**(默认开,opt-in 聚焦):三层收敛(提示 + 子树 schema 视野 + strict `PATH_DENIED`);**焦点值锚定(4.9.2 A1)**:入栈统一捕获最近数组元素祖先 `__pgId`(`Focus.pgId`,五入栈点 API setFocus/addFocus + 工具 set_focus/add_focus + applySnapshot),消费读点(guard/augmentPrompt/read 注入/委派继承/state)解析 —— 调序跟随元素(锚「值」不锚「位置」,与 freeze-move 同族,修前调序后 strict/全文豁免/vfs 守卫保护错元素)、删除失联门控警告(strict 不自动放宽);**存储恒保原始 path**(getFocuses/事件/persist/chip 匹配不受影响),无 `__pgId` 数据恒等解析零行为面;**invoke-freeze(4.2.3+)**:焦点锚定下一次输入 —— beforeAgent 取生效快照,宿主 API/UI mid-run 到达的焦点变更不追溯掐在途流程(实测事故:方案确认挂起窗口点选组件 → 整页打乱被 PATH_DENIED),agent 自己的 focus 工具变更立即生效(clear_focus 自救依赖);**意图归属引导 + 正路出口(4.1+)**:「增加/修改 X」默认归属聚焦组件本身(写焦点子路径),PATH_DENIED 文案先给子路径出口(动态示例)再给解焦出口(实测「增加tab」被误读为新建组件驱动);**指代问句锚定(4.2+)**:「这是啥/这个/它」类指示代词问句默认指聚焦目标(先 read 焦点子树再答,勿泛答整页;**取景同锚定 4.22+**:take_screenshot 缺省 selector 探测 `[data-path=焦点路径]` 截聚焦组件,`screenshot.focusSelector` 可覆盖映射;**view_image(4.23)**:URL 原图直投工具(视觉消费方在即装配、不要求 domInspect;问「第 N 张图」优先 URL 直投勿截已切帧的渲染帧) —— 实测点选深层组件后问「这是啥」答了整页概况);API `setFocus`/`addFocus`/`removeFocus`/`clearFocus`/`getFocuses`;子 agent 继承全部焦点(**经 `getActiveFocuses()` 生效快照**,4.5.0 team-audit P1#5 —— 宿主 mid-run 焦点不穿透委派,主/子写面口径一致;UI chip/persist/inspect/宿主 API 等其余消费面仍实时态)

### 子 agent 与并行编排(详见 architecture.md §⑨⑮)
- `spawn_agent`/`spawn_agents`(默认开)只返回最终结论(省 token);预声明 `subagents:[{id, description, …}]` 生成 `use_<id>`;`maxDepth`(默认 1)物理切断
- **授权面**:装配期 filter 排除框架/保留工具;spawn 自授剥离写工具(**按名解析主池工具对象再判定**,4.5.0 修原对字符串判定恒 no-op;未知名保留报「工具不存在」;条件写 eval_script 同通道;写权限仅经 `writablePaths`);子栈继承主 permissions/approval(approval_request 直通主循环);**读写范围(enforce-write-authorization)**:自授剥离按效果标注(单源,覆盖 vfs 写工具)+ `writablePaths` 同时约束 move 目标与 vfs 工作副本(按 `__pgId` 映射成组件路径);子 offload 直落主 vfs 共享池;**CA 并发修复(per-call 通道)**:中间件经 `ctx.callConfig` → coreExecTool 经 RunnableConfig.configurable 透传到工具 fn 第二参(`__pgSubagentCall` signal/emit/logSink、`__pgDataScope` 乐观锁 scope),`maxParallelTools>1` 并发不再闭包单变量互相覆盖(zod 校验重建 args 对象,args 注入通道不可行)
- **能力包**:`createRagSubagent({retriever?, loader?, useVfs?, contentTrust?, onSuspicion?})`(只读检索;**4.28 contentTrust 信任分级**:缺省 trusted 回执逐字不变,untrusted → search/load 回执逐 hit 套 fetch_document 同款 UNTRUSTED 围栏〔来源行在外,围栏单源 `tools/untrustedContent.ts`;contain-untrusted-execution 起分隔行带每次调用唯一 `#id` 且正文同形行被中和〕;onSuspicion 注入遥测自订阅)/ `createHtmlSubagent({writablePaths?, codeVfsPrefix?, codeField?, orchestratorPrompt?, formatCheck?, craftNotes?, design?, llm?, thinkingMode?})`(**3.6+ `writablePaths` 可省**:装配期 `inferWritablePaths` 从 schema 顶层扫「数组元素含 codeField string」路径回填(info 留痕);开放 schema/嵌套容器/点路径 codeField 推断不出 → warn+throw 显式传,宁失败不猜错)(**3.0 单模式 breaking**:代码作 `data.code` 资产(进服务端 DB),vfs 作工作副本,框架 beforeAgent checkout(data.code→vfs by `__pgId`)/ afterAgent commit(vfs→data.code 增量,直改 bind 不进快照栈)自动搬运,主 agent 透明(主 scope read 见 `<code Nkb>` 摘要);`__pgId` 无感注入(schema 不声明/read 投影隐藏 `__pg*`/agent 写不进/persist 透明);去 `onComplete`/`codeRef`/`codeSnapshots`;单模式=**完整页面级 HTML**(自包含可独立成页,script/CSS 默认含、集中放 `<style>`/`<script>` 块便于下游提取,可引外部 JS/CSS;改造组件/独立页由下游插件/tool 做);`formatCheck` 默认开 = `validate_code` 自检 + verify beforeReturn 门禁,校验器 `validateHtmlFormat` 已导出(**只校验结构合法性**——标签闭合/注释/多余闭合;DOCTYPE/html/head/body/script 均允许),自纠上限 `maxVerifyAttempts:2`);**`codeField`**(默认 `'code'`,嵌套如 `'props.html_code'`,适配开放 schema 代码字段位置;「是否代码组件」= 该路径有 string)+ **装配期命中校验**(组件数>0 且全员未命中 → onWarning,防填错路径静默失败);**编排自适应注入**(createChatSdk 装配期零配置:`htmlOrchestratorPrompt(id)` 同源纯函数 —— 有 html agent→注入委派编排(custom code 不 read 不 write 全权 `use_<id>`)/ **3.9+ 无显式 html agent + schema 含 code 数组 → 自动装配默认 createHtmlSubagent()**(info 留痕,无开关;显式声明优先不重复;推断不出的形态(顶层 code 字段/开放 schema)不装 → `htmlDirectWriteFallback` 降级直写));**thinking-taming(真 LLM 实测驱动)**:① 委派 task 规格化 4 要素(实测完全生效;补视觉锚 + ⑤历史偏好转述)② validate_code jsonPath 零重传(**schema 描述/字段顺序/实现三处统一 jsonPath 首选** —— 实测工具 schema 反向引导会覆盖 system prompt)③ 写前简述 + 终稿纪律;**工匠笔记 `craftNotes`**(默认开):子 agent 收口回复 `[note]` 行 → 组件 `__pgNotes` sidecar(FIFO ≤5×200,随 data 持久化;收口文本经 **wrapModelCall 捕获进 state `__pgFinalText`** —— afterAgent 的 state.messages 只有初始 user 消息,beforeReturn 受 maxVerifyAttempts>0 门控,wrapModelCall 是唯一全路径覆盖点),下次委派同组件经文件地图注入「前任的交接」;read 投影隐藏/agent 写不进(`__pg*` 现成);`craftNotes:false` 关闭;**末行守卫 note-gate(4.8.1)**:收口缺 `[note]` 行 → verify 链尾回灌补写一次(`createCraftNoteCheck` 导出;flash 漏写率 3/4 实测,机制化);**内置设计品味 skill `design`(html-design-skill,默认挂载)**:与 html-fragment 分工(design 管品味:设计系统先声明/反 AI 俗套/oklch 配色/25 风格配方 linear/apple-hig/muji…/5 维自评,htmlFragment 管落地规范),vendored ConardLi garden-skills `web-design-engineer` v1.2.2(MIT,README 致谢段 + 全文许可);渐进披露(system 索引一行/33K 主文仅 load_skill 时/29 参考再按需单个取);主文三处适配委派场景(无网→task 为准/不能反问→保守默认+假设说明/输出→自包含组件),references 原样(`src/core/sdk/designSkill/`;升级 `scripts/gen-design-skill.mjs` 重跑);`design:false` 关/传 SkillSpec 替换/追加在用户 skills 后;编排段同步注入配方名引导(`htmlOrchestratorPrompt(id, codeField, design)` 第三参);**包体影响**:各 JS 产物有意 +160~230K,`tests/size-check.mjs` 阈值随 4.7 重校(拍板全量 vendor 优先于精选降级);**模型建议**:html 代码生成推荐强指令模型(deepseek-v4/claude/gpt-4o),flash 类放大过度思考
- **子 agent 模型/思考分层(output-quality-uplift)**:`createHtmlSubagent({ llm })` 子 agent 独立模型(主保持轻量编排;`configToSubOpts` 的 `config.llm ?? main.llm` 既有链路)+ **思考深度锁定 `thinkingMode?: 'simple'|'deep'`**(子 agent 级/顶层 `subagent.thinkingMode` 全局缺省,显式优先):LLMConfig 构造路径经 `applyThinkingMode` 纯函数改写 —— OpenAI 兼容改 `extraBody.thinking`(deep 注入 `{type:'enabled'}` 保留已有子键 / simple 剥除)/ Anthropic 扩展 `LLMConfig.thinking` 字段(`constructLlmFromConfig` 注入 `ChatAnthropic({thinking})`,budget_tokens 缺省 `min(maxTokens ?? 4096, 8000)`,**thinking 开启 temperature 被 API 强制为 1**);预构造 BaseChatModel 实例路径物理不可改 → warn + observable `subagent_thinking_mode_noop` 留痕(需改 SubagentLlmConfig);`inspect().subagent.subagents` 反射 `thinkingMode + thinkingApplied('applied'|'inherited'|'instance-noop')`;未设 = 完全继承零回归。**需模型支持思考**(deepseek thinking 版/claude;flash 类无效),代价 token/耗时约 2-5×
- **主×子协同**:per-scope 基线 / allSettled 逐任务结算 / 子 usage 回传 `sdk.usage` / `subagent.timeoutMs`(默认总时长 30min,2026-08-28 抬升对齐流总时长,可覆盖/0 关;超时 abort 子流 + recoverable 回灌;`inspect().subagent.timeoutMs` 反射);观察层 `inspect().subagent.{active,history}` + DebugDrawer tab
- **同轮并行委派与失败隔离(3.13)**:编排 prompt 引导不同组件同轮并行多个 `use_<id>`(`maxParallelTools>1`,默认 1 串行零变化);**失败隔离 = 无关联任务一个出错不批量回退**(失败委派 error result 单独回灌,其余照常落地;codeAsset commit per-component try/catch 单组件失败跳过留痕不中断循环);与 `write({patches})` 整体原子回滚(一次逻辑写的原子意图)按任务关联性区分语义
- **并行委派互不干扰(4.30 数据丢失批,#39 #40 #53;评审跟进补全)**:结构校验只扫 `state.__pgTouched`(兄弟半成品不进检查面,防「A 修 B 半成品 → 世代 bump → B 终稿被跳过」静默丢失;**触达集缺失才回退全前缀扫描,为空不回退** —— 新建改追加后「零 vfs 触达」是常态,空集回退等于把兄弟的半成品又报给本委派);渲染检查只认 `state.__pgBindNew`(codeAsset 对 data 写的 pgId 差集,跟踪面 = `write` + `eval_script`;**每次委派的 beforeAgent 就把它初始化为空集** —— 否则纯 vfs_edit 的委派没有这个集合,过滤对它不生效);提交被跳过(世代过期 / 半成品校验不过 / 保留人工版本)各进一条 debugLogs(`stage: commit_superseded / commit_skipped_invalid / commit_keep_external`,经 codeAsset 的 `onLog` 回调;没有回调时前两者退回 console.warn),世代过期另把组件名经 `__pgGenSuperseded` 回流委派结果;**新建组件一律 append**(三处子 agent 提示 + appendHint;append 回执给实际下标与 __pgId,下标在写回结束后按元素引用重算),按下标 set 并行互相替换 —— 内置提示词、skill 文档、随包 `skills/html-fragment/SKILL.md` 与使用指南全文一致(sec-144 机械扫描);**子栈中间件按委派实例化**:`SubagentConfig.middleware` / `SubagentOptions.middleware` 的条目可以是工厂 `() => Middleware`,`runSubagent` 每次委派各调一次(带闭包状态的中间件必须用工厂 —— html 子 agent 的 todos 条目即此;实例条目仍是共享的,适合无状态或刻意共享的中间件),装配期遍历条目做注入时跳过工厂
- **组件锁 · 同组件单委派互斥(3.13 机制锁,`sdk/componentLock.ts`)**:① 委派互斥 —— 同组件并发第二个 `use_html` 立即回灌 `COMPONENT_BUSY`(零子 agent 消耗;**4.11.2 toolError 化**:ERROR: 前缀结构化,rejectedDelegations 真锁路径计数命中 —— 修前裸串无前缀且 status='done',4.9.1 被拒委派计数对真实锁路径失明;同参失败 streak 显式排除忙拒);锁目标 = `components` 显式声明(过滤编造名)/ 缺省 task 文本整词唯一命中才锁(0 或 ≥2 命中不锁,宁漏不误);acquire 多组件原子(任一被占全失败不留半套锁),release 幂等;**release 挂子流彻底 settle(4.5.0 team-audit P1#6)** —— 超时错误仍立即回灌,但锁等 wind-down commit 完成才放(180s 兜底防永挂),窗口内重委派撞 COMPONENT_BUSY(文案本就引导等结束再试)。② 主写守卫(`createComponentWriteGuardMiddleware` wrapToolCall)—— 委派在途时主写工具命中锁组件子树回灌 `COMPONENT_LOCKED`(整体 set 拒;dryRun 不拦);**codeField 恒守卫(3.24.1,M4 真 LLM 驱动)**:已存在代码组件的 code 路径恒拒回灌 `CUSTOM_CODE_DELEGATION` 引导委派(`codeFieldIndexPaths` 实时解析;新建元素/整体 set/dryRun 不拦;不配 `getCodeFieldPaths` 零变化)—— flash 实测 3 次无视提示词禁令直写,机制化;**时序注意:守卫检查在工具派发同步段,use_html 的 acquire 在数个 await 之后** —— 并发场景下须有宏任务间隙(真 LLM 流式天然满足;e2e 用 slow_probe 时序锚)。③ **per-组件委派世代号(4.5.0)**:共享 vfsStore 命名空间 `__pgTouchGen`,本轮 touch 代码文件/checkout 走 pendingRetry 复用即 bump + 快照进本轮 state(全量 checkout 不 bump,并行异组件零株连);afterAgent commit 前比对,旧代跳过不重放且不记 keep_external(世代过期 ≠ 人工修改)—— 掐断「超时旧委派 wind-down 读新委派中间态提前 commit → 新委派最终成果被 keep_external 静默丢弃」竞态。④ commit 人工并发检测(`hashString` 快照比对)—— 在途窗口同组件 code 被外部改 → keep_external 保留人工值 + warn + **组件名经 `state.__pgKeepExternal` → `runSubagent` 的 `decorateSubagentResult` 随委派返回值回流主上下文**(ask-first 文案;否则主 agent 读到人工 stub 误判「子 agent 占位符」后读后写覆盖 —— M4 实测修);组件被删 → 不复活 + vfs 副本清理;索引位移 → 按 `__pgId` commit 不写错位置。观察层 `inspect().subagent.lockedComponents` + DebugDrawer 锁视图。真 LLM 复验(modes 套件,M4 4/4):并行发生 ✓ / 人工并发 keep_external 终态保留 ✓ / 墙钟量化断言待环境(LLM 代理黑洞两杀,deferred 有登记)

### 其他能力(详见 architecture.md §⑩⑪⑮)
- **DOM 编辑(4.17,`capabilities.domEdit` opt-in,requires domInspect)**:宿主页面伴随场景的受控写通道 —— `dom_edit({patches,dryRun?})` 批量原子(op:set_text/set_html/set_attr/remove_attr/add_class/remove_class/set_style/insert[position before/after/prepend/append/replace]/remove/move/highlight[高亮+滚动定位]);**唯一 selector 纪律**(querySelectorAll 恰 1,多匹配拒)/危险闸(script/iframe/link/meta 等标签拒、on* 属性拒、javascript: URL 拒)/SDK 自身 DOM 拒改/快照单根 256KB 上限;`dom_restore` 批快照逆序回滚(栈 20,data-pg-snap 标记 outerHTML 回放,元素身份不保留、STALE 如实报);**边界明示**:改动会话临时态(不持久化)、框架管理区重渲染会洗掉、数据驱动页面仍走 write(不替代数据通道);onEdit 留痕 debugLogs stage:'dom_edit';skill 集成(dom-inspect 用法段/page-analysis 操作类分型/usageHints 行,全随装配态勿教不存在工具);**不可信输入加固(contain-untrusted-execution)**:set_html/insert.html 写入前经共享显式净化白名单(tools/htmlSanitize.ts,与模型回复 useMarkdown 同一份;剥 on*/危险协议/行内 style/style·form·button 等危险标签/表单控件,仅任务清单只读复选框例外);URL 闸按浏览器解析规则先剥 C0/空白;srcdoc 拒;remove_attr 禁摘安全属性(sandbox/integrity/nonce/crossorigin/referrerpolicy);set_style 与 style 禁 position/z-index;SDK 祖先容器 set_html/remove 拒
- **宿主集成契约与页面问答可靠性(4.18,host-integration-contract)**:① **`sdk.notifyHostChange({reason?})`**(S2)SPA 换文/路由切换后调 —— 流内页面读五工具(read_page/dom_search/dom_info/get_dom/take_screenshot)结果置过期占位(epoch 水位把守时序,通知后新读不失效)+ 一次性「须重读」pin 段(afterAgent 清除;数据槽读不受影响;`inspect().hostReadsInvalidated` 累计);② **页面断言零依据门禁**(S3,gateChain 4.5 层)「本页写了/原文提到…」× 本轮零页面依据(含截图)× 非诚实不存在声明 → 回灌先读再断言(独立预算 ≤2 + `PAGE_ASSERTION_GATE_EXHAUSTED`;**仅 domInspect 开启装配** —— 数据槽「页面上已改成…」误伤路径结构切断,不新增配置项;`inspect().gates.page_assertion_gate` 键存在性 = 装配反射);③ **`MessageQuote.anchor`**(S4)划词捕获记录选区位置(块级 selector/块内偏移/出现序号/最近标题/捕获时 URL),引用块附 `[位置: …]` 元信息行供 `read_page({selector})` 直达;捕获与发送 URL 不一致标「锚点属于另一文档」;锚点是提示不是保证(失效回退 dom_search);④ **A8 三处门控补齐**(page-analysis withVfs / dom-inspect withDataOps / usageHints domInspect 行 dataOps×hasActions 三态,勿教不存在工具);⑤ **A9 可观测性** `inspect().gates`(各门禁 retries/exhausted)+ `inspect().systemSegments`(段名/字节/dropped 标记,修前超预算 drop 仅 console.warn 零可观察)
- **不可信输入边界(contain-untrusted-execution)**:eval_script/skill exec 沙箱=入口扫描(含字符串下标/拼接取名形态)+运行时全局白名单(Worker 先捕获构造器与 postMessage → 挂 onmessage → `hardenSandboxGlobal` 枚举 self 自有+原型链遮蔽白名单外属性、Function/异步/生成器原型 constructor 置空)+eval transform/query 入参占位符投影(受保护字段真值不进沙箱;写回占位符由 enforce 还原);**边界=约束模型生成脚本的纵深防御,非针对蓄意脚本的硬安全边界**(文档明示:需要强隔离请宿主配 CSP 或关闭 eval_script);诊断导出全分区凭据键名精确打码(大小写/驼峰/下划线变体,tokenCount 不误伤)+所有字符串 URL 凭据打码(含 sig);fetch_document 流式 2MB 上限(FETCH_TOO_LARGE)+文本类型闸(FETCH_UNSUPPORTED_TYPE);search_data 正则嵌套量词静态拒绝(REGEX_TOO_COMPLEX)+单叶子 2000 字符截断+时间预算;围栏标记每次唯一 `--- BEGIN/END UNTRUSTED CONTENT #<id> ---` 且正文同形行中和(fetch_document 与 RAG untrusted 单源)

- **宿主导航自动报案(4.21,auto-host-watch)**:①顶层 `hostWatch`(配置即开关,`true` = 原生 hashchange/popstate;pushState patch **多层装卸安全 = patch 标记携带链根、还原回链根,防错序还原出死层**/title observer 两 opt-in;去抖 300ms 合并且 url 类优先 + `ignore` 钩子;**服务端零冒犯是一等约束** —— 逐 API 特性探测静默 no-op,`inspect().hostWatch` 反射装配态)→ 触发即转 notifyHostChange 复用 S2 全链路零新失效逻辑;watcher 为依赖注入纯工厂(`sdk/hostWatcher.ts`,SSR import 安全);②**dom_edit/dom_restore 落地 → 旧页面读占位失效**(默认开无开关,不注 pin 段 —— agent 经手的写工具结果已带改了什么;dryRun 不触发)
- **内容提案-评审-应用(4.22,content-proposals)**:顶层 `proposals`(配置即开关,未配置零注册)装配 `read_content`(基底+hashContent)/`propose_content`(`baseHash` 基底锚定漂移显式拒 + **增量 ops**:replace/insertAfter·Before/append 字面锚唯一命中、顺序应用原子整批拒;content 全量二选一);模型零写权限(onProposal 非阻塞回灌,看门狗打标);`sdk.resolveProposal(id,'applied'|'discarded',detail?)` 裁决闭环(proposal_pending/resolved 事件 + proposalNotice pin 段一次性结局注入);去重(同基底同产物拒且不动在审)+ maxPending 替换留痕;read/propose 自动并入 4.20 语义集(readsHostState/deferredWrite);`lineDiff/applyProposalOps/hashContent` 纯函数双侧导出;**读通道故障口径(4.26.1,真机诊断驱动)**:两处读失败分支收敛 `readFailure` —— `deps.log('read_failed',{tool,message})` 留痕(修前成功有 `read`、漂移有 `rejected`,唯独「读不到」静默 → 集成方诊断 32 条日志零记录)+ 回执换 `toolError` 结构化 `CONTENT_READ_FAILED`(修前裸中文串,实测模型对同一句原样重调 5 次);**`read` 返回 `null` 与抛错分流**(空态是宿主说「没有可编辑对象」,不套 ERROR);demo `examples/proposals-demo` + browser e2e + 真 LLM 套件 `proposals`(tests/runtime/proposals-real-llm.mjs,增量 vs 全量 token 对比)
- MCP 远程工具(**逐 server 渐进注入**:各 server 连接落定即注入工具,坏 server 的 3 次连接重试不再拖累好 server;连接重试 3 次递增退避吸收上游瞬时 502/断连 + 握手 15s 降级 + **callTool 超时闸 60s**(`callTimeoutMs` 可调,3.6+;超时回灌自纠不断连))/ Verify 自检 opt-in(`createWriteBackCheck` + adversarial)/ `get_dom` opt-in / `inspect_env` 默认开 / actions 宿主动作(**两语义标记 4.20+**:`readsHostState` → action 旧结果随 notifyHostChange 置过期占位 + 页面断言门禁依据计入;`deferredWrite` → 零工具门禁事实清单注记「待用户确认后才生效」防提案后谎报完成 + **4.27 `sdk.resolveAction` 裁决回传**(名字键/'applied'|'discarded'+detail/同名字不同结局覆盖、相同重报幂等 false/严格罩 deferredWrite 名集;`actionNotice` 中间件并立 proposalNotice —— augmentPrompt 只读 + afterAgent 清空 = 下轮一次性段,4.18 S1;`action_resolved` 事件 + 留痕;switch/reset 清队列、mid-round 到达落下一轮);未标记零行为差;**run 抛错回执 toolError 结构化(ACTION_FAILED)+ debugLogs stage `action_failed` 留痕**(4.26.2,修前裸中文串 + 失败零记录 —— 4.26.1 同族);`params` 别名 `schema`(与 defineTool 同名同义,同给时 params 优先)) / SkillSpec.exec(一次性)vs tools(反复查询)勿双轨 / approval 一次性授权(`approval.remember` opt-in,4.26:确认条「允许并不再询问(本会话)」→ 会话级授权集免确认直通;`revokeApprovalGrants()` 撤销、switch/reset 清空、`inspect().approvals` 反射;拒绝/超时/abort 永不授权)/ Approval(挂起/收口双留痕 `approval_pending`/`approval_resolved` 2026-09-02,exportDiagnostics 可诊断「卡在等确认」;**4.28 收口外发只读事件 `approval_resolved`**:approval+RHC 两通道统一,载荷 `{toolName, approved, granted?, choice?截60, via:'user'|'timeout'|'abort'}`,不带 resolve/hold 防双重收口,grants 直通不产事件;`approval_request` 维持不外发;**注入遥测同版**:fetch_document+RAG 回执组装点扫描〔RAG 内容在子上下文,主循环中间件扫不到〕,命中 → debugLogs `suspected_injection` + `inspect().injectionSuspicions` 会话累计,只留痕不阻断、默认开无开关,DOM/数据槽读不在面;无响应自动拒,4.1+ 中间件级默认 30s:approval_request 事件带 `hold()`,响应方收到即调则不限等人;headless/send/batch/streaming:false 等无响应方路径 30s 自动拒 + `APPROVAL_AUTO_REJECTED` observable;`approval.timeoutMs` 覆盖,Infinity=关;humanConfirm 同口径;`actionNotice` 4.28 补进 PIN_SEGMENT_NAMES 与 proposalNotice 同族保活,两内联中间件收敛 `createOutcomeNoticeMiddleware` 工厂)/ Checkpoint 每轮存档 / Automation 预算 + `sdk.batch` / **图片输入 image-input-vision**(三入口 📎/拖/贴 + 压缩闸 ≤1568px/≤4 张/20MB;三分支:多模态主模型(modelCaps 查表或 `llm.vision:true`)直发 content parts / 纯文本 + `images.describe` 转述注入(图不直发)/ 都不配诚实拒绝;`images.upload` 原图换 URL;持久化 thumb+vfsRef 轻形态;详见 usage-guide §6.17)/ **方案确认留痕 `lastPlanConfirmation`**(RHC 带 options 的方案被点选 → `{at,summary,choice,viaOptions}` 记录;仅方案确认记录(允许/拒绝/无 options 不写);随 SessionSnapshot 持久化跨刷新存活;switch/reset 清除;ApprovalBar 上下文提示行不自动跳过;`inspect().planConfirmation` 反射;bulk-change-guard 已于 4.1.0 移除,详见 capabilities 段)
- **写后读回对数组位移免疫(4.30 数据丢失批,#4;评审跟进改逐条判定)**:一条写之后(含同一调用内)存在**成功的**位移写(删数组元素:`del` 或 `patch`/`patches` 里的 `remove`;或 `move`),且这条写自己的路径含数组下标(该段父容器是数组或此刻已不存在;record 的类数字键不算)→ 跳过它的逐路径读回判定(splice 前移使旧下标指向别的元素;误报「删除后读回仍有值」会诱导模型把前移的无辜元素再删);位移之后的写、路径不含下标的写照常判定;整体 schema 校验每次 check 只算一次、照常。写参数解析单一来源 = `readInvalidation.expandWriteOps`(stale-read 失效与 verify 共用,勿再写第三份 —— 此前 verify 自己那份不认 `patches` 里的 remove,旗舰批次照样误报)。回灌文案带观察事实 + 中性口径(「…删除后读回仍有值 —— 读回与预期不符(可能因数组位移或写入被拒),请先 read 核实后再决定是否重做」),不定性「疑似未生效」、不直接指示重做

### 持久化存储(4.34+ storage-backend-hardening)
- `StorageBackend` 可选 `ready?`/`meta?`/五方法 `signal?`;残缺对象后端抛 `TypeError`;`StorageConfig.opTimeoutMs`(默认 10000)、`flush(timeoutMs?)`、`SessionStore.getStatus?()`。
- 写失败可观察:非配额写失败/超时/meta/会话级/镜像失败发 `StorageEvent.write_failed{target:'primary'|'sync',kind,...}`(按 target+agent+session+kind 连续失败去重、成功复位);`createChatSdk` 写 debugLogs(stage `storage_write_failed`/`storage_degraded`/`storage_evicted`/`storage_quota`,启动期入 `initLogs` 缓冲)并外发 `SdkEvent{type:'storage',event}`(不外发 `flush`)。
- 写去重下沉 `SessionStore` 单层(每 fullKey 签名 len+hash;成功才更新;配额/失败不更新;load 播种;删除/淘汰/clearPrefix 清);`flush` 等 pending+in-flight 不重复提交;`deleteSession` 等在途先落定(有界)再 clearPrefix。
- 组合后端 `createSyncedBackend({primary,mirror,dbName?,fallbackRead?,fallbackTimeoutMs?,mirrorTimeoutMs?,onEvent?})`:本地优先、mirror 后台会话串行队列(轻量 op 元数据持久化于保留前缀 `v:1::__pg_sync__::<dbName>::state`、墓碑、显式删除镜像/淘汰只清本地保留远端备份、`listSessions` 只读本地、显式 `session.id`/`switchSession(id)` 可 fallback 恢复、primary 配额降级保留 mirror 队列);`sdk.flushStorage({sync?,timeoutMs?,syncTimeoutMs?})` 与 `inspect().storage`(backend/sync/degraded/pendingSync/lastError/lastErrorAt/lastSyncAt)。
- 不提供跨 key 事务/版本 CAS/多端合并/批量协议/多标签页同库并发写。

### 对话鲁棒性(详见 architecture.md §⑮)
- **三档错误模型**:recoverable 回灌自纠 / fatal emit+中断 / observable 记录;导出 `routeError`/`asAgentError`/`agentError`
- **格式自纠覆盖非法工具参数(fix-common-path-failures 1.1,#44)**:模型返回的 tool_call 参数不是合法 JSON 时 LangChain 放进 `message.invalid_tool_calls` —— 无合法调用 → 复用 `formatRetries` 预算(共用 `maxFormatRetries=2`)回灌「哪个调用、参数哪里不合法」重发,耗尽 emit observable `INVALID_TOOL_ARGS_EXHAUSTED` + 明确失败文案 + debugLogs `invalid_tool_args_exhausted` 收口,不无限重试;合法与非法并存 → 合法照常执行,非法调用补成同 id 的合成 tool_call(args `{}`,执行处见 `invalidCallInfo` 不真调工具)回 `ERROR: {error:"INVALID_TOOL_ARGS"}` 结构化结果(否则 ToolMessage 悬空,OpenAI/Anthropic 都 400);回灌前把那条空 AIMessage 清洗成说明性文本(OpenAI 会把 `additional_kwargs.tool_calls` 原样回放成悬空 tool_calls,Anthropic 空 text 块被拒)。**回灌消息统一走 `sdkFeedback()`**(标 `additional_kwargs.__pgSdkFeedback`,不进请求体;四处:非法参数 / DSML 文本 / 截断 / 思考耗尽),`gateChain` 定位用户最新指令时跳过带标记的消息、回落到真实用户消息 —— 修前回灌被当成指令:问句场景里自纠成功后仍被零工具门禁误判 ×2 + 假 `ZERO_TOOL_GATE_EXHAUSTED`。**清洗前移到零工具分支开头**:只要 `message.invalid_tool_calls` 非空就先把刚 push 的 AIMessage 换成说明性文本,排在截断 / 思考耗尽分支之前(被截断的参数同样落 `invalid_tool_calls`,兄弟分支 `continue` 时留下的原始调用同样会被回放悬空)。混合形态的合成调用**先发 `tool_call` 事件**再回结果(UI 有可见步骤;不发则并行时 error 结果按「同名 + running」退回匹配到合法调用的步骤上)。重试耗尽:`done` 的 `content` 是说明文案,useChat 的 `done` 分支在占位为空时把它写进占位(否则空 assistant 气泡不渲染、空消息落盘)。`inspect().gates.format_retry` 计数(DSML 文本自纠与非法参数共用)
- **Anthropic 实例路径整形(fix-common-path-failures 1.2,#45)**:`ensureAnthropicShaping` 探测兼容 `'anthropic'`(`@langchain/anthropic` 1.5.x `_llmType()` 实际返回值)与 `'chat-anthropic'`(旧版);**整形统一在 `createAgent` 入口执行**(`options.llm` 构造 + `agent.setLlm`;函数实现与说明在 `llm/constructLlm.ts`,`sdk/llmResolver.ts` 导入并再导出给摘要 / 标题 / 决策模型的直用路径)—— 主模型、预声明子 agent 自带的实例(`subagents[i].llm` / `createHtmlSubagent({ llm })`)、spawn 出去的子 agent 全覆盖(评审 P2-1:只补主模型两条路径时,子 agent 用另一个 Claude 实例、子栈一压缩,该委派此后每次模型调用都被拒);`createChatSdk` 层对 `mainLlm` / `setLlm` 的显式调用保留(幂等)。修前只认 `'chat-anthropic'` = 死代码。中部 system 转写为带 `〔系统注记〕` 的 user,不直达 provider
- 重试:网络/429/5xx 指数退避(maxRetries=2);4xx 与 abort 不重试;⚠️ **先排除 abort 再判 status**;abort 保留 partial;**retry-visibility(2026-09-09)**:内层 LangChain 客户端 `maxRetries` 恒 0(5 构造点 = constructLlm×2/proxyLlm×2/createAgent 兜底,SDK `withRetry` 独占重试,消除内外叠乘 9 次不可见重试;**边界:仅覆盖 SDK 构造路径 —— 集成方预构造 `BaseChatModel` 实例内层缺省 6 次(LangChain AsyncCaller `caller.maxRetries`;4.11.2 起装配期/setLlm 检测 >0 → warn + observable `LLM_INSTANCE_INNER_RETRIES`),实例不可改,`llmRetries` 只计外层**,排障时实例路径先看内层);body 阶段零 emit 瞬时错补递归重试(同 `_ctxRetry` 模式);重试/终败全进 debugLogs(stage `model_retry`/`model_call_failed`)+ `inspect().llmRetries`/`llmCallFailures` 会话累计 —— 网关断流不再表现为静默黑洞(环境故障 vs SDK 回归第一判据);**tool_call id 兜底回写 AIMessage(4.1+)**:provider 漏回 id 时兜底 id 同步写回 message.tool_calls(原只回填 ToolMessage → 下轮「无 id tool_call + 有 id ToolMessage」协议 400 单轮 fatal);**send/batch 落盘错误源分流(4.1+)**:store.flush 失败不再误归因 LLM fatal 触发 automation 重跑(PERSIST_FLUSH_FAILED 留痕放行,落盘交 debounce/pagehide 兜底);**send/batch 同 stream 刷新 vfs protectedRefs(4.1+)**(原只在 stream 注册 → 跨轮 LRU 淘汰被引用 large_results → vfs_read 404)
- **挂起有界收口三契约**:① 超时默认值表(approval 30s / MCP 15s / skills fetch 30s / 流停滞 `streamStallMs` 90s 抛 `StreamStalledError` 不重试;**stream 启动闸同阈值** —— `streamer.stream()` 等响应头阶段假死(fetch 默认无超时)时 stall 看门狗不覆盖,P1-7b 补;**启动闸同时受总时长上限约束(4.29.2)** —— `streamer.stream()` 的 Promise 要等首个 chunk 产出才 resolve,启动闸此前只在 `streamStallMs > 0` 时生效,关掉间隔看门狗只留总时长上限时首 chunk 前的黑洞流永挂;现取「间隔阈值 / 总时长上限」先到者并按其归因、超时后 abort 底层流请求(默认 90s / 1800s 配置行为不变);**completion 截断检测回灌(4.1+)** —— 空输出+零工具调用且 completion 达 4000+(或 stop_reason 'length')→ 单次回灌分步写入指引(实测:整页 HTML 塞进一次 write 参数撞 max_tokens → 子 agent 静默空收口 → 主 agent 无限重委派;`completion_truncated_retry` 留痕);**流总时长 `streamMaxDurationMs` 1800s(2026-08-28 抬升:100K+ 输出生成需 20min+,600s 掐死合法长生成;空转仍由 stall 90s 主防)** —— 空转帧黑洞兜底:keepalive 空转不断重置间隔计时(实测冻结 7min+ 无报错),绝对截止抛 `StreamMaxDurationError`(继承 408 不重试,重委派/重发自愈);**超时归因由收口约束决定(4.29.2)** —— 哪种错误在排定时器时就定死(race 时长=距截止剩余 → MaxDuration,否则 Stalled),不读点火时刻的时钟(sec-69 曾因回调重读时钟间歇误报);**集成方工具看门狗 `toolTimeoutMs` 120s(flow-robustness P0#1)** —— 只管集成方注入工具(defineTool/actions/skill 工厂/rag retriever 打 `__pgWatchdog` 标),永不 settle 时 recoverable 错误回灌不杀流;内置/MCP/委派(use_<id>/spawn_*)/conflict ask 挂起是设计内等待一律豁免;**approval/humanConfirm 无响应 30s(4.1+ 中间件级,响应方调事件 `hold()` 接管后不限时;approval.timeoutMs 覆盖/Infinity 关)**;**子 agent 单次委派总时长默认 1800s(2026-08-28 抬升对齐流总时长;subagent.timeoutMs 覆盖/0 关)**;**storage 逻辑操作超时 `opTimeoutMs` 默认 10s(4.34;commit/load/createSession/updateTitle/deleteSession/scan 共享截止+AbortSignal,0 关)+ flush 调用方等待上界 `flushTimeoutMs` 默认 5s(等待 pending+in-flight,不重复提交;超时先放行,in-flight 至 opTimeout 以 `write_failed{timeout:true}` 收口)+ 初始化 ready 5s;`sdk.flushStorage({sync?,timeoutMs?,syncTimeoutMs?})` / `inspect().storage`(4.34)**);② 兜底收口必留痕;③ `activeControllers` core 级,unmount/switchSession/resetSession 先 abort 全部在途流;**abort→冲突收口联动全入口**(stream/send/batch,flow-robustness P0#2):signal abort 时挂起的乐观锁冲突自动按 keep_external 收口(send 不再永不返回;conflictManager.set 另接受可选 signal race 兜底,按 id 比对防 ref 深代理);**挂起门禁期输入禁发(gate-pending,4.9.2)**:RHC/approval/冲突条挂起时内置 ChatInput 禁发送面 + `inputGateHint` 提示行(挂起期排队消息永不消费的死局消除;hold() 接管后不限时),停止按钮逃生口不受影响,正常在途流排队语义零变化,sendMessage API 语义不动;**宽度固有尺寸containment(2026-09-02)**:`.chat-dialog { contain: inline-size }` —— 消息宽内容(nowrap 表格/长单行)的 min-content 穿透滚动容器抬宿主 flex 项 min-width:auto 地板(实测 460→602 挤没相邻栏),contain 断固有尺寸链且不含 layout/paint 不建 containing block;**滚动层自带底色(闪白修复,2026-09-30 learning 实报)**:`.chat-main` / `.chat-scroll-viewport` 用 `background-color: inherit`(不写死 `var(--cs-bg)`,集成方改透明/换色时跟随)—— 此前三层(host/viewport/contents)全透明,整个可见底只由 4 层之上的 `.chat-dialog` 提供,滚动中合成层未光栅化时 checkerboard 无色可填 → 露浏览器底白(「上下滑动偶发闪白」);**勿当冗余优化掉**(`tests/browser/scrollbar.spec.ts` 已钉三层同色且非透明)。复现记录:自动化未能复现(Chromium 151 / Chrome 154 / dPR2 + 悬停扫动 共 ~1300 帧无亮帧,750 帧 rAF 采样背景恒定),属 raster/合成时序类的间歇现象
- **轮次中途 checkpoint 回退不丢本轮回复(fix-common-path-failures 1.4,#43)**:`restore_last_checkpoint` 在一轮进行中(自动 checkpoint 中间件在途 —— `inTurnManagers` WeakSet,beforeModel 置入 / afterAgent 移除)只替换「最近一条 user 消息之前」的历史:`splitRoundTail` 保留本轮提问与其后的流式占位对象(useChat 持有的 assistantMsg 引用),快照尾部重复的 user 消息去掉;不在轮次中(轮次结束后的一键回退)按现状整体替换。**skillStore 就绪(3.2,#8)**:`list/get/put/remove/clear` 先 `await ready`(修前默认 indexed 后端异步初始化,构造后立即 `list()` 调 `backend` 抛 TypeError 被吞 → 刷新后用户 skill 静默不恢复);`mount` 的恢复等待有 5s 上限(与会话存储 ready race 同口径,IDB 被锁不拖死 initDone);恢复改**合并**而非整体替换(评审 P2-5:`list()` 等就绪后,挂载未完成时 `addSkill` 加进内存的 skill 会被持久化列表覆盖;现同名以内存为准、其余补进来)
- **摘要缓存跟随历史重排(fix-common-path-failures 2.2,#42)**:摘要缓存原只记「覆盖了多少轮」,头部裁剪 / 编辑重跑后轮数重排,旧摘要被当成仍全覆盖 → 新滚入的轮次既不在摘要也不在近窗。现在三道保险:`createChatSdk.trimMemoryMessages` 在 splice 后调 `summarizationMw.notifyHistoryTrimmed(裁掉轮数)` 下调覆盖计数(减到 ≤0 丢弃);`trimGen` 让「启动于裁剪之前、裁剪之后才返回」的在飞后台摘要作废;缓存带被摘要各轮的签名 `keys`(`roundKey`:user 内容 + 各条助手回复的前 120 字),`compress` 用前先 `cacheCovers(older)` 逐位比对,对不上即丢弃 —— 历史被重排的路径不止头部裁剪一条(`editAndResend`、宿主直接改 `sdk.messages`),修前会把被编辑掉的旧时间线的 LLM 摘要当全覆盖复用
- **dom_edit 批内失败可回滚(fix-common-path-failures 3.3,#6)**:应用循环第 i 条失败时,已应用的改动入快照栈(回执如实说「前 i 条已生效并已入快照」)并触发 `onEdit`(debugLogs 留痕 + 页面读失效);第一条就失败则「页面无改动」、不入栈 —— 修前直接 return,批不入栈,回执却说可回滚,实际撤销的是上一批
- **界面状态三条(fix-common-path-failures 4.1–4.3)**:排队项随行保留图片与引用(useChat 内部 `queuedPayloads` 与 `queuedTasks` 按下标平行;`queuedTasks` 公共类型不变;✎ 编辑排队项经内部通道 `__pgQueuedPayload` 取回附件到输入区);SkillPanel 提交时取内容字符串快照(`getContent: () => content.value` 是表单草稿的活引用,紧接着的 resetForm 会把它清空);ImageLightbox 滚动锁以「是否加过锁」为准还原(原判断 `prevOverflow !== ''` 在宿主 body 无内联 overflow 时永不还原)
- **resetSession**(同步):abort + 收口冲突(keep_external)+ 重置全部内存态 + 新 sessionId;storage 关也完整执行
- **会话恢复提示 resumeNotice**(默认开,无开关):applySnapshot 灌入非空历史(autoResume/session.id/switchSession 三路径)→ markResumed → 恢复后首轮 system prompt 注入「数据可能已变(刷新回退未保存态),断言已完成前先核实」pin 段;一次性 afterAgent 清除(switchSession/resetSession reset 防残留);防「生成未保存→刷新恢复会话→『重新生成』直接答完毕」(editor 实测事故)
- **恢复读失败降级会话(4.30 数据丢失批,#35;评审跟进补两种触发)**:初始化恢复(显式 session.id / autoResume)遇到**读失败** —— 快照读取抛错、存储就绪状态未落定(初始化 5s 超时放行的窗口内 `load` 被存储层明确拒绝,不再返回空快照)、已存记录损坏无法解析(WebStorage 后端经模块内部 `STRICT_GET` 区分「损坏」与「不存在」;`get` 本身仍按 P1-12 返回 undefined,写路径照常自愈)—— 一律换新随机 id 建降级会话,`SESSION_RESTORE_FAILED` 事件 context 带请求 id(可得时)+ 实际 id,**并进 debugLogs**(`stage:'session_restore_failed'`;初始化期 agent 未构造 → 先缓冲、agent 建好后补写);原会话数据不动,存储恢复后 `switchSession(原 id)` 切回。读失败判定的收口在 `storage.ts` 的 `load`:未就绪窗口 `durablePending()` 抛错;`switchSession` 首次 load 抛错在改动任何状态前上抛 → 调用失败、当前会话不变(修前未就绪窗口内读走内存后端拿到 undefined → 以目标 id 建空会话,下一条消息覆盖原对话)。修前同 id 重建空会话,用户再发一条即整体覆盖原历史
- **shareContext**:同 id 复用 AgentCore;串行闸与在途流注册表 **core 级**;收口中止共享 core 全部在途流
- `onEvent`(构造时)/`sdk.hook`(运行时,返回取消函数);流式事件仅 stream 模式;`approval_request` 不外发;运行时重配置 `setTools`/`setLlm`/`setMemory`/`setSubagents`(infoTick 刷新);`dedupeTools` 后注册覆盖先者

## 关键约定与坑

### LangChain 消息字段名
`ToolMessage` 构造参数用 snake_case `tool_call_id`(非 camelCase),否则报 `400 missing field tool_call_id`。`call.id` 可能 undefined,需生成兜底 id。

### ChatOpenAI 参数
用 `apiKey`(非 `openAIApiKey`)、`model`(非 `modelName`),`baseUrl` 通过 `configuration.baseURL` 传入。**Anthropic baseUrl 必须绝对 URL**(相对路径 buildURL 抛 Invalid URL)。

### 库构建 external
`vite.config.ts`:`vue` 打包进 SDK;`zod` / `@langchain/*` external(peerDep);`marked`/`highlight.js`/`dompurify`/`overlayscrollbars` 打包进主包(headless 子路径不含)。dev 预构建:`optimizeDeps.include` 已预声明 MCP SDK 子路径,否则冷启动首次注入失败。

### 中间件生命周期
before 类正序、after 类逆序、wrap 类洋葱。新增能力做成**中间件或工具注入**,勿硬编码进 `createAgent`。afterAgent 必跑含早退路径(4.11.2 B5:try 边界在 runBeforeAgent 之后,compressInput 抛错/systemPrompt 超预算早退不再跳过中间件清理)

### 数据槽工具零桥接
工具函数体 `window` = 宿主页面主 window。改数据必经写工具(范围 + schema 校验 + 自动快照;乐观锁 opt-in:conflictWatchFields)。

### 测试流程

#### 1. 单元/集成自测(必跑,无 LLM 依赖)
```bash
npm test    # tsx 跑 src/core/__tests__/selftest.ts,4777 项断言
```
按模块拆分:`src/core/__tests__/modules/sec-NN.ts`(147 个模块)各导出 `run(ctx)`,runner 汇总;共享 `TestCtx` 在 `modules/_ctx.ts`。tsx 跑源码(不经构建),触不到 createChatSdk 顶层 API 作用域。**改任何核心模块后必跑**。

#### 2. 集成层 e2e(改 createChatSdk 顶层 API 后必跑)
```bash
npm run build && npm run test:e2e    # node 跑 dist 产物,1500 项
```
模块在 `tests/e2e/<module>.mjs`(46 个:systemprompt/dynamic-register/inspect/subagents/events/storage/exports/data-slots/presets/boundary/custom-injection/conflict/automation/llm-provider/focus/images/resources/agent-compression/headless-subpath/legacy-subpath/capability-packs/authorization-surface/hang-feedback/main-sub-isolation/session-integrity/context-economy/host-integration/mcp/diagnostics/instruction-adherence/thinking-mode/eval-toolkit/evidence-audit/stale-read-invalidation/auto-title/action-semantics/host-watch/proposals/full-stack/size-budget/memory-architecture/storage-sync),共享 stub 在 `tests/e2e/_helpers.mjs`(StubChatModel 在 `_stub-model.mjs`,响应队列驱动真 ReAct)。覆盖顶层 return 对象作用域。**改 createChatSdk 返回对象、AgentCore 接口、动态注册 API、默认提示词、新增导出/配置项后必跑**。

#### 2.5 浏览器 E2E(改 UI/ChatDialog/dataOps 后必跑)
```bash
npm run test:browser  # 204 项(+1 skipped);也可 /browser-test 斜杠命令。**并行分片(browser-test-sharding)**:`workers:4` + `fullyParallel:false`(spec 文件级分片、文件内保序,与串行行为一致;实测全量 ~1.4-1.6min)。禁依赖「预启动 dev server + 复用」(遗留旧 server optimizeDeps 失配 → 强制 reload 假性失败,§3.5 前科);**依赖变更后首跑遇批量 reload 型失败 → 重跑一次预热,不判回归**;单跑复跑用 `--grep`;时序敏感观察名单(queue/icons 净化/page-demo 流式占位)如现 flake 优先加大 delays 窗口而非上 retries
```
**原理**:`tests/browser/_helpers.ts` 的 `mockLlm()` 用 `page.route()` 拦截 LLM API 端点,按脚本返回 SSE 流,使 agent ReAct 循环确定性走完,不依赖真 LLM。**双协议**:同时拦截 OpenAI 兼容(`**/chat/completions`)与 Anthropic Messages API(`**/v1/messages`),各返对应格式 SSE,共享 script 计数。spec 按 demo 拆分(28 个:complex-demo / page-demo / quick-actions / images / icons / html-page-demo / render-check / customize-demo / i18n / human-confirm-demo / header-labels / session-transfer / rag-demo / queue / nested-demo / multi-agent-demo / quick-ask-demo / streaming-false / scrollbar / lifecycle / xss-sanitize / error-recovery / perf-stress / edit-resend / human-confirm(含 preview-fail 模式)/ docs-demo / proposals-demo / actions-demo;部分 spec 含动态生成用例,总数以实测为准,勿手工维护逐 spec 计数)。写新测试模板见 `.claude/skills/browser-e2e-testing/SKILL.md`。

#### 3. 浏览器手动验证(改 UI/示例后跑)
`npm run dev` 逐个 demo 验证(见目录结构 examples 清单;各 demo 侧重点见 `doc/usage-guide.md`)。

#### 3.5 真 LLM 场景回归(`npm run test:real`,统一入口)
**统一入口** `npm run test:real [套件] [场景号…]`(套件:`uispec` complex-demo 10 场景 / `rag` 四模式(C/D 两模式需 `.env` 的 `VITE_RAG_MCP_URL`;未配置时全量跑会在 rag 切模式处中断、后续套件不跑 —— 按套件分开跑,基线用小脚本做场景级合并)/ `parallel` 并行复验 / `docs-qa` docs-demo 页面问答 6 场景〔A10,4.18:划词引用锚点/整页概括/诚实不猜测/notifyHostChange 重读;4.19:作答车道 B/C〕;共享基建 `tests/runtime/_real-llm-lib.mjs`,新套件只写场景+checks);另有两类独立套件直接 `node tests/runtime/<名>.mjs`:`subtree-real-llm.mjs`(subtree/守卫/nudge 5 场景,?huge=1)/ `complex-ops-real-llm.mjs`(complex-demo 升级后调整/修改操作 6 场景:新建含委派/调序/层级/属性/聚焦纯代码/RAG ?rag=1;LLM 走 `VITE_ANTHROPIC_*` 组)/ `render-check-real-llm.mjs`(html-page-demo 坏 script 自纠 5 场景,2026-08-26 补验归档)/ `section-orchestrator-real-llm.mjs`(双臂 fixture `tests/runtime/fixtures/section-fixture.html`,?arm=grind|nudge,2026-08-26 补验归档)/ `image-input-real-llm.mjs`(images-demo 识图旁路 3 场景,describe 走 modelverse vision 经 vite 代理 /llm—— 浏览器直调 /v1/messages 因 CORS 失败;2026-08-26 补验归档;**注意 `loadReport` 的 only 过滤会把未跑场景从报告剔除,单跑前先备份报告**);**基线对比已机械化**:`--baseline-diff`(读现有报告秒回 diff,▲疑似回归/▼改善,阈值 token ±15% 且 ±2000 / toolCount ±3)/ `--baseline-update`(确认预期后采集,`tests/runtime/real-llm-baseline.json` 随代码提交)。报告 `_real-llm-*.json` gitignore,断点续跑传场景号。**方法论详见 `doc/real-llm-regression.md`**(idle 双条件判定/超时 dump 诊断/reload 诊断)。要点:idle 判定 = debugLogs 静默 90s + `getActiveSubagents()===0`(reasoning 不打日志,只看日志会误判);**跑前必重启 dev server**(遗留旧 vite server 的 optimizeDeps 状态过期 → 页面强制 reload → memory 后端会话清空,msgs 归零假性失败,3.11 排查烧 1h);**跑中禁并发 test:browser**;`.env` 无 key 自动 skip。headless 族(draft/trace/maliang,`tests/runtime/*-real-llm.ts`)不经统一入口,各自 `npm run test:*-real`。3.10/3.11 系列修复全部由真 LLM 复测驱动发现。

#### 4. 运行时手动验证(依赖 LLM/server)
子 agent 委派 / MCP / verify 自纠 / 真实 LLM 流式 / draft 真 LLM(`npm run test:draft-real`,无 key 自动 skip)。

#### 4.5 发布后临时安装深化验证(3.22.1 教训)
临时目录 `npm i page-agent-sdk@<ver>` 后**用 node 实际调用本次新增的关键导出**(不只 `require` 成功):3.22.0 的 `sanitizeMessageHtml` 就是在这步暴露「node 无 DOM 调用抛 TypeError」的(browser 测试全绿也挡不住 —— dompurify 无 window 非完整实例)。

#### 5. CDN 可达性验证(发布后)
```bash
curl -sL "https://esm.sh/page-agent-sdk@<version>" | head -20
curl -sL "https://esm.sh/page-agent-sdk@<version>/es2022/page-agent-sdk.mjs" -o /tmp/sdk.mjs
rg -o "createChatSdk|setData|systemPromptHelpers" /tmp/sdk.mjs | sort -u
```

#### 测试矩阵(改 X → 必跑 Y)
| 改动范围 | npm test | test:e2e | test:browser | demo | 真 LLM |
|---|---|---|---|---|---|
| 核心模块(dataOps/vfs/中间件/存储) | ✅ | — | 改 dataOps/确认流程时 | 对应 demo | — |
| createChatSdk 顶层 API / AgentCore / 导出 | ✅ | ✅ | — | dynamic-demo | — |
| UI 组件(ChatDialog/DebugDrawer) | — | — | ✅ | ✅ | — |
| 子 agent / MCP / verify | ✅ 逻辑层 | — | — | 对应 demo | ✅ |
| 构建配置 | — | ✅(用 dist) | — | plain.html | — |

#### 新增功能测试同步约定(强制)
每新增功能/配置项/导出 API,**必须同步补测试**(同 commit),至少 1 条「正常工作」+ 1 条「边界/错误」。判定:selftest = 底层纯函数/工具逻辑/中间件 hooks;e2e = 顶层返回对象方法/AgentCore/新 capabilities/新导出/inspect 反射。命名以 `✓` 开头写「功能名 → 预期行为」。**计数同步**:更新本文件断言计数(4777/1500/204)与 README 中英文;`node scripts/check-test-counts.mjs` 静态对账(各文件声明计数互相一致),发布前 `--run` 实跑取真值。自检:`npm test && npm run build && npm run test:e2e` 三绿方可提交。

#### 发布前必跑顺序
`npm run build` → `npm test` → `npm run test:e2e` → `npm run test:browser` → `npm run test:exports`(types 与 src 导出对齐)→ `npm run test:types`(对外 types 对齐;**src 真错门禁**:`npx tsc -p tsconfig.json --noEmit 2>&1 | grep 'error TS' | grep -v __tests__ | grep -v examples/` 须为空)→ `npm run test:types-alignment`(d.ts↔src 双向互判,含 E1 的 Same 互赋值签名断言)→ `npm run test:types-novue`(无 vue 项目解析探针:paths 哨兵阻断,E2)→ `npm run test:size`(体积阈值 + **文档体积数字对账**:漂移先 `node tests/size-check.mjs --write-docs` 一键写回)→ `node scripts/check-test-counts.mjs`(三计数+README 徽章+CHANGELOG 对账;漂移即红)→ `npm pack --dry-run`(核对不含 `.env`/`src`/`examples`/笔记)→ 版本 bump → publish → CDN 验证

## SDK 用法
```ts
import { createChatSdk, defineTool, defineSkill, type Middleware } from 'page-agent-sdk'
createChatSdk({
  container: '#root', llm: { apiKey, baseUrl, model },   // 或 provider:'anthropic'
  systemPrompt: '...', data: { schema, bind, description? },
  augmentSystem: ({ state, data }) => '...',              // 动态注入业务补充段(每轮调)
  tools: [...], skills: [...], memory: '...',
  contextPreset: 'auto', subagents: [createHtmlSubagent({ writablePaths: ['components'] })],
  capabilities: { verify: true }, verify: { maxAttempts: 2 },
  approval: { tools: ['write'] }, checkpoint: true, middleware: [...],
  dialog: { theme: 'dark', icons: { header: '🦈' } },        // 主题(dark 默认)+ 图标(见 DialogIcons;支持 HTML 片段净化)
  i18n: { locale: 'en-US', messages: { statusDone: '<b style="color:#10b981">Done ✓</b>' } },  // 国际化配置组(顶层 3.22+):locale 切语言 + messages 键级覆盖(富文本位支持行内 HTML 净化)
  images: { upload?, describe?, describeTimeoutMs? },  // 图片输入:多模态主模型直发(llm.vision 声明/查表)/纯文本模型 describe 转述旁路(见 usage-guide §6.17)
}).mount()
// 运行时动态重配置:setTools/addTool/removeTool · setLlm · setMemory · setSubagents
```
- **capabilities**:默认开 `dataOps`/`fetch`/`planning`/`skills`/`vfs`/`summarization`/`memory`/`subagent`/`focus`/`workingMemory`/`missionAnchor`/`contextInspector`/`inspectEnv`;opt-in `verify`/`domInspect`(get_dom/read_page 常驻 + dom_search/dom_info 经 dom-inspect skill 按需注入)/`domEdit`(dom_edit+dom_restore,requires domInspect)/`automation`/`agentCompression`/`draftWrite`。**`tracing`/`skillHostScript`/`preferences`/`bulkGuard` 已于 4.1.0 随 round2 移除**(残键静默忽略;skillHostScript 的 `exec.context:'host'` 残值落 sandbox 执行 = 宿主全权降级沙箱语义反转,CHANGELOG 明示;`todoDeps` 已撤除,残键静默忽略零影响)
- **预设**(`presets`):`pageBuilder`(3.9+ 仅场景化身份 prompt;HTML 子 agent 由装配期自动装配,preset 不再自带)/ `researcher` / `minimal`,spread 进 `createChatSdk`
- **headless**(`ui: false`):不渲染内置对话框,用 `sdk.messages` + `send`/`stream` 自建 UI。**精简子路径** `page-agent-sdk/headless`(纯核心,ESM ~950KB vs 主包 ~1.4MB)。headless 持久化:`sdk.stream` 不自动落盘,每轮后手动 `sdk.afterRound()`,需要确认落盘再 `await sdk.flushStorage()`(`send` 自动)。headless 调试复用内置 `DebugDrawer`(纯 props:`logs=sdk.debugLogs`/`getInfo`/`infoTick`/`getSkillContent`,可选 `exportDiagnostics` 一键诊断报告,缺省降级本地聚合)。**debugLogs 单条体积守卫(4.11.2 B7)**:`log()`/`pushLog()` chokepoint 单条序列化 ≤8KB(字符串字段超 1200 保前缀 1000 + 截断标记;海量字段整体 `__truncated`;环安全)—— 修前 300 条 FIFO 但单条字节无界,大 read 结果/整页 HTML args 单条可数 MB。**诊断导出**(3.29):`sdk.exportDiagnostics()` 聚合 debugLogs/messages/inspect/usage/dataSummary 为 JSON(隐私收口:不 dump bind/剥 schema/url 凭据打码/6MB 总长闸;日志侧受单条守卫同源截断),DebugDrawer 💾 按钮一键下载 JSON 文件(3.36.1 起原复制改下载,大日志 clipboard 易截断)
- **UI 模块可复用**:`ChatDialog` / `MessageContent` / `CodePreview` / `DebugDrawer` / `SkillPanel` + `useChat` 均从入口导出。`inspect()` 的 `AgentInfo` 含每工具 `source`/mcp/上下文构成等。框架无关集成见 `demo/plain.html`

## 编码规范
- `<script setup lang="ts">`,Composition API;注释用中文,只解释非显而易见处
- 新增 composable/组件/工具在 `src/index.ts` 导出并同步 `types/index.d.ts`(headless 子集同步 `types/headless.d.ts`)
- **d.ts 类型面纪律(E 批 API 面收口 4.13.0)**:① `Middleware`/`HarnessState`/五工厂(`createAgent`/`createSubagentMiddleware`/`resolveContextOptions`/`createVfs`/`useChat`)等已是**真实签名投射** —— 新增钩子/字段必须同步投射,`npm run test:types-alignment` 的 Same 互赋值 + keyof 双向断言会红;② 两个 d.ts 用**内联 vue 桩**(`Ref`/`InjectionKey`/`DefineComponent`,文件头部),**严禁回退 `import 'vue'`**(exports-consistency 静态 grep + `test:types-novue` 哨兵探针双看守);③ 新增非 UI 导出必须**主包与 headless 双侧**同加(exports-consistency 第三向断言:UI 白名单外零容忍);④ `SubagentOptions` = createSubagentMiddleware 选项(spawn 运行时覆盖参数是 spawn 工具 zod args,勿再造同名异物类型)
- **工具成败只读 `outcome`(structure-tool-outcomes)**:`ToolExecResult.outcome`(`{ ok, code?, written? }`) 是工具调用成败的唯一真相源 —— 归一点 = 中间件洋葱每层 + 执行器收口(`ensureToolOutcome`:显式上报优先,缺省按 `status === 'error'` 或 `ERROR:` 前缀派生并取错误码;抛错/超时/工具不存在带码 `TOOL_ERROR`/`TOOL_TIMEOUT`/`TOOL_NOT_FOUND`),`written` 仅写工具上报(dataOps 成功 true;dryRun / 冲突保留外部 / no-op 删除 false),未上报的写工具按 ok 推定。**禁止对 content 做前缀/子串/关键词匹配判成败**(verify 经 ToolMessage `additional_kwargs.__pgOutcome` 读 outcome);内置工具业务失败走 `toolError()`(带码结构)或 `toolErrorText()`(裸文案迁移出口,既有文本逐字冻结,勿手拼 `'ERROR: '`);需要精确上报用 `withToolOutcome()`(挂 `__pgToolOutcome` 键的 String 对象,`coreExecTool` 解包,直接 invoke 的调用方仍按字符串用)
- **工具效果描述单一真相源(enforce-write-authorization)**:`harness/toolEffect.ts` 的 `describeToolEffect(tool, args)` 返回 `{kind, scopes, whole, domain}`(domain: data/vfs/resource/dom)—— 读写类别与触及路径由工具定义点 `annotateToolEffect(tool, BUILTIN_TOOL_EFFECTS[name])` 声明(条件写用 kind 函数,如 eval_script 仅 transform 写;读工具也标注),通用提取器 `extractEffectScopes` 是**唯一一份**路径提取(四种 jsonPath + move 目标 + `path`);**守卫(permissions / 聚焦 strict / componentLock 写与代码字段守卫 / subagent `writablePaths` / writeGate)只经它取效果,禁止各自从 args 提取路径或重读写标注**(`rg "writeCapable' in|a\.jsonPath"` 零命中);`writeCapable` 保留为集成方兼容入口(内部折算 kind);vfs/dom/资源按 domain 分流。permissions 写按实际触达面(整体 set/merge 键路径枚举 ≤8 层/4000 条超限保守拒、整体回退有写 deny 即拒、带路径回退按路径、resource_update 纳入),读侧 dataOps `readPolicy` 占位 `⟦denied:路径⟧` + 显式读被拒(子 agent 栈同受约束);`restore_data({path})` 支持带路径回退
- **模型可见文本跟随 `i18n.locale`(model-text-i18n,2026-12-28)**:`harness/modelText.ts` 的 `MODEL_TEXT` 是模型可见固定文本的单一目录(zh/en 模板 `{name}` 插值;`resolveModelLocale` 仅 `'en-US'` 切英文,其余 zh-CN;缺键回退 zh、未知占位保留)。覆盖工具 description(装配期 `localizeToolDescriptions` 在 createAgent 初始化/setTools 按 `tool.<name>.desc` 用 Proxy 覆盖 description —— 不改原对象,静态单例与多实例隔离,zh 零触碰)、usageHints 全部教学段与 token 提示、门禁/收口回灌(actionGate/todos/gateChain/approval 的 builder 接可选 locale)。locale 走内部扩展字段(createAgent options / subagent opts / usageHints 4th arg / approval opts,公共类型不变);子 agent 栈继承主 locale。英文门禁检测正则仍以中文表达为锚(英文指令的祈使/状态询问检测留待第二期)
- 改构建依赖同步 `vite.config.ts` 的 external/globals
- `.env` 的 `VITE_AI_SYSTEM_PROMPT` 写单行;**凭据只进 `.env`(gitignore),不进代码/仓库/文档**
- **新增功能必须同步补测试**(见「新增功能测试同步约定」),无测试不予合并/发布

## 项目 Skills 与 Commands

| 名称 | 位置 | 公开范围 | 用途 |
|---|---|---|---|
| `page-agent-sdk-integrate` | `skills/`(入 npm 包) | ✅ 公开分发 | 集成 SDK 进网页(选引入方式/声明 data/配 llm/挂载/事件/headless/排坑);含 `references/integration-prompt.md` 通用对接提示词模板 |
| `page-agent-sdk-release` | `.claude/skills/` | 🔒 维护者自用 | 发布新版本(bump→build→test→推 Gitee + 同步 GitHub 镜像→npm publish→验证) |
| `browser-e2e-testing` | `.claude/skills/` | 🔒 维护者自用 | Playwright 浏览器 E2E(mock LLM 原理/写新测试模板) |
| `openspec-*`(4 个) | `.claude/skills/` | 🔒 维护者自用 | OpenSpec 变更流程(propose/explore/apply/archive) |
| `/browser-e2e` `/browser-test` `/opsx:*` | `.claude/commands/` | 🔒 | 交互式浏览器探索 / 自动化回归门禁 / OpenSpec 命令 |

## 发布与引入

包名 `page-agent-sdk`(`package.json` 已配 `exports`/`files`/`peerDependencies`/`unpkg`/`jsdelivr`)。三种引入:npm / CDN·ESM(esm.sh)/ CDN·IIFE(unpkg 单文件)。

### 双远程仓库(Gitee 主 + GitHub 镜像)
| remote | 定位 |
|---|---|
| `origin`(gitee chat-agent) | 📦 主远程(develop 细粒度 commit + master 发布 commit) |
| `github`(github.com/wuhao870623/page-agent-sdk) | GitHub 镜像,不经发布脚本,手动同步(命令见下) |

> 历史变迁:GitHub 通道 2026-09-28 曾停用(原 `whyymj` GitHub 账号不可登录,旧仓库 `whyymj/page-agent-sdk` 公开只读);2026-11-26 在 `wuhao870623` 账号下重建仓库恢复。**SSH 认证**:本机 `~/.ssh/id_ed25519_github` 绑定 `wuhao870623` 账号(注意与 npm/Gitee 的 `whyymj` 不是同一账号);代理环境下 SSH 22 端口偶发 `Connection closed`,重试即可。`scripts/publish.sh` 仍只推 Gitee —— 发布后手动补推 GitHub(`develop` 已被脚本重建,须强推):`git push github master && git push --force-with-lease github develop`。**链接归属**:`README.md`/`README.zh-CN.md` 的全部仓库链接与 `package.json` 的 `homepage`/`repository`/`bugs` 指向 `wuhao870623`;CHANGELOG 内历史条目的旧链接保持原样(当时的事实记录,旧仓库公开可达)。

**分支工作流**:日常开发在 `develop`(细粒度提交,`git push origin develop`,需要时 `git push github develop` 同步镜像);**master 只在发布时动**,且**两端默认分支都是 master** —— 仓库首页 README、npm 页面的 README 与侧栏链接只在发布时更新。发布时 `./scripts/publish.sh "release x.x.x: 总结"`(master 上 `merge --squash develop` 总结成一个发布 commit → 推 Gitee → 手动补推 GitHub)。个人笔记 `doc/待确认问题.md` 在 `.gitignore`,不进 git。

### npm 发布约定
- **账号**:`whyymj`(已开 2FA;**禁止在文档/仓库/聊天记录中留存密码或 token 明文**;凭据只存本机 user 级 `~/.npmrc`)
- **registry 陷阱**:本机默认 registry 是公司私有源;`package.json` 的 `publishConfig.registry` 已锁官方 npm;但 `npm login`/`whoami`/`view` 需显式 `--registry=https://registry.npmjs.org/`
- **2FA**:用 **Automation Access Token**(npmjs.com → Access Tokens → Classic → Automation),写入 `~/.npmrc`;用完即吊销
- **发布后验证**:`npm view page-agent-sdk version` + 临时目录 `npm i` 验证可装 + CDN 可达性

### 公共面变更纪律(semver,E4 API 面收口 2026-09-09)

**「公共面」枚举**(凡动以下任一项都要过本纪律;bump 前逐条自查):
1. 包导出**值**:工厂/函数/常量/类(`src/core/index.ts` + `index.headless.ts` 全集;exports-consistency 看守)
2. 包导出**类型**:`types/index.d.ts` / `types/headless.d.ts` 声明的 interface/type(含字段级:`Middleware` 钩子签名这类成员变化也是公共面变化,E1 判例:收紧 = minor,因只「显性化本就静默失效的代码」)
3. `ChatSdkOptions` 顶层配置项 + `capabilities` 开关 + 配置组字段(dialog/i18n/images/approval/subagent/…;types-alignment keyof 门禁看守)
4. 事件形状:`StreamEvent`/`SdkEvent` union 成员及字段
5. `inspect()`/`AgentInfo` 返回结构、`debugLogs` 条目结构(observable code 字符串亦然 —— 集成方按 code 分发)
6. 行为契约语义(非类型但集成方依赖):见下「语义反转」

**定级规则**(配合 checklist 第 3 步 bump):
- **新增**(加法,不破坏存量)= minor;**修复** = patch
- **移除/改名公共面任一项** = major;**收紧类型**(可选字段变必填、any 变具体)= minor(先例 4.13.0 Middleware);**放宽** = patch
- **语义反转**(行为意义颠倒而签名不变)= major。判例:4.1.0 `skillHostScript` 的 `exec.context:'host'` 残值落 sandbox 执行(宿主全权 → 沙箱),签名零变化但安全语义反转 —— 此形态最易漏网,**「移除才 breaking」的心智模型不够**,变更评审须显式问「现有传值的行为意义变了吗」
- **@deprecated 窗口**:计划移除的公共项,先在**前一 minor** 的 d.ts JSDoc 标 `@deprecated`(附替代方案),下一 major 才物理移除;残键静默忽略不算完成 deprecation(仍须 CHANGELOG 明示)

**「三版零调用」证据纪律**(下线能力/工具/配置的依据声明):
- 合法证据源 = **自家真 LLM 回归基线**(`tests/runtime/real-llm-baseline.json` 调用计数,`--baseline-diff` 可复核)+ **e2e 断言计数**(`tests/e2e/` 全绿 = 内部面无依赖)
- **不得声称第三方遥测/用户数据**(没有这数据源;写出来就是虚构)
- 声明模板:「真 LLM 基线连续 N 版 0 调用 + e2e 全绿(内部面零依赖)」;不满足就别下线,走 @deprecated 窗口

**依赖事实**:`@langchain/openai` 为**事实必需依赖**(三处静态 import:constructLlm/proxyLlm/createAgent 兜底),optional peer 化已评估**否决**(Anthropic-only 用户加载即崩 + esm.sh 路径断;详见 openspec/deferred.md 2026-09-09 登记条目)——文档表述勿写「可选依赖」。

### 发布 checklist(代码 → 文档 → git → npm)

> ⚠️ **发布触发约定**:不要在修 bug / 加功能后自动发布。每次 `git commit` 后**停下来询问用户「是否发布」**,由用户决定。仅在用户明确说「发布」/「publish」/「推上去」等时执行。

1. **develop 开发**:新功能/修 bug 在 `develop`(在 master 先 checkout);改 `src/` → 同步 `types/index.d.ts`(手动维护)→ `src/core/index.ts` 导出
2. **更新中英文文档**(同步勿漏单边):`README.md`(英)/`README.zh-CN.md`(中)/`doc/README.md`+`doc/README.en.md`/`doc/usage-guide.md`+`.en`/`CLAUDE.md`(内部);**`CHANGELOG.md` 补本次版本条目**(Keep a Changelog 风格,新版本段置 [Unreleased] 下;Added/Changed/Fixed/Removed 分类);**核对 `openspec/deferred.md`**(已实施归档的 change 从暂缓表移除/标 ✅,新增 deferred 残项登记,避免索引陈旧失真)
3. **bump**:`npm version patch|minor|major --no-git-tag-version`(定级先过「公共面变更纪律」自查;**package-lock.json 一并 commit**)
4. **门禁**:按「发布前必跑顺序」全绿
5. **提交**:`git add -A && git commit -m "feat/fix/docs: ..."`
6. **推远程**:`git checkout master` → `./scripts/publish.sh "release x.x.x: 一句话总结"`(要求工作区干净;只推 Gitee)→ 补推 GitHub 镜像 `git push github master && git push --force-with-lease github develop`(完成后切回 develop)
7. **发 npm**:`npm publish`
8. **验证**:`npm view` + 临时安装 + CDN 可达性(见测试流程 §5)

## OpenSpec 流程
变更走 `openspec/changes/<name>/`(openspec CLI 1.13+ 可用:`openspec new change <name>` 建目录,`openspec instructions <artifact> --change <name> --json` 取模板,`openspec validate <name> --strict` 校验;目录名**不带日期前缀** —— 新约定),artifacts = proposal/design/specs/tasks,索引在 `openspec/changes/README.md`,暂缓项在 `openspec/deferred.md`(每项带触发条件)。
