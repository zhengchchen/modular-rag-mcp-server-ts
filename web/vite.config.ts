import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * 课 8 · 前端构建配置（Vite + React）
 *
 * 为什么要单独一个 `web/` 目录而不是塞进 `src/`：
 *  - `src/**` 是**Node**代码（tsconfig 只带 node 类型、打包目标是 node22）；
 *  - `web/src/**` 是**浏览器**代码（需要 DOM 类型 + JSX + 打包成静态资源）。
 * 两者 tsconfig 分开（`web/tsconfig.json`），互不污染（Node 侧不会因为 DOM lib 而「以为有 window」）。
 *
 * `server.proxy` 把 `/api` 转给 Dashboard 的 HTTP 服务（`pnpm dashboard`，默认 127.0.0.1:8501）：
 * 开发时前端 5173、后端 8501 是两个进程；生产模式由后端直接托管 `web/dist`，不需要代理。
 */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8501',
        changeOrigin: true,
      },
    },
  },
});
