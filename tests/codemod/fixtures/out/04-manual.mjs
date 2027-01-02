// 必进人工清单的形态
import { createChatSdk } from '../../dist/page-agent-sdk.js'
import { MIN_CAPS } from './_helpers.mjs'

// 常量取值
createChatSdk({ ui: false, id: 'a', model: llm, capabilities: MIN_CAPS })
createChatSdk({ ui: false, id: 'b', model: llm, capabilities: { ...MIN_CAPS, domInspect: true } })
createChatSdk({ model: llm, capabilities: caps })

// 包装函数:spread 来源不追
function make(extra) {
  return createChatSdk({ model: llm, ui: false, ...extra })
}
const baseOpts = (llm, extra = {}) => createChatSdk(baseOpts(stub, { images: { upload } }))
createChatSdk(baseOpts(stub))

// 三元 / 变量实参
createChatSdk(dev ? devOpts : prodOpts)
createChatSdk(opts)

// 计算键 / 未知键
createChatSdk({ model: llm, [key]: true, lmm: 'typo' })

// 目标对象已有同名子键 → 冲突
createChatSdk({ model: llm, prompt: { system: 'a' }, systemPrompt: 'b' })
createChatSdk({ model: llm, ui: someVar, dialog: { title: 'x' }, streaming: false })

// 非字面量取值
createChatSdk({ model: llm, storage: { enabled: flag, backend: 'local' } })
createChatSdk({ model: llm, verify: { enabled: flag, check: myCheck } })
createChatSdk({ model: llm, humanConfirm: flag })
createChatSdk({ model: llm, features: { approval: { tools: toolNames } } })
createChatSdk({ model: llm, features: { approval: { humanConfirmTool: flag } } })
createChatSdk({ model: llm, contextOptions: ctxOpts })

// 接口方法:接收者不在白名单
this.afterRound()
sdkA.flushStorage()
getStore().hook(() => {})
props.agent.setLlm(x)
obj.listSessions()
