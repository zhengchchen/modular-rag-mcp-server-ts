/**
 * 课 3 · Vision LLM（C7 ImageCaptioner 的地基）
 *
 * 三组：
 *  1. **配置**：`vision` 是**可选段**（不配 = 不做图片描述），`ingestion.image_captioning.enabled` 默认 false；
 *  2. **工厂**：与其它工厂同一套约定（可注入注册表、未注册 provider 抛错、不静默兜底）；
 *  3. **OpenAI 兼容实现**：多模态消息长什么样（text + image_url data URI）、错误脱敏。
 *     全程 stub fetch，不打网络、不花钱。
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_IMAGE_CAPTIONING, SettingsError, validateSettings } from '@/core/settings';
import { ProviderCallError, ProviderConfigError, UnsupportedProviderError } from '@/libs/errors';
import { BaseVisionLLM } from '@/libs/vision/base_vision_llm';
import {
  createOpenAIVisionLLM,
  OPENAI_VISION_DEFAULT_BASE_URL,
} from '@/libs/vision/openai_vision_llm';
import {
  createVisionLLM,
  createVisionRegistry,
  type VisionSettings,
} from '@/libs/vision/vision_factory';

import { stubFetch } from '../fixtures/stub_fetch';

/** 其余段补齐（vision / ingestion 都可能缺省） */
function raw(overrides: Record<string, unknown> = {}): unknown {
  return {
    llm: { provider: 'openai', model: 'gpt-4o' },
    embedding: { provider: 'openai', model: 'text-embedding-3-small' },
    vector_store: { backend: 'lancedb', persist_directory: './data/db/lancedb' },
    retrieval: {},
    rerank: {},
    evaluation: {},
    observability: {},
    ingestion: {},
    ...overrides,
  };
}

describe('课 3 · vision / image_captioning 配置', () => {
  it('`vision` 是可选段：不写也能通过校验，值为 undefined（老配置不受影响）', () => {
    const settings = validateSettings(raw());

    expect(settings.vision).toBeUndefined();
  });

  it('写了 vision 就校验字段，并给出 max_tokens 默认值', () => {
    const settings = validateSettings(raw({ vision: { provider: 'openai', model: 'gpt-4o-mini' } }));

    expect(settings.vision?.model).toBe('gpt-4o-mini');
    expect(settings.vision?.max_tokens).toBe(512);
  });

  it('vision 缺 model → SettingsError，错误路径精确到 vision.model', () => {
    expect(() => validateSettings(raw({ vision: { provider: 'openai' } }))).toThrow(SettingsError);
    expect(() => validateSettings(raw({ vision: { provider: 'openai' } }))).toThrow(/vision\.model/);
  });

  it('vision.provider 只接受已实现的 openai（枚举之外直接拒）', () => {
    expect(() =>
      validateSettings(raw({ vision: { provider: 'anthropic', model: 'x' } })),
    ).toThrow(/vision\.provider/);
  });

  it('ingestion.image_captioning 默认 { enabled: false }：没配就不做图片描述', () => {
    const settings = validateSettings(raw());

    expect(settings.ingestion.image_captioning).toEqual(DEFAULT_IMAGE_CAPTIONING);
    expect(settings.ingestion.image_captioning.enabled).toBe(false);
  });

  it('可以显式打开', () => {
    const settings = validateSettings(raw({ ingestion: { image_captioning: { enabled: true } } }));

    expect(settings.ingestion.image_captioning.enabled).toBe(true);
  });
});

function visionSettings(overrides: Partial<VisionSettings> = {}): VisionSettings {
  return {
    provider: 'openai',
    model: 'gpt-4o-mini',
    api_key: 'sk-vision-test-key',
    max_tokens: 512,
    ...overrides,
  };
}

describe('课 3 · Vision 工厂', () => {
  it('默认注册表已注册 openai：createVisionLLM 造出 BaseVisionLLM 实例', async () => {
    const vision = await createVisionLLM(visionSettings());

    expect(vision).toBeInstanceOf(BaseVisionLLM);
    expect(vision.provider).toBe('openai');
    expect(vision.model).toBe('gpt-4o-mini');
  });

  it('注入空注册表 → UnsupportedProviderError（不静默兜底，消息列出已支持项）', async () => {
    await expect(createVisionLLM(visionSettings(), createVisionRegistry())).rejects.toBeInstanceOf(
      UnsupportedProviderError,
    );
    await expect(createVisionLLM(visionSettings(), createVisionRegistry())).rejects.toThrow(
      /openai/,
    );
  });

  it('注入自有注册表 → 按 provider 名路由（测试用 Fake 不污染生产表）', async () => {
    class CustomVision extends BaseVisionLLM {
      readonly provider = 'custom';
      readonly model = 'custom-model';
      override async caption(): Promise<{ content: string; model: string }> {
        return { content: 'ok', model: this.model };
      }
    }
    const registry = createVisionRegistry().register('custom', () => new CustomVision());

    const vision = await createVisionLLM(visionSettings({ provider: 'custom' as 'openai' }), registry);

    expect(vision.provider).toBe('custom');
  });
});

const COMPLETION = {
  id: 'chatcmpl-vision',
  object: 'chat.completion',
  created: 1_700_000_000,
  model: 'gpt-4o-mini',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: '一张柱状图，显示 2026 年各季度营收' },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 300, completion_tokens: 20, total_tokens: 320 },
};

const IMAGE = { mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' };

describe('课 3 · OpenAIVisionLLM', () => {
  it('缺 api_key → 构造期 fail-fast：ProviderConfigError', () => {
    expect(() => createOpenAIVisionLLM(visionSettings({ api_key: undefined }))).toThrow(
      ProviderConfigError,
    );
  });

  it('caption() 请求形状：URL / Bearer / model / text + image_url(data URI) / max_tokens', async () => {
    const { fetch, requests } = stubFetch(200, COMPLETION);
    const vision = createOpenAIVisionLLM(visionSettings(), { fetch });

    await vision.caption([{ role: 'user', text: '请描述这张图片', images: [IMAGE] }]);

    const request = requests[0];
    expect(request?.url).toBe(`${OPENAI_VISION_DEFAULT_BASE_URL}/chat/completions`);
    expect(request?.method).toBe('POST');
    expect(request?.headers.get('authorization')).toBe('Bearer sk-vision-test-key');
    expect(request?.body.model).toBe('gpt-4o-mini');
    expect(request?.body.max_tokens).toBe(512);
    expect(request?.body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: '请描述这张图片' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${IMAGE.dataBase64}` } },
        ],
      },
    ]);
  });

  it('system 消息保持字符串 content（不塞 parts 数组）', async () => {
    const { fetch, requests } = stubFetch(200, COMPLETION);
    const vision = createOpenAIVisionLLM(visionSettings(), { fetch });

    await vision.caption([
      { role: 'system', text: '你是图片描述助手' },
      { role: 'user', text: '描述它', images: [IMAGE] },
    ]);

    const messages = requests[0]?.body.messages as { role: string; content: unknown }[];
    expect(messages[0]).toEqual({ role: 'system', content: '你是图片描述助手' });
  });

  it('响应映射：content / model / usage', async () => {
    const { fetch } = stubFetch(200, COMPLETION);
    const vision = createOpenAIVisionLLM(visionSettings(), { fetch });

    const response = await vision.caption([{ role: 'user', text: '描述它', images: [IMAGE] }]);

    expect(response.content).toBe('一张柱状图，显示 2026 年各季度营收');
    expect(response.model).toBe('gpt-4o-mini');
    expect(response.usage).toEqual({ promptTokens: 300, completionTokens: 20 });
  });

  it('HTTP 错误 → ProviderCallError 带状态码，且消息里不出现 api_key', async () => {
    const { fetch } = stubFetch(429, {
      error: { message: 'rate limited for key sk-vision-test-key' },
    });
    const vision = createOpenAIVisionLLM(visionSettings(), { fetch });

    let caught: unknown;
    try {
      await vision.caption([{ role: 'user', text: '描述它', images: [IMAGE] }]);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProviderCallError);
    expect((caught as ProviderCallError).status).toBe(429);
    expect((caught as ProviderCallError).message).not.toContain('sk-vision-test-key');
    expect((caught as ProviderCallError).message).toContain('***');
  });
});
