/**
 * 模型可见文本目录(model-text-i18n)—— 模型对用户与模型「说什么话」的单一真相源。
 *
 * 语言跟随 i18n.locale(D1):'zh-CN'(缺省)取 zh 值(与迁移前逐字一致),'en-US' 取 en 值;
 * 缺键回退 zh,再不存则返回 key 本身(不抛错、不输出空串)。插值模板用 `{name}`(D2):
 * 参数里没出现的占位符保留原样。
 *
 * 第一期范围:内置工具 description(本文件 tool.* 条目 · 装配期经 localizeToolDescriptions 按工具名覆盖)、
 * usageHints 教学段、门禁/收口回灌文案。不改 toolError message/hint、占位符、UNTRUSTED 围栏、UI 文案(见 proposal)。
 */

export type ModelTextLocale = 'zh-CN' | 'en-US'

export interface ModelTextEntry {
  zh: string
  en: string
}

export const MODEL_TEXT: Record<string, ModelTextEntry> = {
  'tool.add_focus.desc': {
    zh: "追加聚焦一个组件子树(multi-focus,可同时聚焦多个相关组件)。校验 path 在 schema 内。聚焦后仅可写已聚焦的子树之一(越界 PATH_DENIED)。与 set_focus(替换全部)不同:本工具累积追加,不清除已有焦点。",
    en: "Add another focused component subtree (multi-focus: refine several related components at once). Verifies path is in schema. After focusing, only the focused subtrees may be written (out-of-scope -> PATH_DENIED). Unlike set_focus (replace all), this accumulates without clearing existing focuses.",
  },
  'tool.clear_focus.desc': {
    zh: "清除当前聚焦,退出精修模式,恢复对全部组件的读写权限。",
    en: "Clear the current focus, exit focused mode, and restore read/write access to all components.",
  },
  'tool.diff_data.desc': {
    zh: "对比当前主数据与某快照(默认最近)或一段 JSON(against)的差异,返回结构化 {path, from→to} 列表。供 verify 自纠/冲突诊断/操作审计(\"刚才改了啥\")。snapshotId 指定快照;against 传一段 JSON 值(与 snapshotId 互斥,传则忽略快照)。",
    en: "Compare current main data with a snapshot (default latest) or a JSON value (against); returns structured {path, from→to} entries. Used for verify self-correction, conflict diagnosis, and operation audit. snapshotId selects a snapshot; against supplies a JSON value (mutually exclusive with snapshotId).",
  },
  'tool.dom_edit.desc': {
    zh: "修改宿主页面元素(标注/内容/结构):patches 批量原子操作(任一失败整批拒绝)。op 集:set_text/set_html(内容)、set_attr/remove_attr、add_class/remove_class、set_style(样式)、insert(新建元素,before/after/prepend/append/replace)、remove、move(层级调整)、highlight(高亮+滚动定位)。纪律:selector 必须唯一命中(先 get_dom/dom_search 定位);改前自动快照,dom_restore 回滚;数据驱动页面请改数据而非 DOM。",
    en: "Edit host page elements (highlight/content/structure): patches are an atomic batch (any failure rejects the whole batch). Ops: set_text/set_html (content), set_attr/remove_attr, add_class/remove_class, set_style (styles), insert (new element: before/after/prepend/append/replace), remove, move (hierarchy), highlight (highlight + scroll). Discipline: selector must match exactly one element (use get_dom/dom_search first); snapshots are taken before edits and dom_restore rolls back; data-driven pages should edit data instead of the DOM.",
  },
  'tool.dom_info.desc': {
    zh: "读单个元素完整信息:内容(直接文本/全文本/HTML 片段)+ 计算样式(默认排障高频预设,可指定属性列表)+ 几何位置 + 事件绑定(inline on*/Vue props/addEventListener 记录;记录器仅覆盖 SDK 加载后注册的监听)。验证样式落地/排查交互绑定用。",
    en: "Read full information for one element: content (direct text/full text/HTML snippet) + computed styles (common debugging preset by default, or specify properties) + geometry + event bindings (inline on*/Vue props/addEventListener recorder; recorder covers listeners registered after the SDK loaded). Use to verify styles applied or debug interactions.",
  },
  'tool.dom_restore.desc': {
    zh: "回滚最近一次 dom_edit 批操作(自动快照;可连续调用逐批回退,栈上限 20 批)。快照点被后续结构变更覆盖时如实报告未复原数。",
    en: "Roll back the latest dom_edit batch (auto snapshots; call repeatedly to roll back batch by batch, stack limit 20). Reports honestly how many snapshot points could not be restored when overwritten by later structural changes.",
  },
  'tool.dom_search.desc': {
    zh: "搜索页面元素:CSS 选择器或可见文本两种模式,返回命中元素的 CSS 路径 + 文本片段(≤20 处)。定位元素/查渲染结果用;找到 selector 后可用 dom_info 看详情或 get_dom 看结构。",
    en: "Search page elements: CSS selector or visible-text modes; returns CSS paths + text snippets of matches (<=20). Use to locate elements or inspect rendering; once you have a selector use dom_info for details or get_dom for structure.",
  },
  'tool.draft_commit.desc': {
    zh: "把 draft_write 累积的草稿合并 + JSON.parse + 乐观锁 + schema 校验,原子提交主数据(任一步失败不写,草稿保留可修后重试;成功清草稿 + 自动快照可回退)。仅大 JSON 从零生成用;小改用 write。",
    en: "Merge the draft accumulated by draft_write + JSON.parse + optimistic lock + schema validation, and atomically commit main data (nothing is written if any step fails; the draft is kept for retry; success clears the draft + auto snapshot for restore). Only for generating large JSON from scratch; use write for small edits.",
  },
  'tool.draft_write.desc': {
    zh: "分块写 JSON 草稿到 drafts 池(单次 write 受 max_tokens 限制装不下时用)。mode:\"start\" 新建/\"append\" 追加拼接;返回 {draftId,bytes} 看累计进度。累积完 draft_commit 提交;拼接不合法返回 JSON_INVALID 草稿保留。",
    en: "Write JSON draft chunks into the drafts pool (for content too large for a single write under max_tokens). mode:\"start\" creates, \"append\" concatenates; returns {draftId,bytes} progress. Finish with draft_commit; invalid concatenation returns JSON_INVALID and keeps the draft.",
  },
  'tool.eval_script.desc': {
    zh: "在 Worker 沙箱对主数据跑自定义 JS(无网络,超时 3s)。入参 data(深拷贝);mode:query 只读回给 LLM/transform 校验后落地(完整新值或 {patches:[…]} 增量);jsonPath 可限定子树。",
    en: "Run custom JS against main data in a Worker sandbox (no network, 3s timeout). Input data (deep copy); mode: query returns the result to the LLM / transform validates and applies the result (full new value or {patches:[...]} incremental); jsonPath restricts to a subtree.",
  },
  'tool.fetch_document.desc': {
    zh: "以 GET 请求抓取文档/网页/接口文本。仅支持同源或已配置 CORS 的 URL;跨域会被浏览器拦截。大结果自动外存到虚拟工作区,可用 vfs_read / vfs_grep 回读。",
    en: "GET a document/webpage/API text. Only same-origin or CORS-enabled URLs are supported; cross-origin requests are blocked by the browser. Large results are offloaded to the virtual workspace and readable with vfs_read / vfs_grep. Responses over 2MB or non-text types are rejected.",
  },
  'tool.get_dom.desc': {
    zh: "读渲染后 DOM 结构(tag/attrs/text/children)。检查渲染效果/验证修改是否生效用;depth 控制深度(默认 3),attrs 限定返回属性。只读,大结果自动外存 vfs。",
    en: "Read the rendered DOM structure (tag/attrs/text/children). Use to check rendering or verify changes; depth controls recursion depth (default 3), attrs limits returned attributes. Read-only; large results are offloaded to vfs.",
  },
  'tool.history_data.desc': {
    zh: "查看主数据快照(只读不回退):list:true 列时间线;传 id 看某次内容(默认最近),jsonPath 可只看子路径。对比差异用 diff_data;回退用 restore_data。",
    en: "View main-data snapshots (read-only, does not restore): list:true lists the timeline; pass id to view a snapshot (default latest), jsonPath for a subtree. Use diff_data for diffs; restore_data to restore.",
  },
  'tool.inspect_env.desc': {
    zh: "读宿主页面环境信息(排查调试)。不传参返回摘要(URL/origin、浏览器/语言、viewport、title/readyState);传 key 读指定 window 属性值(如 key:\"appConfig\")。只读,大结果自动外存 vfs。",
    en: "Read host page environment info (debugging). Without args returns a summary (URL/origin, browser/language, viewport, title/readyState); with key reads that window property (e.g. key:\"appConfig\"). Read-only; large results are offloaded to vfs.",
  },
  'tool.list_checkpoints.desc': {
    zh: "列出可用会话 checkpoint(回退点)。",
    en: "List available session checkpoints (restore points).",
  },
  'tool.load_doc.desc': {
    zh: "按 source 加载指定文档(文档 id/URL/key);已知要查的具体文档用此工具精确加载。",
    en: "Load a specific document by source (document id/URL/key); use when you already know which document you need.",
  },
  'tool.load_skill.desc': {
    zh: "加载某个 skill 的完整指令到当前上下文(若 skill 配 exec,加载时自动执行脚本注入实时数据;若配 tools,加载后注入附带工具)。先从 system prompt 的 Skills 索引选合适的 skill,再调用此工具。skill 主文末若附「参考文档」目录,按需传 ref 单独加载某个参考(勿整包请求大 skill 的全部参考)。",
    en: "Load the full instructions of a skill into the current context (if the skill defines exec, its script runs automatically on load to inject live data; if it defines tools, those tools are added after loading). Choose a suitable skill from the Skills index in the system prompt first. If the skill body ends with a References list, pass ref to load one reference on demand (do not request all references of a large skill at once).",
  },
  'tool.propose_content.desc': {
    zh: "提交内容修改提案(仅送达,用户确认才生效)。先 read_content 取基底与 hash,再带 baseHash 提案;优先用 ops 增量操作(token 只花在改动上),锚点用原文字面片段且须唯一命中。",
    en: "Submit a content edit proposal (delivery only; applied after user confirmation). Call read_content first for base and hash, then propose with baseHash; prefer incremental ops (tokens spent only on changes); anchors are literal original snippets and must match uniquely.",
  },
  'tool.query_data.desc': {
    zh: "用 JSONPath 查询主数据(只读):$ 根/.key/[n]/[*]/[?(==/!=/</<=/>/>=,&&/||)]/..key 递归。返回匹配元素 path/index/value(path 可作 write patch 的 jsonPath);大数组筛选定位用它;多条件筛选传 queries 数组一次取回。",
    en: "Query main data with JSONPath (read-only): $ root / .key / [n] / [*] / [?(==/!=/</<=/>/>=,&&/||)] / ..key recursion. Returns matched elements path/index/value (path can be used as write patch jsonPath). Use for filtering large arrays; pass queries for multiple conditions in one call.",
  },
  'tool.read.desc': {
    zh: "读主数据(只读):不传 jsonPath 返回整体说明+格式;传 jsonPath 返回该路径当前值+hash;传 jsonPaths 一次读多个不相关路径。fields/depth 裁剪、offset/limit 数组分页减体积;详细规则见系统提示。",
    en: "Read main data (read-only): without jsonPath returns overview + format; with jsonPath returns that path current value + hash; jsonPaths reads several unrelated paths in one call. fields/depth trim, offset/limit paginate arrays. See system prompt for full rules.",
  },
  'tool.read_content.desc': {
    zh: "读取当前内容的原文(修改前必须先调它拿真实基底与 hash)。返回首行是 hash(提案时作 baseHash 原样带回),分隔线后是全文。",
    en: "Read the current content source (call this first before proposing edits to get the real base and hash). The first line is the hash (pass it back as baseHash); after the separator is the full text. Returns null when there is no editable content.",
  },
  'tool.read_page.desc': {
    zh: "读当前页面正文纯文本(自动定位 article/main 等文章容器;排除 SDK 对话框自身与脚本样式)。回答「这个页面讲了什么/某段内容在哪」类问题用;长文按 hasMore=true 时 offset+=本次返回长度 续读。只读,大结果自动外存 vfs。",
    en: "Read current page body as plain text (auto-detects article/main containers; excludes the SDK dialog itself and scripts/styles). Use for questions like \"what does this page say / where is a passage\"; for long text with hasMore=true continue with offset += returned length. Read-only; large results are offloaded to vfs.",
  },
  'tool.remove_focus.desc': {
    zh: "移除单个聚焦焦点(by path),保留其他焦点。移除最后一个等价退出精修。全部退出用 clear_focus。",
    en: "Remove a single focus (by path) and keep other focuses. Removing the last one exits focused mode. Use clear_focus to exit all.",
  },
  'tool.request_human_confirmation.desc': {
    zh: "当遇到以下情况时,主动调用本工具征询用户确认后再继续(不要默默猜测后直接执行高风险动作):1) 不确定用户意图、需求有歧义;2) 存在多种可行方案且取舍影响较大;3) 即将执行高风险或不可逆操作(删除、覆盖、批量改动、对外发布等);4) 操作超出原始指令范围。入参:question=问题/方案描述;options=可选方案列表(多方案时给);recommendation=你推荐的方案及理由。用户选择后,据其回答继续;若用户拒绝,停止当前操作并询问如何调整。",
    en: "Call this tool proactively to ask the user for confirmation before continuing when: 1) user intent is unclear or requirements are ambiguous; 2) multiple viable options have significantly different trade-offs; 3) you are about to perform a high-risk or irreversible operation (delete, overwrite, batch change, publish, etc.); 4) the operation exceeds the original instruction. Args: question = question/plan description; options = selectable options (for multiple choices); recommendation = your recommended option and reason. Continue based on the user choice; if rejected, stop and ask how to adjust.",
  },
  'tool.resource_delete.desc': {
    zh: "释放受保护资源(从资源池删除,后续 read 重新懒注册)。用于不再需要保护的字段或释放空间。",
    en: "Release a protected resource (removes it from the resource pool; a later read lazily re-registers it). Use for fields that no longer need protection or to free space.",
  },
  'tool.resource_get.desc': {
    zh: "取受保护字段(freeze/verbatim)的真实值(占位符背后的精确值)。仅受保护路径(集成方在 data.resources 声明)。read 返回 ⟦frozen:path⟧/⟦res:handle⟧ 占位符,确需真值时用此工具。传 path 或 handle。",
    en: "Get the real value behind a protected field (freeze/verbatim placeholder). Only for protected paths declared by the integrator in data.resources. read shows ⟦frozen:path⟧/⟦res:handle⟧ placeholders; use this tool when the true value is required. Pass path or handle.",
  },
  'tool.resource_list.desc': {
    zh: "列出所有已注册的受保护资源(path/mode/handle/bytes)。",
    en: "List all registered protected resources (path/mode/handle/bytes).",
  },
  'tool.resource_update.desc': {
    zh: "更新 verbatim 受保护字段的真实值(改精确原值,如刷新 token/hash)。仅 verbatim 可改;freeze 拒。更新后同步 bind + 标脏,后续 write 写回句柄即用新值。",
    en: "Update the real value of a verbatim-protected field (e.g. refresh a token/hash). Only verbatim fields are editable; freeze is rejected. Updates bind + marks dirty; later writes returning the handle use the new value.",
  },
  'tool.restore_data.desc': {
    zh: "把主数据回退到某个快照(不传 id 回退最近一次;传 path 只回退该子路径)。快照列表用 history_data({list:true})。",
    en: "Restore the main data to a snapshot (latest when id is omitted; path restores only that subtree). Use history_data({list:true}) for the snapshot list.",
  },
  'tool.restore_last_checkpoint.desc': {
    zh: "回退到最近一次正常状态(整体还原对话历史 + 主数据 + vfs + todos)。当本轮操作出错、页面被改坏、或走偏时调用,回到本轮起点重新来过。不传参数即回退最近一次。",
    en: "Restore to the latest healthy state (whole conversation history + main data + vfs + todos). Call when this round went wrong, the page was broken, or you went off track to start over from the start of this round. No args restores the latest.",
  },
  'tool.save.desc': {
    zh: "save it",
    en: "save it",
  },
  'tool.schema_data.desc': {
    zh: "查看主数据(或子路径)的字段约束:类型/min/max/enum/必填/默认值/嵌套 shape。写前查约束,避免写错重试。不传 jsonPath 查根;传子路径(如 components.0)查该位置约束。",
    en: "Show field constraints for main data (or a subpath): types/min/max/enum/required/defaults/nested shapes. Check before writing to avoid failed attempts. Without jsonPath shows root; with a subpath (e.g. components.0) shows constraints at that location.",
  },
  'tool.search_data.desc': {
    zh: "主数据内文本搜索(只读)。mode:substring(默认,不区分大小写)/regex(i 标志)/fuzzy(Levenshtein ≤ fuzzyThreshold)。递归遍历叶子值返回命中 path+value(超 200 字符截断);找名字记不清的元素用它。",
    en: "Text search inside main data (read-only). mode: substring (default, case-insensitive) / regex (i flag) / fuzzy (Levenshtein <= fuzzyThreshold). Recursively walks leaf values and returns path+value (truncated at 200 chars). Use when you cannot recall an exact name. Regex mode rejects nested quantifiers and caps leaf matching at 2000 chars.",
  },
  'tool.search_docs.desc': {
    zh: "语义检索知识库(组件文档/UI 规范/业务规则等),返回相关片段。需要查阅文档才能回答或配置时用;可多次调用不同关键词。",
    en: "Semantic search over the knowledge base (component docs / UI guidelines / business rules, etc.), returning relevant snippets. Use when you need documentation to answer or configure; call multiple times with different keywords.",
  },
  'tool.set_focus.desc': {
    zh: "聚焦到指定组件子树(如 components.3)精修,替换全部已有焦点(非累积;要保留已有焦点追加用 add_focus)。聚焦后:仅可写该子树(越界 PATH_DENIED)+ 每轮只看到该组件结构。多组件页面精修其中一个时用,避免改到别处。先 read 定位 path 再聚焦;完成调 clear_focus。",
    en: "Focus on a component subtree (e.g. components.3) for focused refinement, replacing all existing focuses (not cumulative; use add_focus to keep existing ones). After focusing: only that subtree may be written (out-of-scope -> PATH_DENIED) and only its structure is shown each round. Use when refining one component on a multi-component page to avoid editing elsewhere. Read to locate path first; call clear_focus when done.",
  },
  'tool.spawn_agent.desc': {
    zh: "委派一个独立子 agent 执行子任务,返回其最终结论(过程隔离,不占主上下文)。用于:分治大任务、专项调研、独立验证。子 agent 默认只读(不改页面)。",
    en: "Delegate a subtask to an independent sub-agent and return its final conclusion (isolated process; does not occupy the main context). Use for divide-and-conquer, focused research, or independent verification. Sub-agents are read-only by default (do not change the page).",
  },
  'tool.spawn_agents.desc': {
    zh: "并行委派多个独立子 agent,聚合各自结论(子 agent 间互不通信,由你汇总)。适合:多路调研、多视角审查、批量处理。",
    en: "Delegate multiple independent subtasks in parallel and aggregate their conclusions (sub-agents do not talk to each other; you summarize). Good for multi-track research, multi-perspective review, or batch processing.",
  },
  'tool.take_screenshot.desc': {
    zh: "截取当前页面图像查看(视觉验证:布局/样式/渲染效果)。聚焦态下**不传 selector 默认截取聚焦组件**(宿主 data-path 锚定 —— 指代问句「这是啥/这里画的是啥」优先此取景,整页截图仅在用户明确要求时用)。selector 截取指定元素区域;fullPage 截整页(超长文档会被拒,改用 selector 分段);都不传且无聚焦截当前视口。只读;截图经压缩后投递(多模态主模型直看图,纯文本模型自动走识图转述)。",
    en: "Capture the current page as an image (visual verification: layout/styles/rendering). In focus mode, omitting selector captures the focused component by default (host data-path anchor — prefer this for \"what is this\" questions; full-page capture only when explicitly asked). selector captures an element; fullPage captures the whole page (too-tall documents are rejected; use selector sections); neither + no focus captures the viewport. Read-only; images are compressed before sending (vision models see them directly; text-only models get an image description).",
  },
  'tool.update_todo.desc': {
    zh: "按 id 增量更新单个任务(改 content/status,不必重传整个清单)。id 见当前任务清单渲染(如 t-1)。执行中动态修订步骤用此工具;与 write_todos 不可同轮调用。",
    en: "Update one task by id incrementally (change content/status without resending the whole list). See the rendered task list for ids (e.g. t-1). Use this tool to revise steps while executing; cannot be called in the same round as write_todos.",
  },
  'tool.use_html.desc': {
    zh: "委派给「生成/修改纯代码组件(代码作为 data 资产,代码字段 code 随 data 持久化;vfs 作工作副本;能规划(write_todos)+ 执行)。需写代码组件或灵活定制时委派」子 agent 执行任务,返回其结论(过程隔离,不占主上下文)。",
    en: "Delegate a task to the code-component sub-agent (generates/modifies code components: code stored as a data asset in the code field, vfs as working copy, plans with write_todos and executes). Delegate when you need to write code components or customize flexibly; returns its conclusion (isolated process; does not occupy the main context).",
  },
  'tool.use_rag.desc': {
    zh: "委派给「检索知识库(组件文档/UI 规范/业务规则),返回有依据的结构化结论。需要查阅文档才能回答或决定如何配置时委派」子 agent 执行任务,返回其结论(过程隔离,不占主上下文)。",
    en: "Delegate a task to the retrieval sub-agent (searches the knowledge base of component docs / UI guidelines / business rules and returns evidence-backed structured conclusions). Delegate when you need documentation to answer or decide configuration; returns its conclusion (isolated process; does not occupy the main context).",
  },
  'tool.use_worker.desc': {
    zh: "委派给「测试工人」子 agent 执行任务,返回其结论(过程隔离,不占主上下文)。",
    en: "Delegate a task to the \"worker\" sub-agent and return its conclusion (isolated process; does not occupy the main context).",
  },
  'tool.validate_code.desc': {
    zh: "校验 HTML 代码格式(标签闭合等结构合法性;DOCTYPE/html/head/body/script 均允许 —— 完整页面级)。生成/修改代码后必调;报错修正后复查直到通过。",
    en: "Validate HTML code format (structural validity: tag closure etc; DOCTYPE/html/head/body/script are all allowed — full-page level). Must be called after generating/modifying code; if it reports errors, fix and re-check until it passes.",
  },
  'tool.vfs_edit.desc': {
    zh: "精确替换虚拟工作区文件中的一处字符串(oldString 必须唯一)。",
    en: "Exactly replace one string occurrence in a virtual workspace file (oldString must be unique).",
  },
  'tool.vfs_glob.desc': {
    zh: "按 glob 模式匹配虚拟工作区文件名(* 匹配非斜杠,** 匹配任意)。",
    en: "Match virtual workspace file names by glob pattern (* matches non-slash, ** matches anything).",
  },
  'tool.vfs_grep.desc': {
    zh: "在虚拟工作区文件内容中正则搜索。",
    en: "Regex search inside virtual workspace file contents.",
  },
  'tool.vfs_json_patch.desc': {
    zh: "在虚拟工作区 JSON 文件内做原子 jsonPath patch(set/remove/merge/append)。先 parse → clone 上应用全部 patches → 任一失败或 JSON 非法则整体不写回(原文件不变)。",
    en: "Apply an atomic jsonPath patch batch (set/remove/merge/append) inside a virtual workspace JSON file. Parses -> applies all patches on a clone -> writes back only if all succeed and JSON stays valid (otherwise the original file is unchanged).",
  },
  'tool.vfs_json_read.desc': {
    zh: "把虚拟工作区文件当 JSON 读取:先 parse 整文件,再按 jsonPath 取子树(省略返整体)。文件非合法 JSON 报 VFS_JSON_INVALID。适合结构化读取 vfs 内大 JSON。",
    en: "Read a virtual workspace file as JSON: parses the whole file, then returns the subtree at jsonPath (whole file when omitted). Invalid JSON -> VFS_JSON_INVALID. Good for structured reads of large JSON files in vfs.",
  },
  'tool.vfs_ls.desc': {
    zh: "列出虚拟工作区所有文件。",
    en: "List all files in the virtual workspace.",
  },
  'tool.vfs_read.desc': {
    zh: "读取虚拟工作区文件,支持分页(offset 行号、limit 行数)。用于回读大工具结果外存的内容。",
    en: "Read a virtual workspace file with pagination (offset lines, limit lines). Used to read back offloaded large tool results.",
  },
  'tool.vfs_rm.desc': {
    zh: "删除虚拟工作区文件(清理中间产物 / drafts 下草稿,补「只进不出」的闭环)。不存在返回 NOT_FOUND。",
    en: "Delete a virtual workspace file (cleanup intermediates / drafts). Returns NOT_FOUND if missing.",
  },
  'tool.vfs_write.desc': {
    zh: "写入/覆盖虚拟工作区文件,作为中间工作记忆。jsonString=true 时校验 content 是合法 JSON(配合 vfs_json_read/vfs_json_patch 操作 JSON 文件)。",
    en: "Write/overwrite a virtual workspace file as working memory. jsonString=true validates content is valid JSON (for whitespace with vfs_json_read/vfs_json_patch).",
  },
  'tool.view_image.desc': {
    zh: "查看一张图片 URL 的内容(页面数据里读到的图:轮播某一帧/商品图/封面等)。优先客户端物化直投(全分辨率原图,非截图渲染);问「第 N 张图/这张图画的是啥」且手里有该图 URL 时优先用它,不要截当前渲染帧(自动轮播可能已切到别的帧)。若供应商下载 URL 失败(报 Failed to download image),改用 take_screenshot 看渲染区域。参数 url 须为 http(s)。",
    en: "View the content of an image URL (images found in page data: a carousel frame, product image, cover, etc.). Prefers client-side materialization and sends the full-resolution original (not a screenshot render); use it when asked about \"the Nth image / what this image shows\" and you have the URL, instead of screenshotting the current frame (auto-carousel may have moved on). If the provider fails to download the URL, fall back to take_screenshot. url must be http(s).",
  },
  'tool.write.desc': {
    zh: "写主数据(唯一写入口;自动 schema 校验+乐观锁+快照)。四意图:整体替换 {value}/增量 {patch:{op,jsonPath,value}}(op set/remove/merge/append/move)/原子批 {patches:[…]}(任一失败回滚)/删子路径 {patch:{jsonPath},del:true};dryRun 预检;详细规则见系统提示。",
    en: "Write main data (the only write entry; automatic schema validation + optimistic lock + snapshots). Four intents: whole replace {value} / incremental {patch:{op,jsonPath,value}} (op set/remove/merge/append/move) / atomic batch {patches:[...]} (rolls back on any failure) / delete subpath {patch:{jsonPath},del:true}; dryRun pre-checks. See system prompt for full rules.",
  },
  'tool.write_todos.desc': {
    zh: "更新(整表替换)任务清单。用于多步任务的拆解与进度跟踪。每次传入完整的 todos 数组(状态 pending/in_progress/completed),不要增量 patch——增量改单项用 update_todo。",
    en: "Update the task list (whole-list replacement). Use it to break multi-step tasks into steps and track progress. Every call sends the full todos array (status pending/in_progress/completed); do not patch incrementally — use update_todo for single-item changes.",
  },
}

// ---- usageHints 教学段 / 门禁回灌目录(model-text-i18n 第 2/3 批)----
Object.assign(MODEL_TEXT, {
  "hint.heading": {
    "zh": "## 能力使用提示",
    "en": "## Capability usage hints"
  },
  "hint.toolFormat": {
    "zh": "调用工具务必用标准 function calling(工具调用)格式发起,不要在回复正文里输出伪 XML/标签(如 deepseek 的 tool_calls 标签、invoke、function_call、tool_call 等)或 JSON 文本——那不会被识别为工具调用,会被当普通文字,工具不执行。",
    "en": "Always invoke tools with standard function calling (tool calls). Do not output pseudo XML/tags (e.g. deepseek tool_calls tags, invoke, function_call, tool_call) or JSON text in your reply body — it will not be recognized as a tool call and tools will not run."
  },
  "hint.planning.header": {
    "zh": "【自适应规划】按任务复杂度决定是否先规划,不要对简单任务过度编排:",
    "en": "[Adaptive planning] Decide whether to plan first based on task complexity; do not over-plan simple tasks:"
  },
  "hint.planning.simple": {
    "zh": "  · 简单/明确任务(改单字段、调样式、查值)→ 直接 read/write 执行,不必 write_todos。",
    "en": "  · Simple/clear tasks (edit one field, tweak styles, look up a value) -> read/write directly; write_todos is unnecessary."
  },
  "hint.planning.complex": {
    "zh": "  · 复杂任务(多步、大改、有歧义、不可逆)→ 先 write_todos 拆解,首个任务标 in_progress,逐项推进。",
    "en": "  · Complex tasks (multi-step, large changes, ambiguity, irreversible) -> break down with write_todos first, mark the first task in_progress, and work through them one by one."
  },
  "hint.planning.update": {
    "zh": "  · 执行中发现步骤要改/补/细分 → 用 update_todo({id, content?, status?}) 按 id 增量改单项,不必重传整个清单。",
    "en": "  · When steps need changes/additions/splitting during execution -> update single items by id with update_todo({id, content?, status?}); no need to resend the whole list."
  },
  "hint.planning.evidence": {
    "zh": "  · update_todo 标 completed 时附 evidence: 本次实际写入的 jsonPath(如 \"components.2\"),供收口对账;工作经委派子 agent 完成等无主写路径时,如实写明完成方式(勿编造路径)。",
    "en": "  · When marking a todo completed via update_todo, include evidence: the jsonPath actually written this time (e.g. \"components.2\") for closing reconciliation; when work was done via a delegated sub-agent with no main write path, describe honestly how it was done (never invent paths)."
  },
  "hint.planning.rhcOn": {
    "zh": "  · 规划出多步方案若需用户拍板 → 先 request_human_confirmation 给方案选项,确认后再执行。",
    "en": "  · If a multi-step plan needs user sign-off -> use request_human_confirmation with options first, then execute after confirmation."
  },
  "hint.planning.rhcOff": {
    "zh": "  · 规划出多步方案若需用户拍板 → 以文字列出方案选项等用户回复,勿自行拍板。",
    "en": "  · If a multi-step plan needs user sign-off -> list the options in text and wait for the user reply; do not decide alone."
  },
  "hint.planning.revisions": {
    "zh": "  · 计划修订有次数上限(maxPlanRevisions,默认 5,只计 write_todos 调用、调研轮不计):勿反复改计划而不执行,规划充分后即开始 write 落地。",
    "en": "  · Plan revisions are capped (maxPlanRevisions, default 5; only write_todos calls count, research rounds do not): do not keep revising without executing; start writing once the plan is sufficient."
  },
  "hint.dataOps.readFirst": {
    "zh": "改主数据前先 read({jsonPath}) 读其当前真实值(返回末尾 hash=xxx 为乐观锁标识),基于真实值改,不要凭记忆。写入是否被自动校验由集成方 conflictWatchFields 声明决定:若已声明且主数据在你 read 之后被外部改过,会触发冲突——集成方若开启人工介入,工具会挂起等用户决定(保留外部/强制覆盖/回退),你应等待工具返回后按结果继续(保留外部→重新 read 再改;强制覆盖→已写入,继续;回退→已回退到历史快照,基于回退值重写);未开启人工介入时返回 VERSION_CONFLICT 不写入,重新 read 拿最新值再改。",
    "en": "Before modifying main data, call read({jsonPath}) to get its current real value (trailing hash=xxx is the optimistic-lock token) and edit from that value, not from memory. Whether writes are auto-checked depends on the integrator's conflictWatchFields declaration: if declared and main data was changed externally after your read, a conflict triggers — with human intervention enabled the tool suspends waiting for the user decision (keep external / overwrite / restore); wait for the tool result and continue accordingly (keep external -> read again and edit; overwrite -> written, continue; restore -> restored to a historical snapshot, rewrite from that value); without human intervention it returns VERSION_CONFLICT and writes nothing — read the latest value and try again."
  },
  "hint.dataOps.readRouting": {
    "zh": "读类分流:取值/结构 → read(多路径用 jsonPaths);字段约束 → schema_data;条件筛选定位 → query_data(多条一次用 queries);名字模糊找 → search_data;整体说明 → read 不传路径。",
    "en": "Reading guide: values/structure -> read (jsonPaths for multiple paths); field constraints -> schema_data; conditional filtering -> query_data (queries for multiple in one call); fuzzy name lookup -> search_data; overall overview -> read without a path."
  },
  "hint.dataOps.preferPatch": {
    "zh": "修改大对象/数组优先用 write 增量改({patch:{op,jsonPath,value}} 只发改动部分),避免 write({value}) 整体重传被 max_tokens 截断导致 JSON 不完整、校验失败。",
    "en": "For large objects/arrays prefer incremental write ({patch:{op,jsonPath,value}} sending only the changes) over resending everything with write({value}), which can be truncated by max_tokens and fail validation."
  },
  "hint.dataOps.restore": {
    "zh": "修改主数据出错时可用 restore_data 回退最近一次。",
    "en": "If modifying main data goes wrong, restore_data can roll back the latest change."
  },
  "hint.dataOps.queryFilter": {
    "zh": "在大数组里按条件筛选元素用 query_data(JSONPath,如 $.components[?(@.type==\"card\" && @.price<100)]),返回匹配元素的 path/index;定位后再 write({patch}) 改。",
    "en": "To filter elements in a large array use query_data (JSONPath, e.g. $.components[?(@.type==\"card\" && @.price<100)]), returning matched path/index; then edit with write({patch})."
  },
  "hint.dataOps.search": {
    "zh": "找名字记不清的元素用 search_data(支持 substring/regex/fuzzy 模糊搜索)。",
    "en": "When you cannot recall an exact name use search_data (substring/regex/fuzzy search)."
  },
  "hint.dataOps.eval": {
    "zh": "需要过滤/映射/聚合/批量重写大数组时用 eval_script(沙箱脚本,入参 data);只读探查用 mode=query,批量重写用 mode=transform(返回值经校验后落地)。",
    "en": "When you need to filter/map/aggregate/batch-rewrite large arrays use eval_script (sandbox script with input data); use mode=query for read-only exploration and mode=transform for batch rewrite (validated result is applied)."
  },
  "hint.dataOps.readPaging": {
    "zh": "读大数组用 read({jsonPath,offset,limit}) 分页(返回 hasMore=true 时 offset+=limit 续读);一次读多个不相关子路径用 read({jsonPaths});复杂改动先 write({...,dryRun:true}) 预检不落盘。",
    "en": "Paginate large arrays with read({jsonPath,offset,limit}) (when hasMore=true continue with offset+=limit); read several unrelated subpaths at once with read({jsonPaths}); pre-check complex edits with write({...,dryRun:true}) without writing."
  },
  "hint.dataOps.batch": {
    "zh": "【省轮次·批量】≥2 个路径一律 read({jsonPaths:[...]}) 一次取回(路径互不相关也合批,禁止连续单路径 read);多条件筛选用 query_data({queries:[expr1,expr2,…]}) 一次取回(2-10 条);改多处用 write({patches:[{op:\"set\",jsonPath,value},...]}) 一次提交多改动(原子任一失败回滚),勿逐个 write 烧轮次预算。",
    "en": "[Save rounds / batch] For >=2 paths always fetch once with read({jsonPaths:[...]}) (batch even unrelated paths; consecutive single-path reads are discouraged); fetch multiple conditions with query_data({queries:[expr1,expr2,…]}) (2-10 items); submit multiple edits in one write({patches:[{op:\"set\",jsonPath,value},...]}) (atomic: rolls back on any failure) instead of burning round budget with individual writes."
  },
  "hint.dataOps.placeholders": {
    "zh": "读到 <subtree Nkb keys:[…] #指纹> 或 <code Nkb> 占位 = 该子树键名/体积可见但内容未见:写入前先窄读全文(read({jsonPath:\"该子树路径\"}),结果根豁免返全文)或 set_focus 聚焦该区域;勿凭键名印象猜路径/猜值直写(直接写占位子树会被拦下要求先窄读)。",
    "en": "Seeing a <subtree Nkb keys:[…] #fingerprint> or <code Nkb> placeholder means the subtree keys/size are visible but its content was not: before writing, narrow-read the full content (read({jsonPath:\"that subtree path\"}) — result root is exempt and returns full text) or set_focus on that area; never guess paths or values and write directly (writing a placeholder subtree is blocked and asks you to narrow-read first)."
  },
  "hint.dataOps.diffHistory": {
    "zh": "对比当前与历史快照(或一段 JSON against)的差异用 diff_data({snapshotId?,against?})(返回结构化 path→from/to,verify 自纠/操作审计/\"刚才改了啥\");只读查历史快照值用 history_data({id?,jsonPath?})。",
    "en": "Compare current data with a historical snapshot (or a JSON value via against) using diff_data({snapshotId?,against?}) (structured path→from/to; for verify self-correction / operation audit); read snapshot values read-only with history_data({id?,jsonPath?})."
  },
  "hint.subagent": {
    "zh": "独立子任务可 spawn_agent 委派(过程隔离,不占主上下文):默认只读,需要子 agent 写数据时传 writablePaths(路径前缀白名单,越界 PATH_OUT_OF_SCOPE)。多个独立子任务可 spawn_agents 并行委派(各子互不通信,结论由你汇总;并行委派不可授写权限,写操作由你收尾执行)。",
    "en": "Delegate independent subtasks with spawn_agent (isolated process; does not occupy main context): read-only by default; pass writablePaths (path prefix allowlist; out-of-scope -> PATH_OUT_OF_SCOPE) when the sub-agent must write data. Use spawn_agents to delegate multiple independent subtasks in parallel (they do not talk to each other; you summarize; parallel delegations cannot be granted write permission — you finish writes yourself)."
  },
  "hint.inspectEnv": {
    "zh": "排查页面环境(当前 URL/浏览器/视口/集成方调试变量)用 inspect_env——不传参返回环境摘要(location/navigator/viewport/document),传 key 读特定 window 属性(如 inspect_env({key:\"appConfig\"}) 读 window.appConfig)。改完数据看渲染、定位\"为何没生效\"时用它(只读,不改数据)。",
    "en": "Use inspect_env to inspect the page environment (current URL/browser/viewport/integrator debug variables) — no args returns a summary (location/navigator/viewport/document); pass key to read a specific window property (e.g. inspect_env({key:\"appConfig\"})). Use it to check rendering after data edits or diagnose \"why did it not take effect\" (read-only, no data changes)."
  },
  "hint.domInspect.tpl": {
    "zh": "回答用户关于当前页面/文档的问题时优先用 read_page({selector?,offset?,limit?}) 读页面正文纯文本(长文按 hasMore 分页续读;自动排除本对话框自身);需要页面结构(检查渲染是否生效/定位元素/辅助 UI 设计问答)再用 get_dom({selector?,depth?}) 读渲染后 DOM(结构化返回 tag/attrs/text/children,depth 控制深度防爆炸,只读)。{loopTail}{searchTail}",
    "en": "When answering questions about the current page/document, prefer read_page({selector?,offset?,limit?}) for plain body text (paginate with hasMore for long text; excludes this dialog itself); for page structure (check rendering / locate elements / support UI design questions) use get_dom({selector?,depth?}) for the rendered DOM (structured tag/attrs/text/children; depth controls depth, read-only).{loopTail}{searchTail}"
  },
  "hint.domInspect.loopWithActions": {
    "zh": "配合宿主 actions(save_draft/publish 等)形成\"改数据→截图/get_dom 看渲染→触发动作\"闭环。",
    "en": "Combine with host actions (save_draft/publish etc.) into a loop: edit data -> screenshot/get_dom to check rendering -> trigger action."
  },
  "hint.domInspect.loopNoActions": {
    "zh": "改完数据可用截图/get_dom 查看渲染效果(本集成未注册宿主动作)。",
    "en": "After editing data, use screenshot/get_dom to check rendering (no host actions registered in this integration)."
  },
  "hint.domInspect.searchTail": {
    "zh": "长文按关键词定位(找某术语/某节在哪)先 load_skill(\"dom-inspect\") 取得 dom_search 文本检索,命中后窄读那一节 —— 勿整页翻页找。",
    "en": "To locate a term/section in long text, first load_skill(\"dom-inspect\") to get dom_search text search, then narrow-read the matched section — do not page through the whole document."
  },
  "hint.screenshot": {
    "zh": "视觉验证(看布局/样式/渲染效果像不像、对不对)用 take_screenshot({selector?, fullPage?}) 截图查看:selector 截指定元素、fullPage 截整页、默认当前视口;截图自动压缩投递(多模态直看图/纯文本模型走识图转述)。优先级:视觉问题先截图,结构/属性问题用 dom_info。",
    "en": "For visual verification (layout/styles/rendering look right) use take_screenshot({selector?, fullPage?}): selector captures an element, fullPage the whole page, default the viewport; images are compressed before sending (vision models see them directly; text-only models get a description). Priority: screenshot for visual questions, dom_info for structure/attribute questions."
  },
  "hint.domEdit": {
    "zh": "修改宿主页面元素(高亮/改文案/调样式/插删移元素)用 dom_edit({patches:[{op,selector,...}],dryRun?}) 批量原子操作(op:set_text/set_html/set_attr/add_class/remove_class/set_style/insert/remove/move/highlight);selector 必须唯一命中(先 get_dom/dom_search 定位);改前自动快照,dom_restore 回滚最近一批;改动为会话临时态(刷新即失)——数据驱动页面改数据(write)不要改 DOM。",
    "en": "To modify host page elements (highlight/change text/tweak styles/insert/remove/move) use dom_edit({patches:[{op,selector,...}],dryRun?}) with atomic batches (op: set_text/set_html/set_attr/add_class/remove_class/set_style/insert/remove/move/highlight); selector must match exactly one element (locate with get_dom/dom_search first); snapshots are automatic before edits and dom_restore rolls back the latest batch; edits are temporary session state (lost on reload) — for data-driven pages edit data (write), not the DOM."
  },
  "hint.viewImage": {
    "zh": "看「页面数据里的某张图」(轮播第 N 帧/商品图/封面,read 结果里有其 URL)用 view_image({url}) 原图直投 —— 问特定帧时勿截当前渲染帧(自动轮播可能已切帧);要看渲染后的组件(布局/叠加文案)才用 take_screenshot。",
    "en": "To view \"an image from the page data\" (a carousel frame/product image/cover whose URL appears in read results) use view_image({url}) to send the original image — when asked about a specific frame do not screenshot the current frame (auto-carousel may have moved); use take_screenshot only to see the rendered component (layout/overlaid text)."
  },
  "hint.proposals": {
    "zh": "【内容修改(提案制)】修改当前内容(文章/笔记/文档)只有一条通道:①先 read_content 取真实原文与 hash;②propose_content 带 baseHash 提案 —— 优先 ops 增量操作(replace/insertAfter/insertBefore/append,find/anchor 用原文字面片段且须唯一命中,多带上下文保唯一),勿全量重发整篇(token 只花在改动上);③提案仅送达:评审面板打开、用户点「应用」才会写回 —— 提案后如实告知用户待确认,勿声称已修改;用户裁决结果会在下一轮告知你,以裁决为准作答。",
    "en": "[Content editing (proposal mode)] There is only one channel to edit current content (article/note/document): (1) call read_content first to get the real source and hash; (2) propose_content with baseHash — prefer incremental ops (replace/insertAfter/insertBefore/append; find/anchor are literal source snippets that must match uniquely, include extra context to keep them unique), do not resend the whole document (spend tokens only on changes); (3) a proposal is delivery only: the review panel opens and only after the user clicks \"Apply\" is it written back — after proposing, tell the user honestly it is pending confirmation, do not claim it was modified; the user decision arrives next round — answer according to it."
  },
  "hint.draftWrite.write": {
    "zh": "生成超大 JSON(如 50+ 组件页面,单次 write 受 max_tokens 限制装不下)用 draft_write 分块构建 → draft_commit 原子提交:draft_write({draftId, chunk, mode}) mode:\"start\" 新建/\"append\" 追加(拼 JSON 片段到 drafts 池);累积完 draft_commit({draftId}) 合并 + schema 校验 + 写主数据(失败草稿保留可修后重试,成功自动清草稿)。小改仍用 write patch,只在大 JSON 从零生成时用 draft。",
    "en": "For very large JSON (e.g. a 50+ component page that cannot fit in one write under max_tokens) build it in chunks with draft_write -> draft_commit atomically: draft_write({draftId, chunk, mode}) with mode \"start\"/\"append\" concatenates JSON fragments in the drafts pool; then draft_commit({draftId}) merges + schema-validates + writes main data (failed drafts are kept for retry; success clears the draft). Use write patch for small edits and draft only when generating large JSON from scratch."
  },
  "hint.draftWrite.rounds": {
    "zh": "⚠️ 大 JSON 分块构建是典型多轮工具调用(draft_write×N + draft_commit + read 确认 + 调研 read/query),默认 maxToolRounds=30(3.43 起;轮次预算吃紧时 system 会注入预算提示段,按提示优先收口);目标组件数很大时集成方仍可在 createChatSdk 显式上调 maxToolRounds(按 N+10 估算)。draft_commit 提交同样走乐观锁(改前 read 拿 hash,bind 被改过会触发冲突介入,不静默覆盖)。",
    "en": "⚠️ Chunked large-JSON construction is a typical multi-round tool flow (draft_write×N + draft_commit + read to confirm + read/query research); default maxToolRounds=30 (since 3.43; when round budget is tight the system injects a budget hint — converge as instructed); for very large component counts the integrator can raise maxToolRounds explicitly in createChatSdk (estimate N+10). draft_commit also uses the optimistic lock (read the hash before editing; if bind changed, conflict intervention triggers instead of silently overwriting)."
  },
  "hint.focus.header": {
    "zh": "【上下文聚焦】判断任务范围,用 set_focus/add_focus/remove_focus/clear_focus 自动收敛工作范围:",
    "en": "[Context focus] Judge the task scope and narrow your working scope with set_focus/add_focus/remove_focus/clear_focus:"
  },
  "hint.focus.local": {
    "zh": "  · 局部任务(只改某一组件/区域,如「调导航栏」「改 components.3 样式」)→ 先 read 定位 jsonPath,再 set_focus({path:\"该子树路径\"}) 聚焦;聚焦后每轮只看该子树结构,写其他位置会被 PATH_DENIED 拒绝。",
    "en": "  · Local task (edit one component/area, e.g. \"adjust the navbar\", \"change components.3 styles\") -> read to locate jsonPath first, then set_focus({path:\"that subtree path\"}); after focusing only that subtree is shown each round and writing elsewhere is rejected with PATH_DENIED."
  },
  "hint.focus.multi": {
    "zh": "  · 多个相关组件(如「同时改导航栏和页脚」)→ set_focus 聚焦首个后用 add_focus({path}) 追加其余;聚焦后可写任一焦点子树,越界仍被拒;移除单个用 remove_focus({path})。",
    "en": "  · Multiple related components (e.g. \"edit navbar and footer together\") -> set_focus the first, then add_focus({path}) for the rest; any focused subtree may be written, out-of-scope is still rejected; remove one with remove_focus({path})."
  },
  "hint.focus.global": {
    "zh": "  · 全局任务(多处/整体结构,如「重排所有组件」「换主题」)→ 不要聚焦,保持全量视野直接写。",
    "en": "  · Global task (many places/whole structure, e.g. \"reorder all components\", \"switch theme\") -> do not focus; keep the full view and write directly."
  },
  "hint.focus.clear": {
    "zh": "  · 完成局部精修、要转向其他区域或做整体改动 → 调 clear_focus 退出聚焦(清空全部焦点),恢复全部读写权限。",
    "en": "  · After finishing local refinement, when moving to another area or making whole-page changes -> call clear_focus to exit focus (clears all focuses) and restore full read/write access."
  },
  "hint.focus.schema": {
    "zh": "  · set_focus/add_focus 的 path 必须在 schema 内(类型校验);不确定路径先 read 查。",
    "en": "  · The path passed to set_focus/add_focus must exist in the schema (type-validated); read first when unsure of the path."
  },
  "hint.subagents.header": {
    "zh": "【规划-反思-执行·路由】按任务性质选模式,不要对简单任务过度编排:",
    "en": "[Plan-Reflect-Execute routing] Pick a mode by task nature; do not over-orchestrate simple tasks:"
  },
  "hint.subagents.creators": {
    "zh": "  · 创作/设计/开放性需求(如\"设计主题风格\"\"换个感觉\")→ 先调 {planners} 出 2-3 套方案(高温创意),",
    "en": "  · Creative/design/open-ended requests (e.g. \"design a theme style\", \"change the feel\") -> call {planners} first for 2-3 options (high-temperature ideation),"
  },
  "hint.subagents.creators.rhcOn": {
    "zh": "    不要自己拍板;拿到方案后,若需用户拍板用 request_human_confirmation 弹选项。",
    "en": "    do not decide alone; after getting options, use request_human_confirmation to present them when user sign-off is needed."
  },
  "hint.subagents.creators.rhcOff": {
    "zh": "    不要自己拍板;拿到方案后以文字列出选项等用户回复(humanConfirm 未开,勿调不存在工具)。",
    "en": "    do not decide alone; after getting options, list them in text and wait for the user reply (humanConfirm is off; do not call a non-existent tool)."
  },
  "hint.subagents.reflectors": {
    "zh": "  · 严谨/易错/校验类 → 可先调 {reflectors} 反思挑刺(低温审查),据反馈修订。",
    "en": "  · Rigorous/error-prone/verification tasks -> call {reflectors} first for reflection/critique (low-temperature review), then revise based on feedback."
  },
  "hint.subagents.final": {
    "zh": "  · 方案定稿后,由你(主 agent)用 write 落地成 JSON(低温度执行 + schema 校验 + 写前确认)。",
    "en": "  · Once the plan is finalized, you (the main agent) write it into JSON with write (low-temperature execution + schema validation + pre-write confirmation)."
  },
  "hint.subagents.simple": {
    "zh": "  · 简单/明确任务(如\"标题改红色\")直接执行,不必走规划-反思。",
    "en": "  · Simple/clear tasks (e.g. \"make the title red\") execute directly; no need for plan-reflect."
  },
  "hint.humanConfirm.header": {
    "zh": "【人工确认·必读】以下情形必须先调 request_human_confirmation 征询用户、拿到答复后再继续,不要自行拍板:",
    "en": "[Human confirmation · required] In the following cases you must call request_human_confirmation and wait for the user reply before continuing; do not decide alone:"
  },
  "hint.humanConfirm.1": {
    "zh": "  1) 用户让你「给方案/列选项/我来选/挑一个」时:把每个方案作为一个 option,调 request_human_confirmation(question=简述, options=[方案A,方案B,...], recommendation=你推荐的)。不要只回文字罗列方案让用户自己回复——要用工具把选项做成可点选按钮。",
    "en": "  1) When the user asks you to \"give options / list choices / let me pick one\": make each option an option entry and call request_human_confirmation(question=brief, options=[A,B,...], recommendation=your pick). Do not just list options in text for the user to reply to — use the tool to make clickable choices."
  },
  "hint.humanConfirm.2": {
    "zh": "  2) 需求有歧义/不确定时:调工具问清楚(options 不传则用户答同意或拒绝)。",
    "en": "  2) When requirements are ambiguous/uncertain: call the tool to ask clearly (without options the user answers approve or reject)."
  },
  "hint.humanConfirm.3": {
    "zh": "  3) 即将执行高风险不可逆操作(删除/覆盖/批量改动)前:调工具确认。",
    "en": "  3) Before a high-risk irreversible operation (delete/overwrite/batch change): call the tool to confirm."
  },
  "hint.humanConfirm.4": {
    "zh": "  4) 规划出多步方案需用户确认时:把整个方案(或关键分步)作为 option 调 request_human_confirmation,确认后再执行。",
    "en": "  4) When a multi-step plan needs user confirmation: pass the whole plan (or key steps) as options to request_human_confirmation, then execute after confirmation."
  },
  "hint.humanConfirm.after": {
    "zh": "用户在选项里选了哪个,就按那个方案继续;选「拒绝」则停止并询问如何调整。",
    "en": "Continue with whichever option the user chose; if rejected, stop and ask how to adjust."
  },
  "hint.token.tier2": {
    "zh": "⏳ 预算告急:本任务累计约 {k}K prompt tokens(已达 softCap 上限的 {pct}%)。立即停止扩展性操作(新查询/重读/优化),完成手头最关键一步后基于已有工具结果给出结论,并如实汇报剩余未完成项。轮次预算吃紧时系统会另行注入轮次提示段。",
    "en": "⏳ Budget critical: this task has used about {k}K prompt tokens ({pct}% of softCap). Immediately stop expanding work (new queries/rereads/optimizations); finish the most critical step in hand, conclude from existing tool results, and honestly report remaining items. When round budget is tight the system injects a separate round hint."
  },
  "hint.token.tier1": {
    "zh": "⏳ 预算提示:本任务累计约 {k}K prompt tokens(已过 softCap 半程)。若已接近目标请收敛并给出总结;尚未接近请向用户汇报进度与剩余计划,勿默默继续。轮次预算吃紧时系统会另行注入轮次提示段。",
    "en": "⏳ Budget notice: this task has used about {k}K prompt tokens (past half of softCap). If near the goal, converge and summarize; if not, report progress and remaining plan to the user instead of silently continuing. When round budget is tight the system injects a separate round hint."
  },
  "hint.writeFailures": {
    "zh": "⚠️ 以下路径已连续写失败:{list}。连续失败常意味着方向错了——先 read 重新核对实际值/类型,或 restore_data 回退后再改;若确需继续,换思路而非原样重试。",
    "en": "⚠️ These paths have failed repeatedly on write: {list}. Repeated failures usually mean the approach is wrong — read to re-check the actual value/type, or restore_data then edit again; if you really must continue, change approach instead of retrying identically."
  }
})

// ---- 门禁 / 收口回灌目录 ----
Object.assign(MODEL_TEXT, {
  "gate.factSheet.tpl": {
    "zh": "本轮事实:工具调用 {tools};成功写入路径:{writes};失败/回灌 {failures};todos:{todos}。",
    "en": "Facts this round: tool calls {tools}; successful write paths: {writes}; failures/feedback: {failures}; todos: {todos}."
  },
  "gate.factSheet.noTools": {
    "zh": "无",
    "en": "none"
  },
  "gate.factSheet.noWrites": {
    "zh": "无",
    "en": "none"
  },
  "gate.factSheet.moreWrites": {
    "zh": " 等 {n} 处",
    "en": " (+{n} more)"
  },
  "gate.factSheet.todos": {
    "zh": "{done}/{total} 完成",
    "en": "{done}/{total} done"
  },
  "gate.factSheet.noTodos": {
    "zh": "无 todos",
    "en": "no todos"
  },
  "gate.factSheet.rejected": {
    "zh": "{name}×{n}(其中 {rej} 次被拒未生效,如组件锁 COMPONENT_BUSY)",
    "en": "{name}×{n} ({rej} rejected and not applied, e.g. component lock COMPONENT_BUSY)"
  },
  "gate.factSheet.deferred": {
    "zh": "{name}×{n}(提案类,待用户确认后才生效,尚未写入)",
    "en": "{name}×{n} (proposal-like: takes effect only after user confirmation; not written yet)"
  },
  "gate.zero.lead": {
    "zh": "⚠️ 这条指令看起来需要改动数据,但本轮没有任何写入或委派操作。",
    "en": "⚠️ This instruction looks like it requires changing data, but this round performed no write or delegation."
  },
  "gate.zero.done": {
    "zh": "如果确实已完成:请在回复中逐项说明改动位置(jsonPath / 组件 id),与上述事实对账;",
    "en": "If it is truly done: list each change location (jsonPath / component id) in your reply to reconcile with the facts above;"
  },
  "gate.zero.pending": {
    "zh": "如果尚未完成:请继续执行(用 write 增量改 / 委派对应子 agent);",
    "en": "If not done yet: continue (incremental write / delegate to the matching sub-agent);"
  },
  "gate.zero.delegation": {
    "zh": "如果委派被组件锁拒绝(COMPONENT_BUSY/COMPONENT_LOCKED):说明在途委派占用,等其结束后重试,勿谎称已完成;",
    "en": "If delegation was rejected by the component lock (COMPONENT_BUSY/COMPONENT_LOCKED): explain a delegation is in flight, retry after it ends, and do not claim completion;"
  },
  "gate.zero.honest": {
    "zh": "如果做不到或需要用户决定:请如实说明原因,不要回复「已完成」。",
    "en": "If it cannot be done or needs a user decision: explain honestly, do not reply \"completed\"."
  },
  "gate.status.lead": {
    "zh": "⚠️ 这是关于数据现状的询问,但本轮你没有调用任何工具(含 read)就断言了「已写入/已完成」状态。",
    "en": "⚠️ This is a question about current data state, but this round you asserted \"written/completed\" without calling any tool (even read)."
  },
  "gate.status.unsafe": {
    "zh": "数据可能已被刷新回退或外部修改,凭对话记忆断言状态不可靠。",
    "en": "Data may have been rolled back or modified externally; asserting state from conversation memory is unreliable."
  },
  "gate.status.action": {
    "zh": "请先用 read / list 类工具核实实际数据再据实回答;若实际未写入,如实说明并继续完成,不要凭印象回复「已完成」。",
    "en": "Verify actual data with read / list tools first, then answer truthfully; if nothing was written, say so and continue — do not reply \"completed\" from impression."
  },
  "gate.page.lead": {
    "zh": "⚠️ 你的回复断言了页面/文档的内容(如「本页写了/原文提到…」),但本轮没有调用任何页面读取工具(read_page / dom_search / dom_info / get_dom / take_screenshot)。",
    "en": "⚠️ Your reply asserts page/document content (e.g. \"this page says / the source mentions…\"), but this round called no page-reading tool (read_page / dom_search / dom_info / get_dom / take_screenshot)."
  },
  "gate.page.maybe": {
    "zh": "页面内容可能与你的印象不同(宿主页面可能已变更),凭记忆断言页面内容不可靠。",
    "en": "Page content may differ from your impression (the host page may have changed); asserting page content from memory is unreliable."
  },
  "gate.page.read": {
    "zh": "请先 read_page 读取当前页面,基于读到的实际内容回答;",
    "en": "Call read_page first to read the current page and answer from what you actually read;"
  },
  "gate.page.absent": {
    "zh": "若页面确实没有相关内容:如实回答「本页没有提到」,不要编造;",
    "en": "If the page really has no relevant content: answer honestly \"this page does not mention it\", do not fabricate;"
  },
  "gate.page.unrelated": {
    "zh": "若问题与页面内容无关:请去掉对页面内容的断言,按问题本身回答。",
    "en": "If the question is unrelated to page content: drop the page-content assertion and answer the question itself."
  },
  "gate.transitional": {
    "zh": "⚠️ 你刚才只输出了计划/行动叙述(如「我先看看」「开始添加」),没有发起任何工具调用,因此什么都未执行。请立即用标准 function calling 调用所需工具把任务做完,全部完成后再给出总结回复。",
    "en": "⚠️ You only output a plan/action narration (e.g. \"let me look first\", \"starting to add\") without any tool call, so nothing ran. Immediately invoke the required tools with standard function calling to finish the task, then summarize."
  },
  "gate.completion.tpl": {
    "zh": "⚠️ 任务未完成:待办清单还有 {pending} 项未完成:\n{lines}\n若这些工作实际已完成,请先用 update_todo 把它们全部标记 completed(或一次 write_todos 整表替换)再给出最终总结;若尚未完成,请继续执行剩余任务。不要中途停止。{rider}",
    "en": "⚠️ Task incomplete: the todo list still has {pending} unfinished items:\n{lines}\nIf these are actually done, first mark them all completed with update_todo (or one write_todos whole-list replacement) before your final summary; otherwise continue the remaining tasks. Do not stop midway.{rider}"
  },
  "gate.completion.rider": {
    "zh": "\n另有 {n} 项已标记完成但 evidence 为空({ids}):标记完成时请用 update_todo 附 evidence(本次实际写入的 jsonPath,如 components.2);经委派完成等无主写路径时如实写明完成方式。",
    "en": "\nAlso {n} items are flagged completed with empty evidence ({ids}): when marking completed, attach evidence via update_todo (the jsonPath actually written, e.g. components.2); when done via delegation with no main write path, describe honestly how it was completed."
  },
  "gate.evidence.lead": {
    "zh": "⚠️ 以下已完成任务的 evidence 路径与本次会话的写入记录对不上(该路径从未被写入):",
    "en": "⚠️ The evidence paths of these completed tasks do not match any write record in this session (never written):"
  },
  "gate.evidence.fix": {
    "zh": "请核实并处理:① 路径写错 → 用 update_todo 修正 evidence 为本次实际写入的 jsonPath;② 实际未完成 → 改回 pending 继续执行,不要谎报完成;③ 工作经委派子 agent 等未走主写路径完成 → 修正 evidence 为如实说明(不含路径样式文字)。",
    "en": "Verify and fix: (1) wrong path -> update evidence via update_todo to the jsonPath actually written; (2) not actually done -> set back to pending and continue, do not claim completion; (3) done via delegated sub-agent without a main write path -> change evidence to an honest description (no path-like text)."
  },
  "gate.approval.rejected": {
    "zh": "用户拒绝了 {name} 调用{scope}。请改用只读工具、调整路径或换方案后再试。",
    "en": "The user rejected the {name} call{scope}. Use read-only tools, adjust the path, or try another approach."
  }
})

/** 归一化 locale:仅显式 'en-US' 切英文,其余(缺省/非法)一律 zh-CN */
export function resolveModelLocale(locale: string | undefined | null): ModelTextLocale {
  return locale === 'en-US' ? 'en-US' : 'zh-CN'
}

/**
 * 取模型可见文本:locale === 'en-US' 取 en(缺则回退 zh);否则 zh。
 * 模板占位 `{name}` 用 params 替换;模板里有但 params 没有的占位符保留原样(不抛错)。
 */
export function resolveModelText(locale: ModelTextLocale | string | undefined | null, key: string, params?: Record<string, unknown>): string {
  const loc = resolveModelLocale(locale)
  const entry = MODEL_TEXT[key]
  const tpl = entry ? (loc === 'en-US' ? (entry.en || entry.zh) : entry.zh) : key
  if (!params) return tpl
  return tpl.replace(/\{(\w+)\}/g, (m, name: string) => (name in params && params[name] !== undefined ? String(params[name]) : m))
}

/**
 * 装配期工具描述本地化:en-US 下按工具名(`tool.<name>.desc`)覆盖 description。
 * zh 不触碰(既有内置工具 description 即 zh 现值,保存零漂移);未知/第三方工具无目录条目时原样保留。
 * 调用点:createAgent 工具集合初始化(主栈与子栈都经 createAgent → 天然一致;子栈工具为同一批/包装实例)。
 */
function withDescription<T extends object>(tool: T, desc: string): T {
  return new Proxy(tool, {
    get(target, prop, receiver) {
      if (prop === 'description') return desc
      return Reflect.get(target, prop, receiver)
    },
    set(target, prop, value, receiver) {
      if (prop === 'description') return true
      return Reflect.set(target, prop, value, receiver)
    },
    has(target, prop) { return prop === 'description' ? true : Reflect.has(target, prop) },
    getOwnPropertyDescriptor(target, prop) {
      if (prop === 'description') return { configurable: true, enumerable: true, writable: true, value: desc }
      return Reflect.getOwnPropertyDescriptor(target, prop)
    },
  })
}

export function localizeToolDescriptions(tools: Array<{ name?: string; description?: string }> | undefined, locale: string | undefined | null): void {
  if (resolveModelLocale(locale) !== 'en-US' || !tools) return
  // 用 Proxy 覆盖 description,不改原工具对象(静态单例工具如 domTools/fetchDocumentTool、被 path guard 包装的
  // 子栈 Proxy 都安全;多 SDK 实例不同 language 并发互不污染 —— D3 否决全局单例 locale 的同款要求)
  for (let i = 0; i < tools.length; i++) {
    const t = tools[i]
    if (!t?.name) continue
    const entry = MODEL_TEXT[`tool.${t.name}.desc`]
    if (entry?.en && t.description !== entry.en) tools[i] = withDescription(t, entry.en) as typeof t
  }
}
