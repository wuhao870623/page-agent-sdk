/**
 * 自测脚本 —— 验证 SDK 核心逻辑(不依赖 LLM/浏览器)
 * 运行:npm test(tsx 跑,esbuild bundle → node)
 * 测试代码按模块拆分在 ./modules/*.ts,本文件为 runner:setup + 依次调用各模块 + 汇总
 */
import { run as run_sec_01 } from './modules/sec-01'
import { run as run_sec_02 } from './modules/sec-02'
import { run as run_sec_03 } from './modules/sec-03'
import { run as run_sec_04 } from './modules/sec-04'
import { run as run_sec_05 } from './modules/sec-05'
import { run as run_sec_06 } from './modules/sec-06'
import { run as run_sec_07 } from './modules/sec-07'
import { run as run_sec_08 } from './modules/sec-08'
import { run as run_sec_09 } from './modules/sec-09'
import { run as run_sec_10 } from './modules/sec-10'
import { run as run_sec_11 } from './modules/sec-11'
import { run as run_sec_12 } from './modules/sec-12'
import { run as run_sec_13 } from './modules/sec-13'
import { run as run_sec_14 } from './modules/sec-14'
import { run as run_sec_15 } from './modules/sec-15'
import { run as run_sec_16 } from './modules/sec-16'
import { run as run_sec_17 } from './modules/sec-17'
import { run as run_sec_18 } from './modules/sec-18'
import { run as run_sec_19 } from './modules/sec-19'
import { run as run_sec_20 } from './modules/sec-20'
import { run as run_sec_21 } from './modules/sec-21'
import { run as run_sec_22 } from './modules/sec-22'
import { run as run_sec_23 } from './modules/sec-23'
import { run as run_sec_24 } from './modules/sec-24'
import { run as run_sec_25 } from './modules/sec-25'
import { run as run_sec_26 } from './modules/sec-26'
import { run as run_sec_27 } from './modules/sec-27'
import { run as run_sec_28 } from './modules/sec-28'
import { run as run_sec_29 } from './modules/sec-29'
import { run as run_sec_30 } from './modules/sec-30'
import { run as run_sec_31 } from './modules/sec-31'
import { run as run_sec_32 } from './modules/sec-32'
import { run as run_sec_33 } from './modules/sec-33'
import { run as run_sec_34 } from './modules/sec-34'
import { run as run_sec_35 } from './modules/sec-35'
import { run as run_sec_36 } from './modules/sec-36'
import { run as run_sec_37 } from './modules/sec-37'
import { run as run_sec_38 } from './modules/sec-38'
import { run as run_sec_39 } from './modules/sec-39'
import { run as run_sec_40 } from './modules/sec-40'
import { run as run_sec_41 } from './modules/sec-41'
import { run as run_sec_43 } from './modules/sec-43'
import { run as run_sec_44 } from './modules/sec-44'
import { run as run_sec_45 } from './modules/sec-45'
import { run as run_sec_46 } from './modules/sec-46'
import { run as run_sec_47 } from './modules/sec-47'
import { run as run_sec_48 } from './modules/sec-48'
import { run as run_sec_49 } from './modules/sec-49'
import { run as run_sec_50 } from './modules/sec-50'
import { run as run_sec_51 } from './modules/sec-51'
import { run as run_sec_52 } from './modules/sec-52'
import { run as run_sec_53 } from './modules/sec-53'
import { run as run_sec_54 } from './modules/sec-54'
import { run as run_sec_55 } from './modules/sec-55'
import { run as run_sec_56 } from './modules/sec-56'
import { run as run_sec_57 } from './modules/sec-57'
import { run as run_sec_58 } from './modules/sec-58'
import { run as run_sec_59 } from './modules/sec-59'
import { run as run_sec_60 } from './modules/sec-60'
import { run as run_sec_61 } from './modules/sec-61'
import { run as run_sec_62 } from './modules/sec-62'
import { run as run_sec_63 } from './modules/sec-63'
import { run as run_sec_64 } from './modules/sec-64'
import { run as run_sec_65 } from './modules/sec-65'
import { run as run_sec_66 } from './modules/sec-66'
import { run as run_sec_67 } from './modules/sec-67'
import { run as run_sec_68 } from './modules/sec-68'
import { run as run_sec_69 } from './modules/sec-69'
import { run as run_sec_70 } from './modules/sec-70'
import { run as run_sec_71 } from './modules/sec-71'
import { run as run_sec_72 } from './modules/sec-72'
import { run as run_sec_73 } from './modules/sec-73'
import { run as run_sec_74 } from './modules/sec-74'
import { run as run_sec_75 } from './modules/sec-75'
import { run as run_sec_76 } from './modules/sec-76'
import { run as run_sec_77 } from './modules/sec-77'
import { run as run_sec_78 } from './modules/sec-78'
	import { run as run_sec_79 } from './modules/sec-79'
import { run as run_sec_80 } from './modules/sec-80'
import { run as run_sec_81 } from './modules/sec-81'
import { run as run_sec_82 } from './modules/sec-82'
import { run as run_sec_83 } from './modules/sec-83'
import { run as run_sec_85 } from './modules/sec-85'
import { run as run_sec_86 } from './modules/sec-86'
import { run as run_sec_87 } from './modules/sec-87'
import { run as run_sec_88 } from './modules/sec-88'
import { run as run_sec_89 } from './modules/sec-89'
import { run as run_sec_90 } from './modules/sec-90'
import { run as run_sec_91 } from './modules/sec-91'
import { run as run_sec_92 } from './modules/sec-92'
import { run as run_sec_93 } from './modules/sec-93'
import { run as run_sec_94 } from './modules/sec-94'
import { run as run_sec_95 } from './modules/sec-95'
import { run as run_sec_98 } from './modules/sec-98'
import { run as run_sec_99 } from './modules/sec-99'
import { run as run_sec_100 } from './modules/sec-100'
import { run as run_sec_101 } from './modules/sec-101'
import { run as run_sec_102 } from './modules/sec-102'
import { run as run_sec_103 } from './modules/sec-103'
import { run as run_sec_104 } from './modules/sec-104'
import { run as run_sec_105 } from './modules/sec-105'
import { run as run_sec_106 } from './modules/sec-106'
import { run as run_sec_107 } from './modules/sec-107'
import { run as run_sec_108 } from './modules/sec-108'
import { run as run_sec_109 } from './modules/sec-109'
import { run as run_sec_110 } from './modules/sec-110'
import { run as run_sec_111 } from './modules/sec-111'
import { run as run_sec_112 } from './modules/sec-112'
import { run as run_sec_113 } from './modules/sec-113'
import { run as run_sec_114 } from './modules/sec-114'
import { run as run_sec_115 } from './modules/sec-115'
import { run as run_sec_116 } from './modules/sec-116'
import { run as run_sec_117 } from './modules/sec-117'
import { run as run_sec_118 } from './modules/sec-118'
import { run as run_sec_119 } from './modules/sec-119'
import { run as run_sec_120 } from './modules/sec-120'
import { run as run_sec_121 } from './modules/sec-121'
import { run as run_sec_122 } from './modules/sec-122'
import { run as run_sec_123 } from './modules/sec-123'
import { run as run_sec_124 } from './modules/sec-124'
import { run as run_sec_125 } from './modules/sec-125'
import { run as run_sec_126 } from './modules/sec-126'
import { run as run_sec_127 } from './modules/sec-127'
import { run as run_sec_128 } from './modules/sec-128'
import { run as run_sec_129 } from './modules/sec-129'
import { run as run_sec_130 } from './modules/sec-130'
import { run as run_sec_131 } from './modules/sec-131'
import { run as run_sec_132 } from './modules/sec-132'
import { run as run_sec_134 } from './modules/sec-134'
import { run as run_sec_135 } from './modules/sec-135'
import { run as run_sec_136 } from './modules/sec-136'
import { run as run_sec_137 } from './modules/sec-137'
import { run as run_sec_138 } from './modules/sec-138'
import { run as run_sec_139 } from './modules/sec-139'
import { run as run_sec_140 } from './modules/sec-140'
import { run as run_sec_141 } from './modules/sec-141'
import { run as run_sec_142 } from './modules/sec-142'
import { run as run_sec_143 } from './modules/sec-143'
import { run as run_sec_144 } from './modules/sec-144'
import { run as run_sec_145 } from './modules/sec-145'
import { run as run_sec_146 } from './modules/sec-146'
import { run as run_sec_147 } from './modules/sec-147'
import { run as run_sec_148 } from './modules/sec-148'
import { run as run_sec_149 } from './modules/sec-149'
import { run as run_sec_150 } from './modules/sec-150'
import { run as run_sec_151 } from './modules/sec-151'
import { run as run_sec_152 } from './modules/sec-152'
import { run as run_sec_153 } from './modules/sec-153'
import { run as run_sec_154 } from './modules/sec-154'
import { run as run_sec_155 } from './modules/sec-155'

// tsx 运行时由 node 提供 process;tsc 静态检查无 @types/node,显式声明其类型
declare const process: { exit(code?: number): never; env: Record<string, string | undefined> }

// mock 全局 window(供 verify/checkpoint 旧 windowProps 模式测试 fallback 读;单对象 data 模型的 dataOps 不依赖 window,bind 由 createDataOps({bind}) 传入)
;(globalThis as any).window = { app: { theme: 'light', count: 0 } }

let passed = 0
let failed = 0
function assert(cond: unknown, msg: string): void {
  if (Boolean(cond)) {
    passed++
    console.log('  ✓', msg)
  } else {
    failed++
    console.error('  ✗ FAIL:', msg)
  }
}
async function invoke(tool: any, args: any, config?: unknown): Promise<string> {
  // config 可选:透传工具第二参(sec-82 需注入 configurable.__pgDataScope 模拟主/子 scope)
  const r = await (config !== undefined ? tool.invoke(args, config) : tool.invoke(args))
  // 工具显式上报 outcome 的返回形态(structure-tool-outcomes / design D2):真实执行器(coreExecTool)会取 content 与
  // outcome;测试直接 invoke 时同样解包成 content 文本,既有断言照旧
  return (r && typeof r === 'object' && '__pgToolOutcome' in r) ? String(r) : r
}
const byName = (tools: any[]) => Object.fromEntries(tools.map((t) => [t.name, t])) as Record<string, any>

const ctx = { assert, invoke, byName }

// ---- 模块级汇总(v5-api-config-redesign 任务 0.5)----
// 每个模块跑完打印一行模块级通过数;设置环境变量 SELFTEST_MODULE_BASELINE=<文件路径> 时把 { "sec-NN": 通过数 }
// 按键序写成 JSON(tests/baselines/selftest-modules.json),供 scripts/check-test-counts.mjs --floors 逐模块比较下限 ——
// 断言总数不低于基线证明不了功能不减(模块内删 20 条、别处补 20 条,总数不变)。末尾 `==== N, M failed ====` 格式不变。
const modulePassed: Record<string, number> = {}
async function runModule(id: string, fn: () => Promise<void> | void): Promise<void> {
  const passedBefore = passed, failedBefore = failed
  await fn()
  modulePassed[id] = passed - passedBefore
  console.log(`[selftest:${id}] ${passed - passedBefore} passed, ${failed - failedBefore} failed`)
}
async function writeModuleBaseline(): Promise<void> {
  const target = process.env.SELFTEST_MODULE_BASELINE
  if (!target) return
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const { dirname } = await import('node:path')
  const sorted: Record<string, number> = {}
  for (const k of Object.keys(modulePassed).sort(naturalModuleOrder)) sorted[k] = modulePassed[k]
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(sorted, null, 2) + '\n', 'utf8')
  console.log(`[selftest] 模块级基线已写入 ${target}(${Object.keys(sorted).length} 个模块,${passed} 条通过)`)
  if (failed > 0) console.error(`[selftest] ⚠️ 本次有 ${failed} 条失败,基线里对应模块的通过数偏低,不要拿它当迁移下限`)
}
/** 模块 id 自然序:sec-2 排在 sec-10 之前(纯字典序会把 sec-100 排到 sec-11 前面,人读基线文件时难受) */
function naturalModuleOrder(a: string, b: string): number {
  const na = /^sec-(\d+)$/.exec(a), nb = /^sec-(\d+)$/.exec(b)
  if (na && nb) return Number(na[1]) - Number(nb[1])
  return a < b ? -1 : a > b ? 1 : 0
}

;(async () => {
  await runModule('sec-01', () => run_sec_01(ctx))
  await runModule('sec-02', () => run_sec_02(ctx))
  await runModule('sec-03', () => run_sec_03(ctx))
  await runModule('sec-04', () => run_sec_04(ctx))
  await runModule('sec-05', () => run_sec_05(ctx))
  await runModule('sec-06', () => run_sec_06(ctx))
  await runModule('sec-07', () => run_sec_07(ctx))
  await runModule('sec-08', () => run_sec_08(ctx))
  await runModule('sec-09', () => run_sec_09(ctx))
  await runModule('sec-10', () => run_sec_10(ctx))
  await runModule('sec-11', () => run_sec_11(ctx))
  await runModule('sec-12', () => run_sec_12(ctx))
  await runModule('sec-13', () => run_sec_13(ctx))
  await runModule('sec-14', () => run_sec_14(ctx))
  await runModule('sec-15', () => run_sec_15(ctx))
  await runModule('sec-16', () => run_sec_16(ctx))
  await runModule('sec-17', () => run_sec_17(ctx))
  await runModule('sec-18', () => run_sec_18(ctx))
  await runModule('sec-19', () => run_sec_19(ctx))
  await runModule('sec-20', () => run_sec_20(ctx))
  await runModule('sec-21', () => run_sec_21(ctx))
  await runModule('sec-22', () => run_sec_22(ctx))
  await runModule('sec-23', () => run_sec_23(ctx))
  await runModule('sec-24', () => run_sec_24(ctx))
  await runModule('sec-25', () => run_sec_25(ctx))
  await runModule('sec-26', () => run_sec_26(ctx))
  await runModule('sec-27', () => run_sec_27(ctx))
  await runModule('sec-28', () => run_sec_28(ctx))
  await runModule('sec-29', () => run_sec_29(ctx))
  await runModule('sec-30', () => run_sec_30(ctx))
  await runModule('sec-31', () => run_sec_31(ctx))
  await runModule('sec-32', () => run_sec_32(ctx))
  await runModule('sec-33', () => run_sec_33(ctx))
  await runModule('sec-34', () => run_sec_34(ctx))
  await runModule('sec-35', () => run_sec_35(ctx))
  await runModule('sec-36', () => run_sec_36(ctx))
  await runModule('sec-37', () => run_sec_37(ctx))
  await runModule('sec-38', () => run_sec_38(ctx))
  await runModule('sec-39', () => run_sec_39(ctx))
  await runModule('sec-40', () => run_sec_40(ctx))
  await runModule('sec-41', () => run_sec_41(ctx))
    await runModule('sec-43', () => run_sec_43(ctx))
  await runModule('sec-44', () => run_sec_44(ctx))
  await runModule('sec-45', () => run_sec_45(ctx))
  await runModule('sec-46', () => run_sec_46(ctx))
  await runModule('sec-47', () => run_sec_47(ctx))
  await runModule('sec-48', () => run_sec_48(ctx))
  await runModule('sec-49', () => run_sec_49(ctx))
  await runModule('sec-50', () => run_sec_50(ctx))
  await runModule('sec-51', () => run_sec_51(ctx))
  await runModule('sec-52', () => run_sec_52(ctx))
  await runModule('sec-53', () => run_sec_53(ctx))
  await runModule('sec-54', () => run_sec_54(ctx))
  await runModule('sec-55', () => run_sec_55(ctx))
  await runModule('sec-56', () => run_sec_56(ctx))
  await runModule('sec-57', () => run_sec_57(ctx))
  await runModule('sec-58', () => run_sec_58(ctx))
  await runModule('sec-59', () => run_sec_59(ctx))
  await runModule('sec-60', () => run_sec_60(ctx))
  await runModule('sec-61', () => run_sec_61(ctx))
  await runModule('sec-62', () => run_sec_62(ctx))
  await runModule('sec-63', () => run_sec_63(ctx))
  await runModule('sec-64', () => run_sec_64(ctx))
  await runModule('sec-65', () => run_sec_65(ctx))
  await runModule('sec-66', () => run_sec_66(ctx))
  await runModule('sec-67', () => run_sec_67(ctx))
  await runModule('sec-68', () => run_sec_68(ctx))
  await runModule('sec-69', () => run_sec_69(ctx))
  await runModule('sec-70', () => run_sec_70(ctx))
  await runModule('sec-71', () => run_sec_71(ctx))
  await runModule('sec-72', () => run_sec_72(ctx))
  await runModule('sec-73', () => run_sec_73(ctx))
  await runModule('sec-74', () => run_sec_74(ctx))
  await runModule('sec-75', () => run_sec_75(ctx))
  await runModule('sec-76', () => run_sec_76(ctx))
  await runModule('sec-77', () => run_sec_77(ctx))
await runModule('sec-78', () => run_sec_78(ctx))
	await runModule('sec-79', () => run_sec_79(ctx))
await runModule('sec-80', () => run_sec_80(ctx))
await runModule('sec-81', () => run_sec_81(ctx))
await runModule('sec-82', () => run_sec_82(ctx))
await runModule('sec-83', () => run_sec_83(ctx))
await runModule('sec-85', () => run_sec_85(ctx))
await runModule('sec-86', () => run_sec_86(ctx))
await runModule('sec-87', () => run_sec_87(ctx))
await runModule('sec-88', () => run_sec_88(ctx))
await runModule('sec-89', () => run_sec_89(ctx))
await runModule('sec-90', () => run_sec_90(ctx))
await runModule('sec-91', () => run_sec_91(ctx))
await runModule('sec-92', () => run_sec_92(ctx))
await runModule('sec-93', () => run_sec_93(ctx))
await runModule('sec-94', () => run_sec_94(ctx))
await runModule('sec-95', () => run_sec_95(ctx))
await runModule('sec-98', () => run_sec_98(ctx))
await runModule('sec-99', () => run_sec_99(ctx))
await runModule('sec-100', () => run_sec_100(ctx))
await runModule('sec-101', () => run_sec_101(ctx))
await runModule('sec-102', () => run_sec_102(ctx))
await runModule('sec-103', () => run_sec_103(ctx))
await runModule('sec-104', () => run_sec_104(ctx))
await runModule('sec-105', () => run_sec_105(ctx))
await runModule('sec-106', () => run_sec_106(ctx))
await runModule('sec-107', () => run_sec_107(ctx))
await runModule('sec-108', () => run_sec_108(ctx))
await runModule('sec-109', () => run_sec_109(ctx))
await runModule('sec-110', () => run_sec_110(ctx))
await runModule('sec-111', () => run_sec_111(ctx))
await runModule('sec-112', () => run_sec_112(ctx))
await runModule('sec-113', () => run_sec_113(ctx))
await runModule('sec-114', () => run_sec_114(ctx))
await runModule('sec-115', () => run_sec_115(ctx))
await runModule('sec-116', () => run_sec_116(ctx))
await runModule('sec-117', () => run_sec_117(ctx))
await runModule('sec-118', () => run_sec_118(ctx))
await runModule('sec-119', () => run_sec_119(ctx))
await runModule('sec-120', () => run_sec_120(ctx))
await runModule('sec-121', () => run_sec_121(ctx))
await runModule('sec-122', () => run_sec_122(ctx))
await runModule('sec-123', () => run_sec_123(ctx))
await runModule('sec-124', () => run_sec_124(ctx))
await runModule('sec-125', () => run_sec_125(ctx))
await runModule('sec-126', () => run_sec_126(ctx))
await runModule('sec-127', () => run_sec_127(ctx))
await runModule('sec-128', () => run_sec_128(ctx))
await runModule('sec-129', () => run_sec_129(ctx))
await runModule('sec-130', () => run_sec_130(ctx))
await runModule('sec-131', () => run_sec_131(ctx))
await runModule('sec-132', () => run_sec_132(ctx))
await runModule('sec-134', () => run_sec_134(ctx))
await runModule('sec-135', () => run_sec_135(ctx))
await runModule('sec-136', () => run_sec_136(ctx))
await runModule('sec-137', () => run_sec_137(ctx))
await runModule('sec-138', () => run_sec_138(ctx))
await runModule('sec-139', () => run_sec_139(ctx))
await runModule('sec-140', () => run_sec_140(ctx))
await runModule('sec-141', () => run_sec_141(ctx))
await runModule('sec-142', () => run_sec_142(ctx))
await runModule('sec-143', () => run_sec_143(ctx))
await runModule('sec-144', () => run_sec_144(ctx))
await runModule('sec-145', () => run_sec_145(ctx))
await runModule('sec-146', () => run_sec_146(ctx))
await runModule('sec-147', () => run_sec_147(ctx))
await runModule('sec-148', () => run_sec_148(ctx))
await runModule('sec-149', () => run_sec_149(ctx))
await runModule('sec-150', () => run_sec_150(ctx))
await runModule('sec-151', () => run_sec_151(ctx))
await runModule('sec-152', () => run_sec_152(ctx))
await runModule('sec-153', () => run_sec_153(ctx))
await runModule('sec-154', () => run_sec_154(ctx))
await runModule('sec-155', () => run_sec_155(ctx))
  await writeModuleBaseline()
  console.log(`\n==== ${passed}, ${failed} failed ====`)
  if (failed > 0) process.exit(1)
})()
