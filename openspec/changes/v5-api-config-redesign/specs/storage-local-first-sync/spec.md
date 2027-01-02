# Spec Delta

## Purpose

随 5.0 接口简化更新本地优先 / 远端镜像组合后端主 spec:等待入口由 `sdk.flushStorage()` 改为 `sdk.flush()`,「只等待本地 primary」的范围不变。

## MODIFIED Requirements

### Requirement: 远端同步失败不影响本地落盘与会话功能且不进入等待路径

组合后端的镜像写入与队列排空 SHALL 在后台异步执行;`SessionStore.flush()` / `sdk.flush()` 的完成 SHALL 只等待本地 primary(及既有 flush 语义);`save`/`flush`/`send`/`switchSession` SHALL 不因远端慢/挂而增加延迟或失败;mirror 失败/超时 SHALL 仅发 `write_failed{target:'sync'}`(去重)并保留 pending 元数据,SHALL NOT 改变本地写入结果/签名。primary 失败 SHALL 照常由 SessionStore 发 `write_failed{target:'primary'}`,组合后端不重复 emit primary。

#### Scenario: 远端挂起时使用速度不变

- **GIVEN** `mirror.set` 永不 resolve,`mirrorTimeoutMs` 较大
- **WHEN** 发送消息完成触发持久化/flush,或 `switchSession()`
- **THEN** 调用只等待本地并很快完成(不等待远端超时);本地快照已更新;远端后台超时后仅留痕/入队

#### Scenario: 本地有数据时不触网

- **GIVEN** 本地已有会话 A 快照,`mirror` 很慢/离线
- **WHEN** 启动恢复/`switchSession('A')` 调 `load`(含 `meta.lastAccessed` touch 与 kinds 读取)
- **THEN** 全程不产生任何 mirror 调用(`load` 的 meta touch 走 primary-only);不产生 sync 失败事件/pending 项
