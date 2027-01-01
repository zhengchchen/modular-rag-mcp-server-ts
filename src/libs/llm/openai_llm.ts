/**
 * B7.1 · OpenAI-Compatible LLM 实现（OpenAI / DeepSeek 共用同一份逻辑）
 *
 * 为什么一个类能覆盖多家：
 *   OpenAI、DeepSeek（以及大量第三方）都实现了同一套 `/chat/completions` 协议，
 *   差别只有 **baseURL**、**api_key** 和 **model 名**。所以把差异做成构造参数
 *   （provider 名字 + 默认 baseURL），逻辑只写一遍。
 *   Azure 不一样（用 deployment 拼 URL + `api-key` 头 + `api-version`），单独一个类。
 *
 * 三个关键点：
 *  1. **构造期 fail-fast**：缺 api_key 立刻抛 ProviderConfigError（不要等到发请求才炸）。
 *  2. **fetch 可注入**：`new OpenAI({ fetch })` 是 SDK 官方支持的开关，
 *     测试注入 stub fetch 就能断言「请求长什么样」，完全不打网络。
 *  3. **错误脱敏**：API key 绝不出现在错误消息里（B7.2 验收要求「不泄露敏感配置」）。
 */
import OpenAI from 'openai';

import {
  describeProviderError,
  ProviderCallError,
  ProviderConfigError,
  statusOfError,
} from '@/libs/errors';
import type { FetchLike } from '@/libs/fetch';
import {
  BaseLLM,
  type ChatMessage,
  type ChatOptions,
  type ChatResponse,
} from '@/libs/llm/base_llm';
import type { LlmSettings } from '@/libs/llm/llm_factory';

export interface OpenAICompatibleOptions {
  /** provider 名字（'openai' | 'deepseek' | 'azure' | ...），进实例身份字段与错误消息 */
  readonly provider: string;
  /** 不传 client 时用：配置里没写 base_url 就用它 */
  readonly defaultBaseURL?: string;
  /**
   * 注入现成客户端：Azure 走这条（`AzureOpenAI` 继承自 `OpenAI`，接口兼容）。
   * 这样「URL 拼法 / 认证头」的差异交给各自的 creator，chat() 映射逻辑只写一份。
   */
  readonly client?: OpenAI;
  /** 测试注入；生产不传（用全局 fetch） */
  readonly fetch?: FetchLike;
}

/** 状态码取出 + 敏感信息脱敏：两个小工具已抽到 errors.ts，LLM 与 Embedding 共用 */

export class OpenAICompatibleLLM extends BaseLLM {
  readonly provider: string;
  readonly model: string;

  private readonly cfg: LlmSettings;
  private readonly apiKey: string;
  private readonly client: OpenAI;

  constructor(cfg: LlmSettings, options: OpenAICompatibleOptions) {
    super();

    const apiKey = cfg.api_key ?? '';
    if (apiKey.trim() === '') {
      throw new ProviderConfigError(options.provider, ['api_key']);
    }

    this.provider = options.provider;
    this.model = cfg.model;
    this.cfg = cfg;
    this.apiKey = apiKey;

    this.client =
      options.client ??
      new OpenAI({
        apiKey,
        baseURL: cfg.base_url ?? options.defaultBaseURL,
        // maxRetries: 0 —— DEV_SPEC 3.3.2 明确「统一的重试/限流中间层本项目暂不实现」，
        // 工厂不做隐式重试：失败就把错误抛给上层（课 4 的 reranker fallback 会处理降级）。
        maxRetries: 0,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      });
  }

  async chat(messages: readonly ChatMessage[], options?: ChatOptions): Promise<ChatResponse> {
    try {
      const completion = await this.client.chat.completions.create({
        model: this.model,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        // 调用级参数优先，否则用配置里的默认值（命名与 settings.yaml 保持一致）
        temperature: options?.temperature ?? this.cfg.temperature,
        max_tokens: options?.max_tokens ?? this.cfg.max_tokens,
        ...(options?.stop === undefined ? {} : { stop: [...options.stop] }),
      });

      const choice = completion.choices[0];
      const content = choice?.message?.content ?? '';

      return {
        content,
        // 有些兼容实现不回 model 字段 → 退回我们配置里的名字
        model: completion.model ?? this.model,
        ...(completion.usage === undefined
          ? {}
          : {
              usage: {
                promptTokens: completion.usage.prompt_tokens,
                completionTokens: completion.usage.completion_tokens,
              },
            }),
      };
    } catch (error) {
      throw new ProviderCallError(
        this.provider,
        describeProviderError(error, this.apiKey),
        statusOfError(error),
        { cause: error },
      );
    }
  }
}

export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export interface OpenAICompatibleLLMOptions {
  readonly fetch?: FetchLike;
}

/** OpenAI 官方：默认 baseURL 由 SDK 提供，这里显式写出来便于阅读与断言 */
export function createOpenAILLM(
  cfg: LlmSettings,
  options: OpenAICompatibleLLMOptions = {},
): OpenAICompatibleLLM {
  return new OpenAICompatibleLLM(cfg, {
    provider: 'openai',
    defaultBaseURL: OPENAI_DEFAULT_BASE_URL,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}
