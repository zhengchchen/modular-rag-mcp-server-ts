/**
 * C10 · BatchProcessor（DEV_SPEC C10 / 行 2558-2564）
 *
 * 三件事，都是工程约束而不是算法：
 *  1. **分批**：embedding API 有条数 / token 上限，而一个 PDF 能切出几百块；
 *  2. **两路编码汇合**：dense（远端、贵、慢）与 sparse（本地、便宜）在同一批上分别跑，
 *     再合成 `ChunkRecord`（课 3 C1 定义的下游统一形状）；
 *  3. **每批耗时进 trace**：`dense_encoder` / `sparse_encoder` 各记一条（带 batch 序号），
 *     课 5 的耗时瀑布图与 Dashboard 的 Ingestion 追踪就靠这些 stage。
 *
 * 顺序是硬契约：**批内保序 + 批间按原顺序拼接**。向量与 chunk 一旦错位，
 * 检索会返回「别人的正文」，而且几乎无法从结果反推是这里错了。
 *
 * `splitBatches` 抽成纯函数：契约里最容易出错的那句（「batch_size=2 对 5 条 → 3 批」）
 * 可以脱离 embedding 直接断言。
 */
import type { Settings } from '@/core/settings';
import type { TraceContext } from '@/core/trace/trace_context';
import { parseChunkRecord, type Chunk, type ChunkRecord } from '@/core/types';
import { DenseEncoder, type DenseEncoding } from '@/ingestion/embedding/dense_encoder';
import { SparseEncoder, type SparseEncoding } from '@/ingestion/embedding/sparse_encoder';
import type { BaseEmbedding } from '@/libs/embedding/base_embedding';
import { LibsError } from '@/libs/errors';

/** 把 items 按 size 切成连续批次（尾部余数单独一批，不补空） */
export function splitBatches<T>(items: readonly T[], size: number): T[][] {
  assertBatchSize(size);
  const batches: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    batches.push(items.slice(start, start + size));
  }
  return batches;
}

function assertBatchSize(size: number): void {
  if (!Number.isInteger(size) || size <= 0) {
    throw new LibsError(`batch_size 必须是正整数，实际收到 ${String(size)}（检查 ingestion.batch_size）`);
  }
}

export interface BatchProcessorOptions {
  /** 对应 settings.ingestion.batch_size */
  readonly batchSize: number;
  readonly dense: DenseEncoder;
  readonly sparse: SparseEncoder;
}

/**
 * F5 · 批进度回调（课 8 G4 的进度条要用）。
 *
 * 为什么由 BatchProcessor 报而不是管线自己算：**批数是它决定的**（`splitBatches` 在里面），
 * 管线在外面 `Math.ceil(len / batch_size)` 重算一遍就成了两份真相。
 * `batch` 从 1 开始（「第 1/3 批」），空输入一批都不跑 → 两个回调一次都不调。
 */
export interface BatchProgressOptions {
  /** 批次规划好后立刻调一次（`total` = 批数）—— 「0/3」这条起始事件由它给出 */
  readonly onStart?: (total: number) => void;
  readonly onBatch?: (batch: number, total: number) => void;
}

export class BatchProcessor {
  readonly batchSize: number;

  private readonly dense: DenseEncoder;
  private readonly sparse: SparseEncoder;

  constructor(options: BatchProcessorOptions) {
    assertBatchSize(options.batchSize); // 配置错在启动就炸，不等到第一批数据
    this.batchSize = options.batchSize;
    this.dense = options.dense;
    this.sparse = options.sparse;
  }

  /**
   * 把 chunks 编码成 `ChunkRecord[]`（等长、同序，两路向量都有）。
   * @param options.onBatch F5 的批进度回调（**先合并完再调**：报了第 k 批就是真有 k 批进 records 了）
   * @throws LibsError / 底层错误 任一批失败即整体失败（调用方记 failed 并重试整份文档）
   */
  async process(
    chunks: readonly Chunk[],
    trace: TraceContext,
    options: BatchProgressOptions = {},
  ): Promise<ChunkRecord[]> {
    const batches = splitBatches(chunks, this.batchSize);
    const records: ChunkRecord[] = [];
    if (batches.length > 0) {
      options.onStart?.(batches.length);
    }

    await trace.measure(
      'batch_processor',
      async () => {
        for (const [index, batch] of batches.entries()) {
          const data = { batch: index, size: batch.length };
          // 两路分开计时：dense 慢（网络）而 sparse 快（纯 CPU），混在一起就看不出谁在拖
          const dense = await trace.measure(
            'dense_encoder',
            async () => await this.dense.encode(batch),
            data,
          );
          const sparse = await trace.measure(
            'sparse_encoder',
            async () => this.sparse.encode(batch),
            data,
          );
          records.push(...mergeBatch(batch, dense, sparse));
          options.onBatch?.(index + 1, batches.length);
        }
      },
      { chunk_count: chunks.length, batch_count: batches.length },
    );

    return records;
  }
}

/** 把一批的 chunk / dense / sparse 按 index 合成 ChunkRecord（metadata 深拷贝，别让下游改到上游） */
function mergeBatch(
  batch: readonly Chunk[],
  dense: readonly DenseEncoding[],
  sparse: readonly SparseEncoding[],
): ChunkRecord[] {
  if (dense.length !== batch.length || sparse.length !== batch.length) {
    throw new LibsError(
      `BatchProcessor：编码结果与 chunk 数不符（chunk ${batch.length} / dense ${dense.length} / sparse ${sparse.length}）`,
    );
  }
  return batch.map((chunk, index) =>
    parseChunkRecord({
      id: chunk.id,
      text: chunk.text,
      metadata: structuredClone(chunk.metadata),
      dense_vector: dense[index]?.vector,
      sparse_vector: sparse[index]?.vector,
    }),
  );
}

export interface BatchProcessorDeps {
  readonly embedding: BaseEmbedding;
  /** 想换实现（或测试打桩）时注入；默认按 embedding 造一个 DenseEncoder */
  readonly dense?: DenseEncoder;
  readonly sparse?: SparseEncoder;
}

/** 生产入口：按 `settings.ingestion.batch_size` 装配 */
export function createBatchProcessor(
  cfg: Settings['ingestion'],
  deps: BatchProcessorDeps,
): BatchProcessor {
  return new BatchProcessor({
    batchSize: cfg.batch_size,
    dense: deps.dense ?? new DenseEncoder({ embedding: deps.embedding }),
    sparse: deps.sparse ?? new SparseEncoder(),
  });
}
