/**
 * B4 · VectorStore 抽象接口（DEV_SPEC 3.3.5 / B4，供课 3 C12 与课 4 D2/D3 使用）
 *
 * 职责边界（重要）：
 *   - **不做文本 → 向量**：那是 Embedding（课 2 切片 5~7）的活；
 *   - 不做「切分 / 幂等编排 / 批量分片」：那是课 3 的 VectorUpserter（C12）；
 *   - 这里只做一件事：**存 `{id, vector, text, metadata}`、按相似度查、按 id 存取删**。
 *
 * 契约（6 条，`tests/fixtures/vector_store.ts` 的 runVectorStoreContract 逐条钉死，
 * 内存 Fake 与真实 LanceDB 跑的是**同一份**契约函数）：
 *  1. 空输入短路：`upsert([])` / `getByIds([])` / `deleteByIds([])` 不报错；空库 `query` 返回 `[]`
 *  2. **id 幂等**：同一 id 再写一次是「覆盖」，`count()` 不增长
 *  3. 检索按 **cosine** 相似度：`distance` 升序、`score`（= 1 - distance）降序；`topK` 生效，超量不报错
 *  4. `metadata` 往返一致（string / number / boolean / null 不变形）
 *  5. `getByIds` 只返回存在的记录（缺的跳过，不报错）—— 课 4 D3 需要
 *  6. `deleteByIds` 返回**实际**删除条数；删完再取为空
 *
 * 为什么把校验与 score 换算放基类（abstract class 的实际收益）：
 *   - `validateRecords`：所有后端写库前都要挡「空 id / 空向量 / 同批维度不一致」，
 *     一份实现三处复用，避免子类各漏一条（教训来自 LanceDB 对维度不一致**静默 pad null**）；
 *   - `scoreOf`：距离 → 相似度只在一个地方换算，上层排序口径永远一致。
 */
import { LibsError } from '@/libs/errors';

/** 元数据值：扁平标量（与 Chroma 的 metadata 约束一致；嵌套结构不在本层支持） */
export type MetadataValue = string | number | boolean | null;
export type Metadata = Record<string, MetadataValue>;

/** 一条待存储记录：向量由调用方算好再交进来 */
export interface VectorRecord {
  /** 稳定 chunk id（课 3 C4 生成：`{doc_id}_{index:04d}_{hash}`）—— 幂等 upsert 的主键 */
  id: string;
  /** 稠密向量（维度 = 当前 embedding 模型的维度） */
  vector: readonly number[];
  /** chunk 原文：检索命中后要能直接返回给上层 */
  text: string;
  /** 附加信息（source / page / title ...）；未提供时按 `{}` 处理 */
  metadata?: Metadata;
}

/** 检索命中 */
export interface VectorHit {
  record: VectorRecord;
  /** 距离，越小越相似（cosine distance ∈ [0, 2]） */
  distance: number;
  /** 相似度 = 1 - distance（上层只按 score 排序，不关心后端用的什么距离） */
  score: number;
}

export interface VectorQueryOptions {
  /** 取前 k 条，默认 10；超过库内条数时返回全部（不报错） */
  topK?: number;
}

export const DEFAULT_TOP_K = 10;

export abstract class BaseVectorStore {
  /** 后端名，与 `settings.vector_store.backend` 一致（'lancedb'） */
  abstract readonly backend: string;
  /** 集合名，对应 `settings.vector_store.collection_name`（LanceDB 里就是表名） */
  abstract readonly collectionName: string;

  /**
   * 幂等写入：同一 id 再写一次是「覆盖」而不是新增。
   * @returns 本次处理的记录条数（幂等性由 `count()` 断言，不靠返回值）
   */
  abstract upsert(records: readonly VectorRecord[]): Promise<number>;

  /** 向量检索：按 cosine 相似度取前 `topK` 条，结果按 `score` 降序 */
  abstract query(vector: readonly number[], options?: VectorQueryOptions): Promise<VectorHit[]>;

  /** 按 id 批量取回；不存在的 id 直接跳过（顺序不保证） */
  abstract getByIds(ids: readonly string[]): Promise<VectorRecord[]>;

  /** 按 id 批量删除；@returns 实际删除条数 */
  abstract deleteByIds(ids: readonly string[]): Promise<number>;

  /** 集合内记录总数 */
  abstract count(): Promise<number>;

  /**
   * 同批记录的自洽性校验（共享实现：子类写库前先调它）。
   * 位置与理由同 BaseSplitter 的构造器校验：契约只写一份。
   */
  protected validateRecords(records: readonly VectorRecord[]): void {
    if (records.length === 0) {
      return;
    }
    const dim = records[0]!.vector.length;
    for (const [index, record] of records.entries()) {
      if (record.id.trim() === '') {
        throw new LibsError(`第 ${index} 条记录的 id 为空：id 是幂等 upsert 的主键，不能为空`);
      }
      if (record.vector.length === 0) {
        throw new LibsError(`记录 "${record.id}" 的 vector 为空：必须提供稠密向量`);
      }
      if (record.vector.length !== dim) {
        throw new LibsError(
          `同批向量维度不一致：第 0 条 ${dim} 维，第 ${index} 条（id=${record.id}）${record.vector.length} 维`,
        );
      }
    }
  }

  /** 距离 → 相似度：全项目唯一的换算口（后端一律用 cosine） */
  protected scoreOf(distance: number): number {
    return 1 - distance;
  }
}
