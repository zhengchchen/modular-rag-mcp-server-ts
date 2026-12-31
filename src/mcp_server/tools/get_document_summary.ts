/**
 * MCP Tool：get_document_summary（对应 DEV_SPEC E5）
 *
 * 课 1 先注册占位实现（形状对齐最终版本：title / summary / tags）；
 * 真实实现（读 metadata / 缓存）在阶段 E 的 E5 补上。
 */
import { z } from 'zod';

import type { ToolDefinition } from '@/mcp_server/protocol_handler';

export const GetDocumentSummaryInputSchema = z.object({
  doc_id: z.string().min(1).describe('文档 ID'),
});

export type GetDocumentSummaryInput = z.infer<typeof GetDocumentSummaryInputSchema>;

export interface DocumentSummary {
  doc_id: string;
  title: string;
  summary: string;
  tags: string[];
  status: 'ok' | 'not_implemented';
}

export function createGetDocumentSummaryTool(): ToolDefinition<typeof GetDocumentSummaryInputSchema> {
  return {
    name: 'get_document_summary',
    description: '获取指定文档的摘要与元信息（标题、摘要、标签）。',
    inputSchema: GetDocumentSummaryInputSchema,
    handler: (args) => {
      const summary: DocumentSummary = {
        doc_id: args.doc_id,
        title: '',
        summary: '',
        tags: [],
        status: 'not_implemented',
      };

      const text = [
        `# 文档摘要：\`${args.doc_id}\``,
        '',
        '> 课 1 占位实现：真实实现见 DEV_SPEC E5。',
        '',
        `未找到该文档：\`${args.doc_id}\`（知识库当前为空，尚未执行 Ingestion 摄取）。`,
      ].join('\n');

      return {
        content: [{ type: 'text', text }],
        structuredContent: { ...summary },
      };
    },
  };
}
