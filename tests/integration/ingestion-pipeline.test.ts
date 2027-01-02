/**
 * C14 · Ingestion Pipeline 编排（DEV_SPEC C14 / 行 2634-2653）
 *
 * 把课 3 的前 13 步串成一条线：
 *   integrity（SHA256 幂等）→ load → split → transform → encode → store → 记账
 *
 * 三条主要约定（本文件钉住）：
 *  1. **幂等**：同一个文件跑第二次 → `status: 'skipped'`，且**不再花钱**（embedding 调用数不增）；
 *     `force: true` 才重跑。
 *  2. **失败可重试**：任一阶段抛错 → integrity 记 `failed`（不是 success），
 *     所以下一次不会被自己挡住；异常包成 `IngestionError` 并带 `stage`，
 *    这样排障时一眼知道是「解析坏了」还是「向量库写不进去」。
 *  3. **阶段留痕**：每一步进 trace（课 5 的耗时瀑布图就靠这些 stage）。
 *
 * 测试不联网、不写仓库 `data/`：embedding 用 FakeEmbedding、向量库用
 * InMemoryVectorStore（真实 LanceDB 有单独集成测试）、所有路径指 tmpdir。
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { loadSettings, mergeConfig, validateSettings } from '@/core/settings';
import { createFileTraceSink, createTraceCollector } from '@/core/trace/trace_collector';
import type { TraceDict } from '@/core/trace/trace_context';
import type { Document } from '@/core/types';
import { DocumentChunker } from '@/ingestion/chunking/document_chunker';
import { BatchProcessor } from '@/ingestion/embedding/batch_processor';
import { DenseEncoder } from '@/ingestion/embedding/dense_encoder';
import { SparseEncoder } from '@/ingestion/embedding/sparse_encoder';
import { IngestionError, IngestionPipeline, createIngestionPipeline } from '@/ingestion/pipeline';
import type { IngestionPipelineOptions } from '@/ingestion/pipeline';
import { BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import { SQLiteImageStorage } from '@/ingestion/storage/image_storage';
import { VectorUpserter } from '@/ingestion/storage/vector_upserter';
import { ChunkRefiner } from '@/ingestion/transform/chunk_refiner';
import { ImageCaptioner } from '@/ingestion/transform/image_captioner';
import { MetadataEnricher } from '@/ingestion/transform/metadata_enricher';
import { LibsError } from '@/libs/errors';
import { BaseLoader } from '@/libs/loader/base_loader';
import { SQLiteIntegrityChecker } from '@/libs/loader/file_integrity';
import type { Logger } from '@/observability/logger';

import { FakeEmbedding } from '../fixtures/embedding';
import { pdfWithImage } from '../fixtures/pdf_factory';
import { FakeSplitter } from '../fixtures/splitter';
import { InMemoryVectorStore } from '../fixtures/vector_store';

const dirs: string[] = [];
const closers: Array<() => void> = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-pipeline-test-'));
  dirs.push(dir);
  return dir;
}

/** 按空行切段（确定性，测试不依赖真实 RecursiveSplitter 的分隔符算法） */
function paragraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((piece) => piece.trim())
    .filter((piece) => piece !== '');
}

/** 记录日志的 Fake logger（断言「各阶段进度有打日志」而不去抓 stderr） */
function recordingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const push = (message: string, meta?: Record<string, unknown>): void => {
    lines.push(meta === undefined ? message : `${message} ${JSON.stringify(meta)}`);
  };
  return { logger: { debug: push, info: push, warn: push, error: push }, lines };
}

/** 只在 load 阶段炸的 loader（验失败阶段与「失败可重试」） */
class ExplodingLoader extends BaseLoader {
  readonly extensions = ['.md'] as const;

  override async load(): Promise<Document> {
    throw new Error('解析器炸了：意外的 PDF 结构');
  }
}

interface Harness {
  dir: string;
  collection: string;
  pipeline: IngestionPipeline;
  embedding: FakeEmbedding;
  store: InMemoryVectorStore;
  integrity: SQLiteIntegrityChecker;
  images: SQLiteImageStorage;
  bm25Dir: string;
  imagesDir: string;
  logger: Logger;
  lines: string[];
}

function harness(overrides: Partial<IngestionPipelineOptions> = {}): Harness {
  const dir = tempDir();
  const recording = recordingLogger();
  const embedding = new FakeEmbedding({ dimensions: 4 });
  const store = new InMemoryVectorStore();
  const integrity = new SQLiteIntegrityChecker({
    dbPath: join(dir, 'db', 'integrity.db'),
    defaultCollection: 'default',
  });
  const imagesDir = join(dir, 'images');
  const bm25Dir = join(dir, 'db', 'bm25');
  const images = new SQLiteImageStorage({ dbPath: join(dir, 'db', 'image.db'), imagesDir });

  const pipeline = new IngestionPipeline({
    integrity,
    chunker: new DocumentChunker({ splitter: new FakeSplitter(paragraphs) }),
    transforms: [
      new ChunkRefiner({ useLlm: false }),
      new MetadataEnricher({ useLlm: false }),
      new ImageCaptioner({ enabled: false }),
    ],
    encoder: new BatchProcessor({
      batchSize: 10,
      dense: new DenseEncoder({ embedding }),
      sparse: new SparseEncoder(),
    }),
    vectorUpserter: new VectorUpserter({ store, batchSize: 10 }),
    bm25Indexer: new BM25Indexer({ bm25Dir }),
    imageStorage: images,
    imagesDir,
    logger: recording.logger,
    ...overrides,
  });

  integrityClose(closers, integrity, images);

  return {
    dir,
    collection: 'docs',
    pipeline,
    embedding,
    store,
    integrity,
    images,
    bm25Dir,
    imagesDir,
    logger: recording.logger,
    lines: recording.lines,
  };
}

function integrityClose(list: Array<() => void>, integrity: SQLiteIntegrityChecker, images: SQLiteImageStorage): void {
  list.push(() => {
    integrity.close();
    images.close();
  });
}

/** 写一个 Markdown 样本文件 */
function writeDoc(dir: string, name = 'guide.md'): string {
  const path = join(dir, name);
  writeFileSync(
    path,
    ['# 混合检索指南', '', '## 为什么需要 BM25', '', '向量召回擅长语义，关键词召回擅长精确匹配。', '', '## 融合', '', 'RRF 把两路结果按排名融合。'].join('\n'),
    'utf8',
  );
  return path;
}

afterAll(() => {
  for (const close of closers) {
    close();
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('C14 · 全链路（Markdown 文件）', () => {
  it('一次摄取：向量入库 + BM25 落盘 + 记账 success，result 字段齐全', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    const result = await h.pipeline.ingest({ path, collection: h.collection });

    expect(result.status).toBe('success');
    expect(result.collection).toBe('docs');
    expect(result.chunk_count).toBeGreaterThan(1);
    expect(result.vector_count).toBe(result.chunk_count);
    expect(result.bm25_term_count).toBeGreaterThan(0);
    expect(result.image_count).toBe(0);
    expect(result.file_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.duration_ms).toBeGreaterThanOrEqual(0);

    expect(await h.store.count()).toBe(result.chunk_count);
    expect(existsSync(join(h.bm25Dir, 'docs.json'))).toBe(true);

    const history = await h.integrity.getHistory(result.file_hash, h.collection);
    expect(history?.status).toBe('success');
    expect(history?.chunk_count).toBe(result.chunk_count);
  });

  it('幂等：第二次跑 → skipped，且不再花 embedding 的钱', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    const first = await h.pipeline.ingest({ path, collection: h.collection });
    const callsAfterFirst = h.embedding.calls.length;
    const second = await h.pipeline.ingest({ path, collection: h.collection });

    expect(second.status).toBe('skipped');
    expect(h.embedding.calls.length).toBe(callsAfterFirst); // 一次都没再调
    expect(await h.store.count()).toBe(first.chunk_count);
    expect(second.chunk_count).toBe(first.chunk_count); // 报告上次的块数，不是 0
  });

  it('force: true 跳过幂等检查重跑（embedding 再调，向量库不重复增长）', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    const first = await h.pipeline.ingest({ path, collection: h.collection });
    const callsAfterFirst = h.embedding.calls.length;
    const forced = await h.pipeline.ingest({ path, collection: h.collection, force: true });

    expect(forced.status).toBe('success');
    expect(h.embedding.calls.length).toBeGreaterThan(callsAfterFirst);
    expect(await h.store.count()).toBe(first.chunk_count); // 同 id 覆盖
  });

  it('写进向量库的 metadata 已压平（数组变 *_json，标量保留）', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    const result = await h.pipeline.ingest({ path, collection: h.collection });
    const [row] = await h.store.getByIds(
      (await h.store.query([1, 0, 0, 0], { topK: 1 })).map((hit) => hit.record.id),
    );

    expect(result.chunk_count).toBeGreaterThan(0);
    expect(typeof row?.metadata?.['title']).toBe('string');
    // MetadataEnricher（规则层）给的 tags 是数组 → 压平后必须是 JSON 字符串
    expect(JSON.stringify(row?.metadata?.['tags_json'])).toContain('[');
  });

  it('课 4 · chunk metadata 盖上 collection（D5 后置过滤要靠它按集合筛）', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    const result = await h.pipeline.ingest({ path, collection: h.collection });
    const rows = await h.store.getByIds(
      (await h.store.query([1, 0, 0, 0], { topK: result.chunk_count })).map((hit) => hit.record.id),
    );

    expect(result.chunk_count).toBeGreaterThan(0);
    expect(rows.length).toBe(result.chunk_count);
    expect(rows.every((row) => row.metadata?.['collection'] === 'docs')).toBe(true);
  });

  it('课 4 · collection 是「这次摄取选的」，不是文档自带属性（换个集合就盖新值）', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    await h.pipeline.ingest({ path, collection: 'alpha' });
    // 同一份文件再摄取进另一个集合：chunk id 只由 doc_id/index/内容哈希决定 → 同一个 id 被覆盖
    // （v1 已知代价：一个文件实际只属于最后摄取的那个集合，跨集合共享同一份 chunk）
    await h.pipeline.ingest({ path, collection: 'beta' });

    const rows = await h.store.getByIds(
      (await h.store.query([1, 0, 0, 0], { topK: 10 })).map((hit) => hit.record.id),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.metadata?.['collection'] === 'beta')).toBe(true);
  });

  it('BM25 索引：doc_count = chunk 数，terms 非空', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    const result = await h.pipeline.ingest({ path, collection: h.collection });
    const index = await new BM25Indexer({ bm25Dir: h.bm25Dir }).load(h.collection);

    expect(index?.stats.doc_count).toBe(result.chunk_count);
    expect(Object.keys(index?.terms ?? {}).length).toBe(result.bm25_term_count);
  });

  it('trace：六个阶段都有记录，且能整体 JSON 序列化', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    const result = await h.pipeline.ingest({ path, collection: h.collection });
    const stages = result.trace.stages.map((stage) => stage.stage);

    expect(stages).toEqual(
      expect.arrayContaining(['integrity', 'load', 'split', 'transform', 'encode', 'store']),
    );
    expect(stages.indexOf('load')).toBeLessThan(stages.indexOf('split'));
    expect(stages.indexOf('split')).toBeLessThan(stages.indexOf('encode'));
    expect(stages.indexOf('encode')).toBeLessThan(stages.indexOf('store'));
    expect(result.trace.finished_at).not.toBeNull();
    expect(() => JSON.stringify(result.trace)).not.toThrow();
  });

  it('日志：开始 / 完成各一条（含 collection 与块数）', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    const result = await h.pipeline.ingest({ path, collection: h.collection });
    const text = h.lines.join('\n');

    expect(text).toContain('ingestion 开始');
    expect(text).toContain('ingestion 完成');
    expect(text).toContain(String(result.chunk_count));
  });

  it('跳过的运行也留痕（trace 记 integrity.skip，日志说明原因）', async () => {
    const h = harness();
    const path = writeDoc(h.dir);
    await h.pipeline.ingest({ path, collection: h.collection });

    const second = await h.pipeline.ingest({ path, collection: h.collection });

    expect(second.trace.stages.map((stage) => stage.stage)).toContain('integrity.skip');
    expect(h.lines.join('\n')).toContain('跳过');
  });
});

describe('C14 · PDF 含图片（C3 落盘 → C4 分发 → C13 登记）', () => {
  it('图片文件落盘 + image_index 登记 + chunk 文本带占位符', async () => {
    const h = harness();
    const path = join(h.dir, 'with-image.pdf');
    writeFileSync(path, pdfWithImage('Hybrid Search overview'));

    const result = await h.pipeline.ingest({ path, collection: h.collection });

    expect(result.image_count).toBe(1);
    const rows = await h.images.listByCollection(h.collection);
    expect(rows).toHaveLength(1);

    const row = rows[0]!;
    expect(row.doc_hash).toBe(result.file_hash);
    expect(row.page_num).toBe(0);
    expect(row.image_id).toMatch(/^[0-9a-f]{12}_0_0$/);
    expect(existsSync(row.file_path)).toBe(true); // 字节由 C3 PdfLoader 写盘

    // chunk 文本里保留了占位符（检索命中时能看出「这里有张图」）
    const texts = (await h.store.query([1, 0, 0, 0], { topK: 50 })).map((hit) => hit.record.text);
    expect(texts.some((text) => text.includes(`[IMAGE: ${row.image_id}]`))).toBe(true);
  });
});

describe('C14 · 失败处理（明确异常 + 可重试）', () => {
  it('load 阶段抛错 → IngestionError(stage=load) + 记 failed + 下次不会被跳过', async () => {
    const h = harness({ loaderFactory: () => new ExplodingLoader() });
    const path = writeDoc(h.dir);

    const first = await h.pipeline
      .ingest({ path, collection: h.collection })
      .catch((error: unknown) => error);

    expect(first).toBeInstanceOf(IngestionError);
    expect((first as IngestionError).stage).toBe('load');
    expect((first as IngestionError).message).toContain('解析器炸了');
    expect((first as IngestionError).message).toContain('load');

    const hash = await h.integrity.computeSha256(path);
    const history = await h.integrity.getHistory(hash, h.collection);
    expect(history?.status).toBe('failed');
    expect(history?.chunk_count).toBeNull();
    expect(history?.error_msg).toContain('解析器炸了');

    // 失败不跳过 → 第二次照样真跑（仍然炸，但说明没被自己挡住）
    await expect(h.pipeline.ingest({ path, collection: h.collection })).rejects.toThrow(
      IngestionError,
    );
  });

  it('encode 阶段抛错 → stage=encode（一眼看出不是解析的问题）', async () => {
    const embedding = new FakeEmbedding({
      dimensions: 4,
      onEmbed: () => {
        throw new Error('503 embedding 服务不可用');
      },
    });
    const h = harness({
      encoder: new BatchProcessor({
        batchSize: 10,
        dense: new DenseEncoder({ embedding }),
        sparse: new SparseEncoder(),
      }),
    });
    const path = writeDoc(h.dir);

    const error = await h.pipeline
      .ingest({ path, collection: h.collection })
      .catch((caught: unknown) => caught);

    expect((error as IngestionError).stage).toBe('encode');
    expect((error as IngestionError).message).toContain('503');
    expect(await h.store.count()).toBe(0); // 卡在编码 → 一条都没写库
  });

  it('扩展名不认识 → 也包成 stage=load 的 IngestionError（消息里保留已支持列表）', async () => {
    const h = harness();
    const path = join(h.dir, 'weird.xyz');
    writeFileSync(path, 'content', 'utf8');

    await expect(h.pipeline.ingest({ path, collection: h.collection })).rejects.toThrow(
      /已支持/,
    );
  });

  it('collection 名非法 → 直接 LibsError（在碰任何存储/网络之前）', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    await expect(h.pipeline.ingest({ path, collection: '../etc' })).rejects.toThrow(LibsError);
    expect(h.embedding.calls).toHaveLength(0);
    expect(await h.store.count()).toBe(0);
  });
});

describe('C14 · 边界', () => {
  it('空文档（切不出块）→ success + 0 块，且第二次会被跳过（不反复重试）', async () => {
    const h = harness();
    const path = join(h.dir, 'empty.md');
    writeFileSync(path, '   \n\n  \n', 'utf8');

    const first = await h.pipeline.ingest({ path, collection: h.collection });
    const second = await h.pipeline.ingest({ path, collection: h.collection });

    expect(first.status).toBe('success');
    expect(first.chunk_count).toBe(0);
    expect(await h.store.count()).toBe(0);
    expect(second.status).toBe('skipped');
  });
});

describe('C14 · createIngestionPipeline（按 settings 装配）', () => {
  it('用仓库 settings 装配并真跑一次（注入 Fake embedding + 内存向量库，离线）', async () => {
    const dir = tempDir();
    const base = loadSettings('config/settings.yaml', { withLocal: false });
    const settings = validateSettings(
      mergeConfig(base, {
        ingestion: {
          paths: {
            images_dir: join(dir, 'images'),
            bm25_dir: join(dir, 'db', 'bm25'),
            integrity_db: join(dir, 'db', 'integrity.db'),
            image_db: join(dir, 'db', 'image.db'),
          },
        },
        vector_store: { persist_directory: join(dir, 'db', 'lancedb') },
        // 课 6：trace 也指到 tmpdir —— 单测绝不往仓库 `logs/` 写垃圾
        observability: { trace_file: join(dir, 'logs', 'traces.jsonl') },
      }),
    );

    const store = new InMemoryVectorStore();
    const pipeline = await createIngestionPipeline(settings, {
      embedding: new FakeEmbedding({ dimensions: 4 }),
      vectorStore: store,
    });

    try {
      const path = writeDoc(dir);
      const result = await pipeline.ingest({ path, collection: 'docs' });

      expect(result.status).toBe('success');
      expect(result.chunk_count).toBeGreaterThan(0);
      expect(await store.count()).toBe(result.chunk_count);
      expect(existsSync(join(dir, 'db', 'bm25', 'docs.json'))).toBe(true);
      // 课 6 F4：装配层默认接上 collector → 跑完 traces.jsonl 多一行
      expect(existsSync(join(dir, 'logs', 'traces.jsonl'))).toBe(true);
      const written = await readTraces(join(dir, 'logs', 'traces.jsonl'));
      expect(written.map((trace) => trace.trace_type)).toEqual(['ingestion']);
    } finally {
      pipeline.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 课 6 · F4：摄取链路落盘（collector 三条出口）
// ---------------------------------------------------------------------------

/** 读 traces.jsonl → TraceDict[] */
async function readTraces(file: string): Promise<TraceDict[]> {
  return (await readFile(file, 'utf8'))
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as TraceDict);
}

/** 造一个「落盘到 tmpdir 文件」的 collector（不传 logger，静音写盘失败用默认） */
function fileCollector(traceFile: string) {
  return createTraceCollector(
    { trace_enabled: true, trace_file: traceFile },
    { sink: createFileTraceSink(traceFile) },
  );
}

describe('课 6 · F4 摄取链路落盘', () => {
  it('成功摄取 → 落一行：trace_type=ingestion，5 个阶段口径（load/split/transform/encode/store）都在', async () => {
    const traceFile = join(tempDir(), 'logs', 'traces.jsonl');
    const h = harness({ collector: fileCollector(traceFile) });
    const path = writeDoc(h.dir);

    await h.pipeline.ingest({ path, collection: h.collection });

    const traces = await readTraces(traceFile);
    expect(traces).toHaveLength(1);
    expect(traces[0]?.trace_type).toBe('ingestion');
    expect(traces[0]?.stages.map((stage) => stage.stage)).toEqual(
      expect.arrayContaining(['load', 'split', 'transform', 'encode', 'store']),
    );
    expect(typeof traces[0]?.total_elapsed_ms).toBe('number');
    expect(traces[0]?.stages[0]?.span_id).toBeTruthy();
  });

  it('skipped 也落一行（带 integrity.skip 段 —— 跳过了也要留痕）', async () => {
    const traceFile = join(tempDir(), 'logs', 'traces.jsonl');
    const h = harness({ collector: fileCollector(traceFile) });
    const path = writeDoc(h.dir);

    await h.pipeline.ingest({ path, collection: h.collection });
    await h.pipeline.ingest({ path, collection: h.collection });

    const traces = await readTraces(traceFile);
    expect(traces).toHaveLength(2);
    expect(traces[1]?.stages.map((stage) => stage.stage)).toContain('integrity.skip');
  });

  it('load 阶段炸了也落一行：带 ingestion.failed + error（失败时 trace 才最值钱）', async () => {
    const traceFile = join(tempDir(), 'logs', 'traces.jsonl');
    const h = harness({
      loaderFactory: () => new ExplodingLoader(),
      collector: fileCollector(traceFile),
    });
    const path = writeDoc(h.dir);

    await expect(h.pipeline.ingest({ path, collection: h.collection })).rejects.toThrow(
      /解析器炸了/,
    );

    const traces = await readTraces(traceFile);
    expect(traces).toHaveLength(1);
    const failed = traces[0]?.stages.find((stage) => stage.stage === 'ingestion.failed');
    expect(failed?.data).toEqual({ stage: 'load' });
    expect(failed?.error).toContain('解析器炸了');
  });

  it('不传 collector（手动构造，单测默认）→ 一个文件都不写', async () => {
    const h = harness();
    const path = writeDoc(h.dir);

    await h.pipeline.ingest({ path, collection: h.collection });

    expect(existsSync(join(h.dir, 'logs'))).toBe(false);
  });
});
