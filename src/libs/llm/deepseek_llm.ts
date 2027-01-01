/**
 * B7.1 · DeepSeek LLM（OpenAI-Compatible 的一个实例）
 *
 * DeepSeek 的 API 与 OpenAI 完全同构：
 *   base_url = https://api.deepseek.com
 *   Authorization: Bearer <DEEPSEEK_API_KEY>
 *   model = deepseek-chat（通用对话）/ deepseek-reasoner（推理）
 * 所以**不重复写逻辑**，只是给 OpenAICompatibleLLM 换一组默认参数。
 *
 * 这样做的收益：以后要接任何「OpenAI 兼容」的第三方（Moonshot、Qwen、vLLM 网关……），
 * 也只是再加一个这样的薄文件，而不是复制一遍 chat() 实现。
 */
import type { FetchLike } from '@/libs/fetch';
import type { OpenAICompatibleLLM } from '@/libs/llm/openai_llm';
import { OpenAICompatibleLLM as OpenAICompatibleLLMImpl } from '@/libs/llm/openai_llm';
import type { LlmSettings } from '@/libs/llm/llm_factory';

/** DeepSeek 官方 base_url（SDK 会拼成 https://api.deepseek.com/chat/completions） */
export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';

export interface DeepSeekLLMOptions {
  /** 测试注入 stub fetch；生产不传 */
  readonly fetch?: FetchLike;
}

export function createDeepSeekLLM(
  cfg: LlmSettings,
  options: DeepSeekLLMOptions = {},
): OpenAICompatibleLLM {
  return new OpenAICompatibleLLMImpl(cfg, {
    provider: 'deepseek',
    defaultBaseURL: DEEPSEEK_DEFAULT_BASE_URL,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}
