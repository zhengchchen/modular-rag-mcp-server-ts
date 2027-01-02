/**
 * 课 7 切片 5 · LlmJudgeEvaluator（DEV_SPEC H1 L3033 的 **TS 替代品**）
 *
 * 原 spec 的 H1 是「封装 Ragas 框架」（Python 生态：Faithfulness / Answer Relevancy /
 * Context Precision）。TS 没有等价物 → `LEARNING_PLAN §4` 定的路线是**自研指标 + LLM-as-judge**，
 * 所以我们只依赖已有的 `BaseLLM`（课 2 B1），不引第三方评估框架。
 *
 * ── 只做 `context_precision`，并且写清为什么不做别的 ────────────────────────
 *  - **context_precision**（无参考、只看「问题 + 召回片段」）：
 *    每条样本把「问题 + k 个片段」丢给 LLM 逐条判相关 / 不相关，分值 = 相关数 / k，
 *    再对全样本取平均。它回答的是「**召回的片段里有多少是真有用的**」——
 *    和 hit_rate / MRR 互补：那两个只看「对不对」，这个看「有没有噪音」。
 *  - **不做 faithfulness / answer_relevancy**：它们要评「**生成的答案**」，
 *    而本仓库这条检索链路只返回片段、不生成回答（课 5 的 MCP 响应是拼接引用，不是 LLM 生成）。
 *    没有答案就没法评答案 —— 与其编一个「答案」再评它，不如老实不做。
 *
 * ── 纪律（与课 2 的 LLMReranker 同一套）────────────────────────────────────
 *  1. **一条样本一次 chat**（把所有片段编好号一次送）→ 省 token、省延迟；
 *  2. 片段文本截断（`maxChunkChars`，默认 500）→ 一条长 chunk 不该顶爆 prompt；
 *  3. 输出**不可信**：`extractJsonBody` 抠 JSON + zod 校验；
 *     **漏评的 index 当「不相关」、幻觉 index 忽略**；
 *  4. 解析失败 → 抛 `LibsError`（**不静默给 0 分**：0 分是「评出来不相关」，解析失败是「没评成」）；
 *  5. 没有片段可评（`retrievedIds: []`）→ 直接 0 分、**一次 LLM 都不调**（一分钱不该花）。
 *
 * 输出格式说明写在代码里（`OUTPUT_FORMAT_HINT`），prompt 模板只负责「怎么判断相关性」——
 * 以后改模板不会破坏解析（同 LLMReranker 的做法）。
 */
import { z } from 'zod';

import { renderPrompt } from '@/ingestion/transform/prompt_template';
import { LibsError } from '@/libs/errors';
import {
  BaseEvaluator,
  type EvalCase,
  type EvalOptions,
  type EvalReport,
  type MetricDetail,
} from '@/libs/evaluator/base_evaluator';
import { extractJsonBody, preview } from '@/libs/json_output';
import type { BaseLLM } from '@/libs/llm/base_llm';

/** 本后端唯一支持的指标 */
export const CONTEXT_PRECISION_METRIC = 'context_precision';
export const SUPPORTED_LLM_JUDGE_METRICS = [CONTEXT_PRECISION_METRIC] as const;

/** 单条片段进 prompt 的最大字符数 */
export const DEFAULT_MAX_CHUNK_CHARS = 500;

/** prompt 文件 `config/prompts/context_judge.txt` */
export const CONTEXT_JUDGE_PROMPT_PATH = 'config/prompts/context_judge.txt';

/** 文件读不到时的兜底模板（必须含 `{text}` 占位符，由 `renderPrompt` 渲染） */
export const DEFAULT_CONTEXT_JUDGE_PROMPT = [
  '你是检索质量评估员。下面给你一个「问题」和若干「候选片段」（已编号）。',
  '请逐条判断每个片段是否**能直接回答或明显有助于回答**这个问题。',
  '判断要严格：只是话题沾边、但没有实质帮助的，算不相关。',
  '',
  '{text}',
].join('\n');

const OUTPUT_FORMAT_HINT = [
  '【输出格式】只输出一个 JSON 对象，不要解释、不要 markdown 代码围栏：',
  '{"judgments":[{"index":1,"relevant":true},{"index":2,"relevant":false}]}',
  'index 从 1 开始，对应上面片段的编号；每个片段都要给出一条判定。',
].join('\n');

const JudgementSchema = z.object({ index: z.number().int(), relevant: z.boolean() });
const JudgmentsSchema = z.union([
  z.object({ judgments: z.array(JudgementSchema) }),
  z.array(JudgementSchema),
]);

export interface LlmJudgeEvaluatorOptions {
  readonly llm: BaseLLM;
  /** prompt 模板（必须含 `{text}`；工厂从 `config/prompts/context_judge.txt` 读） */
  readonly promptTemplate: string;
  /** 要算的指标（只支持 `context_precision`，不传 = 全支持） */
  readonly metrics?: readonly string[];
  readonly maxChunkChars?: number;
}

/** 不支持的指标名一律抛错（不静默跳过 —— 否则你以为评了 faithfulness） */
function normalizeMetrics(requested: readonly string[] | undefined): readonly string[] {
  if (requested === undefined || requested.length === 0) {
    return [...SUPPORTED_LLM_JUDGE_METRICS];
  }
  const unique = [...new Set(requested)];
  const unsupported = unique.filter(
    (name) => !SUPPORTED_LLM_JUDGE_METRICS.includes(name as (typeof SUPPORTED_LLM_JUDGE_METRICS)[number]),
  );
  if (unsupported.length > 0) {
    throw new LibsError(
      `LlmJudgeEvaluator 不支持这些指标：${unsupported.join(', ')}；支持：${SUPPORTED_LLM_JUDGE_METRICS.join(', ')}` +
        '（hit_rate / mrr / ndcg 属 custom_metrics 后端；faithfulness 需要「生成答案」，本链路不生成答案）',
    );
  }
  return unique;
}

/** 截断片段文本（尾巴用省略号，别让模型以为句子就这么断的） */
function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/** 从 LLM 回答里解析 `judgments`；格式不符 → 抛 LibsError（带原文预览） */
export function parseJudgments(content: string): { index: number; relevant: boolean }[] {
  let raw: unknown;
  try {
    raw = JSON.parse(extractJsonBody(content)) as unknown;
  } catch (cause) {
    throw new LibsError(`LLM 判定输出不是合法 JSON：${preview(content)}`, { cause });
  }
  const result = JudgmentsSchema.safeParse(raw);
  if (!result.success) {
    throw new LibsError(
      `LLM 判定输出不符合格式（需要 {"judgments":[{"index","relevant"}]}）：${preview(content)}`,
    );
  }
  return Array.isArray(result.data) ? result.data : result.data.judgments;
}

export class LlmJudgeEvaluator extends BaseEvaluator {
  readonly backend = 'llm_judge';

  private readonly llm: BaseLLM;
  private readonly promptTemplate: string;
  private readonly metrics: readonly string[];
  private readonly maxChunkChars: number;

  constructor(options: LlmJudgeEvaluatorOptions) {
    super();
    if (options.promptTemplate.trim() === '') {
      throw new LibsError(
        `LlmJudgeEvaluator 需要非空的 prompt 模板（${CONTEXT_JUDGE_PROMPT_PATH} 或 deps.promptTemplate）`,
      );
    }
    this.llm = options.llm;
    this.promptTemplate = options.promptTemplate;
    this.metrics = normalizeMetrics(options.metrics); // 构造期 fail-fast
    this.maxChunkChars = options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  }

  override async evaluate(
    cases: readonly EvalCase[],
    options: EvalOptions = {},
  ): Promise<EvalReport> {
    this.validateCases(cases);

    const metrics = normalizeMetrics(options.metrics ?? this.metrics);

    const details: MetricDetail[] = [];
    for (const [index, item] of cases.entries()) {
      details.push({ query: item.query, value: await this.scoreCase(item, index) });
    }

    const total = details.reduce((sum, detail) => sum + detail.value, 0);
    return {
      backend: this.backend,
      caseCount: cases.length,
      metrics: metrics.map((metric) => ({
        metric,
        value: total / details.length,
        details,
      })),
    };
  }

  /** 一条样本：把「问题 + 编号片段」送去判定，返回 relevant / count */
  private async scoreCase(item: EvalCase, index: number): Promise<number> {
    const count = item.retrievedIds.length;
    if (count === 0) {
      return 0; // 没有片段可评：0 分，且一次 LLM 都不调
    }
    const texts = item.retrievedTexts;
    if (texts === undefined) {
      throw new LibsError(
        `第 ${index} 条样本（query="${item.query}"）缺少 retrievedTexts：` +
          'LLM 判定必须看 chunk 正文（EvalRunner 会把检索结果的 text 一并发过来）',
      );
    }
    if (texts.length !== count) {
      throw new LibsError(
        `第 ${index} 条样本：retrievedTexts 数量不一致（retrievedIds ${count} 条 / retrievedTexts ${texts.length} 条）`,
      );
    }

    const payload = [
      `问题：${item.query}`,
      '',
      '候选片段：',
      ...texts.map((text, position) => `[${position + 1}] ${truncate(text, this.maxChunkChars)}`),
    ].join('\n');
    const prompt = `${renderPrompt(this.promptTemplate, payload)}\n\n${OUTPUT_FORMAT_HINT}`;

    const response = await this.llm.chat([{ role: 'user', content: prompt }]);
    const judgments = parseJudgments(response.content);

    // 幻觉 index（越界）忽略；漏评的 index 天然不在集合里 = 判为不相关
    const relevant = new Set<number>();
    for (const judgment of judgments) {
      if (judgment.relevant && judgment.index >= 1 && judgment.index <= count) {
        relevant.add(judgment.index);
      }
    }
    return relevant.size / count;
  }
}
