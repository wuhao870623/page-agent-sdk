# Spec Delta

## Purpose

5.1 HarnessProfile:显式 opt-in 的提示前缀/后缀与可选工具排除;默认零变化、内置注册表按证据登记、Prompt 分段顺序/预算/PIN/i18n 定稿、`excludedTools` 白名单强校验与提示一致、复用 `ModelConfig.cacheControl` 而不新增缓存旋钮。

## ADDED Requirements

### Requirement: Profile 选择与默认零变化

`profile` SHALL 支持 `false | 'auto' | HarnessProfile`,**默认 `false`**;`'auto'` SHALL 为显式 opt-in,按 provider/model/实例类型查 `BUILTIN_PROFILES`(未登记模型=空 profile;每个内置条目须有 zh/en 快照与真 LLM 回归);默认 `false` 与未传 SHALL NOT 改变 5.0 任何提示字节/段列表/请求形状;`HarnessProfile` SHALL 只有 `id?/baseSystemPrompt?/systemPromptSuffix?/excludedTools?`(不提供 excludedMiddleware/extraMiddleware)。

#### Scenario: 默认与显式覆盖

- **GIVEN** 未传 `profile`、`profile:false`、`profile:'auto'`(未知模型与已登记模型)、`profile:{baseSystemPrompt:'BASE',systemPromptSuffix:'SUFFIX'}`
- **WHEN** 构建 system prompt 与 `inspect().systemSegments`
- **THEN** 未传/`false`/未知模型 `'auto'` 输出与 5.0 基线逐字节一致、段列表不增;`'auto'` 命中已登记模型时应用该条目且有独立快照;自定义 profile 生效且不与 auto 合并;空字段不产生字节与段

#### Scenario: 组装顺序与预算/PIN

- **GIVEN** `prompt.system:'USER'` + `profile:{baseSystemPrompt:'BASE',systemPromptSuffix:'SUFFIX'}`、小窗口大 BASE/SUFFIX、`prompt.augment` 幂等回调
- **WHEN** 构建本轮 prompt/replaceSystem
- **THEN** 顺序为 `USER(含写规则门控) → BASE → SDK 现有顺序段(不变) → SUFFIX → 轮次 extras`;BASE/SUFFIX 非空时以 `__profile_base__/__profile_suffix__` 进 `systemSegments`(pin,dropped=false)并计入 base 25% 预算 fatal(超限 fatal 早退);动态段超预算照旧 drop 但不丢 BASE/SUFFIX;内置 profile 文本走 `MODEL_TEXT` zh/en;`prompt.augment` 多次调用无副作用

### Requirement: excludedTools 白名单校验与提示一致

`excludedTools` SHALL 只接受静态 `OPTIONAL_TOOL_NAMES` 允许清单中的独立可选内置工具(至少 `take_screenshot/view_image/dom_search/dom_info/fetch_document/inspect_env/load_skill`);核心 dataOps 工具、框架/门禁工具(`request_human_confirmation/write_todos/update_todo/restore_last_checkpoint/list_checkpoints/read_content/propose_content` 等)及清单外任意名字(含 MCP/action/自定义/动态 `use_<id>`)SHALL 在构造期抛 `SdkConfigError`(提示用 `features` 关闭整族或移除自定义传入);排除后 SHALL 从工具池与 `inspect().tools` 移除,且 `usageHints` 与默认身份 SHALL NOT 再提及或教被排除工具。

#### Scenario: 允许清单与负例

- **GIVEN** `profile:{excludedTools:['take_screenshot','load_skill']}`、`excludedTools:['write']`、`excludedTools:['request_human_confirmation']`、`excludedTools:['my_mcp_tool']`、`excludedTools:['dom_search','dom_info']`
- **WHEN** 创建 SDK 并构建 prompt
- **THEN** 前两组允许清单内工具被移除、`inspect().tools` 不含、usageHints 无对应教学、默认身份不提及;`write`/`request_human_confirmation`/`my_mcp_tool` 抛 `SdkConfigError` 含替代建议;排除整个可选工具族合法不报错

### Requirement: 复用 cacheControl(不新增 prompt.cache)

SDK SHALL NOT 新增 `prompt.cache`;Anthropic 缓存 SHALL 继续只用 `ModelConfig.cacheControl`;默认不设时请求形状/断点与 5.0 一致;`SystemMessage` SHALL NOT 改为自定义 content blocks;稳定前缀顺序 SHALL 保持 `USER+写规则+BASE` 最前连续,不重排现有 SDK 段。

#### Scenario: 默认请求形状不变

- **GIVEN** 未设 `cacheControl` 与设置 `ModelConfig.cacheControl:true/'1h'`
- **WHEN** 构建模型请求
- **THEN** 未设时无新增 `cache_control` 字段/无 content block 改写;设置时行为与 5.0 一致;profile 启用后稳定前缀仍在最前连续
