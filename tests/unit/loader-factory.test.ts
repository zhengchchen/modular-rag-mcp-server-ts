/**
 * C3 · Loader 选型 + TextLoader（Markdown / 纯文本）
 *
 * spec 只要求「BaseLoader 抽象 + PDF 实现」，但流水线要能跑 `.md`：
 * 我们的样本文档与大量笔记都是 Markdown，用 unpdf 解析它毫无意义。
 * 所以补一个 TextLoader，并让工厂**按扩展名**选 loader（不是按配置选 ——
 * 同一批文件里可以既有 PDF 又有 Markdown）。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { DocumentSchema } from '@/core/types';
import { LibsError } from '@/libs/errors';
import { createLoader, supportedExtensions } from '@/libs/loader/loader_factory';
import { PdfLoader } from '@/libs/loader/pdf_loader';
import { TextLoader } from '@/libs/loader/text_loader';

import { simplePdf } from '../fixtures/pdf_factory';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-loader-factory-test-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('C3 · createLoader 按扩展名选型', () => {
  it('.pdf → PdfLoader', () => {
    expect(createLoader('docs/a.pdf')).toBeInstanceOf(PdfLoader);
  });

  it('.md / .markdown / .txt → TextLoader（大小写不敏感）', () => {
    expect(createLoader('notes/a.md')).toBeInstanceOf(TextLoader);
    expect(createLoader('notes/a.markdown')).toBeInstanceOf(TextLoader);
    expect(createLoader('notes/a.txt')).toBeInstanceOf(TextLoader);
    expect(createLoader('notes/A.MD')).toBeInstanceOf(TextLoader);
  });

  it('不支持的扩展名 → LibsError，消息里带「已支持列表」（人能照着改）', () => {
    expect(() => createLoader('slides/a.pptx')).toThrow(LibsError);
    expect(() => createLoader('slides/a.pptx')).toThrow(/pptx/);
    expect(() => createLoader('slides/a.pptx')).toThrow(/pdf/);
  });

  it('supportedExtensions 列出全部已支持扩展名', () => {
    expect(supportedExtensions()).toEqual(['.markdown', '.md', '.pdf', '.txt']);
  });
});

describe('C3 · TextLoader', () => {
  it('读 Markdown → Document：text 是原文，doc_type 是扩展名', async () => {
    const dir = tempDir();
    const path = join(dir, 'note.md');
    writeFileSync(path, '# 标题\n\n苹果富含维生素。', 'utf8');

    const doc = await new TextLoader().load(path);

    expect(doc.text).toBe('# 标题\n\n苹果富含维生素。');
    expect(doc.metadata.doc_type).toBe('md');
    expect(doc.metadata.source_path).toBe(path);
    expect(doc.metadata.title).toBe('note');
    expect(DocumentSchema.safeParse(doc).success).toBe(true);
  });

  it('id = 文件 sha256 前 16 位，与 PdfLoader 的规则一致（跨 loader 统一）', async () => {
    const dir = tempDir();
    const path = join(dir, 'note.txt');
    writeFileSync(path, '纯文本内容', 'utf8');

    const doc = await new TextLoader().load(path);

    expect(doc.id).toBe(doc.metadata.doc_hash?.slice(0, 16));
    expect(doc.metadata.doc_type).toBe('txt');
  });

  it('文件不存在 → LibsError（消息带路径）', async () => {
    const dir = tempDir();

    await expect(new TextLoader().load(join(dir, 'missing.md'))).rejects.toThrow(LibsError);
  });

  it('createLoader(path).load(path) 端到端可用（工厂产出能直接干活）', async () => {
    const dir = tempDir();
    const mdPath = join(dir, 'a.md');
    const pdfPath = join(dir, 'b.pdf');
    writeFileSync(mdPath, '正文', 'utf8');
    writeFileSync(pdfPath, simplePdf('PDF body'));

    const fromMd = await createLoader(mdPath).load(mdPath);
    const fromPdf = await createLoader(pdfPath, { imagesDir: join(dir, 'images') }).load(pdfPath);

    expect(fromMd.text).toBe('正文');
    expect(fromPdf.text).toContain('PDF body');
  });
});
