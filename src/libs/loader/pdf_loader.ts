/**
 * C3 · PdfLoader（DEV_SPEC C3 / 行 2389-2410）
 *
 * 用 `unpdf`（pdfjs 的 serverless 打包）做两件事：
 *  1. `extractText(pdf, { mergePages: false })` → 每页文本（保留页边界，便于按页插图）；
 *  2. `extractImages(pdf, pageNumber, { format: 'png' })` → 该页**画出来的**图片。
 *     注意它走的是「页面操作符」，所以图片必须真的被 `/Im0 Do` 画到页上才算数
 *     （见 tests/fixtures/pdf_factory.ts 的说明）。
 *
 * 图片怎么进文本：**占位符**。`unpdf` 不给图片在文本里的字符位置（PDF 里图和文字
 * 没有顺序关系），所以约定「该页图片的占位符统一追加在该页文本末尾」，
 * 并把真实的 `text_offset` / `text_length` 记下来 —— 契约不撒谎：
 * 用 offset 切出来的永远正好是那个占位符。
 *
 * 降级是硬要求（spec）：「图片提取失败不应阻塞文本解析」。所以图片那一段整体
 * try/catch，失败只 warn 一条日志、返回空图片列表。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { extractImages, extractText, getDocumentProxy } from 'unpdf';

import { DEFAULT_INGESTION_PATHS } from '@/core/settings';
import { imagePlaceholder, type Document, type ImageRef } from '@/core/types';
import { LibsError } from '@/libs/errors';
import { BaseLoader } from '@/libs/loader/base_loader';
import { getLogger } from '@/observability/logger';

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

/** 图片抽取的结果（只保留我们真正要用的三个字段，便于测试打桩） */
export interface PdfImageData {
  data: Uint8Array;
  width: number;
  height: number;
}

/** 图片抽取器（可注入：测试里替换成抛错的实现来验降级） */
export type PdfImageExtractor = (pdf: PdfDocument, pageNumber: number) => Promise<PdfImageData[]>;

const defaultImageExtractor: PdfImageExtractor = async (pdf, pageNumber) =>
  await extractImages(pdf, pageNumber, { format: 'png' });

export interface PdfLoaderOptions {
  /** 图片落盘目录（pipeline 传 `images_dir/{collection}`；默认 ./data/images） */
  imagesDir?: string;
  /** 注入点：默认用 unpdf 的 extractImages */
  extractImages?: PdfImageExtractor;
}

export class PdfLoader extends BaseLoader {
  readonly extensions = ['.pdf'] as const;

  private readonly imagesDir: string;
  private readonly extractImages: PdfImageExtractor;
  private readonly logger = getLogger();

  constructor(options: PdfLoaderOptions = {}) {
    super();
    this.imagesDir = options.imagesDir ?? DEFAULT_INGESTION_PATHS.images_dir;
    this.extractImages = options.extractImages ?? defaultImageExtractor;
  }

  override async load(path: string): Promise<Document> {
    const { bytes, docHash } = await this.readSource(path);
    const pdf = await this.openPdf(bytes, path);
    const pages = await this.extractPages(pdf, path);

    let text = '';
    const images: ImageRef[] = [];

    for (const [pageIndex, pageText] of pages.entries()) {
      if (text.length > 0) {
        text += '\n\n';
      }
      text += pageText;

      for (const [seq, image] of (await this.safeExtractImages(pdf, pageIndex, path)).entries()) {
        const id = `${docHash.slice(0, 12)}_${pageIndex}_${seq}`;
        const placeholder = imagePlaceholder(id);
        const imagePath = join(this.imagesDir, `${id}.png`);

        await mkdir(dirname(imagePath), { recursive: true });
        await writeFile(imagePath, image.data);

        // 占位符追加在「该页末尾」：offset 按当前 text 长度算，切出来必须正好是它
        const separator = text.length > 0 && !text.endsWith('\n') ? '\n' : '';
        const textOffset = text.length + separator.length;
        text += `${separator}${placeholder}`;

        images.push({
          id,
          path: imagePath,
          page: pageIndex,
          text_offset: textOffset,
          text_length: placeholder.length,
          position: {
            page: pageIndex,
            index_in_page: seq,
            width: image.width,
            height: image.height,
          },
        });
      }
    }

    return {
      id: docHash.slice(0, 16),
      text,
      metadata: {
        source_path: path,
        doc_type: 'pdf',
        title: this.titleOf(path),
        doc_hash: docHash,
        page_count: pages.length,
        ...(images.length > 0 ? { images } : {}),
      },
    };
  }

  /** 打开失败（坏 PDF / 加密 PDF）→ LibsError，带上路径 */
  private async openPdf(bytes: Buffer, path: string): Promise<PdfDocument> {
    try {
      return await getDocumentProxy(new Uint8Array(bytes));
    } catch (cause) {
      throw new LibsError(`PDF 解析失败：${path}`, { cause });
    }
  }

  /** 取每页文本；pdfjs 有的错误是懒加载时才抛，所以这一步也要包 */
  private async extractPages(pdf: PdfDocument, path: string): Promise<string[]> {
    try {
      const { text } = await extractText(pdf, { mergePages: false });
      return text;
    } catch (cause) {
      throw new LibsError(`PDF 文本提取失败：${path}`, { cause });
    }
  }

  /** 降级点：图片这段失败只记 warn（unpdf 页号 1-based，对外页号 0-based） */
  private async safeExtractImages(
    pdf: PdfDocument,
    pageIndex: number,
    path: string,
  ): Promise<PdfImageData[]> {
    try {
      return await this.extractImages(pdf, pageIndex + 1);
    } catch (error) {
      this.logger.warn('PDF 图片提取失败，已降级为纯文本', {
        source_path: path,
        page: pageIndex,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}
