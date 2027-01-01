/**
 * 课 4 · `retrieval.k1` / `retrieval.b`（D3 BM25 打分的两个旋钮）
 *
 * 为什么要给默认值而不是要求必填：它们是**打分公式的超参**，不是「选哪个后端」。
 * 绝大多数人不需要动它们；但一旦要调（评估里试 1.2/1.5、b 0.75/0.5），
 * 必须能从配置改，而不是去改代码常量 —— 否则「调参」= 发版。
 *
 * 默认值取自经典 Okapi BM25：`k1 = 1.2`、`b = 0.75`（保守取值；`b` 先按 0.75 = 部分长度归一）。
 * 与 `ingestion.paths` 同一种写法：**逐字段 default**，老配置不写也能跑。
 */
import { describe, expect, it } from 'vitest';

import { SettingsError, validateSettings } from '@/core/settings';

/** 其余段的必填 key 补齐（它们的其余字段都有默认值） */
function raw(retrieval: unknown): unknown {
  return {
    llm: { provider: 'openai', model: 'gpt-4o' },
    embedding: { provider: 'openai', model: 'text-embedding-3-small' },
    vector_store: { backend: 'lancedb', persist_directory: './data/db/lancedb' },
    retrieval,
    rerank: {},
    evaluation: {},
    observability: {},
    ingestion: {},
  };
}

describe('课 4 · retrieval.k1 / b', () => {
  it('不写 k1 / b 时走默认值 1.2 / 0.75（经典 Okapi BM25 取值）', () => {
    const settings = validateSettings(raw({}));

    expect(settings.retrieval.k1).toBe(1.2);
    expect(settings.retrieval.b).toBe(0.75);
  });

  it('可以显式覆盖（调参不该改代码常量）', () => {
    const settings = validateSettings(raw({ k1: 1.5, b: 0.5 }));

    expect(settings.retrieval.k1).toBe(1.5);
    expect(settings.retrieval.b).toBe(0.5);
  });

  it('k1 必须为正数（0 会让 BM25 退化成「只看 idf」，负数是毫无意义的）', () => {
    expect(() => validateSettings(raw({ k1: 0 }))).toThrow(SettingsError);
    expect(() => validateSettings(raw({ k1: -1 }))).toThrow(/retrieval\.k1/);
  });

  it('b 必须落在 [0, 1]（它是「长度归一化强度」的比例系数）', () => {
    expect(() => validateSettings(raw({ b: -0.1 }))).toThrow(/retrieval\.b/);
    expect(() => validateSettings(raw({ b: 1.5 }))).toThrow(SettingsError);
    expect(validateSettings(raw({ b: 0 })).retrieval.b).toBe(0); // 边界值可以用
    expect(validateSettings(raw({ b: 1 })).retrieval.b).toBe(1);
  });
});
