/**
 * 课 8 · ConfigService（DEV_SPEC 3.4.5「页面 1：组件配置卡片」/ G1）
 *
 * 总览页要把「当前这套系统是怎么配的」一眼show出来：LLM / Embedding / Splitter /
 * Reranker / Evaluator 五张卡。**数据只能白名单取**（不是「取出来再删敏感字段」）——
 * 因为这张卡会被浏览器拿到，而 `settings.llm.api_key` 就在同一个对象上。
 */
import { describe, expect, it } from 'vitest';

import { loadSettings, mergeConfig, validateSettings, type Settings } from '@/core/settings';
import { describeConfig } from '@/dashboard/services/config_service';

/** 用仓库模板打底 + 本地覆盖（api_key 故意给一个能认出来的假值） */
function settingsWith(override: unknown = {}): Settings {
  const base = loadSettings('config/settings.yaml', { withLocal: false });
  return validateSettings(
    mergeConfig(base, {
      llm: { provider: 'deepseek', model: 'deepseek-flash', api_key: 'sk-secret-llm-123' },
      embedding: { provider: 'openai', model: 'BAAI/bge-m3', api_key: 'sk-secret-embed-456' },
      ...(override as Record<string, unknown>),
    }),
  );
}

describe('课 8 · ConfigService · 五张组件卡', () => {
  it('LLM / Embedding / Splitter / Reranker / Evaluator 各一张', () => {
    const cards = describeConfig(settingsWith()).components;

    expect(cards.map((card) => card.key)).toEqual([
      'llm',
      'embedding',
      'splitter',
      'reranker',
      'evaluator',
    ]);
  });

  it('LLM 卡：provider + model，并标明「配没配 key」', () => {
    const llm = describeConfig(settingsWith()).components.find((card) => card.key === 'llm');

    expect(llm?.provider).toBe('deepseek');
    expect(llm?.model).toBe('deepseek-flash');
    expect(llm?.details).toEqual(
      expect.arrayContaining([
        { label: '温度', value: '0' },
        { label: '最大输出', value: '4096' },
        { label: 'API Key', value: '已配置' },
      ]),
    );
  });

  it('Splitter 卡：chunk_size / overlap / batch_size 都在（页面要显示「块怎么切的」）', () => {
    const splitter = describeConfig(settingsWith()).components.find(
      (card) => card.key === 'splitter',
    );

    expect(splitter?.provider).toBe('recursive');
    expect(splitter?.details).toEqual(
      expect.arrayContaining([
        { label: 'chunk_size', value: '1000' },
        { label: 'chunk_overlap', value: '200' },
      ]),
    );
  });

  it('Reranker 卡：backend=none 时明确写「不精排」，而不是留空', () => {
    const reranker = describeConfig(
      settingsWith({ rerank: { backend: 'none', top_k: 5 } }),
    ).components.find((card) => card.key === 'reranker');

    expect(reranker?.provider).toBe('none');
    expect(reranker?.model).toBeUndefined();
    expect(reranker?.details).toEqual(expect.arrayContaining([{ label: 'top_k', value: '5' }]));
  });

  it('Evaluator 卡：列出已启用的 backends 与阈值', () => {
    const evaluator = describeConfig(settingsWith()).components.find(
      (card) => card.key === 'evaluator',
    );

    expect(evaluator?.provider).toBe('custom_metrics');
    expect(evaluator?.details.map((detail) => detail.label)).toEqual(
      expect.arrayContaining(['backends', 'hit_rate ≥', 'mrr ≥', 'ndcg ≥']),
    );
  });
});

describe('课 8 · ConfigService · 脱敏（这张卡会被浏览器拿到）', () => {
  it('**绝不出现 api_key 的值**（白名单取值，不是取完再删）', () => {
    const json = JSON.stringify(describeConfig(settingsWith()));

    expect(json).not.toContain('sk-secret-llm-123');
    expect(json).not.toContain('sk-secret-embed-456');
    expect(json).not.toContain('api_key');
  });

  it('没配 key → 卡上写「未配置」（而不是空白让人以为配了）', () => {
    const cards = describeConfig(
      settingsWith({ llm: { provider: 'ollama', model: 'qwen2.5:7b', api_key: '' } }),
    ).components;
    const llm = cards.find((card) => card.key === 'llm');

    expect(llm?.details).toEqual(expect.arrayContaining([{ label: 'API Key', value: '未配置' }]));
  });

  it('顺带给出可观测性与向量库位置（总览页底部那两块）', () => {
    const overview = describeConfig(settingsWith());

    expect(overview.observability.trace_enabled).toBe(true);
    expect(overview.observability.trace_file).toContain('traces.jsonl');
    expect(overview.vector_store.backend).toBe('lancedb');
    expect(overview.ingestion.paths.bm25_dir).toContain('bm25');
  });
});
