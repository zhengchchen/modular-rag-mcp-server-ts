/**
 * 课 4 · D1 QueryProcessor（DEV_SPEC D1 / 行 2667-2673）
 *
 * 查询侧的第一步，只做三件事：**分词 → 去重保序 → 收下 filters**。
 * 为什么就这点活儿还要单独一层：
 *
 *  1. **分词口径必须与建索引时同一份**。BM25 的 tf 是「词项」出现次数；
 *     C9 SparseEncoder 用 `core/tokenizer.tokenize`，查询端若换一种切法，
 *     两端永远对不上（`知识库` vs `知识` + `库`）—— 表现为「明明索引里有这个词却查不到」，
 *     是最容易被误判成「索引坏了」的事故。所以这里默认注入同一份 `tokenize`。
 *  2. **dense 与 sparse 吃的东西不一样**：sparse 要关键词（去重、小写），
 *     dense 要**原始问句**（embedding 模型自己懂语义，去词 / 改写反而丢信息）。
 *     所以 `ProcessedQuery` 同时给 `original` 与 `keywords`，上层各取所需。
 *  3. **filters 在本层只「校验 + 拷贝」，不解释语义**：哪些键能过滤、怎么过滤
 *     是 D5 HybridSearch 的后置过滤的事（否则「过滤」逻辑会散落在四五个文件里）。
 *
 * 三个「不做」的决定：
 *  - **不做停用词表**：`tokenizer` 的 `minLength=2` + 丢纯数字已挡掉大部分噪声；
 *    词表要么靠猜、要么要有评估指标支撑 —— 等课 6（决定记在 AGENTS.md ADR）。
 *  - **不抛「关键词为空」的错**：空查询是用户输入问题，不是程序错误，返回 `keywords: []`
 *    让上层决定怎么提示（同 CLI 的退出码分层思想）。
 *  - **不做查询改写 / 同义词扩展**：那属于 Agentic RAG（课 8）的活，本课先老实做词面。
 */
import { tokenize } from '@/core/tokenizer';
import { LibsError } from '@/libs/errors';

/** 关键词上限：防止有人把整篇文档当查询贴进来（去重后的自然上限远小于它） */
export const DEFAULT_MAX_KEYWORDS = 64;

/** 预处理结果：上层（D2 dense / D3 sparse / D5 编排）各取所需 */
export interface ProcessedQuery {
  /** 原始问句（dense 检索用；不 trim、不改大小写、不去词） */
  readonly original: string;
  /** 关键词（sparse 检索用）：去重、保序、已小写，长度 ≤ maxKeywords */
  readonly keywords: readonly string[];
  /** 过滤条件（本层只保证「是键值对且是浅拷贝」，语义留给 D5） */
  readonly filters: Record<string, unknown>;
}

export interface QueryProcessorOptions {
  /** 分词器（默认 `core/tokenizer`；测试注入「按空格切」以解耦断言） */
  readonly tokenize?: (text: string) => string[];
  /** 关键词上限，默认 `DEFAULT_MAX_KEYWORDS`；必须是正整数 */
  readonly maxKeywords?: number;
}

export class QueryProcessor {
  private readonly tokenizer: (text: string) => string[];
  private readonly maxKeywords: number;

  constructor(options: QueryProcessorOptions = {}) {
    const maxKeywords = options.maxKeywords ?? DEFAULT_MAX_KEYWORDS;
    // 构造期就炸：与 BaseSplitter / BatchProcessor 的校验位置保持一致
    if (!Number.isInteger(maxKeywords) || maxKeywords <= 0) {
      throw new LibsError(
        `QueryProcessor 的 maxKeywords 必须是正整数，收到的是 ${String(options.maxKeywords)}`,
      );
    }
    this.tokenizer = options.tokenize ?? ((text: string) => tokenize(text));
    this.maxKeywords = maxKeywords;
  }

  /**
   * 预处理一个查询。
   * @param query 原始查询（可以是空串 / 纯标点，不抛错）
   * @param filters 过滤条件（`undefined` / `null` → 空对象；非键值对 → `LibsError`）
   * @throws LibsError filters 不是键值对时（错误消息带「收到了什么」）
   */
  process(query: string, filters?: Record<string, unknown> | null): ProcessedQuery {
    if (typeof query !== 'string') {
      throw new LibsError(`QueryProcessor.process 的 query 必须是字符串，收到 ${typeof query}`);
    }

    return {
      original: query,
      keywords: dedupePreservingOrder(this.tokenizer(query)).slice(0, this.maxKeywords),
      filters: normalizeFilters(filters),
    };
  }
}

/**
 * 去重但**保序**（按首次出现）。
 * 为什么不用 `[...new Set(tokens)]`：一样的效果，但这里的循环把「顺序语义」写明白了，
 * 且不需要中间数组（查询词一般只有十几个，可读性优先）。
 */
function dedupePreservingOrder(tokens: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const token of tokens) {
    if (!seen.has(token)) {
      seen.add(token);
      unique.push(token);
    }
  }
  return unique;
}

/**
 * filters 规范化：允许缺省（`undefined` / `null` → `{}`），其余必须是**键值对对象**。
 * 返回**浅拷贝**：上层改自己的那份不会污染调用方（同 C4 inheritMetadata 深拷贝的理由）。
 * 数组要单独判 —— `typeof [] === 'object'`，不判就会把 `['corpus']` 当 filters 用，
 * 于是「过滤静默失效」，比直接报错难查得多。
 */
function normalizeFilters(filters: unknown): Record<string, unknown> {
  if (filters === undefined || filters === null) {
    return {};
  }
  if (typeof filters !== 'object' || Array.isArray(filters)) {
    const shape = Array.isArray(filters) ? '数组' : typeof filters;
    throw new LibsError(`filters 必须是键值对对象（{key: value}），收到的是 ${shape}`);
  }
  return { ...(filters as Record<string, unknown>) };
}
