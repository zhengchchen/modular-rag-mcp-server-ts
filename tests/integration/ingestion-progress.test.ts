/**
 * F5 · Ingestion 进度回调（DEV_SPEC 3.1.1 L298~305；课 6 欠下、课 8 G4 进度条要用）
 *
 * spec 的签名是 `on_progress(stage_name, current, total)` —— Dashboard 靠它驱动进度条。
 * 我们把它落成 `ingest(input, { onProgress })`，事件形状 `{ stage, current, total }`。
 *
 * 四条契约（本文件钉住）：
 *  1. **阶段开始先报 0**：`{stage, current: 0, total: n}`，之后每完成一步 `current` 递增到 `n`
 *     （单步阶段 load/split 就是 0/1 → 1/1）；
 *  2. **encode 按批报**（它是唯一真分批的阶段，`batch_size` 决定 total）；
 *  3. **不传回调 = 行为完全不变**（老 CLI / 老测试零改动）；
 *  4. **回调里抛错不能弄坏摄取**：内部吞掉 + warn（同 trace collector 的「旁路不抛」纪律）。
 *
 * 测试离线、不写仓库 `data/`：Fake embedding + 内存向量库 + tmpdir（同 C14 的做法）。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { DocumentChunker } from '@/ingestion/chunking/document_chunker';
import { BatchProcessor } from '@/ingestion/embedding/batch_processor';
import { DenseEncoder } from '@/ingestion/embedding/dense_encoder';
import { SparseEncoder } from '@/ingestion/embedding/sparse_encoder';
import {
  IngestionPipeline,
  type IngestionPipelineOptions,
  type IngestionProgress,
} from '@/ingestion/pipeline';
import { BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import { SQLiteImageStorage } from '@/ingestion/storage/image_storage';
import { VectorUpserter } from '@/ingestion/storage/vector_upserter';
import { ChunkRefiner } from '@/ingestion/transform/chunk_refiner';
import { MetadataEnricher } from '@/ingestion/transform/metadata_enricher';
import { SQLiteIntegrityChecker } from '@/libs/loader/file_integrity';
import type { Logger } from '@/observability/logger';

import { FakeEmbedding } from '../fixtures/embedding';
import { FakeSplitter } from '../fixtures/splitter';
import { InMemoryVectorStore } from '../fixtures/vector_store';

const dirs: string[] = [];
const closers: Array<() => void> = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-progress-test-'));
  dirs.push(dir);
  return dir;
}

/** 按空行切段（确定性） */
function paragraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((piece) => piece.trim())
    .filter((piece) => piece !== '');
}

function recordingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const push = (message: string, meta?: Record<string, unknown>): void => {
    lines.push(meta === undefined ? message : `${message} ${JSON.stringify(meta)}`);
  };
  return { logger: { debug: push, info: push, warn: push, error: push }, lines };
}

interface Harness {
  dir: string;
  pipeline: IngestionPipeline;
  lines: string[];
}

function harness(batchSize = 10, overrides: Partial<IngestionPipelineOptions> = {}): Harness {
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
    ],
    encoder: new BatchProcessor({
      batchSize,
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

  closers.push(() => {
    integrity.close();
    images.close();
  });

  return { dir, pipeline, lines: recording.lines };
}

/** 三段文档 → 3 个 chunk（FakeSplitter 按空行切段；配 batchSize=1 就是 3 批） */
function writeDoc(dir: string): string {
  const path = join(dir, 'guide.md');
  writeFileSync(
    path,
    [
      '第一段：向量召回擅长语义。',
      '',
      '第二段：关键词召回擅长精确匹配。',
      '',
      '第三段：RRF 按排名融合两路。',
    ].join('\n'),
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

/** 收一遍事件的简写（所有用例都这么用） */
async function collect(
  pipeline: IngestionPipeline,
  path: string,
  collection = 'docs',
): Promise<IngestionProgress[]> {
  const events: IngestionProgress[] = [];
  await pipeline.ingest({ path, collection }, { onProgress: (progress) => events.push(progress) });
  return events;
}

describe('F5 · on_progress（契约 1：阶段开始报 0，每步递增到 total）', () => {
  it('六个阶段都报进度：integrity / load / split / transform / encode / store', async () => {
    const h = harness();

    const events = await collect(h.pipeline, writeDoc(h.dir));

    expect([...new Set(events.map((event) => event.stage))].sort()).toEqual(
      ['encode', 'integrity', 'load', 'split', 'store', 'transform'].sort(),
    );
  });

  it('每个阶段：首个事件 current=0，末个事件 current=total，单调且不越界', async () => {
    const h = harness();

    const events = await collect(h.pipeline, writeDoc(h.dir));

    for (const stage of new Set(events.map((event) => event.stage))) {
      const own = events.filter((event) => event.stage === stage);
      expect(own[0]?.current).toBe(0);
      expect(own[0]?.total).toBeGreaterThanOrEqual(1);
      expect(own.at(-1)?.current).toBe(own.at(-1)?.total);
      expect(own.every((event) => event.current <= event.total)).toBe(true);
      // 单调递增
      expect(
        own.every((event, index) => index === 0 || event.current >= (own[index - 1]?.current ?? 0)),
      ).toBe(true);
      // 同一阶段内 total 不变（否则进度条会来回跳）
      expect(new Set(own.map((event) => event.total)).size).toBe(1);
    }
  });

  it('单步阶段（load / split）：就是 0/1 → 1/1 两个事件', async () => {
    const h = harness();

    const events = await collect(h.pipeline, writeDoc(h.dir));

    for (const stage of ['load', 'split']) {
      const own = events.filter((event) => event.stage === stage);
      expect(own.map((event) => [event.current, event.total])).toEqual([
        [0, 1],
        [1, 1],
      ]);
    }
  });

  it('transform：按变换数报（2 个变换 → 0/2、1/2、2/2）', async () => {
    const h = harness();

    const events = await collect(h.pipeline, writeDoc(h.dir));
    const own = events.filter((event) => event.stage === 'transform');

    expect(own.map((event) => [event.current, event.total])).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });

  it('store：三步（向量 / BM25 / 图片）→ 0/3、1/3、2/3、3/3', async () => {
    const h = harness();

    const events = await collect(h.pipeline, writeDoc(h.dir));
    const own = events.filter((event) => event.stage === 'store');

    expect(own.map((event) => [event.current, event.total])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });
});

describe('F5 · on_progress（契约 2：encode 按批报）', () => {
  it('batch_size=1 对 3 个 chunk → 0/3、1/3、2/3、3/3', async () => {
    const h = harness(1);

    const events = await collect(h.pipeline, writeDoc(h.dir));
    const own = events.filter((event) => event.stage === 'encode');

    expect(own.map((event) => [event.current, event.total])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('batch_size 大于块数 → 1 批（0/1 → 1/1）', async () => {
    const h = harness(100);

    const events = await collect(h.pipeline, writeDoc(h.dir));
    const own = events.filter((event) => event.stage === 'encode');

    expect(own.map((event) => [event.current, event.total])).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });
});

describe('F5 · on_progress（契约 3：不传回调 = 行为完全不变）', () => {
  it('不传 options 也能跑完，结果与传回调时一致', async () => {
    const withCallback = harness();
    const withoutCallback = harness();

    const a = await withCallback.pipeline.ingest(
      { path: writeDoc(withCallback.dir), collection: 'docs' },
      { onProgress: () => undefined },
    );
    const b = await withoutCallback.pipeline.ingest({
      path: writeDoc(withoutCallback.dir),
      collection: 'docs',
    });

    expect(b.status).toBe('success');
    expect(b.chunk_count).toBe(a.chunk_count);
    expect(b.vector_count).toBe(a.vector_count);
    expect(b.trace.finished_at).not.toBeNull();
  });

  it('skipped 的运行只报 integrity（跳过就别假装在切分/编码）', async () => {
    const h = harness();
    const path = writeDoc(h.dir);
    await h.pipeline.ingest({ path, collection: 'docs' });

    const events = await collect(h.pipeline, path);

    expect([...new Set(events.map((event) => event.stage))]).toEqual(['integrity']);
  });
});

describe('F5 · on_progress（契约 4：回调抛错是旁路，不能弄坏摄取）', () => {
  it('回调必炸 → 摄取仍然 success，且日志里有 warn', async () => {
    const h = harness();

    const result = await h.pipeline.ingest(
      { path: writeDoc(h.dir), collection: 'docs' },
      {
        onProgress: () => {
          throw new Error('进度条组件炸了');
        },
      },
    );

    expect(result.status).toBe('success');
    expect(result.chunk_count).toBeGreaterThan(0);
    expect(h.lines.some((line) => line.includes('进度回调失败'))).toBe(true);
  });
});
