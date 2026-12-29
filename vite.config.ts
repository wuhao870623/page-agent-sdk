import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import { createServerFileStorage, createServerStorageHandler } from './examples/node/server-file-storage.mjs'

/** 本地开发用:把 /api/server-memory/* 落到 local/server-memory.json(记忆同步示例的服务端文件存储) */
function serverMemoryFilePlugin() {
  const store = createServerFileStorage(resolve(__dirname, 'local/server-memory.json'), { displayPath: 'local/server-memory.json' })
  const handler = createServerStorageHandler(store, { basePath: '/api/server-memory' })
  const mount = (server: { middlewares: { use: (fn: (req: any, res: any, next: () => void) => void) => void } }) => {
    server.middlewares.use((req, res, next) => { void handler(req, res, next) })
  }
  return {
    name: 'server-memory-file',
    configureServer: (server: any) => { mount(server) },
    configurePreviewServer: (server: any) => { mount(server) },
  }
}

export default defineConfig({
  plugins: [vue(), serverMemoryFilePlugin()],
  publicDir: false, // 库构建不含 public 静态资源(避免 vite.svg 进发布产物)
  build: {
    lib: {
      entry: resolve(__dirname, 'src/core/index.ts'),
      name: 'ChatSdk',
      fileName: 'page-agent-sdk',
    },
    rollupOptions: {
      // vue 打包进 SDK(框架无关);zod / @langchain/* 保持 external(peerDep)
      external: ['zod', /^@langchain\//, /^@modelcontextprotocol\//],
      output: {
        exports: 'named',
        globals: {
          zod: 'Zod',
          '@langchain/openai': 'LangchainOpenAI',
          '@langchain/core/messages': 'LangchainCoreMessages',
          '@langchain/core/tools': 'LangchainCoreTools',
          '@langchain/core/errors': 'LangchainCoreErrors',
          '@langchain/anthropic': 'LangchainAnthropic',
        },
        // css 产物命名为 style.css(匹配 package.json exports "./style.css" + size-check;修复产物名/exports 不一致致集成方 import 'page-agent-sdk/style.css' 404)
        assetFileNames: (chunkInfo) => {
          const names = (chunkInfo as any).names ?? []
          return names.some((n: string) => n.endsWith('.css')) ? 'style.css' : 'assets/[name][extname]'
        },
      },
    },
  },
  optimizeDeps: {
    // MCP SDK 经「动态 import 深子路径」加载(client/streamableHttp.js 等)。
    // 此处预声明 → vite 启动即预构建,避免 dev 首次访问时运行时才发现新依赖,
    // 导致首次 MCP 注入失败(表现为「注入 0 个工具」,reload 后才正常)。
    // 仅影响 dev/preview,不影响库构建(库构建 external 掉该包)。
    include: [
      '@modelcontextprotocol/sdk/client',
      '@modelcontextprotocol/sdk/client/streamableHttp.js',
      '@modelcontextprotocol/sdk/client/sse.js',
      '@modelcontextprotocol/sdk/client/websocket.js',
    ],
  },
  server: {
    port: 3000,
    open: true,
    // 真 LLM 长流回归用 REAL_LLM_NO_HMR=1 关 HMR:HMR ws 在长 SSE 流期间偶发瞬断 → 页面 reload → 场景报废
    // (实测 20min 流 3 次 reload;关闭后无 ws 可断,页面恒稳)。日常 dev 不传该 env,HMR 照常。
    ...(process.env.REAL_LLM_NO_HMR ? { hmr: false } : {}),
    // dev 代理:绕过浏览器 CORS。部分第三方 API(modelverse 等)的 preflight 不允许 openai SDK 自动附加的
    // x-stainless-* 遥测头 → 浏览器直连被拒。本代理兜底(2026-09-19 目标切 deepseek 官方 anthropic 端点;openhubs 到限)。
    // .env 用 VITE_AI_BASE_URL=/llm/v1(同源),请求经 vite 转发到真实 API。
    // 切换 API 提供商时改 target;仅 dev 用(库构建不用 server)。[旧 target 回滚:https://api.modelverse.cn]
    proxy: {
      '/llm': {
        target: 'https://api.deepseek.com/anthropic', // 2026-09-19 随 .env 切 deepseek 官方(openhubs 账号到限);图像块实测 ✓
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/llm/, ''),
      },
    },
  },
})
