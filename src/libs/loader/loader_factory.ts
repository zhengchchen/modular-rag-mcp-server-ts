/**
 * C3 · Loader 工厂（**按扩展名**选型，不是按配置段）
 *
 * 与课 2 其他工厂的差别：LLM / Embedding / Splitter 是「一次选一个后端，写进配置」，
 * 而 loader 是「一份文件按它的类型挑解析器」—— 同一批文件里可以既有 PDF 又有 Markdown，
 * 所以选型键是文件扩展名，不走 ProviderRegistry。
 *
 * 没有静默兜底（沿用课 2 的约定）：不认识的扩展名直接抛 LibsError 并列出已支持的类型，
 * 免得「把 .pptx 当纯文本读」这种静默错误流到向量库里。
 */
import { extname } from 'node:path';

import { LibsError } from '@/libs/errors';
import type { BaseLoader } from '@/libs/loader/base_loader';
import { PdfLoader } from '@/libs/loader/pdf_loader';
import { TextLoader } from '@/libs/loader/text_loader';

export interface LoaderFactoryOptions {
  /** PDF 图片落盘目录（pipeline 传 `images_dir/{collection}`） */
  imagesDir?: string;
}

/** 当前已实现的 loader 实例（新增 loader = 这里加一个） */
function createLoaders(options: LoaderFactoryOptions): BaseLoader[] {
  return [new PdfLoader({ imagesDir: options.imagesDir }), new TextLoader()];
}

/** 全部已支持扩展名（字典序），用于错误提示与 CLI --help */
export function supportedExtensions(): string[] {
  return createLoaders({})
    .flatMap((loader) => [...loader.extensions])
    .sort();
}

/**
 * 按路径扩展名挑一个 loader。
 * @throws LibsError 扩展名不认识（消息里带路径与已支持列表）
 */
export function createLoader(path: string, options: LoaderFactoryOptions = {}): BaseLoader {
  const extension = extname(path).toLowerCase();
  const loaders = createLoaders(options);
  const matched = loaders.find((loader) => loader.extensions.includes(extension));

  if (matched === undefined) {
    const supported = supportedExtensions().join(', ');
    throw new LibsError(
      `不支持的文档类型 "${extension === '' ? '(无扩展名)' : extension}"：${path}；已支持：${supported}`,
    );
  }
  return matched;
}
