/**
 * FakeLLM（测试夹具）
 *
 * 为什么抽成夹具：C5 ChunkRefiner、C6 MetadataEnricher、C7 ImageCaptioner 都要
 * 「要么成功、要么抛错、要么返回垃圾」三种 LLM 来测降级。每个测试文件各写一个
 * Fake 会漂移（有的记录 calls、有的不记），抽出来一处维护。
 *
 * 用法：
 *   new FakeLLM('清理后的文本')                       // 固定回答
 *   new FakeLLM(new Error('余额不足'))                // 必然抛错 → 验降级
 *   new FakeLLM((messages) => ...)                    // 按输入决定回答
 */
import {
  BaseLLM,
  type ChatMessage,
  type ChatOptions,
  type ChatResponse,
} from '@/libs/llm/base_llm';

export type FakeLLMResponder =
  | string
  | Error
  | ((messages: readonly ChatMessage[], options?: ChatOptions) => string | Error | Promise<string>);

export class FakeLLM extends BaseLLM {
  readonly provider = 'fake';
  readonly model = 'fake-model';

  /** 每次 chat 的入参（断言「prompt 里确实带了 chunk 文本」用） */
  readonly calls: (readonly ChatMessage[])[] = [];

  constructor(private readonly responder: FakeLLMResponder) {
    super();
  }

  override async chat(
    messages: readonly ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse> {
    this.calls.push(messages);
    const produced =
      typeof this.responder === 'function'
        ? await this.responder(messages, options)
        : this.responder;
    if (produced instanceof Error) {
      throw produced;
    }
    return { content: produced, model: this.model };
  }

  /** 最近一次调用的 user 消息内容（大多数断言只需要这个） */
  get lastUserPrompt(): string {
    const last = this.calls.at(-1) ?? [];
    return last.filter((message) => message.role === 'user').map((m) => m.content).join('\n');
  }
}
