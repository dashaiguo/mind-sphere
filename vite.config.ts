import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 可选本地代理：如果某个大模型接口不允许浏览器跨域直连，
// 可以在 AI 设置里把 Base URL 改成 /proxy/<名称>/v1 走本地代理。
const proxyTargets: Record<string, string> = {
  '/proxy/openai': 'https://api.openai.com',
  '/proxy/deepseek': 'https://api.deepseek.com',
  '/proxy/dashscope': 'https://dashscope.aliyuncs.com',
  '/proxy/zhipu': 'https://open.bigmodel.cn',
}

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    port: 5173,
    strictPort: true,
    open: true,
    proxy: Object.fromEntries(
      Object.entries(proxyTargets).map(([prefix, target]) => [
        prefix,
        {
          target,
          changeOrigin: true,
          rewrite: (path: string) => path.replace(prefix, ''),
        },
      ]),
    ),
  },
})
