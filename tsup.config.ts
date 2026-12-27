import { defineConfig } from 'tsup';

/**
 * 打包配置：把 TS + `@/` 路径别名打成单个 ESM 文件（dist/index.js）。
 *
 * 为什么需要打包器而不是只用 tsc：
 *  - Node 的 ESM 不认 tsconfig 的 `paths`（`@/core/settings` 会解析失败）；
 *  - esbuild 原生支持 tsconfig paths，顺带产出可执行单文件 + shebang，便于以后给 MCP Client 用。
 *
 * 注意：`src/main.ts` 里用 `new URL('../config/settings.yaml', import.meta.url)` 解析配置，
 * 打包后位于 `dist/index.js`，向上取一层正好是仓库根的 `config/settings.yaml`（无需复制 config）。
 */
export default defineConfig({
  entry: { index: 'src/cli.ts' },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  shims: false,
});
