/**
 * C14 · Ingestion Pipeline（DEV_SPEC C14 / 行 2634-2653）
 *
 * 课 3 的收口：把前 13 步串成**一条确定顺序的线**
 *   integrity（SHA256 幂等）→ load → split → transform → encode → store → 记账
 *
 * 三个「为什么这样写」：
 *
 *  1. **幂等在最前面，省的是真金白银**：embedding 按 token 计费。同一份文件第二次跑，
 *     算完指纹就该返回 `skipped`，不能再走一遍编码。`force: true` 才重跑。
 *  2. **失败要能被重试**：任一阶段抛错 → `integrity.markFailed(...)`（**不是** success），
 *     因为 `shouldSkip` 只在 success 时为真；失败若记成 success，这份文件就被永久拉黑了。
 *     同时把原始错误包成 `IngestionError{stage}` —— 排障时第一句话就能问出
 *     「是解析坏了、切分坏了，还是向量库写不进去」。
 *  3. **依赖全注入（不在类里 new 客户端）**：pipeline 只负责「顺序 + 记账 + 留痕」。
 *     真实装配放 `createIngestionPipeline(settings)`，测试直接塞 Fake（FakeEmbedding /
 *     InMemoryVectorStore），不联网、不写 `data/`。
 *
 * 关于孤儿清理（v1 的决定）：文档内容一变，C4 会算出**新的 chunk_id**，旧块留在库里。
 * 清理需要「按 source_path 反查旧 chunk_id」，而 `BaseVectorStore` 目前没有按 metadata
 * 查询的接口（LanceDB 侧能做，但那是课 4 的事）。所以 v1 只留钩子（`removeByChunkIds` /
 * `deleteByDocHash` 已备好），**不在这里偷偷删数据**。
 */
import { join } from 'node:path';

import type { Settings } from '@/core/settings';
import { createTraceCollector, type TraceCollector } from '@/core/trace/trace_collector';
import { TraceContext, type TraceDict } from '@/core/trace/trace_context';
import type { Chunk, ChunkRecord, Document } from '@/core/types';
import { DocumentChunker, createDocumentChunker } from '@/ingestion/chunking/document_chunker';
import { BatchProcessor, createBatchProcessor } from '@/ingestion/embedding/batch_processor';
import type { SparseEncoding } from '@/ingestion/embedding/sparse_encoder';
import { assertCollectionName } from '@/ingestion/storage/collection_name';
import { BM25Indexer, createBm25Indexer } from '@/ingestion/storage/bm25_indexer';
import { SQLiteImageStorage, createImageStorage } from '@/ingestion/storage/image_storage';
import { VectorUpserter, createVectorUpserter } from '@/ingestion/storage/vector_upserter';
import type { BaseTransform } from '@/ingestion/transform/base_transform';
import {
  createChunkRefiner,
  type ChunkRefinerDeps,
} from '@/ingestion/transform/chunk_refiner';
import {
  createImageCaptioner,
  type ImageCaptionerDeps,
} from '@/ingestion/transform/image_captioner';
import {
  createMetadataEnricher,
  type MetadataEnricherDeps,
} from '@/ingestion/transform/metadata_enricher';
import type { BaseEmbedding } from '@/libs/embedding/base_embedding';
import { LibsError } from '@/libs/errors';
import type { BaseLLM } from '@/libs/llm/base_llm';
import { createLLM } from '@/libs/llm/llm_factory';
import { createEmbedding } from '@/libs/embedding/embedding_factory';
import type { BaseLoader } from '@/libs/loader/base_loader';
import {
  SQLiteIntegrityChecker,
  type FileIntegrityChecker,
} from '@/libs/loader/file_integrity';
import { createLoader } from '@/libs/loader/loader_factory';
import { createVectorStore } from '@/libs/vector_store/vector_store_factory';
import type { BaseVectorStore } from '@/libs/vector_store/base_vector_store';
import type { BaseVisionLLM } from '@/libs/vision/base_vision_llm';
import { createVisionLLM } from '@/libs/vision/vision_factory';
import { getLogger, type Logger } from '@/observability/logger';

/** 会「抛错 → 记 failed → 包成 IngestionError」的 5 个阶段（integrity 在最前面，单独处理） */
export type IngestionStage = 'load' | 'split' | 'transform' | 'encode' | 'store';

/**
 * F5 · 进度回调（DEV_SPEC 3.1.1 L298~305 的 `on_progress(stage, current, total)`）。
 *
 * 课 6 只做了 F1~F4，F5 一直欠着 —— 它是 Dashboard「Ingestion 管理」页进度条的前置
 * （没它就只能干等，LLM 精炼 + 逐批 embedding 动辄几十秒）。
 *
 * 两条约定（`tests/integration/ingestion-progress.test.ts` 钉住）：
 *  1. **每个阶段先报 `current=0`**，之后每完成一步 `current` 递增到 `total`
 *     （`total` = 该阶段步数：load/split 单步 = 1，transform = 变换数，encode = 批数，store = 3）；
 *  2. **旁路**：回调抛错只 `warn`，绝不影响摄取本身 —— 同 trace collector 的纪律，
 *     进度条组件坏了不该让一次花钱的摄取失败。
 */
export type IngestionProgressStage = IngestionStage | 'integrity';

export interface IngestionProgress {
  readonly stage: IngestionProgressStage;
  readonly current: number;
  readonly total: number;
}

export type ProgressCallback = (progress: IngestionProgress) => void;

/** `ingest()` 的第二参：只放「运行时关心的事」，不放「要摄取什么」（那是 `IngestInput`） */
export interface IngestOptions {
  readonly onProgress?: ProgressCallback;
}

export interface IngestionErrorOptions {
  readonly filePath: string;
  readonly collection: string;
  readonly cause?: unknown;
}

/**
 * 摄取失败（带 stage）。
 * 为什么要有它：上层（CLI / 将来的 MCP 工具）只 `catch (e) { if (e instanceof IngestionError) ... }`
 * 就能分类 —— 是「这份文件有问题」（解析/切分）还是「基础设施有问题」（编码/写库）。
 */
export class IngestionError extends Error {
  readonly stage: IngestionStage;
  readonly filePath: string;
  readonly collection: string;

  constructor(stage: IngestionStage, reason: string, options: IngestionErrorOptions) {
    super(`摄取失败（阶段 ${stage}）：${reason}`, { cause: options.cause });
    this.name = 'IngestionError';
    this.stage = stage;
    this.filePath = options.filePath;
    this.collection = options.collection;
  }
}

export interface IngestionPipelineOptions {
  /** C2 幂等检查（SHA256 历史） */
  readonly integrity: FileIntegrityChecker;
  /** C4 切分器（已装配好的 splitter） */
  readonly chunker: DocumentChunker;
  /** C5/C6/C7 变换链（按顺序执行；空数组 = 不变换） */
  readonly transforms: readonly BaseTransform[];
  /** C8/C9/C10 编码批次处理器 */
  readonly encoder: BatchProcessor;
  /** C12 向量写入 */
  readonly vectorUpserter: VectorUpserter;
  /** C11 BM25 索引写入 */
  readonly bm25Indexer: BM25Indexer;
  /** C13 图片登记 */
  readonly imageStorage: SQLiteImageStorage;
  /** 图片根目录（C3 loader 实际写到 `{imagesDir}/{collection}/`，与 C13 pathFor 一致） */
  readonly imagesDir: string;
  /** C3 loader 工厂（默认按扩展名；测试注入替身） */
  readonly loaderFactory?: (path: string, options: { imagesDir: string }) => BaseLoader;
  /** 日志（默认 stderr 的结构化日志） */
  readonly logger?: Logger;
  /**
   * 课 6 · trace 落盘器。**不传 = 不落盘** —— 手动构造（单测）默认走这条路径，
   * 所以测试不会往仓库 `logs/` 写垃圾；生产由 `createIngestionPipeline` 按
   * `settings.observability` 接上真的文件 sink。
   */
  readonly collector?: TraceCollector;
}

export interface IngestInput {
  /** 文件路径（本地文件） */
  readonly path: string;
  /** 目标集合（检索边界；同时是 BM25 文件名与图片子目录） */
  readonly collection: string;
  /** 忽略幂等历史强制重跑（`--force`） */
  readonly force?: boolean;
}

export interface IngestionResult {
  readonly file_path: string;
  readonly collection: string;
  readonly file_hash: string;
  /** 跳过时 chunk_count 报告「上次成功的块数」（读自历史），不是 0 */
  readonly status: 'success' | 'skipped';
  readonly chunk_count: number;
  readonly vector_count: number;
  readonly bm25_term_count: number;
  readonly image_count: number;
  readonly duration_ms: number;
  /** 本次运行的轨迹（课 5 会把它写进 traces.jsonl） */
  readonly trace: TraceDict;
}

/** 内部：跑阶段时要用到的上下文（失败记账 / 抛错都要它） */
interface StageContext {
  readonly filePath: string;
  readonly collection: string;
  readonly fileHash: string;
}

export class IngestionPipeline {
  private readonly integrity: FileIntegrityChecker;
  private readonly chunker: DocumentChunker;
  private readonly transforms: readonly BaseTransform[];
  private readonly encoder: BatchProcessor;
  private readonly vectorUpserter: VectorUpserter;
  private readonly bm25Indexer: BM25Indexer;
  private readonly imageStorage: SQLiteImageStorage;
  private readonly imagesDir: string;
  private readonly loaderFactory: (path: string, options: { imagesDir: string }) => BaseLoader;
  private readonly logger: Logger;
  private readonly collector?: TraceCollector;

  constructor(options: IngestionPipelineOptions) {
    this.integrity = options.integrity;
    this.chunker = options.chunker;
    this.transforms = options.transforms;
    this.encoder = options.encoder;
    this.vectorUpserter = options.vectorUpserter;
    this.bm25Indexer = options.bm25Indexer;
    this.imageStorage = options.imageStorage;
    this.imagesDir = options.imagesDir;
    this.loaderFactory = options.loaderFactory ?? createLoader;
    this.logger = options.logger ?? getLogger();
    this.collector = options.collector;
  }

  /**
   * 摄取一个文件。
   * @returns success（真跑了）/ skipped（内容未变且已成功过）
   * @throws LibsError collection 名非法 / 读文件算指纹失败
   * @throws IngestionError 任一阶段失败（已记 failed，可重试）
   */
  async ingest(input: IngestInput, options: IngestOptions = {}): Promise<IngestionResult> {
    const collection = assertCollectionName(input.collection);
    const filePath = input.path;
    const onProgress = options.onProgress;
    const startedAt = Date.now();
    // 课 8：meta 让「Ingestion 追踪」列表页不必翻 stage 就能显示「哪个文件 / 哪个集合」
    const trace = new TraceContext({
      traceType: 'ingestion',
      meta: { file_path: filePath, collection },
    });
    this.logger.info('ingestion 开始', {
      file_path: filePath,
      collection,
      force: input.force === true,
    });

    // ── 1) 指纹 + 幂等（最前面，跳过才是真省钱）───────────────────────────
    const integrityStarted = Date.now();
    this.emitProgress(onProgress, 'integrity', 0, 1);
    const fileHash = await this.integrity.computeSha256(filePath);
    const skipped =
      input.force !== true && (await this.integrity.shouldSkip(fileHash, collection));
    trace.recordStage('integrity', {
      durationMs: Date.now() - integrityStarted,
      data: { file_hash: fileHash, skipped, force: input.force === true },
    });
    this.emitProgress(onProgress, 'integrity', 1, 1);

    if (skipped) {
      const history = await this.integrity.getHistory(fileHash, collection);
      const chunkCount = history?.chunk_count ?? 0;
      trace.recordStage('integrity.skip', { data: { file_hash: fileHash, collection } });
      trace.finish();
      await this.collectTrace(trace);
      this.logger.info('内容未变更且已成功摄取过，跳过', {
        file_path: filePath,
        collection,
        chunk_count: chunkCount,
      });
      return {
        file_path: filePath,
        collection,
        file_hash: fileHash,
        status: 'skipped',
        chunk_count: chunkCount,
        vector_count: 0,
        bm25_term_count: 0,
        image_count: 0,
        duration_ms: Date.now() - startedAt,
        trace: trace.toDict(),
      };
    }

    const ctx: StageContext = { filePath, collection, fileHash };

    // ── 2) load：解析成 Document ──────────────────────────────────────────
    const document = await this.stage('load', ctx, trace, async () => {
      this.emitProgress(onProgress, 'load', 0, 1);
      const loader = this.loaderFactory(filePath, {
        imagesDir: this.imagesDirOf(collection),
      });
      const loaded = await trace.measure('load', async () => await loader.load(filePath), {
        file_path: filePath,
      });
      this.emitProgress(onProgress, 'load', 1, 1);
      return loaded;
    });

    // ── 3) split：Document → Chunk[]（id / metadata / 图片分发都在 C4）─────
    //    切完立刻盖上 `collection`：课 4 D5 的「按集合过滤」靠它（见 stampCollection 注释）
    const chunks = await this.stage(
      'split',
      ctx,
      trace,
      async () => {
        this.emitProgress(onProgress, 'split', 0, 1);
        const split = await trace.measure(
          'split',
          async () => await this.chunker.splitDocument(document),
          { doc_id: document.id },
        );
        this.emitProgress(onProgress, 'split', 1, 1);
        return stampCollection(split, collection);
      },
    );

    // ── 4) transform：去噪 → 元数据 → 图片描述（各变换自己会记 trace）──────
    const transformed = await this.stage('transform', ctx, trace, async () => {
      const transformStarted = Date.now();
      let current = chunks;
      const transformTotal = Math.max(1, this.transforms.length);
      this.emitProgress(onProgress, 'transform', 0, transformTotal);
      for (const [index, transform] of this.transforms.entries()) {
        current = await transform.transform(current, trace);
        this.emitProgress(onProgress, 'transform', index + 1, transformTotal);
      }
      // 空变换链 = 单步走完（别让进度条永远停在 0/1）
      if (this.transforms.length === 0) {
        this.emitProgress(onProgress, 'transform', 1, transformTotal);
      }
      trace.recordStage('transform', {
        durationMs: Date.now() - transformStarted,
        data: {
          transforms: this.transforms.map((transform) => transform.name),
          chunk_count: current.length,
        },
      });
      return current;
    });

    // ── 5) encode：dense + sparse（分批，C10）──────────────────────────────
    // 外层 `encode` 是**管线级**阶段名（与 load/split/transform/store 同一层），
    // 内层 dense_encoder / sparse_encoder / batch_processor 是 C10 自己记的子阶段。
    const records = await this.stage(
      'encode',
      ctx,
      trace,
      async () =>
        await trace.measure(
          'encode',
          async () =>
            await this.encoder.process(transformed, trace, {
              // F5：批数由 BatchProcessor 自己报（唯一的真相），管线不重算
              onStart: (total) => this.emitProgress(onProgress, 'encode', 0, total),
              onBatch: (batch, total) => this.emitProgress(onProgress, 'encode', batch, total),
            }),
          { chunk_count: transformed.length },
        ),
    );

    // ── 6) store：向量库 / BM25 / 图片登记（三处都幂等）────────────────────
    const images = document.metadata.images ?? [];
    const stored = await this.stage(
      'store',
      ctx,
      trace,
      async () => {
        this.emitProgress(onProgress, 'store', 0, 3);
        return await trace.measure(
          'store',
          async () => {
            const vectorCount = await this.vectorUpserter.upsert(records, trace);
            this.emitProgress(onProgress, 'store', 1, 3);
            const bm25 = await trace.measure(
              'bm25_upsert',
              async () => await this.bm25Indexer.upsert(collection, this.encodingsOf(records)),
              { chunk_count: records.length },
            );
            this.emitProgress(onProgress, 'store', 2, 3);
            const imageCount = await trace.measure(
              'image_register',
              async () =>
                await this.imageStorage.register(collection, images, { docHash: fileHash }),
              { image_count: images.length },
            );
            this.emitProgress(onProgress, 'store', 3, 3);
            return { vectorCount, bm25TermCount: bm25.term_count, imageCount };
          },
          { chunk_count: records.length },
        );
      },
    );

    // ── 7) 记账（**最后**才记 success：中途失败要能重试）───────────────────
    await this.integrity.markSuccess(fileHash, filePath, {
      collection,
      chunkCount: records.length,
    });
    trace.finish();
    await this.collectTrace(trace);

    const result: IngestionResult = {
      file_path: filePath,
      collection,
      file_hash: fileHash,
      status: 'success',
      chunk_count: records.length,
      vector_count: stored.vectorCount,
      bm25_term_count: stored.bm25TermCount,
      image_count: stored.imageCount,
      duration_ms: Date.now() - startedAt,
      trace: trace.toDict(),
    };
    this.logger.info('ingestion 完成', {
      collection,
      chunk_count: result.chunk_count,
      vector_count: result.vector_count,
      bm25_term_count: result.bm25_term_count,
      image_count: result.image_count,
      duration_ms: result.duration_ms,
    });
    return result;
  }

  /** 关掉内部 SQLite 连接（integrity 历史 + 图片索引）；进程退出 / 测试 afterAll 用 */
  close(): void {
    this.integrity.close();
    this.imageStorage.close();
  }

  /**
   * 课 8 · F5 进度上报（**旁路**：回调抛错只 warn，绝不影响摄取）。
   *
   * 为什么不把 `onProgress?.(...)` 直接散在各处：一是每处都要 try/catch，
   * 二是错误信息要统一（排障时一句「进度回调失败」就能定位不是管线的问题）。
   */
  private emitProgress(
    onProgress: ProgressCallback | undefined,
    stage: IngestionProgressStage,
    current: number,
    total: number,
  ): void {
    if (onProgress === undefined) {
      return;
    }
    try {
      onProgress({ stage, current, total });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn('进度回调失败（已忽略，不影响摄取）', {
        stage,
        current,
        total,
        error: reason,
      });
    }
  }

  /**
   * 课 6 · trace 落盘（**三条出口都调**：skipped / success / 失败）。
   * collector 自己吞异常（旁路原则），所以这里可以放心 `await`；
   * 不传 collector 时是 `undefined?` → 什么都不做。
   */
  private async collectTrace(trace: TraceContext): Promise<void> {
    await this.collector?.collect(trace);
  }

  // -------------------------------------------------------------------------

  /**
   * 阶段执行器：失败 → 记日志 + trace 留痕 + `markFailed` + 抛 `IngestionError`。
   * 这四件事每个阶段都要做，包成一处最不容易漏（漏了 markFailed 就变成「失败也跳过」）。
   */
  private async stage<T>(
    stage: IngestionStage,
    ctx: StageContext,
    trace: TraceContext,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error('ingestion 失败', {
        stage,
        file_path: ctx.filePath,
        collection: ctx.collection,
        error: reason,
      });
      trace.recordStage('ingestion.failed', { data: { stage }, error: reason });
      trace.finish();
      // 失败时 trace 才最值钱：先落盘，再把异常抛给上层
      await this.collectTrace(trace);
      await this.integrity.markFailed(ctx.fileHash, `${stage} 阶段失败：${reason}`, {
        collection: ctx.collection,
        filePath: ctx.filePath,
      });
      throw new IngestionError(stage, reason, {
        filePath: ctx.filePath,
        collection: ctx.collection,
        cause: error,
      });
    }
  }

  /** loader 的图片目录 = `{images_dir}/{collection}`（与 C13 `pathFor` 的约定一致） */
  private imagesDirOf(collection: string): string {
    return `${this.imagesDir.replace(/\/+$/, '')}/${collection}`;
  }

  /** ChunkRecord → SparseEncoding（C11 只吃 `{chunk_id, vector}`） */
  private encodingsOf(records: readonly ChunkRecord[]): SparseEncoding[] {
    return records.map((record) => {
      if (record.sparse_vector === undefined) {
        throw new LibsError(
          `chunk "${record.id}" 缺少 sparse_vector：C9 SparseEncoder 没跑？无法建 BM25 索引`,
        );
      }
      return { chunk_id: record.id, vector: record.sparse_vector };
    });
  }
}

/**
 * 课 4 · 给每个 chunk 的 metadata 盖上 `collection`（D5 的按集合过滤要用）。
 *
 * 为什么放在 pipeline 而不是 C4 DocumentChunker：
 *  `collection` 不是「文档自带的属性」，而是「**这次摄取**把它放进哪个集合」——
 *  同一个文件可以被摄取进不同集合，那是调用者的选择。C4 只看得到 Document，
 *  它不该知道集合的存在（职责边界同 C13 只管登记）。
 *
 * 为什么不动 id / offset：切分时它们已经定死（同 C5/C7 的「变换不重算身份」），
 *  这里只补一个 metadata 字段，且**返回新对象**（不改入参，避免污染 C4 的产出）。
 */
export function stampCollection(chunks: readonly Chunk[], collection: string): Chunk[] {
  return chunks.map((chunk) => ({
    ...chunk,
    metadata: { ...chunk.metadata, collection },
  }));
}

/** 可注入的客户端（测试塞 Fake；不传就按 settings 造真的） */
export interface IngestionPipelineDeps {
  readonly embedding?: BaseEmbedding;
  readonly vectorStore?: BaseVectorStore;
  readonly llm?: BaseLLM;
  readonly vision?: BaseVisionLLM;
}

/**
 * 生产入口：按 `settings` 装配整条管线。
 *
 * **按需造客户端**（别让「没配 api_key」挡住不需要它的路径）：
 *  - embedding / vector store 永远是必需的；
 *  - LLM 只在 `chunk_refiner.use_llm` 或 `metadata_enricher.use_llm` 为真时才造；
 *  - Vision 只在 `image_captioning.enabled` 为真时才造。
 */
export async function createIngestionPipeline(
  settings: Settings,
  deps: IngestionPipelineDeps = {},
): Promise<IngestionPipeline> {
  const ingestion = settings.ingestion;
  const paths = ingestion.paths;

  const embedding = deps.embedding ?? (await createEmbedding(settings.embedding));
  const vectorStore = deps.vectorStore ?? (await createVectorStore(settings.vector_store));

  const needsLlm = ingestion.chunk_refiner.use_llm || ingestion.metadata_enricher.use_llm;
  const llm = deps.llm ?? (needsLlm ? await createLLM(settings.llm) : undefined);

  let vision = deps.vision;
  if (vision === undefined && ingestion.image_captioning.enabled) {
    if (settings.vision === undefined) {
      throw new LibsError(
        '配置了 ingestion.image_captioning.enabled=true，但 settings 里没有 vision 段',
      );
    }
    vision = await createVisionLLM(settings.vision);
  }

  const refinerDeps: ChunkRefinerDeps = { ...(llm !== undefined ? { llm } : {}) };
  const enricherDeps: MetadataEnricherDeps = { ...(llm !== undefined ? { llm } : {}) };
  const captionerDeps: ImageCaptionerDeps = { ...(vision !== undefined ? { vision } : {}) };

  return new IngestionPipeline({
    integrity: new SQLiteIntegrityChecker({ dbPath: paths.integrity_db }),
    chunker: await createDocumentChunker(ingestion),
    transforms: [
      await createChunkRefiner(ingestion.chunk_refiner, refinerDeps),
      await createMetadataEnricher(ingestion.metadata_enricher, enricherDeps),
      await createImageCaptioner(ingestion.image_captioning, captionerDeps),
    ],
    encoder: createBatchProcessor(ingestion, { embedding }),
    vectorUpserter: createVectorUpserter(ingestion, { store: vectorStore }),
    bm25Indexer: createBm25Indexer(ingestion),
    imageStorage: createImageStorage(ingestion),
    imagesDir: paths.images_dir,
    // 课 6 F4：装配层按 `settings.observability` 接上落盘器（`trace_enabled: false` 时它内部 no-op）
    collector: createTraceCollector(settings.observability),
  });
}
