/**
 * 工具注册表：本 Server 对外暴露的全部内置工具（对应 DEV_SPEC 3.2.4 的核心工具集）
 *
 * 课 1 起固定为 3 个：query_knowledge_hub / list_collections / get_document_summary。
 * 新增工具只需要写一个 `createXxxTool()` 并在这里注册一行。
 */
import { createGetDocumentSummaryTool } from '@/mcp_server/tools/get_document_summary';
import { createListCollectionsTool } from '@/mcp_server/tools/list_collections';
import { createQueryKnowledgeHubTool } from '@/mcp_server/tools/query_knowledge_hub';
import type { ProtocolHandler } from '@/mcp_server/protocol_handler';

export interface RegisterBuiltinToolsOptions {
  /**
   * 配置文件路径：**主进程加载的是哪份配置，query 工具的默认引擎就用哪份**。
   * 不传 → 工具按默认路径 `config/settings.yaml` 自己加载（单测 / 直接 new 的场景）。
   */
  readonly settingsPath?: string;
}

export function registerBuiltinTools(
  handler: ProtocolHandler,
  options: RegisterBuiltinToolsOptions = {},
): ProtocolHandler {
  const settingsPath = options.settingsPath;
  handler.registerTool(
    createQueryKnowledgeHubTool(settingsPath === undefined ? {} : { settingsPath }),
  );
  handler.registerTool(
    createListCollectionsTool(settingsPath === undefined ? {} : { settingsPath }),
  );
  handler.registerTool(
    createGetDocumentSummaryTool(settingsPath === undefined ? {} : { settingsPath }),
  );
  return handler;
}

export { createGetDocumentSummaryTool, createListCollectionsTool, createQueryKnowledgeHubTool };
