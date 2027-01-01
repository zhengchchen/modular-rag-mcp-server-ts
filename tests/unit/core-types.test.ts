/**
 * C1 · 核心数据模型契约（DEV_SPEC C1 / 行 2344-2367）
 *
 * 只测「契约的形状」：字段名、必填/可选、失败时的字段路径、JSON 往返稳定。
 * 为什么这些字段名这么重要：课 4/5/6 的检索结果、trace、评估集都会引用它们，
 * 改一个字段名就是一次跨模块破坏（Python 版靠 dataclass，TS 版靠 zod）。
 */
import { describe, expect, it } from 'vitest';

import {
  ChunkSchema,
  ChunkRecordSchema,
  DocumentSchema,
  ImageRefSchema,
  extractImageIds,
  imagePlaceholder,
  stripImagePlaceholders,
} from '@/core/types';

/** 合法文档的最小样本（后面的用例都在它上面改动） */
const DOC = {
  id: 'a1b2c3d4e5f60708',
  text: '苹果富含维生素和膳食纤维。',
  metadata: { source_path: '/tmp/sample.md', doc_type: 'md', page_count: 1 },
};

/** 合法 chunk 的最小样本 */
const CHUNK = {
  id: 'a1b2c3d4e5f60708_0000_9f2c1a04',
  text: '苹果富含维生素和膳食纤维。',
  metadata: { source_path: '/tmp/sample.md', chunk_index: 0 },
  start_offset: 0,
  end_offset: 13,
};

describe('C1 · Document 契约', () => {
  it('缺 source_path → 校验失败，且错误路径精确指到 metadata.source_path', () => {
    const result = DocumentSchema.safeParse({
      ...DOC,
      metadata: { doc_type: 'md' },
    });

    expect(result.success).toBe(false);
    const paths = result.success ? [] : result.error.issues.map((i) => i.path.join('.'));
    expect(paths).toContain('metadata.source_path');
  });

  it('空 id 被拒（id 是后续 chunk id 的前缀，不能为空）', () => {
    expect(DocumentSchema.safeParse({ ...DOC, id: '' }).success).toBe(false);
  });

  it('metadata 允许带额外字段（「可增量扩展」：自定义 tag 不能在校验时被削掉）', () => {
    const parsed = DocumentSchema.parse({
      ...DOC,
      metadata: { ...DOC.metadata, custom_tag: 'fruit', nested: { a: 1 } },
    });

    expect(parsed.metadata.custom_tag).toBe('fruit');
    expect(parsed.metadata.nested).toEqual({ a: 1 });
  });

  it('images 里的 ImageRef 必须带 text_offset / text_length（占位符的定位信息）', () => {
    const bad = ImageRefSchema.safeParse({ id: 'img1', path: 'data/images/x.png' });
    expect(bad.success).toBe(false);

    const good = ImageRefSchema.safeParse({
      id: 'img1',
      path: 'data/images/x.png',
      page: 0,
      text_offset: 10,
      text_length: 14,
      position: { page: 0, index_in_page: 0 },
    });
    expect(good.success).toBe(true);
  });

  it('JSON 往返后字段稳定（可序列化是 spec 的硬要求）', () => {
    const doc = DocumentSchema.parse({
      ...DOC,
      metadata: {
        ...DOC.metadata,
        doc_hash: 'a1b2c3d4e5f60708aaaa',
        images: [{ id: 'img1', path: 'p.png', text_offset: 0, text_length: 14 }],
      },
    });

    const roundTripped = DocumentSchema.parse(JSON.parse(JSON.stringify(doc)));

    expect(roundTripped).toEqual(doc);
  });
});

describe('C1 · 图片占位符规范 [IMAGE: {id}]', () => {
  it('imagePlaceholder 与 extractImageIds 互为逆运算', () => {
    const placeholder = imagePlaceholder('a1b2c3d4_1_1');
    const text = `前言 ${placeholder} 后记`;

    expect(placeholder).toBe('[IMAGE: a1b2c3d4_1_1]');
    expect(extractImageIds(text)).toEqual(['a1b2c3d4_1_1']);
  });

  it('text_offset / text_length 能把占位符从原文里切出来（C3 记录、C4/C7 复查用）', () => {
    const placeholder = imagePlaceholder('img_0_0');
    const text = `前言 ${placeholder} 后记`;
    const textOffset = text.indexOf(placeholder);

    expect(text.slice(textOffset, textOffset + placeholder.length)).toBe(placeholder);
    expect(placeholder.length).toBe(text.length - '前言 '.length - ' 后记'.length);
  });

  it('多个占位符按出现顺序返回；没有占位符返回空数组', () => {
    const text = `${imagePlaceholder('b')} 中间 ${imagePlaceholder('a')} 尾巴`;

    expect(extractImageIds(text)).toEqual(['b', 'a']);
    expect(extractImageIds('纯文本，没有图片')).toEqual([]);
  });

  it('stripImagePlaceholders 去掉占位符但保留正文（C9 分词不想把 IMAGE 当词）', () => {
    const text = `前 ${imagePlaceholder('x_0_0')} 后`;

    expect(stripImagePlaceholders(text)).not.toContain('[IMAGE:');
    expect(stripImagePlaceholders(text)).toContain('前');
    expect(stripImagePlaceholders(text)).toContain('后');
  });
});

describe('C1 · Chunk 契约', () => {
  it('end_offset < start_offset → 校验失败，错误路径指到 end_offset', () => {
    const result = ChunkSchema.safeParse({ ...CHUNK, start_offset: 10, end_offset: 3 });

    expect(result.success).toBe(false);
    const paths = result.success ? [] : result.error.issues.map((i) => i.path.join('.'));
    expect(paths).toContain('end_offset');
  });

  it('source_ref 可选（不传也能过），JSON 往返稳定', () => {
    const withSource = ChunkSchema.parse({ ...CHUNK, source_ref: DOC.id });

    expect(withSource.source_ref).toBe(DOC.id);
    expect(ChunkSchema.parse(JSON.parse(JSON.stringify(withSource)))).toEqual(withSource);
    expect(ChunkSchema.safeParse(CHUNK).success).toBe(true);
  });

  it('metadata 的嵌套结构（images / image_refs）不被削掉', () => {
    const chunk = ChunkSchema.parse({
      ...CHUNK,
      metadata: {
        ...CHUNK.metadata,
        images: [{ id: 'img1', path: 'p.png', text_offset: 0, text_length: 14 }],
        image_refs: ['img1'],
      },
    });

    expect(chunk.metadata.image_refs).toEqual(['img1']);
    expect(chunk.metadata.images).toHaveLength(1);
  });
});

describe('C1 · ChunkRecord 契约（向量化后的载体）', () => {
  it('dense_vector / sparse_vector 都可选（分两路编码，先到先写）', () => {
    expect(ChunkRecordSchema.safeParse({ ...CHUNK }).success).toBe(true);
  });

  it('sparse_vector 必须是 { terms, doc_length }（C9 的产出形状）', () => {
    const ok = ChunkRecordSchema.safeParse({
      ...CHUNK,
      dense_vector: [0.1, 0.2],
      sparse_vector: { terms: { 苹果: 2, 维生素: 1 }, doc_length: 5 },
    });
    expect(ok.success).toBe(true);

    const bad = ChunkRecordSchema.safeParse({
      ...CHUNK,
      sparse_vector: { terms: { 苹果: 'two' }, doc_length: 5 },
    });
    expect(bad.success).toBe(false);
  });
});
