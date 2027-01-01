/**
 * 入口（对应 DEV_SPEC A1/A3 的 main.py；课 1 起就是 MCP Server 的 stdio 启动流程）
 *
 * 课 0：只做「加载配置 → 打印一行结构化日志 → 退出」，验证 A3 的 fail-fast。
 * 课 1：加载配置 → 注册工具 → connect(StdioServerTransport)，进程常驻直到 stdin 关闭。
 *
 * 关键约束（E1）：**stdout 只允许 MCP 的 JSON-RPC 消息**，
 * 所以 banner 从课 0 的 `console.log` 挪到了 `console.error`，日志也全部走 stderr。
 */
import { fileURLToPath } from 'node:url';

import { loadSettings, SettingsError } from '@/core/settings';
import { ProtocolHandler } from '@/mcp_server/protocol_handler';
import { startStdioServer } from '@/mcp_server/server';
import { registerBuiltinTools } from '@/mcp_server/tools/index';
import { getLogger } from '@/observability/logger';

const DEFAULT_SETTINGS_PATH = fileURLToPath(new URL('../config/settings.yaml', import.meta.url));

export async function main(settingsPath: string = DEFAULT_SETTINGS_PATH): Promise<number> {
  // 注意：stdout 是 MCP 协议通道 → 这行只能写 stderr
  console.error('Modular RAG MCP Server (TS) - Starting...');

  try {
    const settings = loadSettings(settingsPath);
    const logger = getLogger(settings.observability.log_level);

    logger.info('settings loaded', {
      llm: `${settings.llm.provider}/${settings.llm.model}`,
      embedding: `${settings.embedding.provider}/${settings.embedding.model}`,
      vectorStore: settings.vector_store.backend,
      collection: settings.vector_store.collection_name,
    });

    const handler = new ProtocolHandler({ logger });
    // 把同一份 settingsPath 交给工具：工具里懒加载的查询引擎读的是同一份配置
    registerBuiltinTools(handler, { settingsPath });

    // 这里会一直挂着读 stdin，直到 Client 关闭连接（stdin EOF）才返回
    await startStdioServer(handler, logger);

    return 0;
  } catch (error) {
    if (error instanceof SettingsError) {
      console.error(`Configuration error: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

// 说明：这里只导出纯函数 main()，不产生副作用（便于单测 import）。
// 真正的进程入口在 `src/cli.ts`（dev: tsx src/cli.ts；build 后: node dist/index.js）。

