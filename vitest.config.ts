import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // 与 tsconfig.json 的 paths 保持一致：@/core/settings -> src/core/settings.ts
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // e2e（课 1 起）要起子进程：tsx 冷启动 + 一次 initialize 握手 ≈ 1~2s，默认 5s 不够
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
