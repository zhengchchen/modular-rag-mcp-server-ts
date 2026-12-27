/**
 * 入口（对应 DEV_SPEC A1/A3 的 main.py）
 *
 * 课 0：只做「加载配置 → 打印一行结构化日志 → 退出」，
 *       验证 A3 的验收标准：配置缺失/非法要 fail-fast 并以非 0 退出。
 * 课 1：这里会被替换成 MCP Server 的 stdio 启动流程。
 */
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadSettings, SettingsError } from '@/core/settings';
import { getLogger } from '@/observability/logger';

const DEFAULT_SETTINGS_PATH = fileURLToPath(
  new URL('../config/settings.yaml', import.meta.url),
);

export function main(settingsPath: string = DEFAULT_SETTINGS_PATH): number {
  // TODO(课 1)：stdout 要留给 MCP 协议消息，这行 banner 届时改到 stderr
  console.log('Modular RAG MCP Server (TS) - Starting...');

  try {
    const settings = loadSettings(settingsPath);
    const logger = getLogger(settings.observability.log_level);

    logger.info('settings loaded', {
      llm: `${settings.llm.provider}/${settings.llm.model}`,
      embedding: `${settings.embedding.provider}/${settings.embedding.model}`,
      vectorStore: settings.vector_store.backend,
      collection: settings.vector_store.collection_name,
    });

    return 0;
  } catch (error) {
    if (error instanceof SettingsError) {
      console.error(`Configuration error: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

// 仅在被直接执行时运行（被 import 时不触发，方便后续写测试）
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
