/**
 * MCP Server 入口（对应 DEV_SPEC E1「MCP Server 入口与 Stdio 约束」）
 *
 * 分层：
 *  - 官方 SDK 的 `Server`：JSON-RPC 编解码、initialize 握手与能力协商、
 *    未知方法的 `-32601 Method not found`；
 *  - 我们的 `ProtocolHandler`：工具注册表、tools/call 路由、参数校验、错误码映射；
 *  - `StdioServerTransport`：把进程的 stdin/stdout 当作协议通道（所以 stdout 必须干净）。
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';

import { ProtocolError, type ProtocolHandler } from '@/mcp_server/protocol_handler';
import type { Logger } from '@/observability/logger';

/**
 * 组装 Server：把两个请求处理器接到 SDK 上。
 * 注意这里只做「协议语义 → SDK」的翻译，业务逻辑都在 ProtocolHandler / tools 里。
 */
export function createMcpServer(handler: ProtocolHandler): Server {
  const server = new Server(handler.serverInfo, { capabilities: handler.capabilities });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: handler.listTools() }));

  server.setRequestHandler(
    CallToolRequestSchema,
    async (request): Promise<CallToolResult> => {
      try {
        const result = await handler.callTool(request.params.name, request.params.arguments);
        // 显式映射一层：SDK 的 CallToolResult 是「带 index signature 的结果对象」，
        // 我们的 ToolResult 是严格接口，不能直接赋值；这里也顺便只透出三个合法字段。
        return {
          content: result.content,
          ...(result.structuredContent !== undefined
            ? { structuredContent: result.structuredContent }
            : {}),
          ...(result.isError !== undefined ? { isError: result.isError } : {}),
        };
      } catch (error) {
        if (error instanceof ProtocolError) {
          // -32602（未知工具/参数错）/ -32603（内部异常）→ 规范 JSON-RPC error
          throw new McpError(error.code, error.message);
        }
        throw new McpError(ErrorCode.InternalError, 'Internal error');
      }
    },
  );

  return server;
}

/**
 * 以 stdio 方式启动（E1 的「stdout 不污染」就靠这里的 transport + 全量 stderr 日志）。
 * 返回的 server 在 stdin 关闭时结束，main() 随之返回。
 */
export async function startStdioServer(handler: ProtocolHandler, logger: Logger): Promise<Server> {
  const server = createMcpServer(handler);
  const transport = new StdioServerTransport();

  await server.connect(transport);

  logger.info('mcp server started', {
    transport: 'stdio',
    serverInfo: handler.serverInfo.name,
    tools: handler.listTools().map((tool) => tool.name),
  });

  return server;
}
