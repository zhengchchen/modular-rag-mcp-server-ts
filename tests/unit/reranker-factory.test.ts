/**
 * B5 · Reranker 工厂（配置驱动选型 + 跨段依赖）
 *
 * 三个后端（none / llm / cross_encoder）全部注册；重点覆盖：
 *  - 选型键是 `cfg.backend`；
 *  - `llm` 后端需要注入 LLM（缺了要给可读错误）；
 *  - prompt 模板：默认读 `config/prompts/rerank.txt`，可用 `deps.prompt` 注入；
 *  - **只有 llm 后端才去读 prompt 文件**（none / cross_encoder 不碰磁盘）。
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { LibsError, UnsupportedProviderError } from '@/libs/errors';
import { BaseLLM, type ChatMessage, type ChatOptions, type ChatResponse } from '@/libs/llm/base_llm';
import { BaseReranker } from '@/libs/reranker/base_reranker';
import { CrossEncoderReranker } from '@/libs/reranker/cross_encoder_reranker';
import { LLMReranker } from '@/libs/reranker/llm_reranker';
import { NoneReranker } from '@/libs/reranker/none_reranker';
import {
  DEFAULT_RERANK_PROMPT_PATH,
  createReranker,
  createRerankerRegistry,
  defaultRerankerRegistry,
  type RerankerSettings,
} from '@/libs/reranker/reranker_factory';

/** 记录 system 内容的 Fake LLM（用来断言 prompt 有没有被注入/读取） */
class RecordingLLM extends BaseLLM {
  readonly provider = 'recording';
  readonly model = 'recording-model';
  readonly systems: string[] = [];

  override async chat(
    messages: readonly ChatMessage[],
    _options?: ChatOptions,
  ): Promise<ChatResponse> {
    this.systems.push(messages[0]?.content ?? '');
    return {
      content: JSON.stringify({ ranking: [{ id: 'c1', score: 8 }] }),
      model: this.model,
    };
  }
}

class FakeReranker extends BaseReranker {
  readonly backend = 'fake';

  override async rerank(): Promise<never[]> {
    return [];
  }
}

function rerankerSettings(overrides: Partial<RerankerSettings> = {}): RerankerSettings {
  return { backend: 'none', top_k: 5, ...overrides };
}

describe('B5 · RerankerFactory 注册表', () => {
  it('默认表把三个后端都注册了（与 settings.rerank.backend 的枚举一致）', () => {
    expect(defaultRerankerRegistry.names).toEqual(['cross_encoder', 'llm', 'none']);
  });

  it('createRerankerRegistry() 是空表（供测试注入，不污染默认表）', () => {
    expect(createRerankerRegistry().names).toEqual([]);
  });

  it('注入表覆盖 none → 用注入的实现；默认表不受影响', async () => {
    const registry = createRerankerRegistry().register('none', () => new FakeReranker());

    const injected = await createReranker(rerankerSettings(), {}, registry);
    const production = await createReranker(rerankerSettings());

    expect(injected).toBeInstanceOf(FakeReranker);
    expect(production).toBeInstanceOf(NoneReranker);
    expect(defaultRerankerRegistry.names).toEqual(['cross_encoder', 'llm', 'none']);
  });

  it('空注册表 → UnsupportedProviderError（component = Reranker）', async () => {
    const error = await createReranker(rerankerSettings(), {}, createRerankerRegistry()).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    expect((error as UnsupportedProviderError).component).toBe('Reranker');
    expect((error as UnsupportedProviderError).provider).toBe('none');
  });
});

describe('B5 · RerankerFactory 三个后端', () => {
  it('backend=none → NoneReranker', async () => {
    const reranker = await createReranker(rerankerSettings());

    expect(reranker).toBeInstanceOf(NoneReranker);
    expect(reranker.backend).toBe('none');
  });

  it('backend=llm + deps.llm → LLMReranker', async () => {
    const reranker = await createReranker(rerankerSettings({ backend: 'llm' }), {
      llm: new RecordingLLM(),
      prompt: '模板',
    });

    expect(reranker).toBeInstanceOf(LLMReranker);
    expect(reranker.backend).toBe('llm');
  });

  it('backend=llm 但没传 llm → LibsError（提示要用 createReranker(cfg, { llm })）', async () => {
    await expect(
      createReranker(rerankerSettings({ backend: 'llm' }), { prompt: '模板' }),
    ).rejects.toThrow(/需要 LLM 实例/);
  });

  it('backend=cross_encoder + deps.scorer → CrossEncoderReranker，model 透传', async () => {
    const reranker = await createReranker(
      rerankerSettings({ backend: 'cross_encoder', model: 'Xenova/bge-reranker-base' }),
      { scorer: async (_q, texts) => texts.map(() => 0) },
    );

    expect(reranker).toBeInstanceOf(CrossEncoderReranker);
    expect((reranker as CrossEncoderReranker).model).toBe('Xenova/bge-reranker-base');
  });

  it('backend=cross_encoder 不写 model → 用默认模型名', async () => {
    const reranker = await createReranker(rerankerSettings({ backend: 'cross_encoder' }));

    expect((reranker as CrossEncoderReranker).model).toBe('Xenova/ms-marco-MiniLM-L-6-v2');
  });

  it('createReranker 是 async（返回 Promise）', async () => {
    const pending = createReranker(rerankerSettings());

    expect(pending).toBeInstanceOf(Promise);
    await pending;
  });

  it('deps 的 endpoint / localModelPath / dtype 透传给 CrossEncoderReranker', async () => {
    const reranker = await createReranker(rerankerSettings({ backend: 'cross_encoder' }), {
      endpoint: 'https://hf-mirror.com',
      localModelPath: '/tmp/models',
      dtype: 'fp32',
    });

    const crossEncoder = reranker as CrossEncoderReranker;
    expect(crossEncoder.endpoint).toBe('https://hf-mirror.com');
    expect(crossEncoder.localModelPath).toBe('/tmp/models');
    expect(crossEncoder.dtype).toBe('fp32');
  });
});

describe('B5 · RerankerFactory 的 prompt 模板', () => {
  it('config/prompts/rerank.txt 已是真模板（不是占位）', () => {
    const template = readFileSync(DEFAULT_RERANK_PROMPT_PATH, 'utf8');

    expect(template).not.toContain('占位');
    expect(template).toContain('分数');
    expect(template.length).toBeGreaterThan(50);
  });

  it('backend=llm 不传 prompt → 从文件读模板并拼进 system', async () => {
    const llm = new RecordingLLM();

    const reranker = await createReranker(rerankerSettings({ backend: 'llm' }), { llm });
    await reranker.rerank('苹果有什么营养', [{ id: 'c1', text: '苹果富含维生素' }]);

    expect(llm.systems[0]).toContain('检索结果重排器');
  });

  it('deps.prompt 注入优先于文件（测试不用碰磁盘）', async () => {
    const llm = new RecordingLLM();

    const reranker = await createReranker(rerankerSettings({ backend: 'llm' }), {
      llm,
      prompt: '我的自定义重排模板',
    });
    await reranker.rerank('问题', [{ id: 'c1', text: '甲' }]);

    expect(llm.systems[0]).toContain('我的自定义重排模板');
    expect(llm.systems[0]).not.toContain('检索结果重排器');
  });

  it('未注册的 backend 报错（不静默回退）', async () => {
    const registry = createRerankerRegistry();

    await expect(
      createReranker(rerankerSettings({ backend: 'cohere' as RerankerSettings['backend'] }), {}, registry),
    ).rejects.toThrow(LibsError);
  });
});
