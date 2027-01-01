/**
 * B3 · Splitter 抽象接口与工厂（对应 spec 的 tests/unit/test_splitter_factory.py）
 *
 * 与其他组件工厂的差别（也是这节课的坑点）：
 *  **切分配置住在 settings.ingestion 里**（splitter / chunk_size / chunk_overlap），
 *  没有单独的 `splitter:` 段，所以选型键是 `cfg.splitter`。
 */
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_IMAGE_CAPTIONING, DEFAULT_INGESTION_PATHS, loadSettings } from '@/core/settings';
import { LibsError, UnsupportedProviderError } from '@/libs/errors';
import { BaseSplitter } from '@/libs/splitter/base_splitter';
import { RecursiveSplitter } from '@/libs/splitter/recursive_splitter';
import {
  createSplitter,
  createSplitterRegistry,
  defaultSplitterRegistry,
  type SplitterSettings,
} from '@/libs/splitter/splitter_factory';

const SETTINGS_PATH = resolve(process.cwd(), 'config/settings.yaml');

/** 测试用 Fake Splitter：只把「前 chunkSize 个字符」当一段，便于断言路由与配置透传 */
class FakeSplitter extends BaseSplitter {
  readonly strategy: string;
  readonly calls: string[] = [];

  constructor(cfg: SplitterSettings) {
    super(cfg.chunk_size, cfg.chunk_overlap); // 基类构造器会校验配置合法性
    this.strategy = cfg.splitter;
  }

  async splitText(text: string): Promise<string[]> {
    this.calls.push(text);
    if (this.isEmpty(text)) {
      return [];
    }
    return [text.slice(0, this.chunkSize)];
  }
}

function splitterSettings(overrides: Partial<SplitterSettings> = {}): SplitterSettings {
  return {
    chunk_size: 100,
    chunk_overlap: 10,
    splitter: 'recursive',
    batch_size: 100,
    chunk_refiner: { use_llm: false },
    metadata_enricher: { use_llm: false },
    image_captioning: DEFAULT_IMAGE_CAPTIONING, // 课 3 C7（切分用不到，类型要求补齐）
    paths: DEFAULT_INGESTION_PATHS, // 课 3 新增的落盘路径（切分本身用不到，但类型要求补齐）
    ...overrides,
  };
}

describe('B3 · SplitterFactory 配置驱动路由', () => {
  it('注入表注册 recursive → createSplitter 返回对应实现，配置透传（chunkSize/chunkOverlap）', async () => {
    const cfg = splitterSettings({ chunk_size: 128, chunk_overlap: 32 });
    const registry = createSplitterRegistry().register('recursive', (c) => new FakeSplitter(c));

    const splitter = await createSplitter(cfg, registry);

    expect(splitter).toBeInstanceOf(BaseSplitter);
    expect(splitter).toBeInstanceOf(FakeSplitter);
    expect(splitter.chunkSize).toBe(128);
    expect(splitter.chunkOverlap).toBe(32);
    expect(splitter.strategy).toBe('recursive');
  });

  it('空注册表不静默兜底：UnsupportedProviderError（component = Splitter）', async () => {
    const error = await createSplitter(splitterSettings(), createSplitterRegistry()).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    const typed = error as UnsupportedProviderError;
    expect(typed.component).toBe('Splitter');
    expect(typed.provider).toBe('recursive');
    expect(typed.supported).toEqual([]);
    expect(typed.message).toContain('（无）');
  });

  it('部分注册也不兜底：semantic 尚未实现 → 报错并列出已支持项', async () => {
    const registry = createSplitterRegistry().register('recursive', (c) => new FakeSplitter(c));

    const error = await createSplitter(
      splitterSettings({ splitter: 'semantic' }),
      registry,
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    const typed = error as UnsupportedProviderError;
    expect(typed.provider).toBe('semantic');
    expect(typed.supported).toEqual(['recursive']);
  });

  it('默认注册表当前只注册了 recursive（semantic / fixed_length 尚未实现）', () => {
    expect(defaultSplitterRegistry.names).toEqual(['recursive']);
  });

  it('用真实 config/settings.yaml 的 settings.ingestion 驱动选型（默认表能造出对应策略）', async () => {
    const settings = loadSettings(SETTINGS_PATH);

    const splitter = await createSplitter(settings.ingestion);

    // 真实配置里的 splitter 可能被改（recursive / semantic / fixed_length），
    // 所以断言「默认表认识它 + 参数透传」，不写死具体策略名
    expect(defaultSplitterRegistry.has(settings.ingestion.splitter)).toBe(true);
    expect(splitter).toBeInstanceOf(BaseSplitter);
    expect(splitter.strategy).toBe(settings.ingestion.splitter);
    expect(splitter.chunkSize).toBe(settings.ingestion.chunk_size);
    expect(splitter.chunkOverlap).toBe(settings.ingestion.chunk_overlap);
  });

  it('注入表与默认注册表互相隔离（测试不污染生产表）', () => {
    const registry = createSplitterRegistry().register('fake', (c) => new FakeSplitter(c));

    expect(registry.has('fake')).toBe(true);
    expect(defaultSplitterRegistry.has('fake')).toBe(false);
  });
});

describe('B3 · BaseSplitter 构造期校验（不合法配置立刻失败）', () => {
  it('chunk_overlap >= chunk_size → 抛 LibsError（否则切分会原地打转）', () => {
    let caught: unknown;
    try {
      new FakeSplitter(splitterSettings({ chunk_size: 100, chunk_overlap: 100 }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(LibsError);
    expect((caught as LibsError).message).toContain('chunk_overlap');
  });

  it('chunk_size 非正数 → 抛 LibsError', () => {
    let caught: unknown;
    try {
      new FakeSplitter(splitterSettings({ chunk_size: 0, chunk_overlap: 0 }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(LibsError);
    expect((caught as LibsError).message).toContain('chunk_size');
  });

  it('BaseSplitter 是抽象类：不能直接实例化（tsc 把关）', () => {
    // @ts-expect-error BaseSplitter 是抽象类，不能被 new
    const instance = new BaseSplitter(100, 10);

    expect(instance).toBeInstanceOf(BaseSplitter);
  });
});
