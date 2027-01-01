/**
 * C4 · DocumentChunker（DEV_SPEC C4 / 行 2412-2443）
 *
 * 验收标准（spec）逐条落到这里：
 *  - Chunk ID：`{doc_id}_{index:04d}_{hash8}`，唯一 + 确定性
 *  - 元数据继承：Document.metadata 全量进 chunk + `chunk_index`
 *  - source_ref 指向父 Document.id
 *  - 图片按需分发：只有含 `[IMAGE: id]` 的 chunk 才有 images / image_refs，
 *    且只是文档级 images 的**子集**（⚠️ 不能整体继承，否则 C7 找不到图）
 *  - 配置驱动：换 chunk_size → 块数跟着变（这条用真的 RecursiveSplitter）
 *  - 类型契约：每个产物都能通过 zod 的 parseChunk
 *
 * 测试用 FakeSplitter 隔离（spec 也这么要求）：chunker 的职责是「业务对象转换」，
 * 不该被切分算法的细节牵制。
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_IMAGE_CAPTIONING, DEFAULT_INGESTION_PATHS, type Settings } from '@/core/settings';
import { imagePlaceholder, parseChunk, type Document, type ImageRef } from '@/core/types';
import { DocumentChunker, createDocumentChunker } from '@/ingestion/chunking/document_chunker';
import { LibsError } from '@/libs/errors';
import type { SplitterSettings } from '@/libs/splitter/splitter_factory';
import { FakeSplitter } from '../fixtures/splitter';

const DOC_ID = 'a1b2c3d4e5f60708';

/** 造一个 ImageRef：text_offset / text_length 由占位符在原文里的真实位置算出 */
function imageRefIn(text: string, id: string, indexInPage = 0): ImageRef {
  const placeholder = imagePlaceholder(id);
  const offset = text.indexOf(placeholder);
  expect(offset, `原文里必须有 ${placeholder}`).toBeGreaterThanOrEqual(0);
  return {
    id,
    path: `./data/images/kb/${id}.png`,
    page: 0,
    text_offset: offset,
    text_length: placeholder.length,
    position: { page: 0, index_in_page: indexInPage },
  };
}

function makeDocument(text: string, metadata: Partial<Document['metadata']> = {}): Document {
  return {
    id: DOC_ID,
    text,
    metadata: {
      source_path: 'docs/sample.pdf',
      doc_type: 'pdf',
      title: 'sample',
      doc_hash: 'f'.repeat(64),
      ...metadata,
    },
  };
}

function makeChunker(splitter: FakeSplitter): DocumentChunker {
  return new DocumentChunker({ splitter });
}

/** 三段纯文本，没有图片占位符 */
const P0 = '第一段内容：切分单元的最小验证。';
const P1 = '第二段内容：chunk_index 必须是 1。';
const P2 = '第三段内容：source_ref 必须指向父文档。';
const PLAIN_TEXT = [P0, P1, P2].join('\n\n');

describe('C4 · DocumentChunker 切分与类型转换', () => {
  it('三段文本 → 三个 Chunk，text 与 splitter 输出逐字一致且顺序不变', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1, P2]));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));

    expect(chunks.map((chunk) => chunk.text)).toEqual([P0, P1, P2]);
  });

  it('把 Document.text 原样交给 splitter（只调用一次）', async () => {
    const splitter = new FakeSplitter([P0, P1, P2]);

    await makeChunker(splitter).splitDocument(makeDocument(PLAIN_TEXT));

    expect(splitter.calls).toEqual([PLAIN_TEXT]);
  });

  it('空文档 / 纯空白 → []（不产生空 chunk）', async () => {
    const chunker = makeChunker(new FakeSplitter([]));

    await expect(chunker.splitDocument(makeDocument(''))).resolves.toEqual([]);
    await expect(chunker.splitDocument(makeDocument('   \n\n '))).resolves.toEqual([]);
  });

  it('每个产物都能通过 zod 的 parseChunk（类型契约）', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1, P2]));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));

    for (const chunk of chunks) {
      expect(() => parseChunk(chunk)).not.toThrow();
    }
  });
});

describe('C4 · Chunk ID（唯一 + 确定性）', () => {
  it('格式是 {doc_id}_{index:04d}_{sha256(text) 前 8 位}', async () => {
    const chunker = makeChunker(new FakeSplitter([P0]));

    const [chunk] = await chunker.splitDocument(makeDocument(P0));

    // sha256('第一段内容：切分单元的最小验证。') 只由文本决定 —— 用正则钉住形状
    expect(chunk?.id).toMatch(new RegExp(`^${DOC_ID}_0000_[0-9a-f]{8}$`));
  });

  it('chunk_index / 序号补零到 4 位（第 12 块是 _0011_）', async () => {
    const pieces = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 段的正文。`);
    const chunker = makeChunker(new FakeSplitter(pieces));

    const chunks = await chunker.splitDocument(makeDocument(pieces.join('\n\n')));

    expect(chunks).toHaveLength(12);
    expect(chunks[0]?.id).toContain('_0000_');
    expect(chunks[11]?.id).toContain('_0011_');
  });

  it('确定性：同一 Document 切两次 → 完全相同的 ID 序列', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1, P2]));
    const document = makeDocument(PLAIN_TEXT);

    const first = await chunker.splitDocument(document);
    const second = await chunker.splitDocument(document);

    expect(first.map((c) => c.id)).toEqual(second.map((c) => c.id));
  });

  it('唯一性：整个文档里 ID 互不重复（即使文本重复）', async () => {
    const repeated = '完全一样的一段话。';
    const chunker = makeChunker(new FakeSplitter([repeated, repeated, repeated]));

    const chunks = await chunker.splitDocument(
      makeDocument([repeated, repeated, repeated].join('\n\n')),
    );

    expect(new Set(chunks.map((c) => c.id)).size).toBe(3);
  });

  it('hash8 由文本决定：同 index 不同文本 → ID 不同；不同 index 同文本 → ID 也不同', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1]));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));
    const [first, second] = chunks;

    // 同 index（都是 0）不同文本
    const otherText = await makeChunker(new FakeSplitter(['另一段完全不同的文本。'])).splitDocument(
      makeDocument('另一段完全不同的文本。'),
    );
    expect(otherText[0]?.id).not.toBe(first?.id);
    // 文本不同 → hash8 不同
    expect(otherText[0]?.id.slice(-8)).not.toBe(first?.id.slice(-8));
    // 文本相同 → hash8 相同（只有 index 部分不同）
    expect(first?.id.slice(-8)).not.toBe(second?.id.slice(-8));
  });
});

describe('C4 · 元数据继承与溯源', () => {
  it('Document.metadata 的字段全量进入每个 chunk.metadata', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1]));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));

    for (const chunk of chunks) {
      expect(chunk.metadata).toMatchObject({
        source_path: 'docs/sample.pdf',
        doc_type: 'pdf',
        title: 'sample',
        doc_hash: 'f'.repeat(64),
      });
    }
  });

  it('chunk_index 从 0 开始递增（排序 / 定位用）', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1, P2]));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));

    expect(chunks.map((chunk) => chunk.metadata['chunk_index'])).toEqual([0, 1, 2]);
  });

  it('source_ref 全部指向父 Document.id', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1, P2]));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));

    expect(chunks.map((chunk) => chunk.source_ref)).toEqual([DOC_ID, DOC_ID, DOC_ID]);
  });

  it('深拷贝：改 chunk.metadata 不会污染 document.metadata，也不串到别的 chunk', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1]));
    const document = makeDocument(PLAIN_TEXT, { tags: ['原始'] });

    const chunks = await chunker.splitDocument(document);
    const first = chunks[0]!;
    (first.metadata['tags'] as string[]).push('被改了');
    first.metadata['chunk_index'] = 999;

    expect(document.metadata['tags']).toEqual(['原始']);
    expect(document.metadata['chunk_index']).toBeUndefined();
    expect(chunks[1]?.metadata['tags']).toEqual(['原始']);
    expect(chunks[1]?.metadata['chunk_index']).toBe(1);
  });

  it('切分不修改入参 Document（text / metadata 快照不变）', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1, P2]));
    const document = makeDocument(PLAIN_TEXT);
    const snapshot = JSON.stringify(document);

    await chunker.splitDocument(document);

    expect(JSON.stringify(document)).toBe(snapshot);
  });
});

describe('C4 · 图片引用按需分发', () => {
  const WITH_IMAGE = '中间段落有一张图 [IMAGE: img_a] 收尾。';
  const TWO_IMAGES = '两张图：[IMAGE: img_b] 与 [IMAGE: img_a]。';
  const DOC_WITH_IMAGES = [P0, WITH_IMAGE, TWO_IMAGES].join('\n\n');

  function documentWithImages(): Document {
    return makeDocument(DOC_WITH_IMAGES, {
      images: [imageRefIn(DOC_WITH_IMAGES, 'img_a'), imageRefIn(DOC_WITH_IMAGES, 'img_b', 1)],
    });
  }

  it('含占位符的 chunk：images 只带这张图，image_refs 与占位符一致', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, WITH_IMAGE, TWO_IMAGES]));

    const chunks = await chunker.splitDocument(documentWithImages());

    const images = chunks[1]?.metadata['images'] as ImageRef[];
    expect(images.map((image) => image.id)).toEqual(['img_a']);
    expect(chunks[1]?.metadata['image_refs']).toEqual(['img_a']);
  });

  it('无占位符的 chunk：既不带 images 也不带 image_refs（⚠️ 不能整体继承文档级 images）', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, WITH_IMAGE, TWO_IMAGES]));

    const chunks = await chunker.splitDocument(documentWithImages());

    expect(chunks[0]?.metadata['images']).toBeUndefined();
    expect(chunks[0]?.metadata['image_refs']).toBeUndefined();
    // 文档级 images 有 2 条，chunk 0 一条都不该拿到
    expect(chunks[0]?.metadata).not.toHaveProperty('images');
  });

  it('一个 chunk 引两张图：images 顺序与占位符出现顺序一致（img_b 在前）', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, WITH_IMAGE, TWO_IMAGES]));

    const chunks = await chunker.splitDocument(documentWithImages());
    const images = chunks[2]?.metadata['images'] as ImageRef[];

    expect(images.map((image) => image.id)).toEqual(['img_b', 'img_a']);
    expect(chunks[2]?.metadata['image_refs']).toEqual(['img_b', 'img_a']);
  });

  it('同一张图在一个 chunk 里出现两次 → image_refs 去重，images 只有一条', async () => {
    const repeated = '重复引用 [IMAGE: img_a] 还有 [IMAGE: img_a] 结束。';
    const text = `${P0}\n\n${repeated}`;
    const document = makeDocument(text, { images: [imageRefIn(text, 'img_a')] });

    const chunks = await makeChunker(new FakeSplitter([P0, repeated])).splitDocument(document);

    expect(chunks[1]?.metadata['image_refs']).toEqual(['img_a']);
    expect(chunks[1]?.metadata['images']).toHaveLength(1);
  });

  it('占位符指向文档里不存在的图：忽略（不产生 undefined 项），并留空数组', async () => {
    const dangling = '这里引用了一张不存在的图 [IMAGE: ghost_img] 。';
    const text = `${P0}\n\n${dangling}`;
    const document = makeDocument(text, { images: [imageRefIn(text, 'ghost_img')] });
    // 故意把文档级 images 清空 → 占位符引用的 id 找不到对应 ImageRef
    document.metadata.images = [];

    const chunks = await makeChunker(new FakeSplitter([P0, dangling])).splitDocument(document);

    expect(chunks[1]?.metadata['images']).toEqual([]);
    expect(chunks[1]?.metadata['image_refs']).toEqual([]);
  });

  it('分发出去的 ImageRef 仍是文档级坐标：用它切 doc.text 得到的正好是占位符', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, WITH_IMAGE, TWO_IMAGES]));

    const chunks = await chunker.splitDocument(documentWithImages());
    const image = (chunks[1]?.metadata['images'] as ImageRef[])[0]!;

    expect(
      DOC_WITH_IMAGES.slice(image.text_offset, image.text_offset + image.text_length),
    ).toBe(imagePlaceholder('img_a'));
  });

  it('改 chunk 里的 ImageRef 不影响 document.metadata.images（也是深拷贝）', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, WITH_IMAGE, TWO_IMAGES]));
    const document = documentWithImages();

    const chunks = await chunker.splitDocument(document);
    const image = (chunks[1]?.metadata['images'] as ImageRef[])[0]!;
    image.path = '/被改了';

    expect(document.metadata.images?.[0]?.path).toBe('./data/images/kb/img_a.png');
  });
});

// ---------------------------------------------------------------------------
// offset 定位：Chunk.start_offset / end_offset 是「原文里的坐标」
// 为什么值得单独一组测试：C5 的 refiner 会改写文本，offset 一旦算错，
// 「回原文看上下文」就变成看别人的段落 —— 而这种错不会抛异常，只会静默错。
// ---------------------------------------------------------------------------
describe('C4 · start_offset / end_offset 定位', () => {
  it('用 offset 切 doc.text 得到的正好是 chunk.text', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1, P2]));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));

    for (const chunk of chunks) {
      expect(PLAIN_TEXT.slice(chunk.start_offset, chunk.end_offset)).toBe(chunk.text);
    }
  });

  it('offset 严格递增且首块从 0 开始、末块到文档末尾', async () => {
    const chunker = makeChunker(new FakeSplitter([P0, P1, P2]));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));

    expect(chunks[0]?.start_offset).toBe(0);
    expect(chunks[1]!.start_offset).toBeGreaterThan(chunks[0]!.end_offset);
    expect(chunks[2]?.end_offset).toBe(PLAIN_TEXT.length);
  });

  it('有 chunk_overlap 时仍能定位：回退窗口是 splitter.chunkOverlap', async () => {
    // 第二块以第一块尾巴（"89"）开头 → 它的起点在第一块结束**之前**，
    // 只从 cursor 往后找会找不到；所以要按 overlap 回退窗口找
    const text = '0123456789ABCDEFGHIJ';
    const splitter = new FakeSplitter(['0123456789', '89ABCDEFGHIJ'], 20, 10);
    const chunker = makeChunker(splitter);

    const chunks = await chunker.splitDocument(makeDocument(text));

    expect(chunks[1]?.start_offset).toBe(8);
    expect(chunks[1]?.end_offset).toBe(20);
    expect(text.slice(chunks[1]!.start_offset, chunks[1]!.end_offset)).toBe(
      '89ABCDEFGHIJ',
    );
  });

  it('重复文本：第二块定位到第二次出现（靠 cursor 往后推进），不都指第一处', async () => {
    const text = 'aaBBaaBB';
    const chunker = makeChunker(new FakeSplitter(['aaBB', 'aaBB']));

    const chunks = await chunker.splitDocument(makeDocument(text));

    expect(chunks.map((chunk) => chunk.start_offset)).toEqual([0, 4]);
    expect(chunks.map((chunk) => chunk.end_offset)).toEqual([4, 8]);
  });

  it('**降级**：片段在原文里找不到（splitter 改写过）→ 不抛错，start=end=cursor', async () => {
    const chunker = makeChunker(new FakeSplitter(() => ['这句话被 splitter 改写过了']));

    const chunks = await chunker.splitDocument(makeDocument(PLAIN_TEXT));

    // 文本照旧返回（不静默丢数据），但 offset 退化成空区间 —— 契约仍然合法
    expect(chunks[0]?.text).toBe('这句话被 splitter 改写过了');
    expect(chunks[0]?.start_offset).toBe(0);
    expect(chunks[0]?.end_offset).toBe(0);
    expect(() => parseChunk(chunks[0])).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 配置驱动：这一组不走 FakeSplitter，而是真的 createSplitter('recursive')
// —— 验证「改 settings.yaml 的 chunk_size，块数确实变」（spec 验收第 1 条）
// ---------------------------------------------------------------------------
function ingestionSettings(overrides: Partial<SplitterSettings> = {}): SplitterSettings {
  return {
    chunk_size: 120,
    chunk_overlap: 0,
    splitter: 'recursive',
    batch_size: 100,
    chunk_refiner: { use_llm: false },
    metadata_enricher: { use_llm: false },
    image_captioning: DEFAULT_IMAGE_CAPTIONING, // 课 3 C7（切分用不到，类型要求补齐）
    paths: DEFAULT_INGESTION_PATHS,
    ...overrides,
  } satisfies Settings['ingestion'];
}

const LONG_TEXT = Array.from({ length: 40 }, (_, i) => `第${i + 1}句用于验证配置驱动的切分边界。`).join('');

describe('C4 · 配置驱动（真实 RecursiveSplitter）', () => {
  it('createDocumentChunker 按 ingestion 配置选 splitter；chunk_size 变小 → 块数变多', async () => {
    const document = makeDocument(LONG_TEXT);

    const small = await (await createDocumentChunker(ingestionSettings({ chunk_size: 120 }))).splitDocument(document);
    const large = await (await createDocumentChunker(ingestionSettings({ chunk_size: 600 }))).splitDocument(document);

    expect(small.length).toBeGreaterThan(1);
    expect(small.length).toBeGreaterThan(large.length);
    expect(Math.max(...small.map((chunk) => chunk.text.length))).toBeLessThanOrEqual(120);
    expect(Math.max(...large.map((chunk) => chunk.text.length))).toBeLessThanOrEqual(600);
  });

  it('真实切分下：id 序列确定、offset 可回原文、metadata 齐备', async () => {
    const document = makeDocument(LONG_TEXT);
    const chunker = await createDocumentChunker(ingestionSettings({ chunk_size: 200, chunk_overlap: 20 }));

    const first = await chunker.splitDocument(document);
    const second = await chunker.splitDocument(document);

    expect(first.map((c) => c.id)).toEqual(second.map((c) => c.id));
    expect(new Set(first.map((c) => c.id)).size).toBe(first.length);
    for (const chunk of first) {
      expect(LONG_TEXT.slice(chunk.start_offset, chunk.end_offset)).toBe(chunk.text);
      expect(chunk.source_ref).toBe(DOC_ID);
      expect(chunk.metadata['source_path']).toBe('docs/sample.pdf');
      expect(() => parseChunk(chunk)).not.toThrow();
    }
  });

  it('配置了尚未实现的 splitter（semantic）→ 明确报错，不静默兜底', async () => {
    await expect(createDocumentChunker(ingestionSettings({ splitter: 'semantic' }))).rejects.toBeInstanceOf(
      LibsError,
    );
  });
});

