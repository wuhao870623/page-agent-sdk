# Tasks

> 约定:每任务完成即勾选;实施注记(与设计的偏差、踩到的坑)直接写在任务行下。顺序:1 → 2 → 3 → 4 → 5,其中第 2 组与后面没有依赖,可以先做先发。回归用例取自评审复现 `local/review-2026-12-23/repro/`(security-build / host-tools / dataops-write 各子目录),先红后绿。

## 1 · 基线与兼容样本(动代码之前)

- [ ] 1.1 采集沙箱兼容样本:从 `doc/usage-guide*.md`、`examples/`、既有 selftest 里出现的全部沙箱脚本,连同各自的输入与期望输出,整理成 selftest 的常驻样本集。验证:样本集在当前代码上全部通过。
- [ ] 1.2 采集净化与围栏的基线快照:一组典型 Markdown(含任务清单、表格、代码块)的渲染结果;`fetch_document` 与 RAG untrusted 回执的现文本。验证:快照断言在当前代码上全绿。

## 2 · 诊断打码与抓取限额(小而独立)

- [ ] 2.1 诊断导出按键名打码(#36、#34):`sdk/diagnostics.ts` 的遍历里对凭据类键名打码、对所有字符串值做 URL 凭据打码(设计 D5)。回归用例取自 `repro/security-build/diag-url-mask.mts`。验证:修前报告含明文密钥与 `?token=`(红),修后均为打码占位;`tokenCount` 一类字段原样保留。
- [ ] 2.2 `fetch_document` 流式限额与类型闸(#23):上限 2MB,非文本类型拒绝,回执带建议(设计 D6)。回归用例取自 `repro/host-tools/r10-fetchdoc.mts` 与 `r11-vfs-oom.mts`。验证:修前 8MB 文本与二进制都原样返回并触发 vfs 强删(红),修后被拒且 vfs 里既有的大结果不受影响。

## 3 · 沙箱(#1)

- [ ] 3.1 入口扫描补字符串下标形态:计算成员访问与拼接取名里能静态看出的形态一律拒绝,回执说明原因。回归用例取自 `repro/dataops-write/r5-sandbox.ts` 与 `repro/security-build/sandbox-bypass.mjs`。验证:修前放行(红),修后被拒;1.1 的兼容样本不受影响。
- [ ] 3.2 运行时全局白名单(设计 D1):Worker 前导脚本收敛全局与原型链,置空函数构造器。验证:browser E2E 新增「外发拦截」用例 —— 评审里的拼接取名脚本在真实浏览器里执行,接收端零请求;`(() => {}).constructor("return 1")` 抛错;1.1 的兼容样本结果逐一相同。
- [ ] 3.3 受保护字段真值不进沙箱:transform 与 query 的入参改用占位符投影(设计 D2);写回的保护字段强制保持既有行为。验证:冻结字段在脚本里读出的是占位符;写回后冻结值不变;既有的 eval transform 用例(含 `fix-silent-data-loss` 新增的那组)仍绿。
- [ ] 3.4 文档与 deferred:`doc/usage-guide*.md` 的 eval_script 一节写明边界与建议;`openspec/deferred.md:266` 的条目按新边界重新评估并留痕。验证:文档里没有「数据发不出」这类绝对表述。

## 4 · 净化白名单与 dom_edit 危险闸(#13、#12)

- [ ] 4.1 净化改显式白名单(设计 D3),任务清单复选框的例外带断言。回归用例取自 `repro/security-build/markdown-dompurify-profile.mjs`。验证:修前 `<style>` / `<form>` 放行(红),修后被剥;1.2 的 Markdown 基线快照逐一相同;既有的 xss-sanitize browser 用例不红。
- [ ] 4.2 `set_html` 与 `insert` 的 HTML 走同一净化。回归用例取自 `repro/security-build/domedit-gate-bypass.mjs`。验证:browser E2E 里 `set_html` 与 `insert` 的 `onerror` 不执行(修前执行,红)。
- [ ] 4.3 URL 闸、`srcdoc`、安全属性、SDK 祖先保护、行内样式限制(设计 D4 的 1、2、3、4、5)。验证:browser E2E 每条一个用例(控制字符前缀的 `javascript:`、iframe 的 `srcdoc`、摘除 `sandbox`、对 SDK 根祖先 `set_html`、`position: fixed` 覆盖层),全部被拒且宿主页面无变化;既有的 dom-edit browser 用例不红。

## 5 · 正则与围栏(#14、围栏完整性)

- [ ] 5.1 `search_data` 正则模式的星高检查与测试长度上限(设计 D7)。回归用例取自 `repro/security-build/redos-search.ts`。验证:`(\w+\s?)+$` 被拒并给建议(修前 26 字符叶子 556ms,红);`^banner$`、`卡\d+` 照常;长叶子场景在预算内返回。
- [ ] 5.2 围栏标记带唯一标识并中和正文同形行(设计 D8);更新锁定字面值的快照。验证:`repro/host-tools/r6-fence-image-mcp.mts` 里围栏提前闭合的断言转绿;两通道输出仍逐字一致(既有单源断言);两次调用的标识不同;trusted 回执逐字节不变。

## 6 · 文档、计数与门禁

- [ ] 6.1 `doc/usage-guide.md` 与 `.en.md`:eval_script 的边界、dom_edit 的限制(哪些属性与样式不可设)、fetch_document 的体积与类型上限、search_data 正则的限制、围栏标记形态。`CHANGELOG.md`:Fixed(七条,各附修前实测)、Changed(净化与围栏带来的文本与放行范围变化)。`CLAUDE.md`:对应五处契约句。验证:中英文档同步。
- [ ] 6.2 评审报告标注:`local/review-2026-12-23/REPORT.md` 的 #1、#12、#13、#14、#23、#34、#36 标注已修。验证:`openspec validate contain-untrusted-execution --strict` 通过。
- [ ] 6.3 全量门禁:`npm run build && npm test && npm run test:e2e && npm run test:browser && npm run test:exports && npm run test:types && npm run test:types-alignment && npm run test:types-novue && npm run test:size`(browser 套件独占跑);真 LLM 复跑 `npm run test:real` 的 `uispec` 套件,确认净化收紧后正常回复的渲染没有误伤。验证:各命令退出码 0,计数与 CLAUDE.md 一致。

## Workflow follow-up

- 全绿后按 CLAUDE.md「发布触发约定」询问用户是否发布;发 minor。第 2 组可单独先发一个 patch。
- 发布后归档:确认 `openspec archive` 把四个新 capability 落到 `openspec/specs/`,并把 `content-trust-fencing` 的 MODIFIED 增量合入既有 spec;从 `openspec/changes/README.md` 移除条目。
