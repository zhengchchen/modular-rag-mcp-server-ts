/**
 * B1 · LLM 抽象接口（DEV_SPEC 3.3.2 / B1）
 *
 * 为什么需要这一层：
 *   不同 LLM 供应商的认证、端点、参数名全都不一样（OpenAI 用 Bearer + body.model；
 *   Azure 用 api-key + api-version + URL 里的 deployment；Ollama 走本地 /api/chat）。
 *   业务代码（pipeline / reranker / 课 6 的 LLM-as-judge）不应该知道这些差异，
 *   它只问一个问题：「给我 messages，给我回答」。
 *
 * 设计取舍：
 *  1. 用 abstract class 而不是纯 interface：
 *     - 抽象类可以承载「身份字段（provider / model）+ 将来可共享的实现（配置校验、默认值、重试）」；
 *     - TS 是结构化类型，测试里的 FakeLLM 只要形状对就兼容，两者的好处都拿到。
 *  2. messages 用 readonly 数组：契约上承诺「实现不许改调用方传进来的数据」。
 *  3. usage 可选：不能逼所有后端都吐 token 用量（Ollama 某些模型就没有），
 *     否则实现只能硬编 0 —— 那是造假数据。
 */
export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  readonly role: ChatRole;
  readonly content: string;
}

/**
 * 调用级可覆写参数；不传就用 settings.llm 里的 temperature / max_tokens。
 *
 * 命名约定：字段名与 config/settings.yaml（DEV_SPEC 3.3.5）保持一致，用 snake_case ——
 * 同一个概念不出现两个名字，实现里写 `options?.max_tokens ?? cfg.max_tokens` 才对得上。
 * （函数名、局部变量仍然用 camelCase，这是 TS 惯例。）
 */
export interface ChatOptions {
  readonly temperature?: number;
  readonly max_tokens?: number;
  readonly stop?: readonly string[];
}

export interface ChatUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
}

export interface ChatResponse {
  /** 模型回答正文 */
  readonly content: string;
  /** 实际回答的模型名（Azure 下是 deployment 名） */
  readonly model: string;
  readonly usage?: ChatUsage;
}

export abstract class BaseLLM {
  /** provider 身份：'openai' | 'azure' | 'deepseek' | 'ollama'（日志 / trace 用来区分后端） */
  abstract readonly provider: string;

  /** 当前模型名（Azure 下是 deployment 名） */
  abstract readonly model: string;

  /**
   * 对话补全：传入完整消息列表，返回一条回答。
   * 实现负责把 ChatMessage 翻译成各自协议，并把错误包成带 provider 信息的可读错误。
   */
  abstract chat(
    messages: readonly ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse>;
}
