/**
 * FakeVisionLLM（测试夹具）
 *
 * 为什么要它：Vision LLM 是**按图片计费**的（每张图一次多模态请求），
 * 单测绝不允许真调。这里给一个「要么固定回答、要么抛错、要么按内容决定」的替身，
 * 同时记下每次调用（断言「到底传了几张图 / text part 是 prompt 模板」）。
 */
import type { ChatResponse } from '@/libs/llm/base_llm';
import {
  BaseVisionLLM,
  type VisionCaptionOptions,
  type VisionImagePart,
  type VisionMessage,
} from '@/libs/vision/base_vision_llm';

export type FakeVisionResponder =
  | string
  | Error
  | ((messages: readonly VisionMessage[]) => string | Error | Promise<string>);

export class FakeVisionLLM extends BaseVisionLLM {
  readonly provider = 'fake-vision';
  readonly model = 'fake-vision-model';

  /** 每次 caption() 的入参 */
  readonly calls: (readonly VisionMessage[])[] = [];

  constructor(private readonly responder: FakeVisionResponder) {
    super();
  }

  override async caption(
    messages: readonly VisionMessage[],
    _options?: VisionCaptionOptions,
  ): Promise<ChatResponse> {
    this.calls.push(messages);
    const produced =
      typeof this.responder === 'function' ? await this.responder(messages) : this.responder;
    if (produced instanceof Error) {
      throw produced;
    }
    return { content: produced, model: this.model };
  }

  /** 最近一次调用里用户发的文本（prompt 渲染结果） */
  get lastText(): string {
    return (this.calls.at(-1) ?? []).map((message) => message.text).join('\n');
  }

  /** 最近一次调用里带的图片 */
  get lastImages(): readonly VisionImagePart[] {
    return (this.calls.at(-1) ?? []).flatMap((message) => message.images ?? []);
  }
}
