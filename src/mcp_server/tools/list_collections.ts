/**
 * MCP Tool：list_collections（对应 DEV_SPEC E4）
 *
 * 课 1 先注册占位实现：让 tools/list 一开始就是「3 个工具」的最终形状；
 * 真实实现（扫 `data/documents/` 并统计文档数）在阶段 E 的 E4 补上。
 */
import { z } from 'zod';

import type { ToolDefinition } from '@/mcp_server/protocol_handler';

/** 无入参：给个空对象 schema，客户端传 {} 或不传都能过校验 */
export const ListCollectionsInputSchema = z.object({});

export interface CollectionInfo {
  name: string;
  description?: string;
  document_count: number;
}

export function createListCollectionsTool(): ToolDefinition<typeof ListCollectionsInputSchema> {
  return {
    name: 'list_collections',
    description: '列出知识库中可用的文档集合（名称、描述、文档数量）。',
    inputSchema: ListCollectionsInputSchema,
    handler: () => {
      const collections: CollectionInfo[] = [];

      const text = [
        '# 知识库集合',
        '',
        '> 课 1 占位实现：真实实现见 DEV_SPEC E4。',
        '',
        collections.length === 0
          ? '当前没有任何集合：知识库为空（尚未执行 Ingestion 摄取）。'
          : collections.map((c) => `- **${c.name}**（${c.document_count} 篇）`).join('\n'),
      ].join('\n');

      return {
        content: [{ type: 'text', text }],
        structuredContent: { collections: [...collections] },
      };
    },
  };
}
