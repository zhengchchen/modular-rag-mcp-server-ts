/**
 * B7.6 · LanceDB VectorStore 实现（spec 的 ChromaStore 在 TS 版换成 LanceDB）
 *
 * 概念映射（面试常问「LanceDB 没有 collection 怎么办」）：
 *   `collection_name` → **LanceDB 的表名**（LanceDB 只有 table，没有 collection 概念）
 *   `persist_directory` → `lancedb.connect(dir)` 的本地目录（不存在会自动建，已实测）
 *
 * 5 个关键取舍（每条都有实测依据，见 docs/SESSION_LOG.md 会话 4）：
 *  1. **懒建表**：LanceDB 靠数据推断 schema → 第一次 `upsert` 才 `createTable(name, rows)`；
 *     表已存在则 `openTable` + `mergeInsert`（幂等覆盖，不用「先删后插」）。
 *  2. **metadata 存 JSON 字符串列**（`metadata_json`）：LanceDB 是列式表，metadata 不定结构；
 *     不拍平成列 = 不锁死 schema。代价：不能直接对 metadata 建索引/过滤（课 4 D5 再处理）。
 *  3. **跨批维度校验只能自己做**：实测往 3 维表写 2 维向量时 LanceDB **不报错**，
 *     而是把缺的维度 pad 成 `null`（`[1, 0, null]`）——脏数据，等查询时才炸。
 *     所以 open 表后从 schema 解析 `FixedSizeList[n]<Float32>` 记住维度，写前比对。
 *  4. 相似度统一 **cosine**：`vectorSearch(v).distanceType('cosine')`，行的 `_distance` 即 cosine distance。
 *  5. 行数据用 **zod 校验**：`toArray()` 的返回类型是 `any[]`，不校验就是 any 泄漏
 *     （与 ollama_llm 校验响应同一套路）。
 */
import { connect, type Connection, type Table } from '@lancedb/lancedb';
import { z } from 'zod';

import { LibsError } from '@/libs/errors';
import {
  BaseVectorStore,
  DEFAULT_TOP_K,
  type Metadata,
  type VectorHit,
  type VectorQueryOptions,
  type VectorRecord,
} from '@/libs/vector_store/base_vector_store';
import type { VectorStoreSettings } from '@/libs/vector_store/vector_store_factory';

/** 列名常量（LanceDB 表里就是这 4 列 + 查询时多出的 `_distance`） */
const ID_COLUMN = 'id';
const VECTOR_COLUMN = 'vector';
const TEXT_COLUMN = 'text';
const METADATA_COLUMN = 'metadata_json';
const DISTANCE_COLUMN = '_distance';

/**
 * 写入行：LanceDB 的行就是扁平对象。
 * 注意用 `type` 而不是 `interface`：LanceDB 的 API 要 `Record<string, unknown>`，
 * 而**只有 type 别名**才有隐式索引签名（interface 会报 TS2345/TS2769）。
 */
type LanceRow = {
  id: string;
  vector: number[];
  text: string;
  metadata_json: string;
};

const MetadataSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

/**
 * LanceDB 的 vector 列读出来是 **Arrow 的 `Vector` 对象**（可迭代 + 有 length），不是原生数组
 * —— 实测 `toArray()` 返回的 `row.vector` 直接过 `z.array(z.number())` 会报
 * "expected array, received Vector"。这里统一 `Array.from()` 成 `number[]`。
 */
const VectorColumnSchema = z
  .union([
    z.array(z.number()),
    z.custom<Iterable<number>>(
      (value) => typeof value === 'object' && value !== null && Symbol.iterator in value,
      { message: 'vector 列既不是数组，也不是可迭代的向量' },
    ),
  ])
  .transform((value) => Array.from(value));

const RowSchema = z.object({
  [ID_COLUMN]: z.string(),
  [VECTOR_COLUMN]: VectorColumnSchema,
  [TEXT_COLUMN]: z.string(),
  [METADATA_COLUMN]: z.string(),
  [DISTANCE_COLUMN]: z.number().optional(),
});

/** 只取我们用到的 schema 形状（避免直接依赖 apache-arrow 的类型） */
interface SchemaLike {
  fields: readonly { name: string; type: unknown }[];
}

function toRow(record: VectorRecord): LanceRow {
  return {
    id: record.id,
    vector: [...record.vector],
    text: record.text,
    metadata_json: JSON.stringify(record.metadata ?? {}),
  };
}

function toRecord(row: z.infer<typeof RowSchema>): VectorRecord {
  let metadata: Metadata;
  try {
    metadata = MetadataSchema.parse(JSON.parse(row.metadata_json));
  } catch (cause) {
    throw new LibsError(`metadata_json 不是合法的元数据 JSON（id=${row.id}）`, { cause });
  }
  return { id: row.id, vector: row.vector, text: row.text, metadata };
}

/** SQL 字符串字面量（单引号转义成两个单引号 —— 实测 where 里有效） */
function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** 从 schema 里读已有向量维度：`FixedSizeList[3]<Float32>` → 3；解析不出就 null（不阻断） */
function dimOfSchema(schema: SchemaLike): number | null {
  const field = schema.fields.find((f) => f.name === VECTOR_COLUMN);
  if (field === undefined) {
    return null;
  }
  const match = /FixedSizeList\[(\d+)\]/.exec(String(field.type));
  return match === null ? null : Number(match[1]);
}

export class LanceDbStore extends BaseVectorStore {
  readonly backend = 'lancedb';
  readonly collectionName: string;

  private readonly db: Connection;
  /** 懒打开/懒创建：null 表示还没碰过这张表 */
  private table: Table | null = null;
  /** 已确认的向量维度（来自 schema 或首次建表） */
  private dim: number | null = null;

  private constructor(db: Connection, collectionName: string) {
    super();
    this.db = db;
    this.collectionName = collectionName;
  }

  /**
   * 工厂入口：connect 一次（目录不存在会自动创建）。
   * 这里**不建表**（建表要等数据来推断 schema）；但连接失败要立刻报，不拖到第一次写入。
   */
  static async open(cfg: VectorStoreSettings): Promise<LanceDbStore> {
    if (cfg.persist_directory.trim() === '') {
      throw new LibsError('vector_store.persist_directory 不能为空');
    }
    try {
      const db = await connect(cfg.persist_directory);
      return new LanceDbStore(db, cfg.collection_name);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new LibsError(`无法打开 LanceDB 目录 "${cfg.persist_directory}"：${detail}`, { cause });
    }
  }

  override async upsert(records: readonly VectorRecord[]): Promise<number> {
    this.validateRecords(records); // 同批自洽（基类共享实现）
    if (records.length === 0) {
      return 0;
    }

    const existing = await this.existingTable();
    if (existing === null) {
      // 第一次写入 = 建表（LanceDB 靠数据推断 schema）
      const table = await this.run('建表', async () =>
        this.db.createTable(this.collectionName, records.map(toRow)),
      );
      this.table = table;
      this.dim = records[0]!.vector.length;
      return records.length;
    }

    this.assertDimension(records[0]!.vector.length);
    await this.run('写入', async () =>
      existing
        .mergeInsert(ID_COLUMN)
        .whenMatchedUpdateAll()
        .whenNotMatchedInsertAll()
        .execute(records.map(toRow)),
    );
    return records.length;
  }

  override async query(
    vector: readonly number[],
    options: VectorQueryOptions = {},
  ): Promise<VectorHit[]> {
    if (vector.length === 0) {
      throw new LibsError('query 的向量不能为空');
    }
    const topK = options.topK ?? DEFAULT_TOP_K;
    if (!Number.isInteger(topK) || topK <= 0) {
      throw new LibsError(`topK 必须是正整数，收到：${topK}`);
    }

    const table = await this.existingTable();
    if (table === null) {
      return []; // 还没建表 = 空集合（契约 1）
    }
    this.assertDimension(vector.length, '查询');

    const rows = await this.run('检索', async () =>
      table.vectorSearch([...vector]).distanceType('cosine').limit(topK).toArray(),
    );

    return rows.map((raw) => {
      const row = RowSchema.parse(raw);
      const distance = row[DISTANCE_COLUMN] ?? Number.POSITIVE_INFINITY;
      return { record: toRecord(row), distance, score: this.scoreOf(distance) };
    });
  }

  override async getByIds(ids: readonly string[]): Promise<VectorRecord[]> {
    if (ids.length === 0) {
      return [];
    }
    const table = await this.existingTable();
    if (table === null) {
      return [];
    }
    const predicate = `${ID_COLUMN} IN (${ids.map(sqlString).join(', ')})`;
    const rows = await this.run('按 id 查询', async () =>
      table.query().where(predicate).limit(ids.length).toArray(),
    );
    return rows.map((raw) => toRecord(RowSchema.parse(raw)));
  }

  override async deleteByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }
    const table = await this.existingTable();
    if (table === null) {
      return 0;
    }
    const predicate = `${ID_COLUMN} IN (${ids.map(sqlString).join(', ')})`;
    const result = await this.run('删除', async () => table.delete(predicate));
    return Number(result.numDeletedRows ?? 0);
  }

  override async count(): Promise<number> {
    const table = await this.existingTable();
    if (table === null) {
      return 0;
    }
    return await this.run('统计行数', async () => table.countRows());
  }

  // -------------------------------------------------------------------------
  // 内部：懒打开表 / 维度校验 / 错误翻译
  // -------------------------------------------------------------------------

  /** 表存在就打开（并记住维度），不存在返回 null（调用方决定建表还是返回空） */
  private async existingTable(): Promise<Table | null> {
    if (this.table !== null) {
      return this.table;
    }
    const names = await this.run('列出表', async () => this.db.tableNames());
    if (!names.includes(this.collectionName)) {
      return null;
    }
    const table = await this.run('打开表', async () => this.db.openTable(this.collectionName));
    this.table = table;
    this.dim = dimOfSchema((await table.schema()) as unknown as SchemaLike);
    return table;
  }

  /** 跨批维度校验：LanceDB 自己不报错（会 pad null），必须由我们拦住 */
  private assertDimension(dim: number, action = '写入'): void {
    if (this.dim === null || dim === this.dim) {
      return;
    }
    throw new LibsError(
      `${action}的向量维度（${dim}）与集合 "${this.collectionName}" 已有的（${this.dim}）不一致；` +
        '换了 embedding 模型必须重建集合 —— 新旧向量不在同一个空间，不可比',
    );
  }

  /** 统一错误出口：LanceDB 的异常 → LibsError（保留 cause，消息里带动作） */
  private async run<T>(action: string, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (cause) {
      if (cause instanceof LibsError) {
        throw cause;
      }
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new LibsError(`LanceDB ${action}失败：${detail}`, { cause });
    }
  }
}

/** 工厂用的创建函数（与 llm/embedding 的 createXxx 同构） */
export async function createLanceDbStore(cfg: VectorStoreSettings): Promise<LanceDbStore> {
  return await LanceDbStore.open(cfg);
}
