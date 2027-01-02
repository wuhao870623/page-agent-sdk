# Tasks

> 约定:每任务完成即勾选;实施注记写任务行下。本 change 仅规划(2026-12-28 立项;由原 `v5-api-config-redesign` 拆出版本,5.1.0 纯加法 minor)。依赖 5.0.0(`v5-api-config-redesign`)已实施/发布,按 5.0 最终名称(`model`/`prompt`/`features`/`advanced`/`features.approval.rules`/`SdkConfigError`/`flush`;根方法不重排)开发;无新配置时现有行为与字节零变化。2026-12-31 可拓展性评估后并入第 0 组两项(中间件相对锚点、收口门禁注册槽位),均为加法。待用户说「开始」再实施。

## 0 · 中间件相对锚点与收口门禁注册槽位(先行;均为加法)

- [ ] 0.1 类型与排序:`Middleware.order?: { after: string } | { before: string }`;`composeMiddlewareStack` 对带 `order` 的用户中间件按内置锚点折算排序键(`after` 紧跟锚点之后、`before` 紧挨锚点之前),同位置按声明序;不带 `order` 的行为不变;内置优先级表不导出。出口:纯函数单测覆盖每个锚点位置与并列声明序。
- [ ] 0.2 校验与守卫:未知锚点名、运行时两参皆缺 → 构造期 `SdkConfigError`(提示可用锚点名,与 `inspect().middleware` 同源);单测锁定任意 `order` 组合下 `sdk-events` 仍是栈尾;单测锁定子 agent 栈顺序不变。出口:校验与守卫用例绿。
- [ ] 0.3 收口门禁注册槽位:`runFinishGates` 增注册槽位(内置六层放行、`beforeReturn` 放行之后,最终返回之前),每门独立预算;内置六层逐字节不变;注册表不导出。出口:无注册门禁时收口判定与 `inspect().gates` 与 5.0 对拍一致。
- [ ] 0.4 类型与文档:两份 d.ts 同步(`Middleware` 是真实签名投射,keyof 断言);usage-guide 中英新增「中间件顺序与锚点」小节,写明用法与「中间件与宿主同权,只装可信来源」。出口:类型门禁绿,文档落地。

## 1 · HarnessProfile(显式 opt-in,最小面)

- [ ] 1.1 类型与注册表:`HarnessProfile { id?; baseSystemPrompt?; systemPromptSuffix?; excludedTools? }`;`profile?: false | 'auto' | HarnessProfile` **默认 `false`**;`BUILTIN_PROFILES` 注册表按 `modelCaps` 同源 provider/model/实例类型匹配(未登记=空;每条目必须有 zh/en 快照+真 LLM 回归才能登记);`'auto'` 显式 opt-in;自定义对象不与 auto 合并;不提供 excludedMiddleware/extraMiddleware;新增 `harness/profile.ts`。
- [ ] 1.2 Prompt 组装:USER(含 4.x 写规则门控 `prompt.system+appendWriteRules!==false+dataOps+声明 data`)→ BASE → SDK 现有顺序段(不变) → SUFFIX(在用户 middleware augment 段后、replaceSystem extras 前)→ extras;空字段零字节/零新段;非空 BASE/SUFFIX 入 base 预算 fatal(25%)且入 `systemSegments`(pin,dropped=false,名 `__profile_base__/__profile_suffix__`);内置/默认文案入 `MODEL_TEXT` zh/en;`prompt.augment` 幂等契约保持;不新增 `prompt.cache`,仍用 `ModelConfig.cacheControl`(稳定前缀最前、不改 SystemMessage content blocks)。
- [ ] 1.3 `excludedTools`:新增静态 `OPTIONAL_TOOL_NAMES` 允许清单(至少 `take_screenshot/view_image/dom_search/dom_info/fetch_document/inspect_env/load_skill`;核心 dataOps/框架门禁工具不在清单)并导出;装配期过滤工具池与 `inspect().tools`;清单外任意名(含 MCP/action/自定义/动态 `use_<id>`)构造期抛 `SdkConfigError` 含替代建议(`features` 关闭整族/不传自定义);`usageHints` 与默认身份按实际生效工具集门控(不再教被排除工具),reliableWriteRules 不受影响。
- [ ] 1.4 测试:默认未传/`false`/未知模型 `'auto'` 与 5.0 快照逐字节一致且 `systemSegments` 不增;自定义顺序/空字段/超预算 fatal/pin 不可 drop/systemSegments/i18n;`'auto'` 命中条目与显式 profile 覆盖;`excludedTools` 允许清单移除与提示同步、`write`/`request_human_confirmation`/`my_mcp_tool` 抛错、排除整族合法;cacheControl 默认请求形状不变(`sec-53` 回归);`tsc` 真错 0。

## 2 · Permission `ask`(原 interrupt;读写边界完整)

- [ ] 2.1 类型与求值:`PermissionRule.mode` 增 `'ask'`;`decideAccess` 三态(first-match-wins 不变);写:显式 scopes + 整体写候选枚举(同 deny 8 层/4000 上限;overflow 且有写 ask → 保守确认;不可枚举整体写且有写 ask → 确认;deny 命中始终优先拒;无 deny/ask 保持早退);读:显式 scoped 读按请求路径自身/祖先 deny→拒、自身/祖先/**后代** ask→挂起;`ReadPathPolicy` 升级三态 `classify`(保留 `canRead = classify!=='deny'` 兼容,无 deny/ask 返回 undefined);`dataOps` 投影/`query_data`/`search_data` 对 ask 路径与 deny 同级遮蔽(独立占位/提示显式 jsonPath 读取确认),绝不静默返回原文。
- [ ] 2.2 审批链复用:抽共享 `requestApproval` 助手供 approval 中间件与 permissions 复用(事件 `approval_request/approval_resolved`、hold、timeout 默认 30s 自动拒可覆盖、abort、choice、leave trace);事件 `source` 并集增 `'permission'`;存在 ask 规则且未配 `approval` 时自动安装审批中间件(不重复安装);允许后在当前调用 `ctx.callConfig` 打内部标记,内层 approval 检测后跳过本次(不二次挂起,per-call 并发安全);拒绝/超时/abort 不执行并留痕;`approval.remember` grants 永不旁路 permission ask;拒文/确认文案入 `MODEL_TEXT` zh/en。 主 spec `approval-resolution-events` 的 `source` 增量随本 change 归档。
- [ ] 2.3 测试:写显式/整体 set/patches/merge/资源(move 目标)/overflow/不可枚举;显式读自身/祖先/后代、整体 read/query/search 遮蔽与占位、`readPolicy` 降级兼容(无规则零变化);允许/拒绝/超时/abort/无 approval 自动装配/headless 30s 自动拒;permission ask + approval.rules 同工具只挂起一次;remember 不旁路;并发调用标记隔离;事件载荷与 `source`;中英文案;`permissions` 非法 mode 校验沿用。

## 3 · 子 agent v2(独立 guard 覆盖 + responseFormat)

- [ ] 3.1 `SubagentConfig` 增 `permissions?`/`approval?`;将共享 `childGuards` 改按 config 的 guard 工厂:缺省复用主实例(零变化),显式提供按子配置实例化独立 permissions/approval 中间件整体替换(不合并),`baselineGuard` 保留共享;子 permissions 的 `getTools` 传子工具池;`writablePaths`/`allowedTools` 双门保留(无 writablePaths 无写工具);嵌套子 agent 继承最近祖先有效 guard;子 approval grants 独立按子配置跨委派保留、switch/reset 清空、`revokeApprovalGrants()` 一并撤销;事件经既有 `runSubagent` 转发通道;继承矩阵写入文档。
- [ ] 3.2 `SubagentConfig.responseFormat?: ZodType | { schema: ZodType; maxAttempts?: number }`(单一写法,默认 2;构造期校验 Zod-like 与正整数 `SdkConfigError`);新增 `harness/responseFormatGate.ts`:经 0.3 的收口门禁注册槽位挂载(第一个注册门禁,只在配置了 responseFormat 的子栈注册),normal 最终回复与 maxToolRounds 耗尽 wrap-up 最终回复均校验(工具调用轮不校验),内置收口层与 verify 之后、final 之前,独立 attempts 预算(不依赖 maxVerifyAttempts,与 formatCheck 互不抢占),解析 trim 后裸 JSON 或单个 ```json/``` fence,失败经反馈通道回灌 issues 续跑,耗尽写 `state.__pgResponseFormatError`(含最后文本摘要)不抛;注册表与 createAgent 内部选项不对外公开。
- [ ] 3.3 结果与注记:`runSubagent` 仅对配置 responseFormat 的预声明子 agent(`use_<id>`)返回 JSON 文本成功 `{"data":...}`(顶层 `warnings?`/`notes?`)/耗尽 `{"error":{message,issues?,lastText?}}`;`craftNotes` 先提取 `[note]` 并移出校验面入 `notes`;`decorateSubagentResult` 的 keep_external/superseded 在配置时入 `warnings:[{code,message}]` 不尾追加;未配置时文本/注记/行为与 5.0 逐字一致;超时/abort 保持抛错转工具层 toolError(不承诺 JSON);`spawn_agent`/`spawn_agents` 不受影响;组件锁覆盖重试/收口(`streamP` settle 后释放)。
- [ ] 3.4 测试:修正后子权限替换场景(主 deny `a.*`;子 `writablePaths:['a','b']`+permissions allow a.*/ask b.*;主写仍拒;无 writablePaths 无写工具);子审批覆盖/继承/独立 grants 生命周期/嵌套;responseFormat 成功/重试/耗尽/wrap-up/裸 JSON/fence/非法 schema/maxAttempts 构造期/notes/warnings/锁时序/预算独立/未配置逐字回归/超时保持抛错/spawn 不变;并发与 main-sub-isolation 回归。

## 4 · 文档、类型与发布门禁

- [ ] 4.1 类型/导出:主+headless d.ts 同步 `HarnessProfile`、`profile?`、`PermissionRule.mode:'ask'`、`SubagentConfig` 新字段、`Middleware.order`、`OPTIONAL_TOOL_NAMES` 等导出;`test:types`/`test:types-alignment`(新分组/新字段 keyof 断言)/`test:types-novue`/`test:exports`/`test:size`/`check-test-counts` 全绿;`tests/types.test-d.ts`/`exports-consistency.mjs` 同步。
- [ ] 4.2 文档:`doc/usage-guide.md`+`.en.md` 新增 profile / permission ask / 子 agent v2 / 中间件顺序与锚点 章节(含 `Middleware.order` 用法与「中间件与宿主同权」说明、继承矩阵、ask 读边界与遮蔽说明、responseFormat 结果契约与超时例外、excludedTools 白名单说明);`doc/system-prompt.md` 增 profile 顺序/预算段;`doc/architecture.md`/`CLAUDE.md` 相关段同步;`doc/migration-v5.md` 标注「5.1 新增项」;CHANGELOG `[5.1.0]`(Added,无 Breaking);示例(至少一个 permission ask 或 responseFormat 子 agent 的最小 demo 片段)同步。
- [ ] 4.3 门禁与发布准备(遵循发布 checklist,用户确认发布时机):`npm test`、`npm run build && npm run test:e2e`、`npm run test:browser`(全量)、types/alignment/novue/exports/size/counts、`openspec validate v51-harness-extensions --strict`、src `tsc` 真错 0、`npm pack --dry-run`;**5.0 全部既有用例零改通过**,新增断言另计并同步计数;version 5.1.0;真 LLM 冒烟(无 key skip 注明):permission ask 代表场景 + responseFormat 子 agent + 若登记内置 profile 逐条回归。
