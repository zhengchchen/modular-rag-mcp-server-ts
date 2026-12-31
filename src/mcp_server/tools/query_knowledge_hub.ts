/**
 * MCP Tool：query_knowledge_hub（对应 DEV_SPEC E3）
 *
 * 课 1 只打通「协议链路」：检索链路（HybridSearch + Reranker + ResponseBuilder）
 * 是课 4 的内容，所以这里先返回**占位响应**，把返回形状固定下来：
 *  - content[0]：可读 Markdown（课 4 会带上 [1] [2] 引用标注）
 *  - structuredContent：{ answer, citations, query, status }
 *
 * 课 4 只需要替换 handler 内部，tools/list 的 schema 与 Client 侧契约都不用动。
 */
import { z } from 'zod';

import type { ToolDefinition } from '@/mcp_server/protocol_handler';

export const QueryKnowledgeHubInputSchema = z.object({
  query: z.string().min(1).describe('要检索的问题或关键词'),
  top_k: z
    .number()
    .int()
    .positive()
    .max(50)
    .optional()
    .describe('返回片段数量；不传则用 config 里的 rerank.top_k'),
  collection: z.string().min(1).optional().describe('限定检索的文档集合；不传则检索全部'),
});

export type QueryKnowledgeHubInput = z.infer<typeof QueryKnowledgeHubInputSchema>;

/** 引用契约：字段与 DEV_SPEC 3.2.5 的 citations 一致，课 4 填入真实数据 */
export interface Citation {
  id: number;
  source: string;
  page?: number;
  chunk_id: string;
  text: string;
  score: number;
}

export interface QueryKnowledgeHubData {
  answer: string;
  citations: Citation[];
  query: string;
  status: 'ok' | 'not_implemented';
}

export function createQueryKnowledgeHubTool(): ToolDefinition<typeof QueryKnowledgeHubInputSchema> {
  return {
    name: 'query_knowledge_hub',
    description:
      '在知识库中执行混合检索（Dense 向量 + BM25 稀疏 + RRF 融合，可选 Rerank），返回带引用标注的 Markdown 片段。',
    inputSchema: QueryKnowledgeHubInputSchema,
    handler: (args) => {
      const text = [
        `收到查询：\`${args.query}\``,
        '',
        '> 课 1 占位实现：检索链路将在 **课 4** 接通，当前返回的不是真实检索结果。',
        `> 参数：top_k=${args.top_k ?? '(配置默认值)'}，collection=${args.collection ?? '(全部集合)'}`,
        '',
        '未找到相关文档：知识库当前为空（尚未执行 Ingestion 摄取）。',
      ].join('\n');

      const structured: QueryKnowledgeHubData = {
        answer: '',
        citations: [],
        query: args.query,
        status: 'not_implemented',
      };

      return {
        content: [{ type: 'text', text }],
        structuredContent: { ...structured },
      };
    },
  };
}
