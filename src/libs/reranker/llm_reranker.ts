/**
 * B7.7 · LLM Reranker（DEV_SPEC 3.3.x Rerank Backend 第 3 条）
 *
 * DEV_SPEC 的两条硬约束 + 我们自己的三条工程约束：
 *  1. **一次 chat 给所有候选打分**（不是每个候选一次请求）→ 省 token、省延迟；
 *  2. 候选数少（**M ≤ 20**，`DEFAULT_MAX_CANDIDATES`），文本要截断（`DEFAULT_MAX_CANDIDATE_CHARS`）；
 *  3. LLM 输出**不可信**：必须 zod 校验 + 容错（幻觉 id 忽略 / 重复取第一次 / 漏掉的补 0 分）；
 *  4. 输出格式说明**写在代码里**（`OUTPUT_FORMAT_HINT`），prompt 模板只负责「怎么判断相关性」——
 *     以后改 prompt 不会破坏解析；
 *  5. 解析失败 → 抛 `LibsError`（**不在 libs 层回退**，要不要 fallback 到 none 是课 4 CoreReranker 的事）。
 *
 * 分数口径：prompt 要求 0–10，代码里 `/10` 归一化到 [0,1]（越界由 `clamp01` 兜住）。
 */
import { z } from 'zod';

import { LibsError } from '@/libs/errors';
import type { BaseLLM, ChatMessage } from '@/libs/llm/base_llm';
import {
  BaseReranker,
  clamp01,
  type RerankCandidate,
  type RerankResult,
} from '@/libs/reranker/base_reranker';

/** DEV_SPEC：LLM Rerank 候选数 M ≤ 20（再多就既贵又不稳） */
export const DEFAULT_MAX_CANDIDATES = 20;
/** 单条候选文本的截断长度（防止一条长 chunk 把整个 prompt 顶爆） */
export const DEFAULT_MAX_CANDIDATE_CHARS = 500;

/** 输出格式说明：放在代码里，不随 prompt 模板变动（改模板不会破坏解析） */
const OUTPUT_FORMAT_HINT = [
  '【输出格式】只输出一个 JSON 对象，不要解释、不要 markdown 代码围栏：',
  '{"ranking":[{"id":"<原样抄候选的 id>","score":<0-10 的数字>}]}',
  '每个候选都必须出现一次，id 必须来自下面的候选列表。',
].join('\n');

const RankingItemSchema = z.object({ id: z.string(), score: z.number() });
const RankingSchema = z.union([
  z.object({ ranking: z.array(RankingItemSchema) }),
  z.array(RankingItemSchema),
]);

export interface LLMRerankerOptions {
  readonly llm: BaseLLM;
  readonly promptTemplate: string;
  readonly maxCandidates?: number;
  readonly maxCandidateChars?: number;
}

export class LLMReranker extends BaseReranker {
  readonly backend = 'llm';

  private readonly llm: BaseLLM;
  private readonly promptTemplate: string;
  private readonly maxCandidates: number;
  private readonly maxCandidateChars: number;

  constructor(options: LLMRerankerOptions) {
    super();
    if (options.promptTemplate.trim() === '') {
      throw new LibsError(
        'LLMReranker 需要非空的 prompt 模板（config/prompts/rerank.txt 或 deps.prompt）',
      );
    }
    this.llm = options.llm;
    this.promptTemplate = options.promptTemplate;
    this.maxCandidates = options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
    this.maxCandidateChars = options.maxCandidateChars ?? DEFAULT_MAX_CANDIDATE_CHARS;
  }

  override async rerank(
    query: string,
    candidates: readonly RerankCandidate[],
  ): Promise<RerankResult[]> {
    this.validateCandidates(candidates);
    if (candidates.length === 0) {
      return []; // 契约 1：空候选集一次 chat 都不发
    }

    const head = candidates.slice(0, this.maxCandidates);
    const messages: ChatMessage[] = [
      { role: 'system', content: `${this.promptTemplate}\n\n${OUTPUT_FORMAT_HINT}` },
      { role: 'user', content: buildUserPrompt(query, head, this.maxCandidateChars) },
    ];

    const response = await this.llm.chat(messages);
    const scores = toScoreMap(parseRanking(response.content), head);

    // 没被打分的候选（超出 maxCandidates / 模型漏掉的）记 0 分，但仍留在结果里（契约 2）
    return this.toRanked(
      candidates,
      candidates.map((candidate) => scores.get(candidate.id) ?? 0),
    );
  }
}

// ---------------------------------------------------------------------------
// 纯函数：拼 prompt / 抽 JSON / 转分数（都单独导出，方便单测直接打）
// ---------------------------------------------------------------------------

export function buildUserPrompt(
  query: string,
  head: readonly RerankCandidate[],
  maxChars = DEFAULT_MAX_CANDIDATE_CHARS,
): string {
  const blocks = head.map((candidate, index) => {
    const text =
      candidate.text.length > maxChars ? `${candidate.text.slice(0, maxChars)}…` : candidate.text;
    return `[${index + 1}] id=${candidate.id}\n${text}`;
  });
  return `问题：${query}\n\n候选片段（共 ${head.length} 个）：\n\n${blocks.join('\n\n')}`;
}

/** 从 LLM 回答里抠出 JSON 主体：剥 markdown 围栏，再取第一个 `{`/`[` 到最后一个 `}`/`]` */
export function extractJsonBody(content: string): string {
  const trimmed = content.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const body = (fenced?.[1] ?? trimmed).trim();

  const starts = [body.indexOf('{'), body.indexOf('[')].filter((index) => index !== -1);
  if (starts.length === 0) {
    return body;
  }
  const start = Math.min(...starts);
  const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
  return end > start ? body.slice(start, end + 1) : body;
}

/** 解析并 zod 校验；形状不对 / 不是 JSON 一律抛 LibsError（带原始回答片段） */
export function parseRanking(content: string): Array<{ id: string; score: number }> {
  let raw: unknown;
  try {
    raw = JSON.parse(extractJsonBody(content));
  } catch (cause) {
    throw new LibsError(`LLM rerank 输出不是合法 JSON：${preview(content)}`, { cause });
  }
  const result = RankingSchema.safeParse(raw);
  if (!result.success) {
    throw new LibsError(
      `LLM rerank 输出不符合格式（需要 {"ranking":[{"id","score"}]}）：${preview(content)}`,
    );
  }
  return Array.isArray(result.data) ? result.data : result.data.ranking;
}

/** id → 归一化分数；幻觉 id 忽略、重复取第一次；一个有效分数都没有 → 抛错（让课 4 去 fallback） */
export function toScoreMap(
  items: readonly { id: string; score: number }[],
  head: readonly RerankCandidate[],
): Map<string, number> {
  const known = new Set(head.map((candidate) => candidate.id));
  const scores = new Map<string, number>();
  for (const item of items) {
    if (!known.has(item.id) || scores.has(item.id)) {
      continue;
    }
    scores.set(item.id, clamp01(item.score / 10)); // 0–10 → [0,1]
  }
  if (scores.size === 0) {
    throw new LibsError('LLM rerank 没有给出任何有效候选的分数（id 都对不上）');
  }
  return scores;
}

function preview(content: string): string {
  const oneLine = content.replace(/\s+/g, ' ').trim();
  return oneLine.length > 200 ? `${oneLine.slice(0, 200)}…` : oneLine;
}
