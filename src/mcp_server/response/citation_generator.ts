/**
 * E3 · CitationGenerator（DEV_SPEC 3.2.5 的 `citations`）
 *
 * 把 `RetrievalResult[]` 投影成**结构化引用**：Client 靠它渲染「第 n 条来自哪篇文档的哪一页」，
 * 用户靠它核对答案。字段名沿用 spec：`id / source / page? / chunk_id / text / score`。
 *
 * 三个决定：
 *  1. **`id` 从 1 开始**，与 Markdown 里 `[1] [2]` 的标注严格同号（两处必须同源，否则引用对不上）；
 *  2. **`source` 三级兜底**：`metadata.source_path` → `metadata.title` → `（未知来源）`
 *     （metadata 是 `record<string, unknown>`，可以缺字段；绝不能出现 `undefined` 进 JSON）；
 *  3. **片段截断**（默认 400 字）：`content[0]` 会被塞进模型上下文，整篇 chunk 直接灌既贵又吵。
 */
import type { RetrievalResult } from '@/core/types';

/** 一条引用（与 DEV_SPEC 3.2.5 的 citations 字段一致） */
export interface Citation {
  /** 引用编号，从 1 开始，与 Markdown 的 `[n]` 同号 */
  id: number;
  /** 来源文件路径 / 标题（见 `sourceOf` 的三级兜底） */
  source: string;
  /** 页码：只有 metadata 里确实是 number 时才带（不编造） */
  page?: number;
  /** 命中的 chunk id（可拿去反查原文） */
  chunk_id: string;
  /** 片段正文（超过 `maxChars` 会截断并加省略号） */
  text: string;
  /** 分数：可能是融合分（RRF）或精排分（[0,1]），取决于精排是否生效 */
  score: number;
}

/** 片段默认截断长度 */
export const DEFAULT_CITATION_MAX_CHARS = 400;

/** 兜底来源名（metadata 里既没有 source_path 也没有 title 时） */
export const UNKNOWN_SOURCE = '（未知来源）';

export interface BuildCitationsOptions {
  /** 片段最多保留多少字符（默认 400） */
  readonly maxChars?: number;
}

/**
 * `RetrievalResult[]` → `Citation[]`（顺序与输入一致，`id` 按位置 1..n）。
 */
export function buildCitations(
  results: readonly RetrievalResult[],
  options: BuildCitationsOptions = {},
): Citation[] {
  const maxChars = options.maxChars ?? DEFAULT_CITATION_MAX_CHARS;

  return results.map((result, index) => {
    const base: Citation = {
      id: index + 1,
      source: sourceOf(result.metadata),
      chunk_id: result.chunk_id,
      text: truncate(result.text, maxChars),
      score: result.score,
    };
    const page = result.metadata['page'];
    return typeof page === 'number' ? { ...base, page } : base;
  });
}

/** source 三级兜底：source_path → title → （未知来源） */
function sourceOf(metadata: Record<string, unknown>): string {
  for (const key of ['source_path', 'title']) {
    const value = metadata[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value;
    }
  }
  return UNKNOWN_SOURCE;
}

/** 超长片段截断（保留前 `maxChars` 个字符 + 省略号） */
function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}…`;
}
