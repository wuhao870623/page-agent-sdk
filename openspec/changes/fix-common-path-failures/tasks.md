# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。12 条互不依赖,组内顺序自由;每条都是「先红后绿」。回归用例取自 `local/review-2026-12-23/repro/`(括号里标了来源),移植成直接驱动被测模块的用例。

## 1 · 模型调用健壮性

- [ ] 1.1 非法 JSON 的工具参数回灌自纠(#44,来源 `repro/agent-loop/repro.mts` R1):聚合时读 `invalid_tool_calls`,按设计 D1 复用格式自纠。验证:修前单轮空回复、零 error 事件、debugLogs 为空(红);修后模型收到回灌并继续;连续非法时按预算耗尽收口并留痕。
- [ ] 1.2 Anthropic 实例路径的整形生效(#45,来源 `repro/sdk-assembly/repro3.mts` P1):探测兼容两种返回值,主模型构造与 `setLlm` 两条路径都过整形(设计 D2)。验证:新增用例「实例路径与配置路径发给客户端的消息角色序列相同」;修前整形标记未打上(红),修后打上。
- [ ] 1.3 图片按张估 token(#41,来源 `repro/agent-loop/repro.mts` R3、`repro/context/repro.ts` T5):抽统一的占用估算,三处调用点改用(设计 D3)。验证:带图的 128K 窗口场景下工具结果不再被截(修前 2196 → 179 字符,红);纯文本历史的三处估算与此前逐一相同。
- [ ] 1.4 轮次中途回退不丢本轮回复(#43,来源 `repro/concurrency/repro.mts` R3):按设计 D4 只替换本轮之前的历史。验证:修后轮次结束时消息里有本轮回复、落盘也含;不在轮次中时回退行为与现状一致。

## 2 · 历史与缓存完整性

- [ ] 2.1 `diff_data` / `history_data` / `query_data` 对缺失值容错(#5,来源 `repro/dataops-write/r2-diff.ts`、`r2c.ts`、`r2b-pgleak.ts`):`safeStringify` 对 `undefined` 返回明确标记;差异的快照一侧过读取投影(设计 D6)。验证:新增 key、删除数组元素后的差异正常返回(修前抛 TypeError,红);快照里没有的路径返回明确提示;差异里不出现 `__pgId`。
- [ ] 2.2 摘要缓存跟随裁剪(#42,来源 `repro/context/repro-t1.ts`):按设计 D5 在裁剪时下调覆盖计数。验证:裁剪后第二次压缩,新滚入摘要的轮次能在输出里找到(修前缺失,红);无裁剪时缓存命中行为不变。

## 3 · 接入就绪

- [ ] 3.1 代理模式接入相对地址归一(#7,来源 `repro/security-build/proxy-llm-relative-baseurl.mts`):`createProxyLlm` 两种模式都走 `normalizeBaseUrl`。验证:修前两种模式都抛 `Invalid URL`、fetch 零调用(红);修后请求发往归一后的地址。
- [ ] 3.2 用户 skill 存储等就绪(#8,来源 `repro/persistence/repro-skillstore-race.mts`):后端的读、写、删都先等就绪。验证:`storage:false`、`local`、`session` 三种配置下挂载后 skill 列表都恢复(修前为空,红);挂载后立即创建不抛错,刷新后仍在。
- [ ] 3.3 `dom_edit` 批内失败可回滚(#6,来源 `repro/host-tools/r2-domedit-partial.mts`、`r2b-domedit-wrong-restore.mts`):按设计 D7 把已应用部分入栈、回执说实话、补留痕。验证:第二条失败后 `dom_restore` 回到本批之前(修前回滚的是上一批,红);`onEdit` 与 debugLogs 有记录。

## 4 · 对话状态一致性(界面三条走 browser E2E)

- [ ] 4.1 排队保留图片与引用(#9,来源 `repro/ui/02-queue-drops-images-quote.mts`):按设计 D8。验证:生成中带图入队,发出时消息带图(修前图片数 0,红);纯图入队不产生空消息。
- [ ] 4.2 新建 skill 当轮可读(#10,来源 `repro/ui/01-skill-panel-getcontent.mjs`)。验证:提交后立即加载读到提交的内容(修前为空,红);之后在表单里打新草稿不影响已保存的内容。
- [ ] 4.3 大图查看后恢复页面滚动(#11,来源 `repro/ui/05-lightbox-scroll-lock.mjs`)。验证:宿主 body 无内联 overflow 时,打开再关闭后可滚动(修前仍为 hidden,红);打开态下卸载同样还原。

## 5 · 文档、计数与门禁

- [ ] 5.1 `CHANGELOG.md`:Fixed 12 条(每条一句修前实测);计数箭头。`doc/usage-guide.md` 与 `.en.md`:如有「diff_data 用于对比增删」之类的说明,核对与现状一致;`createProxyLlm` 的示例保持相对地址(修后可用)。`CLAUDE.md`:对应契约句(格式自纠覆盖非法工具参数、图片 token 估算口径、检查点回退在轮次中的语义)。验证:中英文档同步。
- [ ] 5.2 评审报告标注:`local/review-2026-12-23/REPORT.md` 的 #5、#6、#7、#8、#9、#10、#11、#41、#42、#43、#44、#45 标注已修;`openspec/deferred.md` 更新 `deferred.md:578`(摘要缓存条目,评审判为定级偏低)。验证:`openspec validate fix-common-path-failures --strict` 通过。
- [ ] 5.3 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`(browser 套件独占跑)。验证:各命令退出码 0,计数与 CLAUDE.md 一致。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」询问用户是否发布;发 patch。
- 发布后归档:确认 `openspec archive` 把四个新 capability 落到 `openspec/specs/`,并从 `openspec/changes/README.md` 移除条目。
