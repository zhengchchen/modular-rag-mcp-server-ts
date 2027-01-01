/**
 * B7.8 · Cross-Encoder Reranker（DEV_SPEC 3.3.x Rerank Backend 第 2 条）
 *
 * 它和 LLM reranker 的差别（面试必问）：
 *   - **逐对打分**：输入是 `[Query, Chunk]` 对，产出相关性分数 —— 语义更细，但没有生成能力；
 *   - 本地模型、无 token 费用、结果确定；代价是 CPU 时间 + 要下载模型权重（首次联网）；
 *   - DEV_SPEC 建议 CPU 上只对 Top-M（10~30）跑，并做超时回退 —— **超时/回退留给课 4 CoreReranker**（`Promise.race`）。
 *
 * 两条**实测/读源码**得来的关键结论：
 *  1. transformers.js 的 `pipeline('text-classification', ...)` **不支持成对输入**
 *     （源码 `src/pipelines/text-classification.js` 里只把 `texts` 交给 tokenizer，没有 text_pair 位），
 *     所以默认 scorer 必须用更底层的 `AutoTokenizer(text, { text_pair })` +
 *     `AutoModelForSequenceClassification`；`text_pair` 必须与 `text` **同形状**（数组对数组）。
 *  2. Python 生态的模型名 `cross-encoder/ms-marco-MiniLM-L-6-v2` 不能直接用 ——
 *     transformers.js 要 ONNX 权重，社区镜像叫 `Xenova/ms-marco-MiniLM-L-6-v2`。
 *     （本机无外网 → `fetch failed`，默认 scorer 的真实下载/推理未能在本机跑通，见 lesson）
 *
 * 测试策略：**注入 scorer**（`CrossEncoderScorer`），单测零模型、零网络；
 * 默认 scorer 只在第一次真正 `rerank()` 时才懒加载（构造/工厂阶段不碰模型）。
 */
import { LibsError } from '@/libs/errors';
import {
  BaseReranker,
  clamp01,
  type RerankCandidate,
  type RerankResult,
} from '@/libs/reranker/base_reranker';

/** 打分函数（注入点）：返回**原始 logit**（未归一化），归一化在 rerank 里做 */
export type CrossEncoderScorer = (query: string, texts: readonly string[]) => Promise<number[]>;

/** 默认模型：transformers.js 要 ONNX 仓库（Python 那套 `cross-encoder/...` 名字不适用） */
export const DEFAULT_CROSS_ENCODER_MODEL = 'Xenova/ms-marco-MiniLM-L-6-v2';

/** logit → 概率：[0,1]（cross-encoder 的原始输出是任意实数） */
export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export interface CrossEncoderRerankerOptions {
  readonly model?: string;
  /** 测试注入；不传则首次 rerank 时懒加载 transformers.js */
  readonly scorer?: CrossEncoderScorer;
}

export class CrossEncoderReranker extends BaseReranker {
  readonly backend = 'cross_encoder';
  readonly model: string;

  private readonly injectedScorer?: CrossEncoderScorer;
  /** 懒加载的默认 scorer（加载一次后缓存；失败不缓存，下次可重试） */
  private loading?: Promise<CrossEncoderScorer>;

  constructor(options: CrossEncoderRerankerOptions = {}) {
    super();
    this.model = options.model ?? DEFAULT_CROSS_ENCODER_MODEL;
    this.injectedScorer = options.scorer;
  }

  override async rerank(
    query: string,
    candidates: readonly RerankCandidate[],
  ): Promise<RerankResult[]> {
    this.validateCandidates(candidates);
    if (candidates.length === 0) {
      return []; // 契约 1：空候选集不加载模型、不打分
    }

    const scorer = await this.scorer();
    const logits = await scorer(
      query,
      candidates.map((candidate) => candidate.text),
    );
    if (logits.length !== candidates.length) {
      throw new LibsError(
        `cross-encoder 返回的分数条数（${logits.length}）与候选数（${candidates.length}）不一致`,
      );
    }

    return this.toRanked(
      candidates,
      logits.map((logit) => clamp01(sigmoid(logit))),
    );
  }

  private async scorer(): Promise<CrossEncoderScorer> {
    if (this.injectedScorer !== undefined) {
      return this.injectedScorer;
    }
    this.loading ??= this.loadDefaultScorer();
    try {
      return await this.loading;
    } catch (cause) {
      this.loading = undefined; // 失败不缓存：网络恢复后还能重试
      throw cause;
    }
  }

  /** 默认 scorer：懒加载 transformers.js（ONNX 权重首次会联网下载） */
  private async loadDefaultScorer(): Promise<CrossEncoderScorer> {
    try {
      const { AutoModelForSequenceClassification, AutoTokenizer } = await import(
        '@huggingface/transformers'
      );
      const tokenizer = (await AutoTokenizer.from_pretrained(
        this.model,
      )) as unknown as TokenizerLike;
      const model = (await AutoModelForSequenceClassification.from_pretrained(
        this.model,
      )) as unknown as ModelLike;

      return async (query, texts) => {
        // text_pair 必须与 text 同形状：text 是数组 → text_pair 也用数组
        const inputs = await tokenizer(
          texts.map(() => query),
          { text_pair: [...texts], padding: true, truncation: true },
        );
        const outputs = await model(inputs);
        return outputs.logits.tolist().map((row) => row[0] ?? 0);
      };
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new LibsError(
        `加载 cross-encoder 模型 "${this.model}" 失败（首次使用需联网下载 ONNX 权重）：${detail}`,
        { cause },
      );
    }
  }
}

/** transformers.js 生成出来的类型很松（JSDoc 推导），这里只声明我们真用到的那一小块 */
type TokenizerLike = (texts: string[], options: Record<string, unknown>) => Promise<unknown>;
type ModelLike = (inputs: unknown) => Promise<{ logits: { tolist(): number[][] } }>;
