# versioned-sync-conflict Specification

## Purpose

版本信封与新旧比较、墓碑与 clearPrefix 持久化删除水印防复活、并发条件写、可选 CAS `putIfNewer` 与 server-file-storage 原子实现、严格解包/legacy 兼容、无 CAS 回退、文档/示例/测试同步。

## Requirements

### Requirement: 版本信封、比较与防旧覆盖

同步条目 SHALL 以信封 `{ __pgSync:1, value?, version, updatedAt, writer, deleted? }` 存储;比较 SHALL 按 `updatedAt` → `version` → 墓碑优先 → `writer` 字典序;`decodeEnvelope` SHALL 严格校验结构(不符合按 legacy 裸值 `version=0/updatedAt=0`,防业务值含 `__pgSync` 误判);业务 `get/scan` SHALL 透明解包并隐藏墓碑/内部键;本地写版本 SHALL 取 `max(本地,已知远端)+1` 且 `updatedAt=max(Date.now(),已知远端 updatedAt)`;服务端旧版本 SHALL NOT 覆盖本地最新记忆。

#### Scenario: 后端旧版本不覆盖本地最新记忆

- **GIVEN** 本地写入新记忆为待推送;远端存在更旧信封(更小 `updatedAt/version`)
- **WHEN** 恢复或显式同步
- **THEN** 本地保留最新值并上传覆盖远端旧版本;远端最终等于本地;本地最新记忆不被覆盖;若远端较新则采纳远端、本地被取代的待推送计 `syncConflicts` 且留痕

#### Scenario: 历史裸值、坏信封与业务字段碰撞

- **GIVEN** 服务端含 4.34 裸值、畸形 `__pgSync` 对象,或业务对象自身含 `__pgSync:1`
- **WHEN** 启动合并与业务读取
- **THEN** 合法裸值视作最旧版本可读、首写升级信封;畸形/业务碰撞不当作信封、按原始值读出;业务拿到原始 value 不含 `__pgSync`

### Requirement: 删除水印与墓碑防复活

`del` SHALL 写墓碑信封(保留版本信息);`clearPrefix` SHALL 写入持久化前缀删除水印(远端保留键 `v:1::__pg_sync__::<dbName>::deletions` + 本地状态),合并/回传 SHALL 按水印过滤:覆盖范围(`updatedAt <= 水印`)的远端条目 SHALL NOT 采纳、本地旧副本 SHALL 删除、本地独有旧数据 SHALL NOT 回传;水印之后的新写入 SHALL 保留;V1 SHALL NOT 依赖物理删除远端旧条目(可选 GC 文档化)。

#### Scenario: 离线删除重载不复活

- **GIVEN** 本地离线执行 `deleteSession`/clearPrefix 后重载或重试
- **WHEN** 启动合并与推送
- **THEN** 被删会话与记忆不复活;本地缓存/远端可见范围均不包含旧数据;水印之后的新写入保留

#### Scenario: 多端删除旧端上线不复活

- **GIVEN** 设备 B 删除会话并同步水印;设备 A 离线持有旧副本
- **WHEN** A 上线启动合并/回传
- **THEN** A 拉取水印后过滤/删除本地旧副本且不上传服务端;服务端不复活旧数据;并发新写(更新时间晚于水印)按版本规则保留

### Requirement: 并发安全与条件写

`pullAndMerge`、推送、本地写、CAS 接受/拒绝采纳 SHALL 由同一 sync 互斥/条件写协调;覆盖本地前 SHALL 重读本地信封再次比较;pending 移除 SHALL 按版本/时间而非按 key 清空;本地写与合并并发 SHALL NOT 丢失更新本地写或误删新待推送。

#### Scenario: 本地写与合并/推送并发

- **GIVEN** merge/pull 或 CAS 往返期间用户写入新记忆(注入延迟)
- **WHEN** 并发完成
- **THEN** 不新于新写的远端值不覆盖本地;新待推送保留并被推送;不存在「返回旧值/丢写」窗口

### Requirement: 可选 CAS 协议与服务端文件原子条件写

`StorageBackend` SHALL 仅新增可选 `putIfNewer?(key, candidate: StorageEnvelope, signal?) => Promise<VersionedResult>`(不新增 `getEnvelope`);存在时 server-sync 推送 SHALL 优先 CAS,不存在时回退 `get→比较→set` 并文档标注 best-effort;`examples/node/server-file-storage.mjs` SHALL 在串行写链内实现 `PUT /kv {ifNewer:true}`:合法信封校验(非法 400)、仅接受更新候选原子写入、拒绝不写盘返回 `{applied:false,current}`(current 归一化信封),非 `ifNewer` 保持 4.34 语义。

#### Scenario: CAS 接受/拒绝/非法输入

- **GIVEN** 真实 server-file-storage 临时服务;候选一旧一新;或 malformed 信封 `ifNewer:true`
- **WHEN** 提交条件写
- **THEN** 只接受较新候选;过期候选不覆盖且不落盘、返回 `current`;客户端采纳 current 并丢弃旧待推送;非法信封 400;legacy 裸值归一 v0;无 CAS 远端回退仍不覆盖更新版本

### Requirement: 类型、示例、文档与测试同步

`createServerSyncStorage`、`createHttpStorageBackend`、`StorageEnvelope`、`VersionedResult`、选项类型、`StorageBackend.putIfNewer?`、`StorageStatus` 新字段 SHALL 同步主/headless d.ts 与入口导出;示例 SHALL 使用正式入口并简化 UI;server-file-storage SHALL 支持 CAS;持久化 schema/usage-guide 中英/CLAUDE/architecture/skill references/README/CHANGELOG 与测试(含 storage 类型对齐、selftest/e2e/browser、计数)SHALL 同步且断言数不减。

#### Scenario: 门禁与文档/示例同步

- **GIVEN** 实施后的源码、类型、示例、文档与测试
- **WHEN** 运行 types/alignment/novue/exports/size/counts、npm test、build+test:e2e、test:browser 及浏览器手工验证
- **THEN** 全绿;示例展示服务端备份同步/离线/恢复/清缓存回填;文档含三形态选型表、限制/迁移/混用/CAS 契约;测试计数与清单同步
