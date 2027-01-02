/**
 * 课 8 · G2 DocumentManager（DEV_SPEC 3.1.1 L288~296 / G2 L2959~2978）
 *
 * Dashboard 的「数据浏览器」与「文档删除」都靠它：**一个门面，跨 4 个存储**。
 *
 * 三条必须钉住的约定：
 *  1. **不改 VectorStore 契约**（同课 5 E5 的取舍）：chunk 名册来自 `BM25Indexer.listChunkIds`
 *     + `doc_id` 前缀（chunk id 契约 = `{doc_id}_{index}_{hash8}`）→ 再 `deleteByIds`；
 *  2. **删除不抛、返回部分成功**：4 个存储不是事务，半失败要能说清「删了哪些 / 哪儿没删掉」
 *     （直接抛的话页面上只看到 500，用户不知道要不要重试）；
 *  3. `listDocuments` / `getDocumentDetail` 是**只读**的，拿不到就返回空/`null`，不编数据。
 *
 * 测试用真 SQLite + 真 BM25 索引（tmp 目录）+ 内存向量库，离线、不写仓库 `data/`。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { DocumentManager } from '@/ingestion/document_manager';
import { SparseEncoder } from '@/ingestion/embedding/sparse_encoder';
import { BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import { SQLiteImageStorage } from '@/ingestion/storage/image_storage';
import { SQLiteIntegrityChecker } from '@/libs/loader/file_integrity';

import { InMemoryVectorStore } from '../fixtures/vector_store';

const dirs: string[] = [];
const closers: Array<() => void> = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-doc-manager-test-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const close of closers) {
    close();
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** chunk id 的契约形状：`{doc_id}_{index:04d}_{hash8}` */
function chunkId(docId: string, index: number): string {
  return `${docId}_${String(index).padStart(4, '0')}_deadbeef`;
}

interface DocSeed {
  readonly docId: string;
  readonly filePath: string;
  readonly collection: string;
  readonly chunks: readonly { text: string; metadata?: Record<string, unknown> }[];
  readonly images?: readonly { imageId: string; page?: number }[];
}

interface Harness {
  readonly manager: DocumentManager;
  readonly integrity: SQLiteIntegrityChecker;
  readonly bm25: BM25Indexer;
  readonly images: SQLiteImageStorage;
  readonly store: InMemoryVectorStore;
  readonly seed: (doc: DocSeed) => Promise<void>;
}

function harness(): Harness {
  const dir = tempDir();
  const integrity = new SQLiteIntegrityChecker({
    dbPath: join(dir, 'db', 'integrity.db'),
    defaultCollection: 'default',
  });
  const images = new SQLiteImageStorage({
    dbPath: join(dir, 'db', 'image.db'),
    imagesDir: join(dir, 'images'),
  });
  const bm25 = new BM25Indexer({ bm25Dir: join(dir, 'db', 'bm25') });
  const store = new InMemoryVectorStore('knowledge_hub');
  closers.push(() => {
    integrity.close();
    images.close();
  });

  const encoder = new SparseEncoder();

  const seed = async (doc: DocSeed): Promise<void> => {
    const ids = doc.chunks.map((_, index) => chunkId(doc.docId, index));
    await store.upsert(
      doc.chunks.map((chunk, index) => ({
        id: ids[index]!,
        text: chunk.text,
        vector: [1, 0, 0, 0],
        metadata: { collection: doc.collection, ...(chunk.metadata ?? {}) },
      })),
    );
    await bm25.upsert(
      doc.collection,
      encoder.encode(
        doc.chunks.map((chunk, index) => ({
          id: ids[index]!,
          text: chunk.text,
          metadata: {},
          start_offset: 0,
          end_offset: chunk.text.length,
        })),
      ),
    );
    await integrity.markSuccess(`${doc.docId}${'0'.repeat(48)}`, doc.filePath, {
      collection: doc.collection,
      chunkCount: doc.chunks.length,
    });
    for (const image of doc.images ?? []) {
      await images.register(
        doc.collection,
        [
          {
            id: image.imageId,
            path: join(dir, 'images', doc.collection, `${image.imageId}.png`),
            text_offset: 0,
            text_length: 10,
            ...(image.page === undefined ? {} : { page: image.page }),
          },
        ],
        { docHash: `${doc.docId}${'0'.repeat(48)}` },
      );
    }
  };

  return {
    manager: new DocumentManager({ integrity, bm25Indexer: bm25, imageStorage: images, vectorStore: store }),
    integrity,
    bm25,
    images,
    store,
    seed,
  };
}

const DOC_A: DocSeed = {
  docId: 'aaaa1111bbbb2222',
  filePath: 'docs/a.md',
  collection: 'docs',
  chunks: [{ text: '向量 召回 擅长 语义' }, { text: 'bm25 擅长 关键词' }],
};
const DOC_B: DocSeed = {
  docId: 'cccc3333dddd4444',
  filePath: 'docs/b.md',
  collection: 'docs',
  chunks: [{ text: 'rrf 融合 两路 排名' }],
};

describe('课 8 · G2 DocumentManager · listDocuments', () => {
  it('列出已摄入文档：doc_id / 路径 / 集合 / chunk 数 / 时间', async () => {
    const h = harness();
    await h.seed(DOC_A);
    await h.seed(DOC_B);

    const documents = await h.manager.listDocuments();

    expect(documents).toHaveLength(2);
    const a = documents.find((doc) => doc.doc_id === DOC_A.docId);
    expect(a?.file_path).toBe('docs/a.md');
    expect(a?.collection).toBe('docs');
    expect(a?.chunk_count).toBe(2);
    expect(typeof a?.updated_at).toBe('string');
  });

  it('按集合过滤；没有那个集合 → 空数组（不抛）', async () => {
    const h = harness();
    await h.seed(DOC_A);
    await h.seed({ ...DOC_B, collection: 'other' });

    expect((await h.manager.listDocuments({ collection: 'other' })).map((d) => d.doc_id)).toEqual([
      DOC_B.docId,
    ]);
    expect(await h.manager.listDocuments({ collection: 'nope' })).toEqual([]);
  });

  it('库是空的时候 → 空数组（Dashboard 第一次打开就是这个状态）', async () => {
    const h = harness();

    expect(await h.manager.listDocuments()).toEqual([]);
  });
});

describe('课 8 · G2 DocumentManager · getDocumentDetail', () => {
  it('返回该文档的全部 chunk（正文 + metadata）与关联图片', async () => {
    const h = harness();
    await h.seed({ ...DOC_A, images: [{ imageId: 'aaaa1111bbbb_0_0', page: 0 }] });

    const detail = await h.manager.getDocumentDetail(DOC_A.docId, { collection: 'docs' });

    expect(detail?.info.doc_id).toBe(DOC_A.docId);
    expect(detail?.chunks.map((chunk) => chunk.chunk_id)).toEqual([
      chunkId(DOC_A.docId, 0),
      chunkId(DOC_A.docId, 1),
    ]);
    expect(detail?.chunks[0]?.text).toContain('向量');
    expect(detail?.chunks[0]?.metadata['collection']).toBe('docs');
    expect(detail?.images.map((image) => image.image_id)).toEqual(['aaaa1111bbbb_0_0']);
  });

  it('只看得到自己那个文档的 chunk（前缀匹配，不会把别人的算进来）', async () => {
    const h = harness();
    await h.seed(DOC_A);
    await h.seed(DOC_B);

    const detail = await h.manager.getDocumentDetail(DOC_A.docId, { collection: 'docs' });

    expect(detail?.chunks.every((chunk) => chunk.chunk_id.startsWith(`${DOC_A.docId}_`))).toBe(true);
    expect(detail?.chunks).toHaveLength(2);
  });

  it('不存在的 doc_id → null（页面给「没找到」，不编一个空文档）', async () => {
    const h = harness();
    await h.seed(DOC_A);

    expect(await h.manager.getDocumentDetail('ffffffffffffffff', { collection: 'docs' })).toBeNull();
  });
});

describe('课 8 · G2 DocumentManager · deleteDocument（跨 4 个存储）', () => {
  it('协调删除：向量 + BM25 + 图片 + 摄取历史 四处都干净', async () => {
    const h = harness();
    await h.seed({ ...DOC_A, images: [{ imageId: 'aaaa1111bbbb_0_0' }] });
    await h.seed(DOC_B);

    const result = await h.manager.deleteDocument({
      docId: DOC_A.docId,
      collection: 'docs',
    });

    expect(result.complete).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.vector_deleted).toBe(2);
    expect(result.bm25_removed).toBe(2);
    expect(result.images_deleted).toBe(1);
    expect(result.history_removed).toBe(1);

    // 四处都验一遍：删完就查不到
    expect(await h.store.getByIds([chunkId(DOC_A.docId, 0), chunkId(DOC_A.docId, 1)])).toEqual([]);
    expect(await h.bm25.listChunkIds('docs')).toEqual([chunkId(DOC_B.docId, 0)]);
    expect(await h.images.listByCollection('docs')).toEqual([]);
    expect(await h.integrity.listDocuments('docs')).toHaveLength(1);
    // 别人的文档一条都不受影响
    expect(await h.store.getByIds([chunkId(DOC_B.docId, 0)])).toHaveLength(1);
  });

  it('删完再 list 就没有它了；再删一次 → 什么也没删（幂等，不抛）', async () => {
    const h = harness();
    await h.seed(DOC_A);

    await h.manager.deleteDocument({ docId: DOC_A.docId, collection: 'docs' });
    const second = await h.manager.deleteDocument({ docId: DOC_A.docId, collection: 'docs' });

    expect(await h.manager.listDocuments({ collection: 'docs' })).toEqual([]);
    expect(second.vector_deleted).toBe(0);
    expect(second.bm25_removed).toBe(0);
    expect(second.history_removed).toBe(0);
    expect(second.complete).toBe(true); // 「什么都没得删」也是完成
  });

  it('**不改 VectorStore 契约**：chunk 名册来自 BM25（没有名册 → 明确记 error，不瞎删）', async () => {
    const h = harness();
    await h.seed(DOC_A);
    // 模拟「向量库里有、但 BM25 索引丢了」：清掉 BM25 索引
    await h.bm25.removeByChunkIds('docs', [chunkId(DOC_A.docId, 0), chunkId(DOC_A.docId, 1)]);

    const result = await h.manager.deleteDocument({ docId: DOC_A.docId, collection: 'docs' });

    // chunk id 一条都枚举不出来 → 向量库没法删 → 明确报错（不假装删过）
    expect(result.chunk_ids).toEqual([]);
    expect(result.vector_deleted).toBe(0);
    expect(result.errors.join('\n')).toContain('chunk');
    expect(result.complete).toBe(false);
  });

  it('某个存储抛错 → 其余照删，错误进 errors（部分成功，可重试）', async () => {
    const h = harness();
    await h.seed(DOC_A);
    const failingStore = {
      getByIds: async () => [],
      deleteByIds: async () => {
        throw new Error('向量库 500');
      },
    };
    const manager = new DocumentManager({
      integrity: h.integrity,
      bm25Indexer: h.bm25,
      imageStorage: h.images,
      vectorStore: failingStore as unknown as InMemoryVectorStore,
    });

    const result = await manager.deleteDocument({ docId: DOC_A.docId, collection: 'docs' });

    expect(result.complete).toBe(false);
    expect(result.errors.join('\n')).toContain('向量库 500');
    // 其余三处照删（顺序无关，但「删了的就是删了」）
    expect(result.bm25_removed).toBe(2);
    expect(result.history_removed).toBe(1);
    expect(await h.bm25.listChunkIds('docs')).toEqual([]);
  });
});

describe('课 8 · G2 DocumentManager · getCollectionStats（总览页的资产统计）', () => {
  it('每个集合：文档数 / chunk 数 / 图片数 / 最近更新时间', async () => {
    const h = harness();
    await h.seed({ ...DOC_A, images: [{ imageId: 'aaaa1111bbbb_0_0' }] });
    await h.seed(DOC_B);

    const stats = await h.manager.getCollectionStats();

    expect(stats).toHaveLength(1);
    expect(stats[0]?.collection).toBe('docs');
    expect(stats[0]?.document_count).toBe(2);
    expect(stats[0]?.chunk_count).toBe(3); // 2 + 1
    expect(stats[0]?.image_count).toBe(1);
    expect(typeof stats[0]?.last_updated_at).toBe('string');
  });

  it('指定集合 → 只回那一个；空库 → 空数组', async () => {
    const h = harness();
    await h.seed(DOC_A);
    await h.seed({ ...DOC_B, collection: 'other' });

    expect((await h.manager.getCollectionStats('other')).map((row) => row.collection)).toEqual([
      'other',
    ]);
    expect(await harness().manager.getCollectionStats()).toEqual([]);
  });
});

/**
 * 课 8 补丁 · `resolveChunks`：Query 追踪页把 `chunk_id` 显示成文件名用的**轻量**反查。
 *
 * trace 的排名快照只存 `chunk_id` + `score`（正文绝不进 jsonl），所以只能拿 id 回来问
 * 「这是哪篇文档的第几块」——反查不到就给 `null`，**不编造**。
 */
describe('补丁 · DocumentManager · resolveChunks（chunk_id → 文件名）', () => {
  it('反查出 file_path / collection / chunk_index（不取正文）', async () => {
    const h = harness();
    await h.seed(DOC_A);

    const refs = await h.manager.resolveChunks([
      chunkId(DOC_A.docId, 0),
      chunkId(DOC_A.docId, 1),
    ]);

    expect(refs).toEqual([
      {
        chunk_id: chunkId(DOC_A.docId, 0),
        doc_id: DOC_A.docId,
        file_path: 'docs/a.md',
        collection: 'docs',
        chunk_index: 0,
      },
      {
        chunk_id: chunkId(DOC_A.docId, 1),
        doc_id: DOC_A.docId,
        file_path: 'docs/a.md',
        collection: 'docs',
        chunk_index: 1,
      },
    ]);
    // 轻量：没有 text 字段
    expect(refs[0]).not.toHaveProperty('text');
  });

  it('不同文档的 chunk 混着查 → 各归各的文件', async () => {
    const h = harness();
    await h.seed(DOC_A);
    await h.seed(DOC_B);

    const refs = await h.manager.resolveChunks([
      chunkId(DOC_A.docId, 0),
      chunkId(DOC_B.docId, 0),
    ]);

    expect(refs.map((ref) => ref.file_path)).toEqual(['docs/a.md', 'docs/b.md']);
  });

  it('同一个 doc 只查一次历史（10 条快照常常来自 2~3 篇文档）', async () => {
    const h = harness();
    await h.seed(DOC_A);
    let calls = 0;
    const counting = {
      listDocuments: h.integrity.listDocuments.bind(h.integrity),
      listHistoryByDocId: async (docId: string) => {
        calls += 1;
        return h.integrity.listHistoryByDocId(docId);
      },
      removeRecord: h.integrity.removeRecord.bind(h.integrity),
      listCollectionStats: h.integrity.listCollectionStats.bind(h.integrity),
    };
    const manager = new DocumentManager({
      integrity: counting,
      bm25Indexer: h.bm25,
      imageStorage: h.images,
      vectorStore: h.store,
    });

    await manager.resolveChunks([
      chunkId(DOC_A.docId, 0),
      chunkId(DOC_A.docId, 1),
      chunkId(DOC_A.docId, 2),
    ]);

    expect(calls).toBe(1);
  });

  it('历史里没有这个 doc → file_path=null（未知来源，不抛错、不编名字）', async () => {
    const h = harness();
    await h.seed(DOC_A);

    const refs = await h.manager.resolveChunks([chunkId('ffffffffffffffff', 0)]);

    expect(refs[0]?.file_path).toBeNull();
    expect(refs[0]?.doc_id).toBe('ffffffffffffffff');
  });

  it('chunk_id 不合契约（不是「16 位 hex 打头」）→ 全 null，不拿整串去当 doc_id 查', async () => {
    const h = harness();
    await h.seed(DOC_A);

    const refs = await h.manager.resolveChunks(['c1', 'docs_一个奇怪的 id']);

    expect(refs.map((ref) => ref.file_path)).toEqual([null, null]);
    expect(refs.map((ref) => ref.doc_id)).toEqual(['', '']);
    expect(refs[0]?.chunk_index).toBeNull();
  });
});

