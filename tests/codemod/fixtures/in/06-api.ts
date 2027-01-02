import { createChatSdk, type ChatSdk } from '../../src/core'

declare const x: any
let sdk: ChatSdk
const mySdk = createChatSdk({ llm: { apiKey: 'k', model: 'm' }, ui: false })
const SDK = createChatSdk({ llm: { apiKey: 'k', model: 'm' }, ui: false })
const agent = createChatSdk({ llm: { apiKey: 'k', model: 'm' }, ui: false })
const chat = createChatSdk({ llm: { apiKey: 'k', model: 'm' }, ui: false })
const instance = createChatSdk({ llm: { apiKey: 'k', model: 'm' }, ui: false })
const pg = createChatSdk({ llm: { apiKey: 'k', model: 'm' }, ui: false })
declare const myChat: { value: ChatSdk }
declare const thisInstance: { current: ChatSdk }
declare const window: any
;(window as any).__sdk = sdk

// 白名单接收者:自动改名
sdk.afterRound()
sdk.afterRound();
await sdk.flushStorage({ sync: true })
void sdk.flushStorage()
sdk.hook((e) => console.log(e))
sdk.hook?.((e) => console.log(e))
await sdk.listSessions()
sdk.inspectContext()
sdk.getFocus()
sdk.setLlm({ apiKey: 'k', model: 'm2' })
mySdk.hook(() => {})
SDK.hook(() => {})
agent.hook(() => {})
chat.hook(() => {})
instance.flushStorage()
pg.hook(() => {})
myChat.value.hook(() => {})
thisInstance.current.flushStorage()
;(window as any).__sdk.setLlm(x)
window.__sdk.hook(() => {})
const cancel = sdk.hook(handler)
const snap = sdk.inspectContext()
if (sdk.getFocus()) { console.log(1) }
const sessions = await sdk.listSessions()
export const focus = sdk.getFocus()
