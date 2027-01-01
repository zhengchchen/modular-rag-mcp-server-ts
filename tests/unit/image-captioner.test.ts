/**
 * C7 · ImageCaptioner（DEV_SPEC C7 / 行 2531-2540 + 降级策略 行 1076-1078）
 *
 * 核心矛盾：**图片描述是最贵、最不可靠的一步**（每次一张图一次多模态请求，
 * 模型还可能抽风），但它绝不能拖垮整条摄取链。
 * 所以契约是两句话：
 *  - **启用**：有 `image_refs` → 生成 caption 写回 metadata，并「缝合」进 chunk.text
 *    （只有进了正文，dense/sparse 才能检索到图片内容 —— spec 说的「搜文出图」）；
 *  - **禁用 / 不可用 / 异常**：chunk 保留 `image_refs`，不生成 caption，
 *    但打上 `has_unprocessed_images: true`，后续可增量补描述。
 *
 * 注意「无图的 chunk 完全不碰」：不该给每个 chunk 都塞一个 `has_unprocessed_images`。
 */
import { describe, expect, it } from 'vitest';

import { TraceContext } from '@/core/trace/trace_context';
import type { Chunk, ImageRef } from '@/core/types';
import { ImageCaptioner, createImageCaptioner } from '@/ingestion/transform/image_captioner';
import { LibsError } from '@/libs/errors';

import { makeChunk, makeChunks } from '../fixtures/chunk';
import { FakeVisionLLM } from '../fixtures/vision';

const PROMPT = '请用中文描述这张图片的核心信息。';

/** 造一个「带图」的 chunk：image_refs + 对应的 ImageRef（path 指向假路径，读图由 readImage 注桩） */
function chunkWithImages(
  ids: readonly string[],
  text = '正文内容。',
  extra: Record<string, unknown> = {},
): Chunk {
  const images: ImageRef[] = ids.map((id) => ({
    id,
    path: `/tmp/fake-images/${id}.png`,
    text_offset: 0,
    text_length: 14,
  }));
  return makeChunk(text, { metadata: { image_refs: [...ids], images, ...extra } });
}

/** 读图桩：不动磁盘，返回固定字节（断言 base64 用） */
const readStub = async (): Promise<Uint8Array> => new Uint8Array([1, 2, 3]);

const B64_OF_STUB = Buffer.from([1, 2, 3]).toString('base64');

function captioned(vision: FakeVisionLLM, enabled = true): ImageCaptioner {
  return new ImageCaptioner({ enabled, vision, promptTemplate: PROMPT, readImage: readStub });
}

describe('C7 · 禁用与降级（不阻塞 ingestion）', () => {
  it('禁用时：不调 Vision、无 caption、保留 image_refs，只打 has_unprocessed_images', async () => {
    const vision = new FakeVisionLLM('不该被调用');
    const chunks = [chunkWithImages(['img_a'])];

    const [chunk] = await captioned(vision, false).transform(chunks, new TraceContext());

    expect(vision.calls).toHaveLength(0);
    expect(chunk?.metadata['image_refs']).toEqual(['img_a']);
    expect(chunk?.metadata['image_captions']).toBeUndefined();
    expect(chunk?.metadata['has_unprocessed_images']).toBe(true);
    expect(chunk?.text).toBe('正文内容。'); // 正文不动
  });

  it('禁用但 chunk 本来就没有图：完全不碰（不加 has_unprocessed_images）', async () => {
    const chunks = makeChunks(['没有图片的正文。']);

    const [chunk] = await captioned(new FakeVisionLLM('x'), false).transform(
      chunks,
      new TraceContext(),
    );

    expect(chunk?.metadata['has_unprocessed_images']).toBeUndefined();
    expect(chunk?.metadata['image_captions']).toBeUndefined();
  });

  it('缺少 vision / prompt 但 enabled=true 时的兜底：等同禁用（标记但不崩）', async () => {
    // 正常路径由工厂在构造期拦住；这里是「对象被手工拼出来」的防御分支
    const chunker = new ImageCaptioner({ enabled: true, readImage: readStub });

    const [chunk] = await chunker.transform([chunkWithImages(['img_a'])], new TraceContext());

    expect(chunk?.metadata['has_unprocessed_images']).toBe(true);
    expect(chunk?.metadata['image_captions']).toBeUndefined();
  });

  it('Vision 抛错 → 该图记 image_caption_errors + has_unprocessed_images，整批不抛', async () => {
    const vision = new FakeVisionLLM(new Error('429 rate limited'));

    const [chunk] = await captioned(vision).transform(
      [chunkWithImages(['img_a'])],
      new TraceContext(),
    );

    expect(chunk?.metadata['image_captions']).toBeUndefined();
    expect(chunk?.metadata['has_unprocessed_images']).toBe(true);
    expect(String((chunk?.metadata['image_caption_errors'] as Record<string, string>)['img_a'])).toContain(
      '429',
    );
    expect(chunk?.text).toBe('正文内容。');
  });

  it('Vision 返回空白 → 按失败处理（不能写入空 caption）', async () => {
    const vision = new FakeVisionLLM('   \n ');

    const [chunk] = await captioned(vision).transform(
      [chunkWithImages(['img_a'])],
      new TraceContext(),
    );

    expect(chunk?.metadata['image_captions']).toBeUndefined();
    expect(chunk?.metadata['has_unprocessed_images']).toBe(true);
  });

  it('读图失败（文件不存在等）→ 记失败原因，不影响同块其它图', async () => {
    const vision = new FakeVisionLLM('一张架构图');
    const captioner = new ImageCaptioner({
      enabled: true,
      vision,
      promptTemplate: PROMPT,
      readImage: async (path) => {
        if (path.includes('img_bad')) {
          throw new Error('ENOENT: no such file');
        }
        return new Uint8Array([1, 2, 3]);
      },
    });

    const [chunk] = await captioner.transform(
      [chunkWithImages(['img_bad', 'img_ok'])],
      new TraceContext(),
    );

    expect(Object.keys(chunk?.metadata['image_captions'] as Record<string, string>)).toEqual([
      'img_ok',
    ]);
    expect(chunk?.metadata['has_unprocessed_images']).toBe(true);
    expect(
      String((chunk?.metadata['image_caption_errors'] as Record<string, string>)['img_bad']),
    ).toContain('ENOENT');
  });

  it('image_refs 里有 id 但 metadata.images 找不到对应 ImageRef → 记失败（不编造路径）', async () => {
    const vision = new FakeVisionLLM('描述');
    const chunk = makeChunk('正文。', { metadata: { image_refs: ['ghost'], images: [] } });

    const [result] = await captioned(vision).transform([chunk], new TraceContext());

    expect(vision.calls).toHaveLength(0);
    expect(result?.metadata['has_unprocessed_images']).toBe(true);
    expect(
      String((result?.metadata['image_caption_errors'] as Record<string, string>)['ghost']),
    ).toContain('ImageRef');
  });

  it('空输入 → []', async () => {
    await expect(captioned(new FakeVisionLLM('x')).transform([], new TraceContext())).resolves.toEqual(
      [],
    );
  });
});

describe('C7 · 启用模式（FakeVisionLLM）', () => {
  it('caption 写入 metadata.image_captions（按 image_id 索引）', async () => {
    const vision = new FakeVisionLLM('一张柱状图，显示各季度营收');

    const [chunk] = await captioned(vision).transform(
      [chunkWithImages(['img_a'])],
      new TraceContext(),
    );

    expect(chunk?.metadata['image_captions']).toEqual({ img_a: '一张柱状图，显示各季度营收' });
    expect(chunk?.metadata['has_unprocessed_images']).toBeUndefined();
    expect(chunk?.metadata['image_caption_errors']).toBeUndefined();
  });

  it('caption 也缝合进 chunk.text（否则 dense / sparse 检索不到图片内容）', async () => {
    const vision = new FakeVisionLLM('一张柱状图，显示各季度营收');

    const [chunk] = await captioned(vision).transform(
      [chunkWithImages(['img_a'], '销售分析：\n\n[IMAGE: img_a]')],
      new TraceContext(),
    );

    expect(chunk?.text).toContain('销售分析：');
    expect(chunk?.text).toContain('[图片 img_a] 一张柱状图，显示各季度营收');
  });

  it('vision 收到的是「prompt 文本 + 这张图的 base64 data」', async () => {
    const vision = new FakeVisionLLM('描述');
    const seen: string[] = [];
    const captioner = new ImageCaptioner({
      enabled: true,
      vision,
      promptTemplate: PROMPT,
      readImage: async (path) => {
        seen.push(path);
        return new Uint8Array([1, 2, 3]);
      },
    });

    await captioner.transform([chunkWithImages(['img_a'])], new TraceContext());

    expect(seen).toEqual(['/tmp/fake-images/img_a.png']);
    expect(vision.lastText).toBe(PROMPT);
    expect(vision.lastImages).toEqual([{ mimeType: 'image/png', dataBase64: B64_OF_STUB }]);
  });

  it('prompt 模板里写了 {text} → 用 chunk 正文渲染（给模型上下文）；没写就原样发', async () => {
    const vision = new FakeVisionLLM('描述');
    const withText = new ImageCaptioner({
      enabled: true,
      vision,
      promptTemplate: '结合下面的正文描述这张图：\n{text}',
      readImage: readStub,
    });

    await withText.transform([chunkWithImages(['img_a'], '这一段讲的是营收')], new TraceContext());

    expect(vision.lastText).toContain('这一段讲的是营收');
    expect(vision.lastText.startsWith('结合下面的正文')).toBe(true);
  });

  it('一个 chunk 两张图 → 两次调用、两条 caption（顺序按 image_refs）', async () => {
    let call = 0;
    const vision = new FakeVisionLLM(() => `第${++call}张图的描述`);

    const [chunk] = await captioned(vision).transform(
      [chunkWithImages(['img_a', 'img_b'])],
      new TraceContext(),
    );

    expect(vision.calls).toHaveLength(2);
    expect(chunk?.metadata['image_captions']).toEqual({
      img_a: '第1张图的描述',
      img_b: '第2张图的描述',
    });
  });

  it('id / offset 不变，但 metadata 与 text 是副本（不污染入参）', async () => {
    const chunks = [chunkWithImages(['img_a'], '正文内容。')];
    const snapshot = JSON.stringify(chunks);

    const [chunk] = await captioned(new FakeVisionLLM('描述')).transform(chunks, new TraceContext());

    expect(JSON.stringify(chunks)).toBe(snapshot); // 入参没被动过
    expect(chunk?.id).toBe(chunks[0]?.id);
    expect(chunk?.start_offset).toBe(chunks[0]?.start_offset);
    expect(chunk?.text).not.toBe(chunks[0]?.text);
  });

  it('trace 记 image_captioner（chunk 数）与 image_captioner.vision（图数 / 成功 / 失败）', async () => {
    let call = 0;
    const vision = new FakeVisionLLM(() => (++call === 2 ? new Error('第二张挂了') : '描述'));
    const trace = new TraceContext();

    await captioned(vision).transform(
      [chunkWithImages(['img_a']), chunkWithImages(['img_b']), makeChunk('纯文本块。')],
      trace,
    );

    const stages = trace.toDict().stages;
    expect(stages.find((s) => s.stage === 'image_captioner')?.data).toEqual({ chunk_count: 3 });
    expect(stages.find((s) => s.stage === 'image_captioner.vision')?.data).toEqual({
      images: 2,
      captions: 1,
      failures: 1,
    });
  });
});

describe('C7 · 配置与工厂', () => {
  it('enabled=false：不读 prompt 文件、不需要 vision', async () => {
    const captioner = await createImageCaptioner(
      { enabled: false },
      { promptPath: '/definitely/not/here/image_captioning.txt' },
    );

    const [chunk] = await captioner.transform(
      [chunkWithImages(['img_a'])],
      new TraceContext(),
    );

    expect(chunk?.metadata['has_unprocessed_images']).toBe(true);
  });

  it('enabled=true 但没注入 vision → 构造期报错（接线错了 fail fast）', async () => {
    await expect(createImageCaptioner({ enabled: true })).rejects.toBeInstanceOf(LibsError);
  });

  it('enabled=true 时从 config/prompts/image_captioning.txt 加载模板', async () => {
    const vision = new FakeVisionLLM('描述');
    const captioner = await createImageCaptioner({ enabled: true }, { vision, readImage: readStub });

    await captioner.transform([chunkWithImages(['img_a'])], new TraceContext());

    expect(vision.lastText).toContain('图片');
    expect(vision.lastImages).toHaveLength(1);
  });

  it('prompt 文件不存在 → 内置兜底模板，不抛错', async () => {
    const vision = new FakeVisionLLM('描述');
    const captioner = await createImageCaptioner(
      { enabled: true },
      { vision, readImage: readStub, promptPath: '/definitely/not/here/image_captioning.txt' },
    );

    const [chunk] = await captioner.transform([chunkWithImages(['img_a'])], new TraceContext());

    expect(chunk?.metadata['image_captions']).toEqual({ img_a: '描述' });
    expect(vision.lastText.length).toBeGreaterThan(0);
  });
});
