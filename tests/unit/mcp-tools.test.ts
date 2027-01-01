/**
 * E3 · 内置 MCP 工具（对应 spec 的 tests/unit/test_response_builder.py 的最小切片）
 *
 * 课 1 只打通「协议链路」：三个工具的 handler 都是**占位实现**，
 * 目的是先让 tools/list、tools/call 的返回形状（content + structuredContent）稳定下来。
 *  - query_knowledge_hub → 课 4（HybridSearch + Reranker）替换真实实现
 *  - list_collections / get_document_summary → 阶段 E 的 E4 / E5 实现
 */
import { describe, expect, it } from 'vitest';

import type { QueryEngineLike } from '@/core/query_engine/query_engine';
import type { RetrievalResult } from '@/core/types';
import { JSON_RPC_ERROR_CODES, ProtocolHandler } from '@/mcp_server/protocol_handler';
import {
  createLazyEngineProvider,
  createQueryKnowledgeHubTool,
} from '@/mcp_server/tools/query_knowledge_hub';
import { registerBuiltinTools } from '@/mcp_server/tools/index';

function createHandler(): ProtocolHandler {
  return registerBuiltinTools(new ProtocolHandler());
}

describe('E3 · 内置工具注册', () => {
  it('tools/list 恰好暴露 3 个工具', () => {
    const tools = createHandler().listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'get_document_summary',
      'list_collections',
      'query_knowledge_hub',
    ]);
  });

  it('query_knowledge_hub 的 inputSchema 必填 query，可选 top_k / collection', () => {
    const tool = createHandler().listTools().find((t) => t.name === 'query_knowledge_hub');

    expect(tool?.inputSchema.required).toEqual(['query']);
    expect(tool?.inputSchema.properties).toHaveProperty('top_k');
    expect(tool?.inputSchema.properties).toHaveProperty('collection');
  });

  it('get_document_summary 的 inputSchema 必填 doc_id', () => {
    const tool = createHandler().listTools().find((t) => t.name === 'get_document_summary');

    expect(tool?.inputSchema.required).toEqual(['doc_id']);
  });
});

describe('E3 · query_knowledge_hub（真链路：注入 Fake 查询引擎）', () => {
  const RESULTS: RetrievalResult[] = [
    { chunk_id: 'c1', score: 0.91, text: '混合检索的正文', metadata: { source_path: 'docs/guide.md', page: 3 } },
    { chunk_id: 'c2', score: 0.55, text: '第二段正文', metadata: { source_path: 'docs/api.md' } },
  ];

  function realTool(results: readonly RetrievalResult[] = RESULTS, error?: Error): {
    handler: ReturnType<typeof createQueryKnowledgeHubTool>['handler'];
    searchCalls: Array<{ query: string; topK: number | undefined; filters: unknown }>;
    rerankCalls: Array<{ query: string; candidates: number; topK: number | undefined }>;
  } {
    const searchCalls: Array<{ query: string; topK: number | undefined; filters: unknown }> = [];
    const rerankCalls: Array<{ query: string; candidates: number; topK: number | undefined }> = [];
    const tool = createQueryKnowledgeHubTool({
      getEngine: async () => ({
        hybridSearch: {
          search: async (query, topK, filters) => {
            searchCalls.push({ query, topK, filters });
            if (error !== undefined) {
              throw error;
            }
            return [...results];
          },
        },
        coreReranker: {
          rerank: async (query, candidates, options) => {
            rerankCalls.push({ query, candidates: candidates.length, topK: options?.topK });
            return { results: [...candidates], fallback: false, backend: 'none' };
          },
        },
      }),
    });
    return { handler: tool.handler, searchCalls, rerankCalls };
  }

  it('返回 Markdown（带 [1] [2] 标注）+ structuredContent（citations / status=ok）', async () => {
    const { handler } = realTool();

    const result = await handler({ query: '怎么做混合检索' });

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('[1]');
    expect(text).toContain('[2]');
    expect(text).toContain('docs/guide.md');
    expect(result.structuredContent?.['status']).toBe('ok');
    expect(result.structuredContent?.['citations']).toHaveLength(2);
    expect(result.isError).toBeUndefined();
  });

  it('top_k 落到 CoreReranker 的 topK；collection 落到 filters', async () => {
    const { handler, searchCalls, rerankCalls } = realTool();

    await handler({ query: 'q', top_k: 3, collection: 'corpus' });

    expect(searchCalls[0]).toMatchObject({ query: 'q', filters: { collection: 'corpus' } });
    expect(searchCalls[0]?.topK).toBeUndefined(); // 不传 → 用 retrieval.fusion_top_k
    expect(rerankCalls[0]).toMatchObject({ query: 'q', candidates: 2, topK: 3 });
  });

  it('不传 top_k → 不覆盖 CoreReranker 的默认（settings.rerank.top_k）；不传 collection → 不过滤', async () => {
    const { handler, searchCalls, rerankCalls } = realTool();

    await handler({ query: 'q' });

    expect(searchCalls[0]?.filters).toBeUndefined();
    expect(rerankCalls[0]?.topK).toBeUndefined();
  });

  it('无命中 → citations 空、status=no_results，且不抛错', async () => {
    const { handler } = realTool([]);

    const result = await handler({ query: '查不到的问题' });

    expect(result.structuredContent?.['citations']).toEqual([]);
    expect(result.structuredContent?.['status']).toBe('no_results');
    expect(result.isError).toBeUndefined();
  });

  it('引擎抛错 → -32603，消息里带「检索失败」与原因（不把栈甩给 Client）', async () => {
    const { handler } = realTool(RESULTS, new Error('向量库打不开'));

    await expect(handler({ query: 'q' })).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
      message: expect.stringContaining('检索失败：向量库打不开'),
    });
  });

  it('query 为空字符串 → 参数校验失败（-32602）', async () => {
    await expect(createHandler().callTool('query_knowledge_hub', { query: '' })).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    });
  });
});

describe('E3 · 引擎懒加载（createLazyEngineProvider）', () => {
  it('多次调用只建一次引擎（settings + LanceDB 连接不该每次重建）', async () => {
    let built = 0;
    const provider = createLazyEngineProvider(async () => {
      built += 1;
      return 'engine' as unknown as QueryEngineLike;
    });

    expect(await provider()).toBe('engine');
    expect(await provider()).toBe('engine');
    expect(built).toBe(1);
  });
});

describe('E3 · 其余两个工具（课 1 占位实现）', () => {
  it('list_collections 无参数可调用，返回占位响应', async () => {
    const result = await createHandler().callTool('list_collections', {});

    expect(result.content[0]).toMatchObject({ type: 'text' });
    expect(result.structuredContent?.collections).toEqual([]);
  });

  it('get_document_summary 缺 doc_id → -32602；给了 doc_id 返回占位响应', async () => {
    await expect(createHandler().callTool('get_document_summary', {})).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    });

    const result = await createHandler().callTool('get_document_summary', { doc_id: 'doc_001' });
    expect(result.content[0]).toMatchObject({ type: 'text' });
    expect(result.structuredContent?.doc_id).toBe('doc_001');
  });
});
