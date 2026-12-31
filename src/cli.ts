#!/usr/bin/env node
/**
 * CLI 入口（薄壳，对应 DEV_SPEC A1 的「最小可运行入口」+ E1 的 stdio MCP Server 入口）
 *
 * 为什么要和 `src/main.ts` 分开：
 *  - 入口文件会「执行副作用」（解析 argv、设 exitCode），测试 import 它就会误触发；
 *  - `main.ts` 只导出纯函数 `main()`，好测；`cli.ts` 才负责把 argv 接上去。
 *
 * 用法：
 *  - 开发：pnpm dev                  （tsx src/cli.ts）
 *  - 构建后：pnpm start              （node dist/index.js）
 *  - 全局命令：pnpm link --global 后执行 modular-rag-mcp
 *  - 可选参数：pnpm dev -- <settings.yaml 路径>
 *
 * 课 1 起这里就是一个 **MCP Server**：由 MCP Client（Copilot/Claude Desktop）
 * 以子进程方式拉起，双方通过 stdin/stdout 交换 JSON-RPC 消息。
 */
import { main } from '@/main';

const [, , settingsPath] = process.argv;

// main() 在课 1 变成异步（要 connect stdio transport），所以这里用 top-level await
process.exitCode = await main(settingsPath);
