/**
 * C7 · ImageCaptioner（DEV_SPEC C7 / 行 2531-2540；降级策略 行 1076-1078）
 *
 * 图片描述是最贵、最不可靠的一步（一张图一次多模态请求），但绝不能拖垮摄取。
 * 所以契约是两条：
 *  1. **启用**：chunk 有 `image_refs` → 读盘 → Vision LLM → caption 写进
 *     `metadata.image_captions`（按 image_id 索引），并**缝合进 chunk.text**
 *     （只有进正文，dense / sparse 才能检索到图片内容 —— spec 要的「搜文出图」）；
 *  2. **禁用 / 不可用 / 单图失败**：保留 `image_refs`，不写 caption，
 *     打上 `has_unprocessed_images: true`（未来可增量补描述）+ `image_caption_errors` 记原因。
 *
 * 三个容易做错的地方：
 *  - **无图的 chunk 一点都不碰**（不给每个 chunk 都塞 `has_unprocessed_images`）；
 *  - **单图失败不影响同块其他图**（逐图 try/catch，不是一个 chunk 一个 try）；
 *  - **caption 不重算 id / offset**（同 C5 的决策：身份锚在切分时，文本可以变）。
 */
import { readFile } from 'node:fs/promises';

import type { Settings } from '@/core/settings';
import type { TraceContext } from '@/core/trace/trace_context';
import { ImageRefSchema, type Chunk, type ImageRef } from '@/core/types';
import { BaseTransform } from '@/ingestion/transform/base_transform';
import {
  loadPromptTemplate,
  renderPrompt,
  TEXT_PLACEHOLDER,
} from '@/ingestion/transform/prompt_template';
import { LibsError } from '@/libs/errors';
import type { BaseVisionLLM } from '@/libs/vision/base_vision_llm';

export const DEFAULT_CAPTIONING_PROMPT_PATH = 'config/prompts/image_captioning.txt';

/** 文件读不到时的内置兜底模板（图片描述的文字输入是**图**，所以不强求 {text}） */
export const FALLBACK_CAPTIONING_PROMPT =
  '请用中文描述这张图片的核心信息，包括：图表类型、关键数据、结论。只输出描述本身，不要解释。';

export interface ImageCaptionerOptions {
  /** 对应 settings.ingestion.image_captioning.enabled */
  readonly enabled: boolean;
  /** enabled=true 时必填（工厂负责校验；手工构造时缺了会走降级分支） */
  readonly vision?: BaseVisionLLM;
  readonly promptTemplate?: string;
  /** 读图片字节（默认读本地文件；测试注入桩，不打磁盘） */
  readonly readImage?: (path: string) => Promise<Uint8Array>;
}

export class ImageCaptioner extends BaseTransform {
  readonly name = 'image_captioner';

  private readonly enabled: boolean;
  private readonly vision?: BaseVisionLLM;
  private readonly promptTemplate?: string;
  private readonly readImage: (path: string) => Promise<Uint8Array>;

  constructor(options: ImageCaptionerOptions) {
    super();
    this.enabled = options.enabled;
    this.vision = options.vision;
    this.promptTemplate = options.promptTemplate;
    this.readImage = options.readImage ?? (async (path) => await readFile(path));
  }

  override async transform(chunks: readonly Chunk[], trace: TraceContext): Promise<Chunk[]> {
    if (this.isEmpty(chunks)) {
      return [];
    }

    const canCaption = this.canCaption();
    let images = 0;
    let captions = 0;
    let failures = 0;

    const results = await trace.measure(
      this.name,
      async () =>
        await this.transformEach(chunks, trace, async (chunk) => {
          const ids = imageIdsOf(chunk);
          const next = this.copyChunk(chunk);
          if (ids.length === 0) {
            return next; // 无图：一个字段都不加
          }
          if (!canCaption) {
            next.metadata['has_unprocessed_images'] = true; // 降级：留 refs + 打标记
            return next;
          }

          const refs = imageRefsOf(chunk);
          const done: Record<string, string> = {};
          const errors: Record<string, string> = {};

          for (const id of ids) {
            images += 1;
            const ref = refs.get(id);
            if (ref === undefined) {
              errors[id] = '缺少 ImageRef（metadata.images 里没有这张图）';
              failures += 1;
              continue;
            }
            try {
              done[id] = await this.captionOne(chunk.text, ref);
              captions += 1;
            } catch (error) {
              errors[id] = error instanceof Error ? error.message : String(error);
              failures += 1;
            }
          }

          if (Object.keys(done).length > 0) {
            next.metadata['image_captions'] = done;
            next.text = stitchCaptions(chunk.text, done);
          }
          if (Object.keys(errors).length > 0) {
            next.metadata['image_caption_errors'] = errors;
            next.metadata['has_unprocessed_images'] = true;
          }
          return next;
        }),
      { chunk_count: chunks.length },
    );

    if (canCaption) {
      trace.recordStage(`${this.name}.vision`, { data: { images, captions, failures } });
    }
    return results;
  }

  /** 能真正调 Vision 的条件（缺 vision / prompt 视为不可用 → 走降级） */
  private canCaption(): boolean {
    return this.enabled && this.vision !== undefined && this.promptTemplate !== undefined;
  }

  /** 单张图：读字节 → 拼 prompt → 调 Vision → 拿描述（任何失败都抛，由调用方记账） */
  private async captionOne(chunkText: string, ref: ImageRef): Promise<string> {
    const { vision, promptTemplate } = this;
    if (vision === undefined || promptTemplate === undefined) {
      throw new LibsError('Vision 未启用或缺少 prompt 模板');
    }

    const bytes = await this.readImage(ref.path);
    const prompt = promptTemplate.includes(TEXT_PLACEHOLDER)
      ? renderPrompt(promptTemplate, chunkText)
      : promptTemplate;

    const response = await vision.caption([
      {
        role: 'user',
        text: prompt,
        images: [{ mimeType: mimeTypeOf(ref.path), dataBase64: Buffer.from(bytes).toString('base64') }],
      },
    ]);

    const caption = response.content.trim();
    if (caption === '') {
      throw new LibsError('Vision LLM 返回空内容');
    }
    return caption;
  }
}

export interface ImageCaptionerDeps {
  readonly vision?: BaseVisionLLM;
  readonly promptPath?: string;
  readonly readImage?: (path: string) => Promise<Uint8Array>;
}

/**
 * 生产入口：按 `settings.ingestion.image_captioning` 造 captioner。
 * enabled=false 时**不读 prompt、不需要 vision**（默认路径零成本）。
 */
export async function createImageCaptioner(
  cfg: Settings['ingestion']['image_captioning'],
  deps: ImageCaptionerDeps = {},
): Promise<ImageCaptioner> {
  if (!cfg.enabled) {
    return new ImageCaptioner({ enabled: false });
  }
  if (deps.vision === undefined) {
    throw new LibsError(
      '配置了 ingestion.image_captioning.enabled=true，但没有可用的 Vision LLM 实例（先按 settings.vision 造一个再注入）',
    );
  }
  const promptTemplate = await loadPromptTemplate({
    path: deps.promptPath ?? DEFAULT_CAPTIONING_PROMPT_PATH,
    fallback: FALLBACK_CAPTIONING_PROMPT,
    requirePlaceholder: false, // 图片描述的输入是图，模板可以不写 {text}
  });
  return new ImageCaptioner({
    enabled: true,
    vision: deps.vision,
    promptTemplate,
    readImage: deps.readImage,
  });
}

// ---------------------------------------------------------------------------
// 纯函数区
// ---------------------------------------------------------------------------

/** 这个 chunk 引用了哪些图（C4 写入的 `image_refs`；没有就是空数组） */
function imageIdsOf(chunk: Chunk): string[] {
  const raw = chunk.metadata['image_refs'];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((id): id is string => typeof id === 'string' && id !== '');
}

/** image_id → ImageRef（用 zod schema 校验，别手写字段判断：形状错就当没有这张图） */
function imageRefsOf(chunk: Chunk): Map<string, ImageRef> {
  const map = new Map<string, ImageRef>();
  const raw = chunk.metadata['images'];
  if (!Array.isArray(raw)) {
    return map;
  }
  for (const item of raw) {
    const parsed = ImageRefSchema.safeParse(item);
    if (parsed.success) {
      map.set(parsed.data.id, parsed.data);
    }
  }
  return map;
}

/** 落盘的都是 PNG（C3 用 `format: 'png'` 抽的），其余按扩展名兜一下 */
function mimeTypeOf(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

/**
 * 把 caption 缝合进正文：追加在末尾，每张图一行 `[图片 {id}] {描述}`。
 * 为什么用 `[图片 id]` 而不是 `[IMAGE: id]`：后者是 C1 的占位符规范，
 * 再写一遍会被 `extractImageIds` 当成新的一张图（image_refs 与实际不符）。
 */
function stitchCaptions(text: string, captions: Record<string, string>): string {
  const lines = Object.entries(captions).map(([id, caption]) => `[图片 ${id}] ${caption}`);
  const head = text.trimEnd();
  return head === '' ? lines.join('\n') : `${head}\n\n${lines.join('\n')}`;
}
