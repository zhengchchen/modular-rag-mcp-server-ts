/**
 * 课 3 · OpenAI 兼容 Vision 实现（GPT-4o / GPT-4o-mini 等）
 *
 * 多模态请求的关键差别只有一处：`content` 从字符串变成**parts 数组**，
 * 图片用 `image_url` 的 **data URI** 内联（`data:image/png;base64,...`）。
 * 其余（认证头、baseURL、错误脱敏）与 OpenAICompatibleLLM 完全一致，直接复用 errors.ts 的工具。
 *
 * 两条刻意的约束：
 *  - **不传 temperature**：多个视觉模型对 temperature≠默认值会直接 400；
 *  - **maxRetries: 0**：与普通 LLM 一致，不隐式重试（重试策略是上层的事）。
 */
import OpenAI from 'openai';

import {
  describeProviderError,
  ProviderCallError,
  ProviderConfigError,
  statusOfError,
} from '@/libs/errors';
import type { FetchLike } from '@/libs/fetch';
import type { ChatResponse } from '@/libs/llm/base_llm';
import {
  BaseVisionLLM,
  type VisionCaptionOptions,
  type VisionMessage,
} from '@/libs/vision/base_vision_llm';
import type { VisionSettings } from '@/libs/vision/vision_factory';

export const OPENAI_VISION_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export interface OpenAIVisionOptions {
  /** 覆盖 cfg.provider（做错误消息里的身份名） */
  readonly provider?: string;
  readonly defaultBaseURL?: string;
  /** 注入现成客户端（Azure 兼容网关 / 测试） */
  readonly client?: OpenAI;
  /** 测试注入；生产不传 */
  readonly fetch?: FetchLike;
}

export class OpenAIVisionLLM extends BaseVisionLLM {
  readonly provider: string;
  readonly model: string;

  private readonly cfg: VisionSettings;
  private readonly apiKey: string;
  private readonly client: OpenAI;

  constructor(cfg: VisionSettings, options: OpenAIVisionOptions = {}) {
    super();

    const apiKey = cfg.api_key ?? '';
    if (apiKey.trim() === '') {
      throw new ProviderConfigError(options.provider ?? cfg.provider, ['api_key']);
    }

    this.provider = options.provider ?? cfg.provider;
    this.model = cfg.model;
    this.cfg = cfg;
    this.apiKey = apiKey;

    this.client =
      options.client ??
      new OpenAI({
        apiKey,
        baseURL: cfg.base_url ?? options.defaultBaseURL,
        maxRetries: 0,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      });
  }

  async caption(
    messages: readonly VisionMessage[],
    options: VisionCaptionOptions = {},
  ): Promise<ChatResponse> {
    try {
      const completion = await this.client.chat.completions.create({
        model: this.model,
        messages: messages.map(toOpenAIMessage),
        max_tokens: options.max_tokens ?? this.cfg.max_tokens,
      });

      const content = completion.choices[0]?.message?.content ?? '';
      return {
        content,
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

/**
 * 把 VisionMessage 翻成 OpenAI 的消息形状。
 * system 消息保持**字符串** content（不是所有兼容网关都接受 system 的 parts 数组）；
 * 只有 user 消息才拼 text + image_url 的 parts。
 */
function toOpenAIMessage(message: VisionMessage): OpenAI.Chat.Completions.ChatCompletionMessageParam {
  if (message.role === 'system') {
    return { role: 'system', content: message.text };
  }

  const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [];
  if (message.text.trim() !== '') {
    parts.push({ type: 'text', text: message.text });
  }
  for (const image of message.images ?? []) {
    parts.push({
      type: 'image_url',
      image_url: { url: `data:${image.mimeType};base64,${image.dataBase64}` },
    });
  }
  return { role: 'user', content: parts };
}

/** OpenAI 官方实现（默认 baseURL 显式写出来，便于阅读与断言） */
export function createOpenAIVisionLLM(
  cfg: VisionSettings,
  options: { readonly fetch?: FetchLike } = {},
): OpenAIVisionLLM {
  return new OpenAIVisionLLM(cfg, {
    provider: 'openai',
    defaultBaseURL: OPENAI_VISION_DEFAULT_BASE_URL,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}
