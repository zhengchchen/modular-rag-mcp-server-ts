/**
 * 课 5 收口 · 真实语料验证（**默认跳过**，门控 `RUN_MCP_CORPUS_TESTS=1`）
 *
 * 为什么单独一个门控文件：
 *  - 单测 / e2e 默认离线（不联网、不花钱、秒过），但 E4/E5 真正要证明的是
 *    「按 `substr(file_hash,1,16)` 找 doc_id、按 BM25 postings 找 chunk，
 *     在**真实落盘的 data/** 上确实对得上」—— 这件事只能用真库验。
 *  - 依赖仓库里已有的 `data/`（sqlite 摄取历史 + BM25 索引 + LanceDB 表）：
 *    没 `pnpm ingest` 过就没有可验的对象，别在 CI 里假装通过。
 *
 * 跑法：
 *   pnpm ingest --collection corpus --path sample_documents/   # 只需一次
 *   RUN_MCP_CORPUS_TESTS=1 pnpm exec vitest run tests/e2e/corpus-tools.test.ts
 */
import { describe, expect, it } from 'vitest';

import { loadSettings } from '@/core/settings';
import { createBm25Indexer } from '@/ingestion/storage/bm25_indexer';
import { createGetDocumentSummaryTool } from '@/mcp_server/tools/get_document_summary';
import { createListCollectionsTool } from '@/mcp_server/tools/list_collections';

// 配置层不猜默认路径（`loadSettings(path)` 必传）：这里就是要读仓库真实配置
// （含被 gitignore 的 `settings.local.yaml` 覆盖），所以显式给模板路径。
const settings = loadSettings('config/settings.yaml');

function collectionsOf(result: { structuredContent?: Record<string, unknown> }): Array<{
  name: string;
  document_count: number;
}> {
  return (result.structuredContent?.['collections'] ?? []) as Array<{
    name: string;
    document_count: number;
  }>;
}

describe.skipIf(!process.env.RUN_MCP_CORPUS_TESTS)(
  '课 5 · 真实语料（list_collections + get_document_summary）',
  () => {
    it('E4：list_collections 读真实摄取历史（至少一个集合，带文档数）', async () => {
      const result = await createListCollectionsTool().handler({});
      const collections = collectionsOf(result);

      expect(collections.length).toBeGreaterThan(0);
      expect(collections[0]).toMatchObject({
        name: expect.any(String),
        document_count: expect.any(Number),
      });
    });

    it('E5：用 BM25 里真实的 chunk_id 前缀当 doc_id 能查到文档', async () => {
      const collections = collectionsOf(await createListCollectionsTool().handler({}));
      const name = collections[0]?.name;
      expect(name).toBeDefined();

      const chunkIds = await createBm25Indexer(settings.ingestion).listChunkIds(name ?? '');
      expect(chunkIds.length).toBeGreaterThan(0);

      const docId = chunkIds[0]?.split('_')[0] ?? '';
      expect(docId).toMatch(/^[0-9a-f]{16}$/);

      const result = await createGetDocumentSummaryTool().handler({ doc_id: docId });

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({
        doc_id: docId,
        status: 'ok',
        source_path: expect.any(String),
        tags: expect.any(Array),
      });
      expect((result.structuredContent?.['chunk_count'] as number) ?? 0).toBeGreaterThan(0);
      expect(String(result.structuredContent?.['title'] ?? '')).not.toBe('');
    });

    it('E5：不存在的 doc_id → not_found（真实库上也不抛协议错误）', async () => {
      const result = await createGetDocumentSummaryTool().handler({
        doc_id: 'ffffffffffffffff',
      });

      expect(result.structuredContent).toMatchObject({ status: 'not_found' });
      expect(result.isError).toBe(true);
    });
  },
);
