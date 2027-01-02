import { createChatSdk, type ChatSdk } from '../../src/core'

declare const x: any
let sdk: ChatSdk
const mySdk = createChatSdk({ model: { apiKey: 'k', model: 'm' }, ui: false })
const SDK = createChatSdk({ model: { apiKey: 'k', model: 'm' }, ui: false })
const agent = createChatSdk({ model: { apiKey: 'k', model: 'm' }, ui: false })
const chat = createChatSdk({ model: { apiKey: 'k', model: 'm' }, ui: false })
const instance = createChatSdk({ model: { apiKey: 'k', model: 'm' }, ui: false })
const pg = createChatSdk({ model: { apiKey: 'k', model: 'm' }, ui: false })
declare const myChat: { value: ChatSdk }
declare const thisInstance: { current: ChatSdk }
declare const window: any
;(window as any).__sdk = sdk

// 白名单接收者:自动改名
sdk.flush()
sdk.flush();
await sdk.flush({ sync: true })
void sdk.flush()
sdk.on((e) => console.log(e))
sdk.on?.((e) => console.log(e))
await sdk.listSessions()
sdk.inspect().context
sdk.getFocuses()
sdk.setModel({ apiKey: 'k', model: 'm2' })
mySdk.on(() => {})
SDK.on(() => {})
agent.on(() => {})
chat.on(() => {})
instance.flush()
pg.on(() => {})
myChat.value.on(() => {})
thisInstance.current.flush()
;(window as any).__sdk.setModel(x)
window.__sdk.on(() => {})
const cancel = sdk.on(handler)
const snap = sdk.inspect().context
if (sdk.getFocuses()) { console.log(1) }
const sessions = await sdk.listSessions()
export const focus = sdk.getFocuses()
