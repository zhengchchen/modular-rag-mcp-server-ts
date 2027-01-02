/**
 * C11 · BM25Indexer（DEV_SPEC C11 / 行 2577-2591）
 *
 * SparseEncoder（C9）只给得出 `{terms: tf, doc_length}`，因为它一次只看得到一块 chunk。
 * 语料级的三样东西 —— **N（文档数）/ df（有多少文档含这个词）/ avgdl** ——
 * 只有把整个集合的编码结果放在一起才有的算，这就是 C11 的存在理由。
 *
 * 落盘形状（`{bm25_dir}/{collection}.json`，人可读、可 diff）：
 *
 *   terms[term] = { idf, df, postings: [{ chunk_id, tf, doc_length }] }
 *   stats       = { doc_count, total_doc_length, avg_doc_length }
 *
 * 4 个关键取舍：
 *  1. **IDF 照 spec 原式** `ln((N - df + 0.5) / (df + 0.5))`。代价是 `df > N/2` 时为**负数**
 *     （小语料里几乎所有高频词都负）。测试把数值钉死；课 4 D3 若需要恒正权重，
 *     再讨论切 Lucene 版 `ln(1 + ...)` —— 那时改的是「打分」，不是这里的「存什么」。
 *  2. **原子写（tmp + rename）**：直接 `writeFile` 到目标文件，进程中途挂掉会留下半截 JSON，
 *     下一次 `load` 就炸。rename 在同目录内是原子的，读到的永远是「写完的旧版或新版」。
 *  3. **load 必须校验**：文件是磁盘状态，可能被手改 / 是旧版本 / 是半截。
 *     校验不过就抛 `LibsError`（带集合名 + 文件路径），绝不让脏索引流进课 4 的打分。
 *  4. **`terms` 不走 `z.record`**：实测 zod 4.6.7 的 `z.record` 会把 `__proto__` 键**丢掉**
 *     （内部用赋值写入 → 触发原型 setter）。而语料里真的可能出现 `__proto__` / `constructor`
 *     这样的词（代码文档！）。这里用 `Object.entries` 读、`Object.fromEntries` 重建
 *     （实测 fromEntries 会把 `__proto__` 建成**自有**属性）。
 *
 * 增量语义：`upsert` = 「先按 chunk_id 摘掉旧 postings，再加新的，然后**整体重算** N/df/idf」。
 * 不维护「增量计数器」—— 重算 O(postings) 对一个集合来说毫秒级，而增量计数一旦漂移
 * 就是静默的错分（面试里也更好讲：宁可算，不要记）。
 */
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { z } from 'zod';

import type { Settings } from '@/core/settings';
import { DEFAULT_INGESTION_PATHS } from '@/core/settings';
import type { SparseEncoding } from '@/ingestion/embedding/sparse_encoder';
import { COLLECTION_NAME_RE, assertCollectionName } from '@/ingestion/storage/collection_name';
import { LibsError } from '@/libs/errors';

/** 索引文件格式版本（将来改形状时靠它判断「这是旧文件」） */
export const BM25_INDEX_VERSION = 1;

/** 一条倒排项：某 chunk 在某 term 上的词频 + 该 chunk 的长度（BM25 长度归一化要用） */
export interface Bm25Posting {
  chunk_id: string;
  tf: number;
  doc_length: number;
}

/** 一个 term 的索引项：df 是 postings 条数，idf 由语料级 N / df 算出 */
export interface Bm25TermEntry {
  idf: number;
  df: number;
  postings: Bm25Posting[];
}

/** 语料级统计（课 4 打分要 avgdl） */
export interface Bm25CorpusStats {
  doc_count: number;
  total_doc_length: number;
  avg_doc_length: number;
}

/** 整份索引（= 落盘 JSON 的形状） */
export interface Bm25Index {
  version: number;
  collection: string;
  updated_at: string;
  stats: Bm25CorpusStats;
  terms: Record<string, Bm25TermEntry>;
}

/** 写操作的返回值：不带 postings 的摘要（日志 / CLI / trace 直接打） */
export interface Bm25IndexStats {
  collection: string;
  doc_count: number;
  term_count: number;
  avg_doc_length: number;
}

export interface BM25IndexerOptions {
  /** 对应 `settings.ingestion.paths.bm25_dir`（目录不存在会按需创建） */
  readonly bm25Dir: string;
}

/** 落盘 JSON 的结构（`terms` 单独校验：z.record 会丢 `__proto__`，见文件头第 4 条） */
const RawIndexSchema = z.object({
  version: z.number().int().positive(),
  collection: z.string().min(1),
  updated_at: z.string().min(1),
  stats: z.object({
    doc_count: z.number().int().nonnegative(),
    total_doc_length: z.number().int().nonnegative(),
    avg_doc_length: z.number().nonnegative(),
  }),
  terms: z.unknown(),
});

const PostingSchema = z.object({
  chunk_id: z.string().min(1),
  tf: z.number().positive(),
  doc_length: z.number().int().nonnegative(),
});

const TermEntrySchema = z.object({
  idf: z.number(),
  df: z.number().int().nonnegative(),
  postings: z.array(PostingSchema),
});

/** IDF（spec 原式）：`ln((N - df + 0.5) / (df + 0.5))`，`df > N/2` 时为负 */
export function bm25Idf(docCount: number, df: number): number {
  return Math.log((docCount - df + 0.5) / (df + 0.5));
}

/** 内存里的倒排表：Map 而不是对象 —— 键是任意的词，不能被 `__proto__` 干扰 */
type TermMap = Map<string, Bm25Posting[]>;

export class BM25Indexer {
  private readonly bm25Dir: string;

  constructor(options: BM25IndexerOptions) {
    if (typeof options.bm25Dir !== 'string' || options.bm25Dir.trim() === '') {
      throw new LibsError('BM25Indexer 需要 bm25Dir（对应 settings.ingestion.paths.bm25_dir）');
    }
    this.bm25Dir = options.bm25Dir;
  }

  /** 从零重建（丢掉旧索引）。适合 `--force` 或换了分词策略后的重算 */
  async build(collection: string, encodings: readonly SparseEncoding[]): Promise<Bm25IndexStats> {
    return await this.apply(collection, encodings, 'replace');
  }

  /** 增量：同 chunk_id 覆盖、新 chunk_id 追加，然后整体重算统计 */
  async upsert(collection: string, encodings: readonly SparseEncoding[]): Promise<Bm25IndexStats> {
    return await this.apply(collection, encodings, 'merge');
  }

  /** 删掉这些 chunk 的所有 postings（孤儿清理：文档变了 / 块数变少时用） */
  async removeByChunkIds(collection: string, chunkIds: readonly string[]): Promise<Bm25IndexStats> {
    const name = assertCollectionName(collection);
    const current = await this.readIndex(name);
    if (current === null) {
      return emptyStats(name);
    }
    const terms = toTermMap(current);
    removeChunkIds(terms, new Set(chunkIds));
    const index = buildIndex(name, terms);
    await this.persist(name, index);
    return statsOf(index, name);
  }

  /** 读回索引；文件不存在 → null（新集合第一次摄取很正常，不是错误） */
  async load(collection: string): Promise<Bm25Index | null> {
    return await this.readIndex(assertCollectionName(collection));
  }

  /**
   * 枚举集合里所有 chunk id（跨 term 合并去重、字典序）。
   *
   * 为什么需要它（E5 `get_document_summary`）：要取「某文档的全部片段」就得先知道它们的 id，
   * 而 `BaseVectorStore` 契约里只有「按 id 取 / 按向量查」，没有「列 id」。BM25 的 postings
   * 恰好是现成的 chunk 名册 —— 不改课 2 的契约就能拿到。
   * 代价写在明处：**没进 BM25 的 chunk 看不见**（正文没有可索引词 → 没有 posting）。
   */
  async listChunkIds(collection: string): Promise<string[]> {
    const index = await this.readIndex(assertCollectionName(collection));
    if (index === null) {
      return [];
    }
    const ids = new Set<string>();
    for (const term of Object.values(index.terms)) {
      for (const posting of term.postings) {
        ids.add(posting.chunk_id);
      }
    }
    return [...ids].sort();
  }

  /**
   * 枚举 `bm25_dir` 里**已有索引**的集合（= 有哪些 `{collection}.json`）。
   *
   * 为什么需要它：BM25 索引是**每集合一个文件**，而查询侧常常不带 collection
   * （MCP 的 `query_knowledge_hub` 里它是可选参数）。没有名单，稀疏路就只能「跳过」——
   * 那就是「Dense 有结果、Sparse 永远 0」的根因。
   *
   * 为什么名单取自**索引目录**而不是 sqlite 摄取历史：索引文件才是「能不能查」的事实来源
   * （历史被删但索引还在 → 历史说不存在、实际能查到；反之文档删了但索引还在 → `load` 出来照样能打分，
   * 只是 `getByIds` 取不到正文，由调用方按「向量库里没有」丢掉）。
   *
   * 三条过滤规则：只认 `*.json`（原子写的 `.json.tmp` 中间文件不算）/ 名字过
   * `COLLECTION_NAME_RE`（不是合法集合名的文件直接忽略，不抛错）/ 字典序（顺序确定，便于断言）。
   */
  async listCollections(): Promise<string[]> {
    let entries: string[];
    try {
      entries = await readdir(this.bm25Dir);
    } catch (error) {
      if (isNotFound(error)) {
        return []; // 一次都没摄取过：目录还不存在（不是错误）
      }
      throw new LibsError(`枚举 BM25 索引目录失败：${this.bm25Dir}`, { cause: error });
    }

    return entries
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .filter((name) => COLLECTION_NAME_RE.test(name))
      .sort();
  }

  // -------------------------------------------------------------------------

  private async apply(
    collection: string,
    encodings: readonly SparseEncoding[],
    mode: 'replace' | 'merge',
  ): Promise<Bm25IndexStats> {
    const name = assertCollectionName(collection);

    if (mode === 'merge' && encodings.length === 0) {
      return statsOf(await this.readIndex(name), name); // 空增量：不读盘也不写盘
    }

    const terms: TermMap =
      mode === 'replace' ? new Map() : toTermMap(await this.readIndex(name));

    if (mode === 'merge') {
      removeChunkIds(terms, new Set(encodings.map((encoding) => encoding.chunk_id)));
    }

    // 同一批里同一个 chunk_id 出现两次 → 后者覆盖前者（与 upsert 的覆盖语义一致）
    const latest = new Map<string, SparseEncoding>();
    for (const encoding of encodings) {
      latest.set(encoding.chunk_id, encoding);
    }
    for (const encoding of latest.values()) {
      addEncoding(terms, encoding);
    }

    const index = buildIndex(name, terms);
    await this.persist(name, index);
    return statsOf(index, name);
  }

  private filePath(collection: string): string {
    return join(this.bm25Dir, `${collection}.json`);
  }

  private async persist(collection: string, index: Bm25Index): Promise<void> {
    const file = this.filePath(collection);
    const tmp = `${file}.tmp`;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
    await rename(tmp, file); // 原子替换：读到的永远是完整的旧版或新版
  }

  private async readIndex(collection: string): Promise<Bm25Index | null> {
    const file = this.filePath(collection);
    let raw: string;
    try {
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw new LibsError(`读取 BM25 索引失败：${file}`, { cause: error });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      throw new LibsError(`BM25 索引不是合法 JSON（collection=${collection}，文件 ${file}）`, {
        cause,
      });
    }

    const label = `collection=${collection}，文件 ${file}`;
    const result = RawIndexSchema.safeParse(parsed);
    if (!result.success) {
      throw new LibsError(
        `BM25 索引结构不合法（${label}）：${result.error.issues[0]?.message ?? '未知原因'}`,
      );
    }

    return {
      version: result.data.version,
      collection: result.data.collection,
      updated_at: result.data.updated_at,
      stats: result.data.stats,
      terms: parseTerms(result.data.terms, label),
    };
  }
}

/** 生产入口：按 `settings.ingestion` 装配（只用到 paths.bm25_dir） */
export function createBm25Indexer(cfg: Settings['ingestion']): BM25Indexer {
  return new BM25Indexer({
    bm25Dir: cfg.paths?.bm25_dir ?? DEFAULT_INGESTION_PATHS.bm25_dir,
  });
}

/** terms 的原型安全解析（`z.record` 会丢 `__proto__`，见文件头第 4 条） */
function parseTerms(raw: unknown, label: string): Record<string, Bm25TermEntry> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LibsError(`BM25 索引的 terms 必须是对象（${label}）`);
  }
  const entries: [string, Bm25TermEntry][] = [];
  for (const [term, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = TermEntrySchema.safeParse(value);
    if (!entry.success) {
      throw new LibsError(
        `BM25 索引 terms["${term}"] 结构不合法（${label}）：${entry.error.issues[0]?.message ?? '未知原因'}`,
      );
    }
    entries.push([term, entry.data]);
  }
  // fromEntries 走 CreateDataProperty ⇒ `__proto__` 成为自有属性，不会被当成原型赋值
  return Object.fromEntries(entries);
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/** 把一个 chunk 的 `{term: tf}` 追加进倒排表（tf <= 0 的项直接忽略） */
function addEncoding(terms: TermMap, encoding: SparseEncoding): void {
  for (const [term, tf] of Object.entries(encoding.vector.terms)) {
    if (!(tf > 0)) {
      continue;
    }
    const postings = terms.get(term) ?? [];
    postings.push({
      chunk_id: encoding.chunk_id,
      tf,
      doc_length: encoding.vector.doc_length,
    });
    terms.set(term, postings);
  }
}

/** 从倒排表里摘掉这些 chunk；某个 term 没有 posting 了就整个键删掉 */
function removeChunkIds(terms: TermMap, chunkIds: ReadonlySet<string>): void {
  if (chunkIds.size === 0) {
    return;
  }
  // 先取快照再改：遍历 Map 的同时 delete/set 是易错写法，自己控制不了就复制一份
  for (const [term, postings] of [...terms.entries()]) {
    const kept = postings.filter((posting) => !chunkIds.has(posting.chunk_id));
    if (kept.length === 0) {
      terms.delete(term);
    } else if (kept.length !== postings.length) {
      terms.set(term, kept);
    }
  }
}

function toTermMap(index: Bm25Index | null): TermMap {
  const terms: TermMap = new Map();
  if (index === null) {
    return terms;
  }
  for (const [term, entry] of Object.entries(index.terms)) {
    terms.set(
      term,
      entry.postings.map((posting) => ({ ...posting })),
    );
  }
  return terms;
}

/**
 * 从倒排表算出完整索引：N / df / avgdl / idf 全部**重算**（不维护增量计数器）。
 * terms 按字典序、每个 term 的 postings 按 chunk_id 排序 → 同一语料落盘可复现（能 diff）。
 */
function buildIndex(collection: string, terms: TermMap): Bm25Index {
  const docLengths = new Map<string, number>();
  for (const postings of terms.values()) {
    for (const posting of postings) {
      docLengths.set(posting.chunk_id, posting.doc_length);
    }
  }

  const docCount = docLengths.size;
  let totalDocLength = 0;
  for (const length of docLengths.values()) {
    totalDocLength += length;
  }

  const indexed: [string, Bm25TermEntry][] = [...terms.keys()].sort().map((term) => {
    const postings = [...(terms.get(term) ?? [])].sort((a, b) =>
      a.chunk_id < b.chunk_id ? -1 : a.chunk_id > b.chunk_id ? 1 : 0,
    );
    return [term, { idf: bm25Idf(docCount, postings.length), df: postings.length, postings }];
  });

  return {
    version: BM25_INDEX_VERSION,
    collection,
    updated_at: new Date().toISOString(),
    stats: {
      doc_count: docCount,
      total_doc_length: totalDocLength,
      avg_doc_length: docCount === 0 ? 0 : totalDocLength / docCount,
    },
    terms: Object.fromEntries(indexed),
  };
}

function statsOf(index: Bm25Index | null, collection: string): Bm25IndexStats {
  if (index === null) {
    return emptyStats(collection);
  }
  return {
    collection: index.collection,
    doc_count: index.stats.doc_count,
    term_count: Object.keys(index.terms).length,
    avg_doc_length: index.stats.avg_doc_length,
  };
}

function emptyStats(collection: string): Bm25IndexStats {
  return { collection, doc_count: 0, term_count: 0, avg_doc_length: 0 };
}
