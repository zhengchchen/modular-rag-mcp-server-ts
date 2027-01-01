/**
 * C12 · VectorUpserter（DEV_SPEC C12 / 行 2593-2607）
 *
 * Dense 路径的最后一环：`ChunkRecord`（带 dense_vector）→ `VectorRecord` → `BaseVectorStore.upsert()`。
 *
 * 边界（容易被写糊，写清楚）：
 *   - 不算向量（C8 DenseEncoder 的活）、不实现向量库（课 2 B4 的活）；
 *   - 这里只做「**转换 + 幂等编排 + 分批 + trace**」。
 *
 * 三个决定：
 *  1. **幂等主键 = C4 的 `chunk.id`**（`{doc_id}_{index:04d}_{hash8}`）。
 *     spec 原稿写「再 hash(source_path + chunk_index + content_hash[:8])」，但 C4 的 id
 *     正是这三样拼出来的 —— 再 hash 一次只是换个马甲，却让「检索命中后按 id 反查 chunk」
 *     多绕一层。所以直接复用（ADR 记录在 AGENTS.md）。
 *  2. **metadata 压平**：VectorStore 的 metadata 只吃标量（string/number/boolean/null），
 *     而 `Chunk.metadata` 是任意 JSON（`images` 是数组、`position` 是对象）。
 *     规则：标量同名保留 / 非标量 → `{key}_json`（JSON 字符串）/ `undefined` 直接跳过。
 *     代价：课 4 想按 metadata 过滤得自己 `JSON.parse`（LanceDB 侧本来也是如此）。
 *  3. **先全部转换再写**：任何一条缺 `dense_vector` 都在写库之前抛错 ——
 *     不要写一半留一半（那种「半成功」最难查）。
 *
 * 分批复用 C10 的 `splitBatches`（同一份纯函数，不写第二份）。
 */
import type { Settings } from '@/core/settings';
import type { TraceContext } from '@/core/trace/trace_context';
import type { ChunkRecord } from '@/core/types';
import { splitBatches } from '@/ingestion/embedding/batch_processor';
import { LibsError } from '@/libs/errors';
import type {
  BaseVectorStore,
  Metadata,
  MetadataValue,
  VectorRecord,
} from '@/libs/vector_store/base_vector_store';

export interface VectorUpserterOptions {
  /** 向量库（生产 = LanceDB；测试注入 InMemoryVectorStore） */
  readonly store: BaseVectorStore;
  /** 对应 `settings.ingestion.batch_size` */
  readonly batchSize: number;
}

export interface VectorUpserterDeps {
  readonly store: BaseVectorStore;
}

export class VectorUpserter {
  readonly batchSize: number;

  private readonly store: BaseVectorStore;

  constructor(options: VectorUpserterOptions) {
    // 借 splitBatches 的校验：batch_size 非法要在构造期就炸（同 C10 的做法）
    splitBatches([], options.batchSize);
    this.store = options.store;
    this.batchSize = options.batchSize;
  }

  /**
   * 把一批 ChunkRecord 写进向量库（同 id 覆盖 ⇒ 幂等）。
   * @returns 写入的记录条数（幂等性由 store.count() 断言，不看返回值）
   */
  async upsert(records: readonly ChunkRecord[], trace: TraceContext): Promise<number> {
    // 先全部转换：校验失败就一条都不写（别留「半成功」的库）
    const vectorRecords = records.map((record) => toVectorRecord(record));
    const batches = splitBatches(vectorRecords, this.batchSize);
    let written = 0;

    await trace.measure(
      'vector_upsert',
      async () => {
        for (const [index, batch] of batches.entries()) {
          written += await trace.measure(
            'vector_upsert.batch',
            async () => await this.store.upsert(batch),
            { batch: index, size: batch.length },
          );
        }
      },
      { record_count: vectorRecords.length, batch_count: batches.length },
    );

    return written;
  }
}

/** 生产入口：按 `settings.ingestion.batch_size` 装配（store 由调用方注入，便于换后端/打桩） */
export function createVectorUpserter(
  cfg: Settings['ingestion'],
  deps: VectorUpserterDeps,
): VectorUpserter {
  return new VectorUpserter({ store: deps.store, batchSize: cfg.batch_size });
}

/**
 * `ChunkRecord` → `VectorRecord`。
 * `text` 原样透传（含 `[IMAGE: id]` 占位符与 caption）—— 检索命中就是把这段还给用户。
 */
export function toVectorRecord(record: ChunkRecord): VectorRecord {
  const vector = record.dense_vector;
  if (vector === undefined || vector.length === 0) {
    throw new LibsError(
      `chunk "${record.id}" 缺少 dense_vector：C12 只负责写 Dense 向量，请先跑 C8 DenseEncoder`,
    );
  }
  return {
    id: record.id,
    vector: [...vector],
    text: record.text,
    metadata: flattenMetadata(record.metadata, record.id),
  };
}

/**
 * 把任意 JSON metadata 压成 VectorStore 能存的扁平标量表。
 * 用 `Object.fromEntries` 重建（`flat['__proto__'] = ...` 会改原型，不能直接赋值）。
 */
export function flattenMetadata(
  metadata: Record<string, unknown>,
  recordId = '<unknown>',
): Metadata {
  const entries: [string, MetadataValue][] = [];
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined) {
      continue;
    }
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      entries.push([key, value]);
      continue;
    }
    try {
      entries.push([`${key}_json`, JSON.stringify(value)]);
    } catch (cause) {
      throw new LibsError(
        `chunk "${recordId}" 的 metadata["${key}"] 无法序列化成 JSON（是不是有循环引用？）`,
        { cause },
      );
    }
  }
  return Object.fromEntries(entries);
}
