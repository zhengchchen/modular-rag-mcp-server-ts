/**
 * 课 3 · `ingestion.paths` 配置（C2/C11/C13 的落盘位置）
 *
 * 为什么单开一个测试文件：`paths` 是课 3 唯一新增的配置段，
 * 它的默认值决定了「不写配置也能跑」以及「测试能把产物指到 tmp 目录」。
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_INGESTION_PATHS, validateSettings } from '@/core/settings';

/** 其余 7 段的必填 key 补齐（它们的其余字段都有默认值） */
function raw(ingestion: unknown): unknown {
  return {
    llm: { provider: 'openai', model: 'gpt-4o' },
    embedding: { provider: 'openai', model: 'text-embedding-3-small' },
    vector_store: { backend: 'lancedb', persist_directory: './data/db/lancedb' },
    retrieval: {},
    rerank: {},
    evaluation: {},
    observability: {},
    ingestion,
  };
}

describe('课 3 · ingestion.paths', () => {
  it('不写 paths 时全部走默认值（老配置不会因为新增字段而挂）', () => {
    const settings = validateSettings(raw({}));

    expect(settings.ingestion.paths).toEqual(DEFAULT_INGESTION_PATHS);
  });

  it('默认值是 spec 指定的位置（data/ 下，目录由代码按需创建）', () => {
    expect(DEFAULT_INGESTION_PATHS.integrity_db).toBe('./data/db/ingestion_history.db');
    expect(DEFAULT_INGESTION_PATHS.images_dir).toBe('./data/images');
    expect(DEFAULT_INGESTION_PATHS.bm25_dir).toBe('./data/db/bm25');
    expect(DEFAULT_INGESTION_PATHS.image_db).toBe('./data/db/image_index.db');
  });

  it('只覆盖其中一个字段时，其余仍取默认（逐字段 default）', () => {
    const settings = validateSettings(raw({ paths: { integrity_db: '/tmp/x/history.db' } }));

    expect(settings.ingestion.paths.integrity_db).toBe('/tmp/x/history.db');
    expect(settings.ingestion.paths.bm25_dir).toBe('./data/db/bm25');
  });

  it('空字符串路径被拒（fail-fast，而不是悄悄写到 cwd）', () => {
    expect(() => validateSettings(raw({ paths: { images_dir: '' } }))).toThrow(
      /ingestion\.paths\.images_dir/,
    );
  });
});
