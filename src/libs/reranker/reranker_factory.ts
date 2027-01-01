/**
 * B5 · Reranker 工厂（配置驱动选型，DEV_SPEC 3.3.x Rerank Backend / B5）
 *
 * 用法（课 4 的 CoreReranker 里就这一行）：
 *   const reranker = await createReranker(settings.rerank, { llm });
 *
 * 与其他 5 个工厂的两处不同（都要写进 ADR）：
 *  1. 选型键是 **`cfg.backend`**（不是 provider，也不是 splitter）—— 与 `settings.rerank.backend` 同名；
 *  2. **跨段依赖**：`llm` 后端需要 `settings.llm` 造出来的 `BaseLLM` 实例，还要读
 *     `config/prompts/rerank.txt`。而 `ProviderRegistry` 的 creator 只吃一个参数，
 *     所以注册表的配置类型不是 `cfg`，而是**上下文对象** `RerankerContext = { cfg, llm, promptTemplate, scorer }`。
 *
 * 三个后端全部注册（枚举里的 none / cross_encoder / llm 与注册表一致）；
 * 未知 backend 仍然抛 `UnsupportedProviderError`，不静默回退。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Settings } from '@/core/settings';
import { LibsError } from '@/libs/errors';
import type { BaseLLM } from '@/libs/llm/base_llm';
import { ProviderRegistry } from '@/libs/provider_registry';
import type { BaseReranker } from '@/libs/reranker/base_reranker';
import {
  CrossEncoderReranker,
  type CrossEncoderDtype,
  type CrossEncoderScorer,
} from '@/libs/reranker/cross_encoder_reranker';
import { LLMReranker } from '@/libs/reranker/llm_reranker';
import { NoneReranker } from '@/libs/reranker/none_reranker';

/** Reranker 配置段（由 core/settings 的 zod schema 推导） */
export type RerankerSettings = Settings['rerank'];

/** 注册表的「配置」是个上下文对象：rerank 段 + 跨段依赖 */
export interface RerankerContext {
  readonly cfg: RerankerSettings;
  readonly llm?: BaseLLM;
  readonly promptTemplate: string;
  readonly scorer?: CrossEncoderScorer;
  readonly endpoint?: string;
  readonly localModelPath?: string;
  readonly dtype?: CrossEncoderDtype;
}

/** 调用方注入的依赖（测试用 Fake，生产可只传 llm） */
export interface RerankerDeps {
  readonly llm?: BaseLLM;
  /** 不传就读 `config/prompts/rerank.txt`（仅 llm 后端需要） */
  readonly prompt?: string;
  /** 测试注入 cross-encoder 打分函数 */
  readonly scorer?: CrossEncoderScorer;
  /** cross-encoder 模型镜像地址（如 https://hf-mirror.com）；不传则看 env.HF_ENDPOINT */
  readonly endpoint?: string;
  /** cross-encoder 本地权重目录（离线用，设了就不联网） */
  readonly localModelPath?: string;
  /** cross-encoder onnx 精度：默认 'q8'（~23MB），'fp32' 为 ~90MB */
  readonly dtype?: CrossEncoderDtype;
}

export const DEFAULT_RERANK_PROMPT_PATH = resolve(process.cwd(), 'config/prompts/rerank.txt');

export function createRerankerRegistry(): ProviderRegistry<RerankerContext, BaseReranker> {
  return new ProviderRegistry<RerankerContext, BaseReranker>('Reranker');
}

export const defaultRerankerRegistry = createRerankerRegistry()
  .register('none', () => new NoneReranker())
  .register('llm', (ctx) => buildLLMReranker(ctx))
  .register('cross_encoder', (ctx) => buildCrossEncoderReranker(ctx));

function buildLLMReranker(ctx: RerankerContext): LLMReranker {
  if (ctx.llm === undefined) {
    throw new LibsError(
      'rerank.backend=llm 需要 LLM 实例：请用 createReranker(settings.rerank, { llm }) 传入（由 settings.llm 造出来的那个）',
    );
  }
  return new LLMReranker({ llm: ctx.llm, promptTemplate: ctx.promptTemplate });
}

function buildCrossEncoderReranker(ctx: RerankerContext): CrossEncoderReranker {
  return new CrossEncoderReranker({
    model: ctx.cfg.model,
    scorer: ctx.scorer,
    endpoint: ctx.endpoint,
    localModelPath: ctx.localModelPath,
    dtype: ctx.dtype,
  });
}

function loadPromptTemplate(): string {
  try {
    return readFileSync(DEFAULT_RERANK_PROMPT_PATH, 'utf8');
  } catch (cause) {
    throw new LibsError(`无法读取 rerank prompt 模板：${DEFAULT_RERANK_PROMPT_PATH}`, { cause });
  }
}

/**
 * 按 `cfg.backend` 造出一个 Reranker 实例。
 * @throws UnsupportedProviderError 该后端没注册（正常不会发生，三个都注册了）
 */
export async function createReranker(
  cfg: RerankerSettings,
  deps: RerankerDeps = {},
  registry: ProviderRegistry<RerankerContext, BaseReranker> = defaultRerankerRegistry,
): Promise<BaseReranker> {
  // prompt 模板只有 llm 后端需要：其它后端不去碰文件（部署环境不必存在该文件）
  const promptTemplate = deps.prompt ?? (cfg.backend === 'llm' ? loadPromptTemplate() : '');
  return await registry.create(cfg.backend, {
    cfg,
    llm: deps.llm,
    promptTemplate,
    scorer: deps.scorer,
    endpoint: deps.endpoint,
    localModelPath: deps.localModelPath,
    dtype: deps.dtype,
  });
}
