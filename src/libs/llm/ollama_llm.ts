/**
 * B7.2 · Ollama LLM（本地后端）
 *
 * 为什么单独写一份、不复用 OpenAICompatibleLLM：
 *  Ollama 讲的是自己的一套 HTTP API（`/api/chat`），跟 OpenAI 的差别不只是 baseURL：
 *   - 不需要 api_key（本地服务）
 *   - 参数名不同：OpenAI 的 `max_tokens` 在 Ollama 里是 `options.num_predict`
 *   - 响应结构不同：`message.content` + `prompt_eval_count` / `eval_count`
 *   - 本地模型可能"冷启动"很慢 → 需要超时保护
 *
 * 实现上不引第三方 SDK，直接用 Node 24 自带的 `fetch`（少一个依赖、行为可控），
 * 并把 fetch / 超时做成可注入参数，测试就能在毫秒级跑完。
 */
import { z } from 'zod';

import { ProviderCallError } from '@/libs/errors';
import type { FetchLike } from '@/libs/fetch';
import {
  BaseLLM,
  type ChatMessage,
  type ChatOptions,
  type ChatResponse,
} from '@/libs/llm/base_llm';
import type { LlmSettings } from '@/libs/llm/llm_factory';
import {
  OLLAMA_DEFAULT_TIMEOUT_MS,
  postOllamaJson,
  resolveOllamaBaseURL,
  type OllamaEndpoint,
} from '@/libs/ollama_http';

// 默认地址 / 超时 / HTTP 错误翻译都在 ollama_http.ts（与 Ollama Embedding 共用一份）
export { OLLAMA_DEFAULT_BASE_URL, OLLAMA_DEFAULT_TIMEOUT_MS } from '@/libs/ollama_http';

export interface OllamaLLMOptions {
  /** 测试注入 stub fetch；生产不传（用全局 fetch） */
  readonly fetch?: FetchLike;
  /** 覆盖超时（毫秒），测试里可以给 10ms 验证超时路径 */
  readonly timeout_ms?: number;
}

/** /api/chat 的响应形状：只校验我们真正用到的字段，多余字段忽略 */
const OllamaChatResponseSchema = z.object({
  model: z.string().optional(),
  message: z.object({ content: z.string() }),
  prompt_eval_count: z.number().optional(),
  eval_count: z.number().optional(),
});

export class OllamaLLM extends BaseLLM {
  readonly provider = 'ollama';
  readonly model: string;

  private readonly cfg: LlmSettings;
  private readonly endpoint: OllamaEndpoint;

  constructor(cfg: LlmSettings, options: OllamaLLMOptions = {}) {
    super();
    this.model = cfg.model;
    this.cfg = cfg;
    this.endpoint = {
      provider: this.provider,
      baseURL: resolveOllamaBaseURL(cfg.base_url), // 去尾斜杠，避免拼出 //api/chat
      fetchImpl: options.fetch ?? globalThis.fetch,
      timeoutMs: options.timeout_ms ?? OLLAMA_DEFAULT_TIMEOUT_MS,
    };
  }

  async chat(messages: readonly ChatMessage[], options?: ChatOptions): Promise<ChatResponse> {
    const body = {
      model: this.model,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      // 非流式：本项目一次要完整回答（流式留给以后）
      stream: false,
      // 思考型模型（qwen3 / deepseek-r1）默认「先想再答」，实测 qwen3:32b 开思考 25s vs 关 2s。
      // 注意它在**顶层**（不是 options 里）；没配就不发这个键 → 非思考型模型行为不变。
      ...(this.cfg.think === undefined ? {} : { think: this.cfg.think }),
      options: {
        // 注意参数名与 OpenAI 不同：max_tokens → num_predict
        temperature: options?.temperature ?? this.cfg.temperature,
        num_predict: options?.max_tokens ?? this.cfg.max_tokens,
        ...(options?.stop === undefined ? {} : { stop: [...options.stop] }),
      },
    };

    // 连接失败 / 超时 / HTTP 错误 / 非 JSON 的统一翻译在 ollama_http.ts（与 Embedding 共用）
    const payload = await postOllamaJson(this.endpoint, '/api/chat', body);

    const parsed = OllamaChatResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ProviderCallError(
        this.provider,
        '响应格式不符合 /api/chat 契约（缺少 message.content）',
      );
    }

    const data = parsed.data;
    // 两个计数都在才给 usage（只有一半的数据不可信，不伪造 0）
    const usage =
      data.prompt_eval_count !== undefined && data.eval_count !== undefined
        ? { promptTokens: data.prompt_eval_count, completionTokens: data.eval_count }
        : undefined;

    return {
      content: data.message.content,
      model: data.model ?? this.model,
      ...(usage === undefined ? {} : { usage }),
    };
  }
}

export function createOllamaLLM(cfg: LlmSettings, options: OllamaLLMOptions = {}): OllamaLLM {
  return new OllamaLLM(cfg, options);
}
