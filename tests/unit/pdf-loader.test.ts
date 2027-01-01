/**
 * C3 · PdfLoader 契约（DEV_SPEC C3 / 行 2389-2410）
 *
 * 验收点逐条对应 spec：
 *  - 纯文本 PDF → Document，metadata 至少含 source_path；
 *  - 带图片 PDF → 图片落盘 + `[IMAGE: {id}]` 占位符进 text + `metadata.images` 记录
 *    （id / path / page / text_offset / text_length）；
 *  - **降级**：图片提取失败不能阻塞文本解析。
 *
 * PDF 夹具是手写的（`tests/fixtures/pdf_factory.ts`），不往仓库放二进制。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { DocumentSchema, extractImageIds, imagePlaceholder } from '@/core/types';
import { LibsError } from '@/libs/errors';
import { PdfLoader, type PdfLoaderOptions } from '@/libs/loader/pdf_loader';

import { buildPdf, pdfWithImage, simplePdf } from '../fixtures/pdf_factory';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-loader-test-'));
  dirs.push(dir);
  return dir;
}

/** 把 PDF 字节写进临时文件，返回路径与图片落盘目录 */
function writePdfFile(bytes: Buffer, name = 'sample.pdf'): { path: string; imagesDir: string } {
  const dir = tempDir();
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return { path, imagesDir: join(dir, 'images', 'test_collection') };
}

function setup(bytes: Buffer, options: Omit<PdfLoaderOptions, 'imagesDir'> = {}) {
  const { path, imagesDir } = writePdfFile(bytes);
  return { path, imagesDir, loader: new PdfLoader({ imagesDir, ...options }) };
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('C3 · PdfLoader 纯文本 PDF', () => {
  it('产出 Document：source_path / doc_type / page_count 齐全，text 含原文', async () => {
    const { path, loader } = setup(simplePdf('Hello RAG Pipeline'));

    const doc = await loader.load(path);

    expect(doc.text).toContain('Hello RAG Pipeline');
    expect(doc.metadata.source_path).toBe(path);
    expect(doc.metadata.doc_type).toBe('pdf');
    expect(doc.metadata.page_count).toBe(1);
    expect(DocumentSchema.safeParse(doc).success).toBe(true);
  });

  it('id 取文件 sha256 的前 16 位；metadata.doc_hash 是完整 64 位', async () => {
    const { path, loader } = setup(simplePdf('Deterministic id'));

    const doc = await loader.load(path);

    expect(doc.metadata.doc_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.id).toBe(doc.metadata.doc_hash?.slice(0, 16));
  });

  it('同一文件两次 load → 完全相同的 id 与 text（幂等的前提）', async () => {
    const { path, loader } = setup(simplePdf('重复解析'));

    const first = await loader.load(path);
    const second = await loader.load(path);

    expect(second.id).toBe(first.id);
    expect(second.text).toBe(first.text);
  });

  it('多页 PDF：按页顺序拼接，page_count 为真实页数', async () => {
    const { path, loader } = setup(
      buildPdf([{ text: 'Page one content' }, { text: 'Page two content' }]),
    );

    const doc = await loader.load(path);

    expect(doc.metadata.page_count).toBe(2);
    expect(doc.text.indexOf('Page one content')).toBeLessThan(doc.text.indexOf('Page two content'));
  });

  it('无图片 → metadata.images 为空（不塞空壳数据）', async () => {
    const { path, loader } = setup(simplePdf('没有图片'));

    const doc = await loader.load(path);

    expect(doc.metadata.images ?? []).toHaveLength(0);
    expect(extractImageIds(doc.text)).toEqual([]);
  });

  it('title 默认取文件名（去掉扩展名）', async () => {
    const { path, imagesDir } = writePdfFile(simplePdf('标题来源'), 'knowledge-hub.pdf');
    const loader = new PdfLoader({ imagesDir });

    expect((await loader.load(path)).metadata.title).toBe('knowledge-hub');
  });
});

describe('C3 · PdfLoader 图片提取（占位符 + 落盘 + metadata.images）', () => {
  it('text 里插入 [IMAGE: {id}]，metadata.images 一条且字段齐全', async () => {
    const { path, loader } = setup(pdfWithImage('Figure below'));

    const doc = await loader.load(path);

    const images = doc.metadata.images ?? [];
    expect(images).toHaveLength(1);
    const image = images[0]!;
    // id 形如 `{doc_hash[:12]}_{page}_{seq}`
    expect(image.id).toMatch(/^[0-9a-f]{12}_0_0$/);
    expect(image.page).toBe(0);
    expect(image.path.endsWith(`${image.id}.png`)).toBe(true);
    expect(extractImageIds(doc.text)).toEqual([image.id]);
  });

  it('text_offset / text_length 能把占位符原样从 text 里切出来', async () => {
    const { path, loader } = setup(pdfWithImage('Figure below'));

    const doc = await loader.load(path);
    const image = doc.metadata.images![0]!;

    const slice = doc.text.slice(image.text_offset, image.text_offset + image.text_length);
    expect(slice).toBe(imagePlaceholder(image.id));
    expect(image.text_length).toBe(imagePlaceholder(image.id).length);
  });

  it('图片真的落盘成 PNG（PNG magic bytes 8 个）', async () => {
    const { path, loader } = setup(pdfWithImage('Figure below'));

    const doc = await loader.load(path);
    const imagePath = doc.metadata.images![0]!.path;

    expect(existsSync(imagePath)).toBe(true);
    const head = readFileSync(imagePath).subarray(0, 8);
    expect([...head]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it('position 记录来源坐标（第几页第几张，拿不到坐标就不编）', async () => {
    const { path, loader } = setup(pdfWithImage('Figure below'));

    const doc = await loader.load(path);

    expect(doc.metadata.images![0]!.position).toMatchObject({ page: 0, index_in_page: 0 });
  });

  it('**降级**：图片提取抛错时不阻塞文本解析，images 为空', async () => {
    // 夹具只能用 ASCII：PDF 的标准 14 字体（Helvetica）是单字节编码，中文会变乱码
    const { path, loader } = setup(pdfWithImage('Text must still load'), {
      extractImages: async () => {
        throw new Error('图片解码器炸了');
      },
    });

    const doc = await loader.load(path);

    expect(doc.text).toContain('Text must still load');
    expect(doc.metadata.images ?? []).toHaveLength(0);
  });
});

describe('C3 · PdfLoader 错误路径', () => {
  it('文件不存在 → LibsError，消息带路径', async () => {
    const dir = tempDir();
    const loader = new PdfLoader({ imagesDir: join(dir, 'images') });

    await expect(loader.load(join(dir, 'nope.pdf'))).rejects.toThrow(LibsError);
    await expect(loader.load(join(dir, 'nope.pdf'))).rejects.toThrow(/nope\.pdf/);
  });

  it('不是合法 PDF → LibsError（消息带路径，不把 pdfjs 的原始栈直接甩给用户）', async () => {
    const dir = tempDir();
    const path = join(dir, 'broken.pdf');
    writeFileSync(path, 'this is not a pdf');
    const loader = new PdfLoader({ imagesDir: join(dir, 'images') });

    await expect(loader.load(path)).rejects.toThrow(LibsError);
    await expect(loader.load(path)).rejects.toThrow(/broken\.pdf/);
  });
});
