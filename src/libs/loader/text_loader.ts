/**
 * C3 补充 · TextLoader（Markdown / 纯文本）
 *
 * 为什么 spec 的 C3 只写了 PDF，我们还要多做这个：
 * 本仓库的样本文档（`sample_documents/`）和学习笔记都是 Markdown。
 * 用 PDF 解析器去读 `.md` 是错的，而流水线需要能跑通 `.md` 才能验证
 * 「加载 → 切分 → 编码 → 存储」整条链路。
 *
 * 契约与 PdfLoader 完全一致：`id = sha256(文件).slice(0, 16)`、metadata 至少含
 * `source_path`，另外补 `doc_type`（扩展名）与 `title`（文件名去扩展名）。
 * 没有图片逻辑 —— Markdown 里的图片链接交给 C7 之外的路径处理，不在本课范围。
 */
import { extname } from 'node:path';

import type { Document } from '@/core/types';
import { LibsError } from '@/libs/errors';
import { BaseLoader } from '@/libs/loader/base_loader';

export class TextLoader extends BaseLoader {
  readonly extensions = ['.md', '.markdown', '.txt'] as const;

  override async load(path: string): Promise<Document> {
    const { bytes, docHash } = await this.readSource(path);

    const text = bytes.toString('utf8');
    const docType = extname(path).slice(1).toLowerCase();
    if (docType === '') {
      throw new LibsError(`无法从文件名推断文档类型：${path}`);
    }

    return {
      id: docHash.slice(0, 16),
      text,
      metadata: {
        source_path: path,
        doc_type: docType,
        title: this.titleOf(path),
        doc_hash: docHash,
      },
    };
  }
}
