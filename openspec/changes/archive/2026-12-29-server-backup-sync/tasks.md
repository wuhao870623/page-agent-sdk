# Tasks

> 约定:每任务完成即勾选;实施注记写任务行下。本 change 2026-12-29 立项(经三路评审与用户讨论修订),2026-12-29 实施完成(1.x–6.x/7.1 已勾选;7.2 发布准备待用户确认后处理)。目标版本 **4.35.0**(minor,5.0 之前);固定流程入口 `createServerSyncStorage`,无策略/超时/重试/fallbackRead/pull 公共配置;旧 `createSyncedBackend`/local-first 零变化。顺序 1→2→3→4→5→6→7;文档/示例/测试为主干必做项。

## 1 · 类型、信封纯函数与公共面

- [x] 1.1 新模块 `src/core/backends/syncEnvelope.ts`(纯函数,不依赖 DOM):`StorageEnvelope`、`VersionedResult`、`compareEnvelope`(`updatedAt > version > 墓碑优先 > writer` 表驱动)、`decodeEnvelope` 严格结构校验(`__pgSync===1` + 有限 `version/updatedAt` + 字符串 `writer` + 允许字段;不符按 legacy 裸值 v0/0;业务对象含 `__pgSync:1` 不误判)、`encode`、legacy 归一、保留键常量(`v:1::__pg_sync__::<dbName>::backup-state` 本地队列/水印、`::deletions` 远端水印)、内部默认常量(启动预算 1200ms/单远端操作 10000ms/push 80ms/退避 2.5s→30s);仅模块内导出供测试(不进包入口)。
- [x] 1.2 公共导出/类型:`createServerSyncStorage`(返回 `StorageConfig`)、`createHttpStorageBackend`、`ServerSyncStorageOptions`、`HttpStorageBackendOptions`、`StorageEnvelope`、`VersionedResult`、`StorageBackend.putIfNewer?`、`StorageStatus.{remoteAvailable?,lastPullAt?,syncConflicts?,cacheBytes?,cacheLimit?}`;`storage.ts` 增类型/可选方法(不改 `createSyncedBackend` 签名/行为);`src/core/index.ts`+`index.headless.ts` 导出;主/headless `types/*.d.ts` 同步(文件存储段；`StorageStatus` 新字段可选;JSDoc 写 wire v1/无新增公共配置项)。
- [x] 1.3 类型门禁补强:`tests/types.test-d.ts` 加新导出/字段;`tests/types-alignment.ts` 新增 storage 类型断言(`StorageConfig`/`StorageStatus`/`StorageBackend`/`CreateSyncedBackendOptions`/`LocalStorage...` 的 Same/keyof 双向,主+headless);`tests/exports-consistency.mjs` 同步。

## 2 · `serverSync.ts` 引擎(本地为主 + 服务端备份双向同步)

- [x] 2.1 独立引擎模块 `src/core/backends/serverSync.ts`(不改 local-first 路径;复用内部 `OpDeadline/runSerial/createBuiltinBackend` 等 helper、共享工具最小内部导出);`createServerSyncStorage` 解析 `server`(实例 / `baseUrl` / HTTP 选项)/`cache`(默认 `indexed`) / `dbName`(同时写返回 `StorageConfig.dbName`,校验不含 `::`/保留名);内置 cache 使用独立本地命名空间(IndexedDB DB/ localStorage 前缀带内部 sync-cache 标识)与 local-first primary 隔离;cache 初始化失败降级 memory 并留痕。
- [x] 2.2 启动 `ready`(有界、不等待推送):读取本地待推送队列/水印 → 单 deadline(1200ms 内部,覆盖远端 scan + 本地写)内 `pullAndMerge`(远端删除水印 + namespace scan;本地空缓存/新设备灌入服务端全部会话与记忆;远端新采纳、本地新保留并补队列、本地独有有效键(未被水印覆盖)补队列回传;本地写逐键 try/catch 配额错误跳过记 `lastError` 不中断)→ 仅 `schedulePush()` 后 resolve `true`(服务端失败/超时也 resolve,本地缓存启动;空缓存先空启动并保留重试);不 await 推送。
- [x] 2.3 写路径/队列/重试:本地 `set` 信封立即返回 + `version=max(本地,已知远端)+1` + `updatedAt=max(Date.now(),已知远端 updatedAt)` + 入队持久化 + 80ms 后台推送;`del` 墓碑信封;`clearPrefix` 本地清+删除水印入队;队列持久化失败更新 `lastError/lastErrorAt`+留痕;失败内部指数退避(2.5s→5s→10s→20s 上限 30s,成功复位);恢复重试执行 **pullAndMerge + pushPending**(双向);timer `unref?.()`;`clientId` 随机内部生成。
- [x] 2.4 推送/冲突/并发:`pushPending` single-flight(队列 FIFO、op 引用去重、移除按版本/时间不按 key 清空);`set/del` 有 `mirror.putIfNewer` 时走 CAS(`applied:true` 成功;`applied:false` 重读 current 比较采纳远端/保留队列),无 CAS 回退 `get→decode→compare→set`;远端更新采纳本地时条件写(重读本地再比较)并计 `syncConflicts`+debugLogs `storage_sync_conflict`、更新 `lastPullAt`;`pullAndMerge` 与本地写/推送共用一个 sync 互斥;`clearPrefix` 只合并上传删除水印(不依赖物理删远端旧条目;并发新写不被误删);远端缺失本地有效键回传前检查水印。
- [x] 2.5 删除水印与 SessionStore 控制面:远端水印保留键 `v:1::__pg_sync__::<dbName>::deletions`(信封/版本化 map,支持 CAS 或读合并写),本地水印状态;合并/回传/待推送按水印过滤并删除本地旧副本;`SyncedControl` server 语义:`strictGetter` 解包保留损坏检测、`setPrimaryOnly` 信封化不 bump 版本不入队、`loadFallback` 恒 no-op/undefined(不触发远端 fallback,`fallbackRead/fallbackTimeoutMs` 不适用)、`clearPrefixPrimaryOnly` 只清本地缓存不写水印不触远端、`degradePrimary` 降级内存、`isPrefixPending?(prefix)` 供淘汰保护、`dispose()` 清 retry/push timer/abort 在途/拒绝新调度;`SessionStore.dispose()` 调 control dispose;`maybeEvict` 跳过有待推送会话;`collectStatus` 显式合并新字段;`attachControl` 提前到 `await ready` 前(启动期失败事件可观察)或启动失败缓冲补发。
- [x] 2.6 `SessionStore` 路径核对:server-sync 下 `load/listSessions/deleteSession/updateTitle/save/commit/meta touch` 信封不泄漏(业务读到原始值)、损坏记录仍报错、LRU 淘汰只清本地、`listSessions` 合并后可见服务端会话、空缓存启动 `autoResume`/`session.id` 恢复;确认 local-first 路径逐项零变化。

- [x] 2.7 **前端缓存空间管理**:容量预算(`indexed` 默认 50MB/`local` 4MB/`memory` 不限,保留键不参与/不受淘汰);按 `lastAccessed` LRU 高水位 90%→低水位 70% 淘汰完整最旧空闲会话(仅本地缓存,不删服务端/不写水印/不入队列);保护含待推送/最近活跃会话/保留键;合并/写后 debounce 触发;配额 `QuotaExceededError` 先淘汰空闲缓存重试,仍失败逐键留痕不打断 ready/不丢 pending;超大单会话不缓存快照+在线按需读取/离线显式报错不覆盖;`StorageStatus.cacheBytes/cacheLimit` 统计 O(1);测试引用计数/配额/淘汰保护场景。

## 3 · 宿主 API 与 flush

- [x] 3.1 `flushStorage({sync:true})` 接入 server-sync:内部 `storage.ts` 增加控制面访问(如 `syncSessionStoreBackup(store, budgetMs)`/扩展 `storeSyncDrainers`),顺序固定「取消 push debounce → `store.flush(timeoutMs)` → `pullAndMerge + pushPending`」;总预算 `syncTimeoutMs`(默认 5000)有界;超时/失败留痕不 reject;成功后 `pendingSync=0`,拉取采纳更新时 `lastPullAt` 更新;local-first `flushStorage` 语义不变;`flushStorage` 签名/返回值不新增 `pull`。
- [x] 3.2 四处签名/JSDoc 同步:`createChatSdk.ts`(`AgentCore` 与返回对象)、`options.ts`、`types/index.d.ts`、`types/headless.d.ts`;`AgentInfo.storage` 注释补新可选字段;`StorageStatus` 字段口径写清(非 server-sync 省略;`lastError` 保留最近一次错误语义;`syncConflicts` 计数;`lastSyncAt` 远端写入/拉取成功时间)。

## 4 · HTTP 后端、服务端文件 CAS 与示例

- [x] 4.1 SDK 内置 `createHttpStorageBackend({ baseUrl, headers?, fetch? })`(`src/core/backends/httpBackend.ts`):实现五方法 + `putIfNewer`(契约 `GET /kv?key=`(404=undefined)、`PUT /kv`、`DELETE /kv?key=`、`POST /scan`、`POST /clear-prefix`;错误含状态/文案;AbortSignal 透传);导出/类型/测试;支持前端无缓存直连场景。
- [x] 4.2 `examples/node/server-file-storage.mjs` CAS:文件串行写链内 `PUT /kv { ifNewer:true }` 合法信封校验(非法 400)、按同一比较规则原子写(仅接受更新候选)、拒绝不写盘返回 `{ok:true,applied:false,current}`(current 归一化信封含 legacy v0)、非 `ifNewer` 保持 4.34 语义;`mutate` 条件返回不写盘;旧裸值/畸形/相等/墓碑/并发契约测试向量;注释更新 HTTP 契约与 CORS/无鉴权/单实例限制;Vite 插件/独立服务共用 handler。
- [x] 4.3 `examples/memory-sync-demo` 改用 SDK 正式入口:删除 `serverFirstBackend.ts`、`localKeyCache.ts`、`serverStorageBackend.ts`;`createServerSyncStorage({ server: { baseUrl:'/api/server-memory' } })`;去掉策略/模式下拉与重复 serverFirstStatus;保留长期记忆编辑/保存(`setMemory`+`flushStorage({sync:true})`)、服务端备份状态(`inspect().storage`:remoteAvailable/pendingSync/lastPullAt/lastError)、模拟服务端离线(围绕 SDK HTTP backend 的薄离线抛错包装)、立即同步(比较 `lastPullAt` 决定 reload)、清本地缓存并重载(按 cache 类型清 indexed/local,保留服务端;清缓存前若 pending 提示)、服务端文档查看(标注信封格式);旧原型缓存前缀/`local/server-memory.json` 清理提示;`window.__memorySyncDemo` 调试钩子同步。
- [x] 4.4 示例文档/导航:`examples/README.md`、根 `README.md`/`README.zh-CN.md` 示例表、`examples/_shared/DevNav.vue` 文案同步(服务端备份同步/本地缓存兜底/版本防覆盖);`local/` gitignore 保持。

## 5 · 文档同步(逐项交付)

- [x] 5.1 `doc/persistence-schema.md`:新增「服务端备份同步(本地≈内存/服务端≈硬盘)」章:版本信封/比较/严格解包、删除水印与墓碑、保留键布局、启动顺序(空缓存先服务端灌入再读)/读写/队列/退避/flushStorage 双向、CAS HTTP 契约与回退并发窗口、三形态选型表(无缓存直连/`cache:'memory'`/持久化缓存)、限制(时钟/混用/容量/全量 scan/水位 GC/服务端鉴权)、迁移(旧裸值/旧原型清理);更新 §1.3/1.4(含签名/`仍不提供` 行去掉 CAS 绝对表述)、§7 表、Q11/Q12、`594` LWW 限定。
- [x] 5.2 `doc/usage-guide.md` + `.en.md` §10:最小接入示例(`createServerSyncStorage({ server:{ baseUrl } })` / 自定义 StorageBackend)、无缓存直连 `createHttpStorageBackend`、cache 选型与 `memory` 代价、`flushStorage({sync:true})` 双向语义与 `inspect().storage` 新字段、`server-file-storage` 独立运行(Vite 插件/端口 3100/文件位置/CORS 无鉴权仅本地示例/生产替换 DB+CAS+鉴权)。
- [x] 5.3 `CLAUDE.md`(持久化/事件/超时/flushStorage 契约、e2e/browser 模块清单、测试计数)、`doc/architecture.md` §⑥/矩阵、`skills/page-agent-sdk-integrate/references/{api,advanced,options,integration-prompt}.md`(补 4.34 漏掉的 `createSyncedBackend`、新增入口/契约/限制/无缓存选型)。
- [x] 5.4 `CHANGELOG.md` `[Unreleased]` 4.35.0 条目(Added 公共面 + 文档/测试计数)、`openspec/changes/README.md` 索引;v5 规划两步同步:实施前更新 API 形状(`flush({sync})` 保留双向与 `StorageStatus` 新字段、`createServerSyncStorage` 保留);发布后更新基线计数/模块清单/`test-migration-map.md` 条目。

## 6 · 测试同步(断言不减 + 反例覆盖)

- [x] 6.1 selftest 新模块 `sec-153`(注册 `selftest.ts`):`compareEnvelope/decodeEnvelope` 表驱动(含严格校验/legacy/坏信封/`__pgSync` 业务碰撞);启动合并/超时/空缓存灌入(含会话列表)/本地独有回传/水印过滤;离线队列持久化重建恢复;退避与恢复双向拉+推;服务端旧版不覆盖/新版采纳/`lastPullAt`/`syncConflicts`;删除水印(离线删重载不复活、多端删除旧端不复活、水印后新写保留);并发(本地写 vs merge/CAS 注入延迟、按版本清 pending);`SyncedControl`(strict/touch/loadFallback no-op/clearPrefixPrimaryOnly/淘汰保护/`dispose` 无 timer 无请求);逐键配额容错/缓存 LRU 淘汰与保护(待推送/活跃/保留键)/超大单会话按需读取/缓存降级/队列持久化失败留痕;Node 无 window/localStorage(`cache:'memory'`);local-first 4.34 回归(无新字段/无信封);旧 `__memsync` 不泄漏。
- [x] 6.2 e2e 新模块 `tests/e2e/storage-server-backup-sync.mjs`(注册 `e2e-integration.mjs`):`createChatSdk`+`createServerSyncStorage`:空缓存启动从服务端灌入自动恢复会话列表/memory;离线写→恢复补同步;`inspect().storage` 新字段;`flushStorage({sync:true})` 双向有界不 reject/`lastPullAt`;服务端新版重载生效/旧版不覆盖;CAS 实测(起 `startServerFileStorage({port:0,临时文件})` 临时服务):接受/拒绝不落盘/非法信封 400/legacy/并发两候选/无 CAS 回退;无缓存直连 `createHttpStorageBackend` 读写;local-first/普通自定义回归;用后 `server.close()` 清临时文件。
- [x] 6.3 浏览器自动化:`tests/browser/memory-sync-demo.spec.ts`(mock LLM 或纯存储操作:保存记忆→服务端文件/状态、模拟离线→pending、恢复→同步、清缓存 reload 回填、状态显示);更新 `CLAUDE.md` spec 清单/计数、selftest/e2e 模块清单与计数(基线 4777 / 1500 / 204+1 skipped → 新值)、README 徽章/CHANGELOG 计数。
- [x] 6.4 全量门禁:`npm test`、`npm run build && npm run test:e2e`、`npm run test:browser`(全量)、`test:types`/`test:types-alignment`/`test:types-novue`/`test:exports`/`test:size`(阈值按实测×约10%重校+`--write-docs`)/`check-test-counts`、src `tsc` 真错 0、`openspec validate server-backup-sync --strict`。实施注记:selftest 4883/0 failed;e2e 1557/0 failed;browser 208 passed+1 skipped;types/alignment/novue/exports/size/check-test-counts/tsc/openspec 全绿(浏览器测试 harness 补 `VITE_ANTHROPIC_API_KEY=sk-mock` 使 rag-demo 不依赖本地 .env 真凭据)。

## 7 · 验证与发布准备

- [x] 7.1 手工/浏览器验证 `http://localhost:3000/examples/memory-sync-demo/`:控制台零错误;空缓存/清缓存→服务端回填列表+记忆;保存/离线/恢复/立即同步(`lastPullAt` reload);服务端旧版不覆盖/新版采纳;删除后重载不复活;无策略配置 UI;截图/结果记录。
- [x] 7.2 发布准备(遵循 checklist,用户确认发布时机):version 4.35.0(minor)、CHANGELOG 定版(含迁移/限制/原型清理说明)、README 体积/计数写回、`openspec validate`、归档本 change(同步两个 MODIFIED 主 spec + 两个新主 spec)、提交推送;完成后同步 v5 规划基线。发布注记:develop `407d99d` → master `c1199d1`(Gitee/GitHub 同步);npm publish page-agent-sdk@4.35.0;归档随 develop 提交。
