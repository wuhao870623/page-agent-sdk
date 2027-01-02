# page-agent-sdk 功能矩阵(v5 配置面重写 · 任务 0.3)

## 口径

- **日期 / 基线**:2026-12-31 建立(`develop` @ `846f3f1`);2027-01-02 更新到 `develop` @ `1af9ad1` + 5.0 阶段 1(分支 `v5`),包版本 4.35.0。v5 工具产物(`sec-154.ts` 迁移映射自测、`sec-155.ts` 归一化自测、`tests/parity/`)不是功能用例,不计入。
- **「有用例」的判定**:文件存在,且打开核对过断言文案 / 用例名与功能格内容对得上。只按文件名猜的一律不填。
- **四列含义**:
  - `selftest` = `src/core/__tests__/modules/sec-NN.ts`(tsx 跑源码;断言写法 `assert(cond, msg)`)
  - `e2e` = `tests/e2e/<name>.mjs`(node 跑 dist;StubChatModel 驱动真 ReAct)
  - `browser` = `tests/browser/<demo>.spec.ts`(Playwright + mock LLM 双协议)
  - `runtime` = `tests/runtime/*-real-llm.mjs|ts`(真 LLM,无 key 自动 skip)或 `examples/node/headless-node.mjs`
- **符号**:`—` 该层没有对应用例(单元层已够的不算缺口);`未找到` 四层都没有 → 进末尾缺口清单。单元格省略目录前缀;`·` 分隔多个文件。
- **用途**:v5 迁移后逐格核对 —— 每格都有用例且仍通过,才算「功能不减」。

---

## 一、dataOps

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| read(多路径 / fields 裁剪 / 分页 / 大文本摘要) | sec-01 · sec-71(深投影未声明不泄露)· sec-73(code 摘要)· sec-105(大子树摘要) | data-slots.mjs · stale-read-invalidation.mjs | page-demo(read 翻页)· complex-demo(fields 裁剪 / 800 组件分页 / 深路径) | uispec-real-llm · subtree-real-llm(窄读→改写) | — |
| write 四意图 set / patch / patches / del | sec-01 · sec-02(edit set/merge/remove)· sec-92(path 级局部校验)· sec-142(patches 位移)· sec-145(终值覆盖)· sec-23(merge 原型污染) | data-slots.mjs · stale-read-invalidation.mjs(del) | page-demo · complex-demo(patches 原子 / 跨组件批量)· nested-demo · error-recovery(SCHEMA_INVALID 自纠) | uispec-real-llm · complex-ops-real-llm(调序 / 改层级 / 改属性) | — |
| 分块 append(数组 push / 字符串尾接 / 同批 set+append) | sec-02(尾接 / 多 append / 不双写)· sec-145 | — | — | — | 仅单元层锁定;e2e / browser 无专项(G3) |
| move op(数组重排 / 跨数组原子) | sec-142 · sec-143 · sec-145(moveByPath 位移)· sec-148(move 目标授权)· sec-99 | — | page-demo(move 移进 children)· complex-demo(move op 数组重排) | complex-ops-real-llm(调换顺序) | — |
| 快照与回退 restore_data / history_data | sec-01 · sec-02 · sec-122(restore 裁决校验)· sec-59(选择性回退 freeze 保留) | stale-read-invalidation.mjs(del 不引用) | complex-demo(restore_data 免参回退)· nested-demo(↩ 回退) | — | — |
| 乐观锁与冲突裁决(WatchFields / resolveConflict / conflictPolicy / 并发互锁 / abort→keep_external) | sec-26 · sec-88 · sec-86(baseline-guard)· sec-32 · sec-109(C 形态互锁)· sec-122 | conflict.mjs(8 组)· hang-feedback.mjs(P0#2 abort 联动)· automation.mjs(无人值守 overwrite) | **未找到**(冲突条 ConflictBar UI) | modes-real-llm(人工并发 keep_external) | G1:浏览器层无人操作过冲突条 |
| query_data / search_data / eval_script / draft_* | sec-01 · sec-22(树查询)· sec-149(REGEX_TOO_COMPLEX)· sec-116(eval 尾返回)· sec-41(draft) | stale-read-invalidation.mjs(query/search 失效) | page-demo(eval_script 重渲染)· complex-demo(query_data 定位闭环) | draft-real-llm.ts | — |

## 二、焦点

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 焦点 API / 工具 / 持久化 / 子 agent 继承 / __pgId 锚 | sec-54 · sec-56 · sec-57(持久化往返) | focus.mjs(6 组:API / 持久化 / focus_change / 子继承 / 清焦点) | page-demo(两步拾取 / chip / PATH_DENIED)· complex-demo(multi / 越界自纠 / resetSession 清焦点)· customize-demo · html-page-demo(聚焦精修)· queue(排队带焦点) | complex-ops-real-llm(聚焦改纯代码) | — |

## 三、记忆与规划

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| memory 长期记忆(setMemory / 异步求值 / PIN 保活) | sec-07 · sec-08(applyUpdate)· sec-151(D PIN / F 异步代次) | memory-architecture.mjs(6 组)· custom-injection.mjs · inspect.mjs | rag-demo(场景 1/2 memory 异步注入)· memory-sync-demo | — | — |
| workingMemory(locatedPaths / lastHashes) | sec-38 · sec-151(B) | — | — | — | 仅单元层;e2e / browser 无专项(G4) |
| 长短期记忆链路完整性(切换往返 / 摘要缓存边界) | sec-151 | memory-architecture.mjs · session-integrity.mjs(摘要缓存) | memory-sync-demo | — | — |
| mission 锚定 / todos(write_todos / update_todo / 层级依赖) | sec-35 · sec-04 · sec-43 · sec-34 | automation.mjs(todos-tier 组)· instruction-adherence.mjs | page-demo(write_todos→update_todo 端到端)· complex-demo(mission capture pin) | — | — |

## 四、门禁

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 完结门禁(回灌 / 豁免 / 预算 ≤2) | sec-89 · sec-101 · sec-120 | instruction-adherence.mjs(6 组)· evidence-audit.mjs(A1 rider) | — | — | — |
| 零工具收尾门禁(事实清单 / 被拒委派 / declaresNoAction) | sec-95 | instruction-adherence.mjs(zero-tool-gate 组)· evidence-audit.mjs(writeCapable 不误伤) | — | — | — |
| evidence 审计门禁(A1 / A2 / 预算池) | sec-102 | evidence-audit.mjs(4 组) | — | — | — |
| 页面断言零依据门禁 | sec-130 | host-integration.mjs(S3 三组) | — | docs-qa-real-llm(诚实不猜测) | — |
| 状态询问门禁 | sec-95(detectStatusQuery 纯函数) | — | — | — | G2:其余四门禁都有 e2e,唯此没有 |
| 格式自纠(非法工具参数 / DSML / 空响应 / 截断回灌) | sec-46 · sec-25 · sec-146(1.1 非法参数回灌)· sec-13(feedback 拼接) | hang-feedback.mjs(DSML 泄漏剥离 / 空响应守卫 ×2) | — | — | — |
| 问句意图守卫(先答勿做) | sec-89 | instruction-adherence.mjs(问句守卫 ×2) | — | — | — |
| transitional / EXHAUSTED observable 三件 | sec-120 · sec-101 | — | — | — | — |
| 轮次 token 预算(roundTokenBudget) | sec-76 | context-economy.mjs | — | — | — |
| 过程性收口回灌(「我先看看…」即停) | — | hang-feedback.mjs(2 组) | — | — | — |

## 五、verify

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 写后读回 createWriteBackCheck(含数组位移免疫) | sec-18 · sec-143 | — | — | — | — |
| 自定义 check(beforeReturn 回灌)/ verify state | sec-14 · sec-13 | inspect.mjs(verify / maxAttempts / adversarial 反射) | — | — | — |
| 只开 capabilities.verify:true(不传 verify 对象;随包 skill 的写法) | — | inspect.mjs(构造不抛错 + 默认配置开启;2027-01-01 修复构造期崩溃后补) | — | — | 修前构造期抛 TypeError |
| adversarial 自检 | sec-19 | inspect.mjs(反射) | — | — | 行为仅单元层 |
| render-check 渲染级自检 | sec-104 | — | render-check.spec.ts(7:js-error / 异步拒绝 / 404 / 白屏 / CSP / 自纠闭环) | render-check-real-llm(5 场景) | — |
| HTML formatCheck / validate_code / note-gate | sec-72 | capability-packs.mjs(格式校验 / verify 门禁 / note-gate 运行时) | html-page-demo(未闭合标签自纠 / 工匠笔记) | render-check-real-llm(坏 script 自纠) | — |

## 六、人机确认

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| approval(挂起 / 拒绝 / 结构化预览 / approval_resolved 外发) | sec-15(留痕)· sec-118(previewWrite)· sec-140(outcomeNotice) | hang-feedback.mjs · events.mjs(approval_resolved)· authorization-surface.mjs(previewWrite ×2) | nested-demo(允许 / 拒绝)· complex-demo(delete_component 拒绝→批准;abort 清条)· human-confirm-demo(ApprovalBar old→new / refuse 预览) | — | — |
| approval 无响应自动拒 / hold() 接管 | sec-110 | hang-feedback.mjs(P1-1 征询无响应) | — | — | — |
| 一次性授权 remember / grants | sec-137 | — | human-confirm-demo(「允许并不再询问」×3) | — | e2e 无 |
| RHC 主动征询(options 点选 / lastPlanConfirmation) | sec-16 · sec-93 | session-integrity.mjs(plan-confirmation ×2)· hang-feedback.mjs(RHC 自动拒) | human-confirm-demo(征询→选方案→写前确认 ×2)· complex-demo(方向闸) | modes-real-llm(中位 RHC) | — |
| gate-pending 挂起期输入禁发 + 逃生口 | — | — | human-confirm-demo(死局修 / 停止逃生口) | — | — |
| 冲突条 ConflictBar(UI) | sec-26 / sec-88(API 层) | conflict.mjs(API 层) | **未找到** | — | G1(与一·乐观锁同一条) |

## 七、skills

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 声明 skills / defineSkill / tools 注入 | sec-05 · sec-11(allowedTools 白名单)· sec-150(A4 fixture) | custom-injection.mjs(skills + memory)· exports.mjs(htmlFragmentSkill 导出) | — | — | — |
| 用户 skill 持久化(SkillStore list/get/put/ready + 恢复合并) | sec-08 · sec-146 · sec-02(load_skill 三态) | — | common-path-failures(4.2 SkillPanel 新建当轮可读)· i18n(Skill 面板文案) | — | — |
| load_skill / exec(code/url 二选一 / 残值落沙箱) | sec-05 | — | complex-demo(page-tools / dom-inspect skill load) | — | — |
| 远程文档 skill(url) | sec-05(url 分支) | — | — | — | 执行面仅单元层;fetch_document 行为见二十三 |
| 内置 design 品味 skill | sec-115 | capability-packs.mjs(design 装配) | — | — | — |

## 八、VFS 与受保护资源

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| vfs 四池 / 工具读写 / vfs JSON 工具 | sec-03 · sec-33 | capability-packs.mjs(vfsWrite / allowedTools)· authorization-surface.mjs(子 vfs 解析) | — | — | — |
| 大结果外存 offload(passThrough / 截断 / 子 offload 落主池) | sec-02 · sec-33 | capability-packs.mjs(P1-15 子 offload) | — | — | — |
| LRU / maxBytes 淘汰 | sec-03(vfs maxBytes)· sec-152(SessionStore LRU) | — | — | — | — |
| 受保护资源 freeze / verbatim / resourcesPin | sec-58 · sec-59 · sec-60 · sec-61 · sec-78 | resources.mjs(4 工具 + 未配置不暴露) | complex-demo(precise-value freeze 占位符) | — | — |

## 九、proposals

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| read_content / propose_content(增量 ops / baseHash / 去重 / 裁决闭环 / 读通道故障) | sec-135(纯函数)· sec-138(CONTENT_READ_FAILED) | proposals.mjs(ReAct 全链 + 裁决) | proposals-demo(应用 / 放弃) | proposals-real-llm(8 场景:增量 / 陈旧基底 / 裁决告知) | — |

## 十、actions

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 声明 actions / params 校验 / readsHostState 旧结果失效 | sec-36 | action-semantics.mjs · custom-injection.mjs | complex-demo(publish action) | — | — |
| deferredWrite + resolveAction 裁决回传 / ACTION_FAILED | sec-139 | action-semantics.mjs(switchSession 清队列) | actions-demo(保存 / 放弃 / ACTION_FAILED) | — | — |

## 十一、MCP

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| client 握手 / 渐进注入 / 超时降级 / 故障隔离 / 恶意工具拒 | sec-12(extractText) | mcp.mjs(真 mock server 全链)· hang-feedback.mjs(P1-2 黑洞握手) | rag-demo(场景 4 D 模式 mock) | rag-demo-real-llm(C/D 需 VITE_RAG_MCP_URL)· complex-ops-real-llm(RAG) | C 模式(子 agent + MCP)browser 无(G8) |

## 十二、图片输入

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 纯函数域(压缩闸 ≤1568px / ≤4 张 / 20MB) | sec-85 | — | images.spec.ts(📎 / 粘贴 / 拖拽 / 20MB / 5→4) | — | — |
| 多模态直发 content parts | sec-85 | images.mjs(image_url 形态) | images.spec.ts(gpt-4.1 直发) | — | — |
| describe 旁路转述注入 | sec-85 | images.mjs | images.spec.ts(转述注入不直发)· common-path-failures(4.1 带图入队 ×2) | image-input-real-llm(3 场景) | — |
| images.upload 换 URL / dataUri 释放 | sec-85 | images.mjs | — | — | — |
| Lightbox 放大 / 滚动锁 | — | — | images.spec.ts(overlay)· common-path-failures(4.3 滚动锁)· complex-demo(?shot 缩略图 overlay) | — | — |

## 十三、DOM 与视觉

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| get_dom / read_page | sec-36(domToStructure) | quote.mjs(read_page)· host-integration.mjs | complex-demo(get_dom)· docs-demo(read_page 两轮 ReAct) | docs-qa-real-llm(整页概括) | — |
| dom_search / dom_info | sec-36 | — | complex-demo(dom-inspect skill) | — | e2e 无 |
| dom_edit / dom_restore(危险闸 / 净化 / 批内回滚 / 页面读失效) | sec-128 | dom-edit.mjs(4 组)· host-watch.mjs(dom_edit 落地失效) | docs-demo(highlight / restore / set_html 净化 / 危险闸) | — | — |
| take_screenshot(条件注入 / selector / 焦点取景) | sec-127 | screenshot.mjs | complex-demo(?shot=1 聚焦取景)· docs-demo(selector 截图 / 默认不装) | — | — |
| view_image | sec-127 · sec-147 | screenshot.mjs · full-stack.mjs(失效边界) | — | — | browser / runtime 零(G5) |
| 页面读失效 invalidatePageReads / hostReadsInvalidated | sec-129 | host-integration.mjs(S2 三组)· action-semantics.mjs | — | docs-qa-real-llm(宿主变更重读) | — |

## 十四、i18n

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 界面文案(locale / messages 键级覆盖 / 富文本净化) | sec-83 | — | i18n.spec.ts(5)· header-labels(英文标签) | — | — |
| 模型可见文本(工具描述 / usageHints / 门禁回灌 en) | sec-150 | model-text-i18n.mjs(装配 + 门禁 + 子栈) | i18n.spec.ts(默认 systemPrompt 英文) | — | — |

## 十五、storage

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 三种后端 memory / local / session + 自定义后端 | sec-08(encodeKey / estimateBytes)· sec-111(挂起 / 异常)· sec-152(opTimeout / ready) | storage.mjs(后端 stub / 对象配置 / 自定义 set 抛错) | — | — | — |
| 组合后端 createSyncedBackend(primary / mirror / write_failed) | sec-152 | storage-sync.mjs(启动事件 / hung mirror / pendingSync) | — | — | — |
| 服务端备份同步 createServerSyncStorage(信封 / CAS / 离线 / 恢复) | sec-153 | storage-server-backup-sync.mjs(45 断言:compareEnvelope 向量 / 空缓存恢复 / autoResume / 离线补推) | memory-sync-demo(4) | — | — |
| 缓存容量管理(LRU 90%→70% / 待推送保护 / 不写水印) | sec-153 | storage-server-backup-sync.mjs(仅 cacheBytes 反射) | — | — | 淘汰行为 e2e 无(G9) |
| switchSession / listSessions / deleteSession / shareContext | sec-52 · sec-125 | storage.mjs(12 组)· session-integrity.mjs(shareContext 串行闸)· focus.mjs | customize-demo(新建 / 切回)· streaming-false(在途流 switchSession) | — | — |
| autoResume / session.id | — | storage.mjs(指定 id)· storage-server-backup-sync.mjs(autoResume 选中服务端最近) | — | — | selftest 零命中(G6) |
| 会话恢复失败降级 SESSION_RESTORE_FAILED | — | storage.mjs · storage-sync.mjs | — | — | selftest 零命中(G6) |
| exportSession / importSession | — | storage.mjs(信封 / 副本语义 / 拒绝路径) | session-transfer(4) | — | selftest 零命中(G6) |
| resumeNotice | sec-91 | session-integrity.mjs | — | — | — |
| 写失败事件 write_failed / flushStorage | sec-152 · sec-111 | storage-sync.mjs · storage.mjs | — | — | — |

## 十六、automation 与 checkpoint

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 预算 BUDGET_EXCEEDED / budget 中间件装载 | sec-21(resolveCapabilities) | automation.mjs · context-economy.mjs | — | — | — |
| batch 任务隔离 / 断点续跑 / usage 累计 | — | automation.mjs(batch ×3 组) | — | — | — |
| 自动重试 maxAutoRetries / AUTO_RECOVER_RETRY | — | automation.mjs(致命错误恢复) | — | — | — |
| checkpoint 栈(save / restore / list) | sec-17 · sec-112(save 兜底)· sec-151(E onRestore) | boundary.mjs(空操作)· automation.mjs · storage.mjs(栈恢复) | nested-demo(↩ 回退) | — | — |
| 轮次中途 checkpoint 回退不丢本轮 | sec-146(1.4) | — | — | — | — |
| 无人值守组合(approval 自动拒 / conflict overwrite) | — | automation.mjs(2 组) | — | — | — |

## 十七、subagents

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 预声明 subagents → use_<id> / spawn_agent | sec-67 · sec-48(serialRunner)· sec-10(pool) | subagents.mjs(栈名)· capability-packs.mjs · main-sub-isolation.mjs(spawn_agents allSettled) | — | — | — |
| HTML 子 agent(code-as-data-asset / checkout-commit / __pgId) | sec-72 · sec-73 · sec-74 · sec-75 · sec-116 | capability-packs.mjs(use_html / verify 门禁) | html-page-demo(8)· page-demo(纯代码精修) | complex-ops-real-llm(新建 / 聚焦委派)· section-orchestrator-real-llm(双臂)· subtree-real-llm(nudge) | — |
| RAG 子 agent(createRagSubagent / contentTrust 围栏) | sec-67 · sec-140 | capability-packs.mjs(use_rag / contentTrust) | rag-demo(场景 3 use_rag 委派) | rag-demo-real-llm · complex-ops-real-llm(RAG) | — |
| 组件锁 COMPONENT_BUSY / 世代号 / keep_external 并发 | sec-77 | main-sub-isolation.mjs(S7 保底)· capability-packs.mjs | complex-demo(组件锁互斥 / 并行双 use_html ×2) | modes-real-llm · parallel-delegation-real.mjs | — |
| 并行委派互不干扰 | sec-144 | main-sub-isolation.mjs | complex-demo(思考流各归各 step) | — | — |
| 主×子协同隔离(per-scope 基线 / usage 回传 / timeoutMs) | sec-70 | main-sub-isolation.mjs(P1-13 / P1-17a / P1-17b) | — | — | — |
| 授权面 writablePaths / 自授剥离 | sec-44 · sec-78 | authorization-surface.mjs(8 组)· automation.mjs(subagent-writable) | page-demo(子 vfs_write 越界 PATH_DENIED) | — | — |
| thinkingMode 思考深度锁定 | sec-90 | thinking-mode.mjs | complex-demo(子 agent 思考块展开 / 思考计数) | — | — |
| 子 agent 观察层 inspect().subagent | sec-68 | inspect.mjs · capability-packs.mjs | — | — | — |
| 子 agent LLM 独立 / Anthropic 实例整形 | sec-90 | llm-provider.mjs(P2-1 子自带实例)· capability-packs.mjs | html-page-demo(剥 x-stainless 头) | — | — |
| 欠委派 nudge / read-before-write 守卫 | sec-107 · sec-106 · sec-94(measureWriteScale 写触达量纲) | main-sub-isolation.mjs(section-orchestrator 组) | — | subtree-real-llm(守卫拦截自纠)· section-orchestrator-real-llm | — |

## 十八、压缩与上下文

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| summarization(trimMemory / 模板摘要) | sec-24 · sec-55(context_length 错误判定) | inspect.mjs(contextPreset 反射)· session-integrity.mjs | — | — | — |
| agentCompression(决策 / inspect_context / compress) | sec-62 · sec-63 · sec-64 · sec-65 | agent-compression.mjs(11)· context-economy.mjs | — | — | — |
| 轮数模式 / 四档预设 resolveContextOptions | sec-21 | inspect.mjs(auto / complex)· custom-injection.mjs(maxMemoryRounds 可传) | — | — | — |
| 摘要缓存 / epoch / 历史重排签名 | sec-114 · sec-151(A) | session-integrity.mjs(P1#2 后台摘要落缓存) | — | — | — |
| analyzeContext / contextInspector | sec-50 | inspect.mjs(categories 快照) | — | — | — |
| 大子树摘要 / 三通道 | sec-105 | — | complex-demo(subtree-summary 标准链) | subtree-real-llm | — |
| schema 分层披露 | sec-37 | — | — | — | — |
| token 估算(modelCaps / wire 口径 / 图片成本 / scope token) | sec-20 · sec-50 · sec-82 | — | — | — | — |

## 十九、会话

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| switchSession / resetSession(含挂起中收口) | sec-52 · sec-125 | storage.mjs · focus.mjs · hang-feedback.mjs(edge ①)· session-integrity.mjs(P1-8 / P1-9 / A5) | customize-demo · streaming-false · complex-demo(resetSession 清焦点) | — | — |
| 标题生成 deriveTitle / autoTitle 迟到守卫 | sec-49 | auto-title.mjs(9)· storage.mjs(迟到守卫) | — | — | — |
| editAndResend / retry-regenerate | sec-136 · sec-141 | — | edit-resend(7)· docs-demo(刷新重生成保留引用) | — | — |
| 会话列表 / 历史切回 / 删除 | — | storage.mjs(sdk.sessions / deleteSession) | customize-demo(历史切回)· icons(空会话不堆积) | — | — |
| unmount / remount 生命周期 | — | boundary.mjs(unmount 后 inspect) | lifecycle(3)· streaming-false(unmount 中止) | — | — |

## 二十、导出子路径与入口

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 主入口导出全集 + types 对齐 | — | exports.mjs(22)· `tests/exports-consistency.mjs` · `tests/types-alignment.ts` · `tests/no-vue` | — | — | 对账脚本不计入四列,此处仅指路 |
| headless 子路径 / ui:false | — | headless-subpath.mjs(32) | customize-demo(自建对话框 / sdk.stream) | examples/node/headless-node.mjs(test:node-real) | — |
| legacy 子路径(es2017 全量) | — | legacy-subpath.mjs(13) | — | — | 仅产物符号对齐,无运行时行为用例 |
| presets(pageBuilder / researcher / minimal) | — | presets.mjs(4) | — | — | — |
| systemPrompt 默认 / 覆盖 / appendReliableWriteRules / 作答车道 | sec-31(promptBuilder) | systemprompt.mjs(7) | i18n(默认 prompt 英文) | — | — |
| llm provider / constructLlm / setLlm 契约 / Anthropic 整形 | sec-53 · sec-27 · sec-45 | llm-provider.mjs(11;真实类断言依赖 @langchain/anthropic 已装) | — | — | 条件覆盖(G12) |
| query 导出(jpEval / searchJson) | sec-22 · sec-30 · sec-31 | exports.mjs | — | — | — |
| storage 导出 | sec-152 · sec-153 | storage*.mjs ×3 | — | — | — |
| 动态重配置 setData / setTools / setLlm / setMemory / setSubagents | sec-29 | dynamic-register.mjs(4)· events.mjs · custom-injection.mjs | — | — | — |
| onEvent / sdk.hook / usage / reasoning_tokens | — | events.mjs(10 组) | — | — | — |
| dedupeTools 工具重名 | sec-47 | mcp.mjs(MCP 同名拒注入) | — | — | — |
| 体积预算 / 体积守卫 | — | size-budget.mjs(36)· `tests/size-check.mjs` | — | — | — |
| v4→v5 parity 基线对账 | sec-154(迁移映射)· sec-155(配置归一化:66 个键的落点与 4.x 默认值 + 下游直读静态门禁) | `tests/parity/parity.mjs`(golden-4.36.0;4.36.0 发布时从发布构建重采) | — | — | v5 工具产物与内部重构,不计入 |

## 二十一、宿主集成

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| notifyHostChange(页面读失效 / pin 段一次性 / 幂等) | sec-129 | host-integration.mjs(S2 三组)· action-semantics.mjs · full-stack.mjs | — | docs-qa-real-llm(宿主变更重读) | 手动 notify 的 browser 用例无(hostWatch 覆盖了同链路) |
| hostWatch 自动报案(hashchange / pushState / ignore / 服务端 no-op) | sec-134 | host-watch.mjs(4 组) | docs-demo(真 hashchange 自动报案) | — | pushState 路径仅 sec-134 单元 |
| 划词引用 quote / MessageQuote.anchor / pageContext | sec-126 · sec-131 | quote.mjs(21)· host-integration.mjs(S4 锚点) | docs-demo(引用 chip / 锚点 / 浮条 ×4 / pageContext)· quick-ask-demo | docs-qa-real-llm(划词引用带锚点) | — |
| augmentSystem 幂等注入 | sec-28 | dynamic-register.mjs(setData 后 systemPrompt 反映) | — | — | 幂等契约(同轮多调)无专项断言 |
| A8 能力门控(勿教不存在工具) | sec-132 | dom-edit.mjs · screenshot.mjs(usageHints 行) | docs-demo(默认非 shot 不装) | — | — |
| inspect_env / safeSerialize | sec-39 · sec-79 | — | — | — | — |

## 二十二、权限

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| permissions 写 deny / 读侧占位 / 路径回退 | sec-06 · sec-148 | authorization-surface.mjs(enforce-write-authorization 组) | — | — | — |
| writablePaths(子 agent 写面 / vfs 工作副本 / move 目标) | sec-44 · sec-148 | authorization-surface.mjs · automation.mjs | page-demo(子 vfs_write 越界)· html-page-demo(focus vfs 守卫) | — | — |
| path guard(__pg* 拒 / PATH_UNSAFE / 原型污染) | sec-02 · sec-23 · sec-74 | — | — | — | — |
| 子栈继承 approval / permissions | — | authorization-surface.mjs(P1-16 允许 / 拒绝) | — | — | — |

## 二十三、不可信输入边界

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| eval 沙箱(静态扫描 / 全局白名单 / 构造器遮蔽) | sec-79 · sec-149 | — | page-demo(拼接取名 / 白名单外 fetch 不可达 / 构造器链) | — | — |
| HTML 净化(共享白名单:Markdown / dom_edit / i18n / icons) | sec-51 · sec-128 | dom-edit.mjs | xss-sanitize(4)· docs-demo(set_html 净化 / 危险闸)· i18n(HTML 文案净化)· icons(HTML 图标净化) | — | — |
| UNTRUSTED 围栏 / 注入遥测 | sec-140 · sec-149 | — | — | — | — |
| 诊断打码(凭据键名 / URL sig) | sec-87 · sec-149 · sec-79 | diagnostics.mjs(14) | page-demo(💾 下载诊断 JSON) | — | — |
| fetch_document 限额 / 类型闸 / 流式上限 | sec-149 · sec-140 | —(exports / inspect 仅反射) | — | — | 行为仅单元层(G7) |
| search_data 正则嵌套量词拒绝 | sec-149 | — | — | — | — |

## 二十四、超时与鲁棒性

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| 流停滞 StreamStalledError / 启动闸 / 归因 | sec-69 · sec-80 · sec-104 | hang-feedback.mjs(启动闸 ×2,`streamStallMs` 0/400) | — | — | — |
| 流总时长 StreamMaxDurationError | sec-69 · sec-80 | hang-feedback.mjs(同上组) | — | — | — |
| 空响应守卫 EmptyLLMResponseError / 自动重试 | sec-69 · sec-146 | hang-feedback.mjs(空响应 ×2) | — | — | — |
| 集成方工具看门狗 toolTimeoutMs | sec-108 · sec-69 | hang-feedback.mjs(P0#1 ≈80ms 收口) | — | — | — |
| abort 联动(冲突 keep_external / approval 自动拒 / send 可中断 / 流注册表) | sec-09 · sec-108 · sec-110 · sec-137 · sec-15 | hang-feedback.mjs(P1-4 ×2 / P0#2)· events.mjs(via:'abort') | human-confirm-demo(挂起时停止)· edit-resend(生成中点编辑)· streaming-false(unmount 中止) | — | — |
| 网络重试 / 429 / 内层重试检测 | sec-09 · sec-121 | hang-feedback.mjs(空响应自动重试)· custom-injection.mjs(maxRetries 可传) | — | — | 429 退避无 e2e |
| MCP / approval / 子 agent 超时闸 | sec-108 · sec-110 | hang-feedback.mjs(P1-1 / P1-2)· main-sub-isolation.mjs(P1-17b / P1#4) | — | — | — |
| deepClone 环防御 / checkpoint save 兜底 | sec-112 | — | — | — | — |
| afterAgent 必跑(早退路径)/ compressInput 抛错传播 | sec-13 · sec-55 · sec-121 | — | — | — | — |
| tool_call id 兜底回写 | sec-146 | hang-feedback.mjs(P1#9) | — | — | — |
| tool-call-economy(错误即向导 / 同参重复) | sec-103 | — | — | — | — |
| 写成功判定 isSuccessfulWriteResult(dryRun / 抛错 / ERROR 回执都不算成功) | sec-98 | stale-read-invalidation.mjs | — | — | 过期读失效与零工具门禁的写判定基础 |
| 子 agent 默认总时长反射 | — | main-sub-isolation.mjs(P1#4) | — | — | — |
| 排队续跑 / 撤销 / 修改 / 带图带焦点 | sec-40 | — | queue(4)· common-path-failures(4.1 ×2) | — | — |
| useChat reset / switch 状态收口 | sec-52 · sec-136 | hang-feedback.mjs(edge ①) | lifecycle(3)· streaming-false | — | streaming-false 为 UI 层 |
| 中间件钩子序(before 正序 / after 逆序) | sec-13 · sec-08 | — | — | — | — |
| 并发池 runPool / 串行化 serialRunner | sec-10 · sec-48 | — | — | — | — |
| 写路径性能守卫 / perf 基准 | sec-123 | — | perf-stress(1) | — | `tests/perf/*.ts` 为手动基准 |
| UI 三条(排队带图 / SkillPanel 快照 / Lightbox 滚动锁) | sec-146 | — | common-path-failures(4.1–4.3) | — | — |

## 二十五、UI 与其他(补全「功能不减」)

| 功能格 | selftest | e2e | browser | 真实 LLM / runtime | 缺口与备注 |
|---|---|---|---|---|---|
| DebugDrawer(日志 / 配对卡 / 轮次分组 / 诊断下载) | sec-87 | diagnostics.mjs | page-demo(×4)· customize-demo | — | — |
| dialog.icons / headerLabels / toolStepView | sec-81 · sec-113 | — | icons(8)· header-labels(5)· page-demo(步骤映射 ×3) | — | — |
| quickActions / onDropElement / sessionTransfer 入口 | sec-117 | — | quick-actions(8)· session-transfer | — | — |
| 滚动条 / 宽度 containment / 滚动层底色 | — | — | scrollbar(3)· nested-demo(contain) | — | — |
| streaming:false 路径 | — | — | streaming-false(3) | — | — |
| multi-agent 切换 | — | — | multi-agent-demo(**仅抽屉层叠 1 条**) | — | 名不副实:切换本身零用例(G11) |
| theme / 宽内容 / 自定义高度 | — | — | page-demo(theme)· nested-demo · complex-demo(custom 高度)· html-page-demo(grid) | — | — |
| eval-toolkit 判定核 | sec-119 | eval-toolkit.mjs(6) | — | quality-compare-real-llm(质量对比) | — |
| proxyLlm 代理 / direct 生产闸 | sec-27 · sec-45 | — | — | — | — |
| chatContext provide/inject | sec-66 | — | — | — | — |
| 码良级任务 | — | — | — | maliang-real-llm.ts | 独立套件,无 key skip |
| page-demo 嵌套场景 | — | — | — | page-demo-real-llm.mjs | 独立套件 |

---

## 名不副实的用例(文件名 / 头注说覆盖 X,实际断言的不是 X)

1. `tests/browser/multi-agent-demo.spec.ts` —— 头注「多 agent 切换 + drawer 形态」,唯一 `test` 只断言抽屉 z-index 层叠(`elementFromPoint`);「切换」零断言。
2. `tests/e2e/automation.mjs` —— 14 个分组里「todos-tier」「subagent-writable」两组与 automation 无关(历史 Phase 归档混入);budget / batch / 自动恢复是真的。
3. `tests/e2e/subagents.mjs` —— 7 条断言只验中间件栈名(`middleware.includes('subagents')`),其中 3 条是 subagent+focus;委派行为全在 `capability-packs.mjs`。
4. `tests/browser/complex-demo.spec.ts` —— 用例名「调换组件顺序:patches 批量 set 交换(write 无 move op…)」断言了一个已过时的事实;同文件「同容器调序:write patch move op」证明 move op 存在。
5. `tests/browser/human-confirm-demo.spec.ts` —— 头注写「验证 conflictManager + humanConfirm + approval」,10 个用例无一触冲突(conflictManager 零覆盖)。
6. `sec-08.ts` —— 头注被 tsx 类型声明注释挡住,首断言是 middleware `applyUpdate`;实际 = 中间件钩子序 + memory applyUpdate + SessionStore 编码/估算 + SkillStore,与 vfs 无关(「vfs maxBytes 淘汰」在 sec-03)。

## 缺口清单(四层都没有,或某层明显该有却没有)

| # | 功能格 | 现状 | 建议 |
|---|---|---|---|
| G1 | 冲突条 ConflictBar UI | selftest / e2e 只到 `pendingConflict` / `resolveConflict` API 层;browser 零用例 | v5 迁移时补 1 条 browser:外部改 bind → write 挂起 → 条上点 overwrite |
| G2 | 状态询问门禁 | 仅 `sec-95` 的 `detectStatusQuery` 纯函数;完结 / 零工具 / evidence / 页面断言四个兄弟门禁都有 e2e | 补 1 条 e2e(「写到了哪里」→ 先答) |
| G3 | 分块 append(字符串尾接 / 同批 set+append) | 仅 selftest sec-02 / sec-145 | 可接受(4.9 批内形态靠差分门禁锁);e2e 可选 |
| G4 | workingMemory | 仅 selftest sec-38 / sec-151(B) | 补 1 条 e2e:压缩后 read 不重复(与 summarization 联动) |
| G5 | view_image | selftest sec-127 / sec-147 + e2e 装配 / 失效边界;browser / runtime 零 | 低优;真 LLM 套件可加「问第 N 张图」场景 |
| G6 | autoResume / SESSION_RESTORE_FAILED / exportSession-importSession | 三者 selftest 零命中,全在 e2e `storage*.mjs` | 反向缺口:v5 重写 selftest 时把这三条补进单元层 |
| G7 | fetch_document 行为(限额 / 类型闸 / 围栏) | 仅 selftest sec-140 / sec-149;e2e 只有 exports / inspect 反射 | 补 1 条 e2e(2MB 抛 FETCH_TOO_LARGE 回灌) |
| G8 | MCP C 模式(子 agent + MCP) | browser rag-demo 只有 B(场景 3)/ D(场景 4);C 模式仅 `rag-demo-real-llm.mjs`,需 `VITE_RAG_MCP_URL` | 可接受(需真实 MCP 服务) |
| G9 | 缓存容量 LRU 淘汰行为 | selftest sec-153 有;e2e `storage-server-backup-sync.mjs` 只反射 `cacheBytes` | 补 1 条 e2e(填满 → 淘汰到 ≤70%) |
| G10 | 流停滞 / 总时长 | e2e hang-feedback 有启动闸两组;browser 零 | 可接受(单元 + e2e 已覆盖归因) |
| G11 | multi-agent 切换 | 名不副实(见上)→ 实际零用例 | 改名或补切换断言 |
| G12 | Anthropic 真实类整形断言 | `llm-provider.mjs` 在 `@langchain/anthropic` 未装时 `assert(true, '⚠ 跳过')` | 条件覆盖;发布前确认 peer 已装 |
| G13 | 并行委派墙钟量化 | CLAUDE.md 自述「待环境」;`parallel-delegation-real.mjs` 需真 LLM | 低优 |

## 统计

- **功能格总数**:160(二十五张表按行计,不含表头;去掉了跨表重复的「轮次中途 checkpoint 回退」一行;2026-12-31 复核时补了「写成功判定」一行,并把 sec-94 并入欠委派一格 —— 148 个 selftest 模块至此全部有归属;2027-01-01 补「只开 capabilities.verify:true」一行)
- **各列覆盖数**(单元格非 `—` 且非 `未找到`;一格可同时计入多列):

| 列 | 覆盖格数 | 占比 |
|---|---|---|
| selftest | 134 | 84% |
| e2e | 113 | 72% |
| browser | 71 | 45% |
| 真实 LLM / runtime | 26 | 16% |

- **四层全空的格**:0(每格至少一层有用例)
- **「未找到」标记**:2 格(一·乐观锁与冲突裁决 / 六·冲突条 UI,同一缺口 G1,都在 browser 列)
- **缺口清单**:13 条 —— 建议补测 6 条(G1 / G2 / G4 / G7 / G9 / G11),反向缺口 1 条(G6:有 e2e 没 selftest),可接受 / 条件覆盖 6 条(G3 / G5 / G8 / G10 / G12 / G13)
- **名不副实**:6 条(见上节)
