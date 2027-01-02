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
import { createLazyProvider } from '@/core/lazy';
import { createTraceCollector, type TraceCollector } from '@/core/trace/trace_collector';
import type { TraceDict } from '@/core/trace/trace_context';
import type { RetrievalResult } from '@/core/types';
import type { CollectionStatsRow } from '@/libs/loader/file_integrity';
import { JSON_RPC_ERROR_CODES, ProtocolHandler } from '@/mcp_server/protocol_handler';
import { createListCollectionsTool } from '@/mcp_server/tools/list_collections';
import {
  createGetDocumentSummaryTool,
  type DocumentChunkRow,
  type DocumentMaterial,
} from '@/mcp_server/tools/get_document_summary';
import { createQueryKnowledgeHubTool } from '@/mcp_server/tools/query_knowledge_hub';
import { registerBuiltinTools } from '@/mcp_server/tools/index';

function createHandler(): ProtocolHandler {
  return registerBuiltinTools(new ProtocolHandler());
}

/**
 * 课 6：不落盘的 collector（`enabled: false`）。
 * 为什么单测要注入它：不注入就会用默认 provider 读**仓库** `config/settings.yaml`
 * （`trace_enabled: true` / `./logs/traces.jsonl`）→ 跑测试会在仓库根建 `logs/` 脏目录。
 */
const noopCollector: TraceCollector = {
  enabled: false,
  collect: async () => false,
};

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
      // 课 6：不注入 collector 就会用默认 provider 读仓库配置 → 往 ./logs/traces.jsonl 写（脏目录）
      getCollector: async () => noopCollector,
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

describe('E3 · 懒加载（createLazyProvider）', () => {
  it('多次调用只建一次（settings + LanceDB/sqlite 连接不该每次重建）', async () => {
    let built = 0;
    const provider = createLazyProvider(async () => {
      built += 1;
      return 'engine' as unknown as QueryEngineLike;
    });

    expect(await provider()).toBe('engine');
    expect(await provider()).toBe('engine');
    expect(built).toBe(1);
  });

  it('并发调用共享同一次构建（缓存的是 promise，不是结果）', async () => {
    let built = 0;
    const provider = createLazyProvider(async () => {
      built += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return 42;
    });

    const [a, b] = await Promise.all([provider(), provider()]);

    expect([a, b]).toEqual([42, 42]);
    expect(built).toBe(1);
  });
});

describe('E4 · list_collections（真数据源：摄取历史聚合，可注入）', () => {
  function tool(rows: readonly CollectionStatsRow[], error?: Error) {
    return createListCollectionsTool({
      listStats: async () => {
        if (error !== undefined) {
          throw error;
        }
        return [...rows];
      },
    });
  }

  it('列出集合名 + 统计：Markdown 与 structuredContent 同源', async () => {
    const rows: CollectionStatsRow[] = [
      {
        collection: 'corpus',
        document_count: 3,
        chunk_count: 42,
        last_updated_at: '2027-01-01T10:00:00.000Z',
      },
    ];

    const result = await tool(rows).handler({});

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('corpus');
    expect(text).toContain('3'); // 文档数
    expect(text).toContain('42'); // 片段数
    expect(result.structuredContent?.['collections']).toEqual([
      {
        name: 'corpus',
        document_count: 3,
        chunk_count: 42,
        last_ingested_at: '2027-01-01T10:00:00.000Z',
      },
    ]);
    expect(result.isError).toBeUndefined();
  });

  it('没有任何集合 → 可读提示 + 空数组（不抛错）', async () => {
    const result = await tool([]).handler({});

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('当前没有任何集合');
    expect(text).toContain('ingest'); // 下一步建议
    expect(result.structuredContent?.['collections']).toEqual([]);
  });

  it('数据源抛错 → -32603「列举集合失败：原因」', async () => {
    await expect(tool([], new Error('数据库被锁')).handler({})).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
      message: expect.stringContaining('列举集合失败：数据库被锁'),
    });
  });
});

describe('E5 · get_document_summary（真数据源：摄取历史 + chunk metadata，可注入）', () => {
  const DOC_ID = 'a1b2c3d4e5f60708';

  const HISTORY = {
    file_path: 'sample_documents/guide.md',
    collection: 'corpus',
    chunk_count: 2,
    updated_at: '2027-01-01T10:00:00.000Z',
  };

  /** 注意 metadata 是 C12 **压平后**的形状：`tags`（数组）→ `tags_json`（字符串） */
  const CHUNKS: DocumentChunkRow[] = [
    {
      id: `${DOC_ID}_0001_bbbbbbbb`,
      metadata: {
        chunk_index: 1,
        title: '第二块',
        summary: '第二块的摘要',
        tags_json: '["检索","BM25"]',
      },
    },
    {
      id: `${DOC_ID}_0000_aaaaaaaa`,
      metadata: {
        chunk_index: 0,
        title: '第一块',
        doc_title: '知识库指南',
        summary: '第一块的摘要',
        tags_json: '["检索","RAG"]',
      },
    },
  ];

  function tool(material: DocumentMaterial, error?: Error) {
    return createGetDocumentSummaryTool({
      loadDocument: async () => {
        if (error !== undefined) {
          throw error;
        }
        return material;
      },
    });
  }

  it('有历史 + chunk → title 取首块（doc_title 优先）、summary 取首块、tags 合并去重', async () => {
    const result = await tool({ history: HISTORY, chunks: CHUNKS }).handler({ doc_id: DOC_ID });

    expect(result.structuredContent).toMatchObject({
      doc_id: DOC_ID,
      status: 'ok',
      title: '知识库指南',
      summary: '第一块的摘要',
      tags: ['检索', 'RAG', 'BM25'],
      source_path: 'sample_documents/guide.md',
      collection: 'corpus',
      chunk_count: 2,
      last_ingested_at: '2027-01-01T10:00:00.000Z',
    });

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('知识库指南');
    expect(text).toContain('第一块的摘要');
    expect(text).toContain('BM25');
    expect(result.isError).toBeUndefined();
  });

  it('传 chunk_id 也能查到（归一化出 doc_id 前缀）', async () => {
    const result = await tool({ history: HISTORY, chunks: CHUNKS }).handler({
      doc_id: `${DOC_ID}_0001_bbbbbbbb`,
    });

    expect(result.structuredContent?.doc_id).toBe(DOC_ID);
    expect(result.structuredContent?.status).toBe('ok');
  });

  it('查不到（无历史无 chunk）→ status not_found + isError（工具跑通，只是没有这份文档）', async () => {
    const result = await tool({ chunks: [] }).handler({ doc_id: 'ffffffffffffffff' });

    expect(result.structuredContent).toMatchObject({ status: 'not_found' });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('未找到');
  });

  it('只有历史没有 chunk → 仍算找到，标题退回文件名、摘要为空', async () => {
    const result = await tool({ history: HISTORY, chunks: [] }).handler({ doc_id: DOC_ID });

    expect(result.structuredContent).toMatchObject({
      status: 'ok',
      title: 'guide',
      summary: '',
      tags: [],
    });
  });

  it('数据源抛错 → -32603「获取文档摘要失败：原因」', async () => {
    await expect(
      tool({ chunks: [] }, new Error('向量库连不上')).handler({ doc_id: DOC_ID }),
    ).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
      message: expect.stringContaining('获取文档摘要失败：向量库连不上'),
    });
  });

  it('缺 doc_id → -32602（zod 校验）', async () => {
    await expect(createHandler().callTool('get_document_summary', {})).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    });
  });
});

// ---------------------------------------------------------------------------
// 课 6 · MCP 响应带 trace_id（「线上答错了」要能凭一个 id 回查 jsonl）
// ---------------------------------------------------------------------------

describe('课 6 · query_knowledge_hub 的 trace_id', () => {
  const RESULTS: RetrievalResult[] = [
    { chunk_id: 'c1', score: 0.9, text: '正文', metadata: { source_path: 'docs/guide.md' } },
  ];

  /** 只实现 search/rerank 的替身（可让它抛错） */
  const engine = (error?: Error): QueryEngineLike => ({
    hybridSearch: {
      search: async () => {
        if (error !== undefined) {
          throw error;
        }
        return [...RESULTS];
      },
    },
    coreReranker: {
      rerank: async (_query, candidates) => ({
        results: [...candidates],
        fallback: false,
        backend: 'none',
      }),
    },
  });

  /** 内存 collector：记录收到的 trace（不碰磁盘） */
  function collector() {
    const records: TraceDict[] = [];
    return {
      records,
      create: async () =>
        createTraceCollector(
          { trace_enabled: true, trace_file: 'never-used' },
          { sink: { write: (record) => void records.push(record) } },
        ),
    };
  }

  it('structuredContent 带 trace_id，且该 id 就是落盘那条 trace 的 id', async () => {
    const sink = collector();
    const tool = createQueryKnowledgeHubTool({
      getEngine: async () => engine(),
      getCollector: sink.create,
    });

    const result = await tool.handler({ query: '怎么做混合检索' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(typeof traceId).toBe('string');
    expect((traceId as string).length).toBeGreaterThan(8);
    expect(sink.records).toHaveLength(1);
    expect(sink.records[0]?.trace_id).toBe(traceId);
    expect(sink.records[0]?.trace_type).toBe('query');
    expect(sink.records[0]?.finished_at).not.toBeNull();
  });

  it('trace 真的透传给了 search / rerank（同一实例：fake 记的段能落进同一条 trace）', async () => {
    const sink = collector();
    const seen: string[] = [];
    const tool = createQueryKnowledgeHubTool({
      getEngine: async () => ({
        hybridSearch: {
          search: async (_query, _topK, _filters, trace) => {
            seen.push(trace?.traceId ?? 'none');
            await trace?.measure('fake.search', () => 1);
            return [...RESULTS];
          },
        },
        coreReranker: {
          rerank: async (_query, candidates, options) => {
            seen.push(options?.trace?.traceId ?? 'none');
            await options?.trace?.measure('fake.rerank', () => 1);
            return { results: [...candidates], fallback: false, backend: 'none' };
          },
        },
      }),
      getCollector: sink.create,
    });

    const result = await tool.handler({ query: 'q' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(seen).toEqual([traceId, traceId]); // 两个组件拿到的是同一条 trace
    expect(sink.records[0]?.stages.map((stage) => stage.stage)).toEqual([
      'fake.search',
      'fake.rerank',
    ]);
  });

  it('检索失败也落一条 trace（失败留痕），且仍走 -32603', async () => {
    const sink = collector();
    const tool = createQueryKnowledgeHubTool({
      getEngine: async () => engine(new Error('向量库打不开')),
      getCollector: sink.create,
    });

    await expect(tool.handler({ query: 'q' })).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
      message: expect.stringContaining('检索失败：向量库打不开'),
    });
    expect(sink.records).toHaveLength(1);
  });

  it('collector 自己炸了不影响返回（旁路原则：trace 不能把检索搞挂）', async () => {
    const tool = createQueryKnowledgeHubTool({
      getEngine: async () => engine(),
      getCollector: async () => {
        throw new Error('collector 建不起来');
      },
    });

    const result = await tool.handler({ query: 'q' });

    expect(result.structuredContent?.['status']).toBe('ok');
    // trace_id 与「有没有落盘」无关：id 照给（排障时至少能说「这次请求的 id 是 xxx」）
    expect(typeof result.structuredContent?.['trace_id']).toBe('string');
  });
});
