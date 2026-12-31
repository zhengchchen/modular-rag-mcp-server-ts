/**
 * ProtocolHandler（对应 DEV_SPEC E2「协议解析与能力协商」）
 *
 * 它是「协议有关的纯逻辑」，不碰 stdio / 进程 / 网络，所以能直接单测：
 *  1. 工具注册表：name / description / inputSchema（zod）
 *  2. tools/call 路由 + 参数校验（zod）
 *  3. 错误码映射：未知工具 / 参数错 → -32602；内部异常 → -32603（且不泄露堆栈）
 *  4. 声明 serverInfo 与 capabilities（initialize 握手的应答内容）
 *
 * 边界：JSON-RPC 的收发、initialize 的应答、`-32601 Method not found`
 * 由官方 SDK 的 Server 负责（见 `server.ts`），这里不重复造轮子。
 */
import { z } from 'zod';

import type { Logger } from '@/observability/logger';

// ---------------------------------------------------------------------------
// 1. JSON-RPC 2.0 错误码（E2 验收：-32601 由 SDK 发出，其余在本层映射）
// ---------------------------------------------------------------------------

export const JSON_RPC_ERROR_CODES = {
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export type JsonRpcErrorCode = (typeof JSON_RPC_ERROR_CODES)[keyof typeof JSON_RPC_ERROR_CODES];

/** 业务层抛出的「带错误码的协议错误」，由 server 层转成 MCP 的 McpError */
export class ProtocolError extends Error {
  readonly code: JsonRpcErrorCode;

  constructor(code: JsonRpcErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// 2. 数据契约：MCP tool 的返回形状（对齐 DEV_SPEC 3.2.5）
// ---------------------------------------------------------------------------

export interface TextContent {
  readonly type: 'text';
  readonly text: string;
}

export interface ImageContent {
  readonly type: 'image';
  readonly data: string;
  readonly mimeType: string;
}

export type ToolContent = TextContent | ImageContent;

export interface ToolResult {
  /** content[0] 永远是可读文本/Markdown（最低兼容性，见 spec 3.2.5） */
  content: ToolContent[];
  /** 给高级 Client 解析的结构化数据，例如 { answer, citations } */
  structuredContent?: Record<string, unknown>;
  /** 工具执行期错误（业务错误）用 isError 表达，协议错误才走 JSON-RPC error */
  isError?: boolean;
}

// ---------------------------------------------------------------------------
// 3. 工具定义与 tools/list 的返回契约
// ---------------------------------------------------------------------------

export interface ToolDefinition<Schema extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly description: string;
  /** zod schema：既校验参数，又生成 tools/list 里的 JSON Schema */
  readonly inputSchema: Schema;
  readonly handler: (args: z.infer<Schema>) => ToolResult | Promise<ToolResult>;
}

/** MCP `tools/list` 要求的 JSON Schema（根必须是 type: object） */
export interface ToolInputSchema {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
}

export interface ToolSchema {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
}

export interface ServerInfo {
  readonly name: string;
  readonly version: string;
}

export interface ServerCapabilities {
  readonly tools: { readonly listChanged?: boolean };
}

export const DEFAULT_SERVER_INFO: ServerInfo = {
  name: 'modular-rag-mcp-server',
  version: '0.1.0',
};

// ---------------------------------------------------------------------------
// 4. ProtocolHandler
// ---------------------------------------------------------------------------

export interface ProtocolHandlerOptions {
  serverInfo?: ServerInfo;
  logger?: Logger;
}

/** zod → JSON Schema（去掉 zod 自带的 $schema 键，Client 只看 type/properties/required） */
function toInputJsonSchema(schema: z.ZodType): ToolInputSchema {
  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  const { $schema: _ignored, ...rest } = jsonSchema;
  return rest as unknown as ToolInputSchema;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '<root>'}: ${issue.message}`)
    .join('; ');
}

export class ProtocolHandler {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly logger?: Logger;

  readonly serverInfo: ServerInfo;

  constructor(options: ProtocolHandlerOptions = {}) {
    this.serverInfo = options.serverInfo ?? DEFAULT_SERVER_INFO;
    this.logger = options.logger;
  }

  /** initialize 响应里声明的能力：本 Server 只暴露 tools */
  get capabilities(): ServerCapabilities {
    return { tools: {} };
  }

  registerTool<Schema extends z.ZodType>(definition: ToolDefinition<Schema>): void {
    if (this.tools.has(definition.name)) {
      throw new Error(`工具重复注册：${definition.name}`);
    }
    // handler 的参数类型由各自的 schema 推导而来，放进通用注册表时擦除类型；
    // 调用前一定会经过 zod 校验，所以运行期是安全的。
    this.tools.set(definition.name, definition as unknown as ToolDefinition);
  }

  listTools(): ToolSchema[] {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: toInputJsonSchema(tool.inputSchema),
    }));
  }

  async callTool(name: string, args: unknown): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      const available = [...this.tools.keys()].join(', ');
      throw new ProtocolError(
        JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        `未知工具：${name}（可用工具：${available}）`,
      );
    }

    const parsed = tool.inputSchema.safeParse(args ?? {});
    if (!parsed.success) {
      throw new ProtocolError(
        JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        `工具 ${name} 参数校验失败：${formatIssues(parsed.error)}`,
      );
    }

    try {
      return await tool.handler(parsed.data);
    } catch (error) {
      // 工具自己抛的协议错误：原样透传（保留错误码）
      if (error instanceof ProtocolError) throw error;

      // 内部异常：真实原因只进服务端日志（stderr），返回给 Client 的消息不带堆栈/文件路径
      this.logger?.error('tool execution failed', {
        tool: name,
        reason: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      throw new ProtocolError(JSON_RPC_ERROR_CODES.INTERNAL_ERROR, `工具 ${name} 执行失败`);
    }
  }
}
