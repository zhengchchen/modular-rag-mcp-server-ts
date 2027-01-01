/**
 * 课 3 · BaseVisionLLM 抽象（对应 DEV_SPEC 的 `libs/llm/base_vision_llm.py`）
 *
 * 为什么不能复用 `BaseLLM`：普通 chat 的消息是「一串文本」，而多模态请求的 content
 * 是**parts 数组**（text part + image_url part，图片以 base64 data URI 内联）。
 * 硬塞进 ChatMessage 会让所有文本模型也带上一个用不到的字段（契约被污染），
 * 所以单独定一份「带图消息」的形状，共用 ChatResponse / ChatOptions 这两个结果类型。
 *
 * 与 BaseLLM 相同的三条约定：
 *  1. 业务层只知道「给消息（含图），拿描述」，不知道是哪家协议；
 *  2. 构造期 fail-fast（缺 api_key / 缺 model 立刻抛，不等发请求）；
 *  3. 错误消息必须脱敏（不带 api_key）—— 由实现负责。
 */
import type { ChatResponse } from '@/libs/llm/base_llm';

/** 一张图片：base64 内联（不传 URL —— 本地落盘的 PNG 没有公网地址） */
export interface VisionImagePart {
  /** MIME 类型（我们落盘的都是 PNG：image/png） */
  readonly mimeType: string;
  /** 图片字节的 base64（不带 `data:` 前缀，前缀由实现拼） */
  readonly dataBase64: string;
}

/** 一条多模态消息：一段文本 + 可选的若干张图 */
export interface VisionMessage {
  readonly role: 'system' | 'user';
  readonly text: string;
  readonly images?: readonly VisionImagePart[];
}

export interface VisionCaptionOptions {
  readonly max_tokens?: number;
}

export abstract class BaseVisionLLM {
  /** provider 身份：'openai'（日志 / trace 用来区分后端） */
  abstract readonly provider: string;

  /** 当前模型名 */
  abstract readonly model: string;

  /** 多模态补全：传入消息（含图片）→ 返回描述文本 */
  abstract caption(
    messages: readonly VisionMessage[],
    options?: VisionCaptionOptions,
  ): Promise<ChatResponse>;
}
