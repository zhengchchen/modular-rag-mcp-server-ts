/**
 * MCP Tool：query_knowledge_hub（DEV_SPEC E3）
 *
 * 课 1 先把**协议形状**钉死（`content[0]` Markdown + `structuredContent{answer, citations, query, status}`），
 * 课 5 把占位 handler 换成**真链路**：
 *
 *   args → HybridSearch（D1 预处理 → D2/D3 并行召回 → D4 RRF → metadata 过滤 → Top-K）
 *        → CoreReranker（D6 精排 + fallback）
 *        → CitationGenerator（citations[]）→ ResponseBuilder（Markdown + structuredContent）
 *
 * 三个设计点：
 *  1. **引擎懒加载 + 缓存**（`createLazyEngineProvider`）：`createQueryEngine` 要读配置、连 LanceDB，
 *     每次 `tools/call` 都重建一次既慢又浪费；但模块加载时就建也不行（`tools/list` 不该碰磁盘）。
 *  2. **依赖可注入**（`deps.getEngine`）：单测塞一个只实现 `search` / `rerank` 的替身，
 *     不联网、不花钱就能覆盖「有命中 / 无命中 / 抛错」三条路径。
 *  3. **异常转协议错误**：检索失败 → `-32603` + 「检索失败：原因」（不把堆栈甩给 Client）；
 *     参数错（空 query）仍由 `ProtocolHandler` 的 zod 校验拦成 `-32602`。
 */
import { z } from 'zod';

import { createQueryEngine, type QueryEngineLike } from '@/core/query_engine/query_engine';
import { loadSettings } from '@/core/settings';
import {
  JSON_RPC_ERROR_CODES,
  ProtocolError,
  type ToolDefinition,
} from '@/mcp_server/protocol_handler';
import { buildCitations, type Citation } from '@/mcp_server/response/citation_generator';
import { buildQueryResponse, type QueryKnowledgeHubData } from '@/mcp_server/response/response_builder';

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

/** 兼容导出：`citations` 的形状与实现都在 response 层（这里只是让老引用还能用） */
export type { Citation };
export type { QueryKnowledgeHubData };

export interface QueryKnowledgeHubDeps {
  /** 取查询引擎（默认：`createLazyEngineProvider` 懒加载 + 缓存） */
  readonly getEngine?: () => Promise<QueryEngineLike>;
  /** 配置路径（只有用默认 getEngine 时才有意义） */
  readonly settingsPath?: string;
}

/**
 * 懒加载 + 缓存的 provider：**第一次调用才建，之后复用同一个 promise**。
 *
 * 为什么缓存的是 promise 而不是结果：并发两个请求会同时触发构建，缓存 promise 能让它们
 * 共享同一次构建（缓存结果则建两遍）。构建失败也会被缓存 —— 对「配置读不了」这类错误，
 * 反复重试没有意义，报错一次比每次都等几秒好。
 */
export function createLazyEngineProvider(
  build: () => QueryEngineLike | Promise<QueryEngineLike>,
): () => Promise<QueryEngineLike> {
  let cached: Promise<QueryEngineLike> | undefined;
  return async () => {
    cached ??= Promise.resolve().then(build);
    return await cached;
  };
}

/** 默认 provider：读仓库配置 → `createQueryEngine`（配置错误会在首次查询时暴露） */
function defaultEngineProvider(settingsPath: string): () => Promise<QueryEngineLike> {
  return createLazyEngineProvider(async () => await createQueryEngine(loadSettings(settingsPath)));
}

export function createQueryKnowledgeHubTool(
  deps: QueryKnowledgeHubDeps = {},
): ToolDefinition<typeof QueryKnowledgeHubInputSchema> {
  const getEngine = deps.getEngine ?? defaultEngineProvider(deps.settingsPath ?? 'config/settings.yaml');

  return {
    name: 'query_knowledge_hub',
    description:
      '在知识库中执行混合检索（Dense 向量 + BM25 稀疏 + RRF 融合，可选 Rerank），返回带引用标注的 Markdown 片段。',
    inputSchema: QueryKnowledgeHubInputSchema,
    handler: async (args) => {
      try {
        const engine = await getEngine();
        const filters = args.collection === undefined ? undefined : { collection: args.collection };

        // 候选数用 retrieval.fusion_top_k（不传 topK → 由 HybridSearch 从配置读）
        const candidates = await engine.hybridSearch.search(args.query, undefined, filters);
        const outcome = await engine.coreReranker.rerank(
          args.query,
          candidates,
          args.top_k === undefined ? {} : { topK: args.top_k },
        );

        return buildQueryResponse({
          query: args.query,
          results: outcome.results,
          citations: buildCitations(outcome.results),
          ...(args.collection === undefined ? {} : { collection: args.collection }),
          rerank: {
            backend: outcome.backend,
            fallback: outcome.fallback,
            ...(outcome.fallback_reason === undefined
              ? {}
              : { fallback_reason: outcome.fallback_reason }),
          },
        });
      } catch (error) {
        // 业务失败 → -32603（不让堆栈/内部细节泄给 Client）
        throw new ProtocolError(
          JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
          `检索失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    },
  };
}
