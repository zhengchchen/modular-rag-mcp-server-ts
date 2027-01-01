/**
 * B7.8 · CrossEncoderReranker（注入 scorer，零模型 / 零网络）
 *
 * 默认 scorer（transformers.js）只在第一次 rerank 时懒加载；本机无外网，
 * 因此「真实下载权重 + 推理」没有在单测里跑（见 docs/SESSION_LOG.md 会话 4 的实测记录）。
 */
import { describe, expect, it } from 'vitest';

import {
  CrossEncoderReranker,
  DEFAULT_CROSS_ENCODER_DTYPE,
  DEFAULT_CROSS_ENCODER_MODEL,
  resolveModelHost,
  sigmoid,
} from '@/libs/reranker/cross_encoder_reranker';

import { runRerankerContract } from '../fixtures/reranker';

const CANDIDATES = [
  { id: 'c1', text: '苹果富含维生素和膳食纤维', score: 0.9 },
  { id: 'c2', text: '香蕉的种植方法与气候要求', score: 0.4 },
  { id: 'c3', text: '苹果派的烘焙步骤与温度', score: 0.7 },
];

/** 含「苹果」的给正 logit，其它给负 logit */
const fruitScorer = async (_query: string, texts: readonly string[]): Promise<number[]> =>
  texts.map((text) => (text.includes('苹果') ? 2 : -2));

runRerankerContract(
  'CrossEncoderReranker（细测）',
  async () => new CrossEncoderReranker({ scorer: fruitScorer }),
  { sorted: true },
);

describe('B7.8 · CrossEncoderReranker', () => {
  it('backend = cross_encoder；默认模型是 ONNX 仓库名（不是 Python 那套 cross-encoder/...）', () => {
    const reranker = new CrossEncoderReranker();

    expect(reranker.backend).toBe('cross_encoder');
    expect(reranker.model).toBe(DEFAULT_CROSS_ENCODER_MODEL);
    expect(DEFAULT_CROSS_ENCODER_MODEL).toBe('Xenova/ms-marco-MiniLM-L-6-v2');
  });

  it('model 可由 settings.rerank.model 覆盖', () => {
    const reranker = new CrossEncoderReranker({ model: 'Xenova/bge-reranker-base' });

    expect(reranker.model).toBe('Xenova/bge-reranker-base');
  });

  it('logit 经 sigmoid 归一化后按分数降序', async () => {
    const reranker = new CrossEncoderReranker({ scorer: fruitScorer });

    const results = await reranker.rerank('苹果有什么营养', CANDIDATES);

    expect(results.map((r) => r.candidate.id)).toEqual(['c1', 'c3', 'c2']);
    expect(results[0]?.score).toBeCloseTo(sigmoid(2), 6);
    expect(results[2]?.score).toBeCloseTo(sigmoid(-2), 6);
  });

  it('scorer 收到入参 query 与「与候选同序」的文本数组', async () => {
    const calls: { query: string; texts: readonly string[] }[] = [];
    const reranker = new CrossEncoderReranker({
      scorer: async (query, texts) => {
        calls.push({ query, texts });
        return texts.map(() => 1);
      },
    });

    await reranker.rerank('苹果有什么营养', CANDIDATES);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toBe('苹果有什么营养');
    expect(calls[0]?.texts).toEqual(CANDIDATES.map((candidate) => candidate.text));
  });

  it('scorer 返回条数与候选数不一致 → LibsError', async () => {
    const reranker = new CrossEncoderReranker({ scorer: async () => [1, 2] });

    await expect(reranker.rerank('问题', CANDIDATES)).rejects.toThrow(
      /分数条数（2）与候选数（3）不一致/,
    );
  });

  it('空候选集：完全不碰 scorer（也就不会加载模型）', async () => {
    let called = 0;
    const reranker = new CrossEncoderReranker({
      scorer: async () => {
        called += 1;
        return [];
      },
    });

    expect(await reranker.rerank('问题', [])).toEqual([]);
    expect(called).toBe(0);
  });

  it('模型懒加载：构造期不 import、不下载（本机无外网，构造期加载这里就会炸）', () => {
    expect(() => new CrossEncoderReranker()).not.toThrow();
  });

  it('sigmoid 基本性质', () => {
    expect(sigmoid(0)).toBe(0.5);
    expect(sigmoid(50)).toBeCloseTo(1, 6);
    expect(sigmoid(-50)).toBeCloseTo(0, 6);
  });
});

describe('B7.8 · 模型来源配置（镜像 / 本地权重 / dtype）', () => {
  it('resolveModelHost：都没设 → undefined（保持库默认 huggingface.co）', () => {
    const before = process.env.HF_ENDPOINT;
    delete process.env.HF_ENDPOINT;

    expect(resolveModelHost()).toBeUndefined();

    if (before !== undefined) {
      process.env.HF_ENDPOINT = before;
    }
  });

  it('resolveModelHost：自动补尾斜杠 / 去空白', () => {
    expect(resolveModelHost('https://hf-mirror.com')).toBe('https://hf-mirror.com/');
    expect(resolveModelHost('https://hf-mirror.com/')).toBe('https://hf-mirror.com/');
    expect(resolveModelHost('  https://hf-mirror.com  ')).toBe('https://hf-mirror.com/');
  });

  it('resolveModelHost：endpoint 参数优先于环境变量 HF_ENDPOINT', () => {
    const before = process.env.HF_ENDPOINT;
    process.env.HF_ENDPOINT = 'https://env-mirror.example';

    expect(resolveModelHost('https://param-mirror.example')).toBe('https://param-mirror.example/');
    expect(resolveModelHost()).toBe('https://env-mirror.example/');

    if (before === undefined) {
      delete process.env.HF_ENDPOINT;
    } else {
      process.env.HF_ENDPOINT = before;
    }
  });

  it('默认 dtype = q8（量化 ~23MB）；可传 fp32 覆盖', () => {
    expect(DEFAULT_CROSS_ENCODER_DTYPE).toBe('q8');
    expect(new CrossEncoderReranker().dtype).toBe('q8');
    expect(new CrossEncoderReranker({ dtype: 'fp32' }).dtype).toBe('fp32');
  });

  it('endpoint / localModelPath 记在实例上（懒加载时才写进 transformers.js 的 env）', () => {
    const reranker = new CrossEncoderReranker({
      endpoint: 'https://hf-mirror.com',
      localModelPath: '/tmp/models',
    });

    expect(reranker.endpoint).toBe('https://hf-mirror.com');
    expect(reranker.localModelPath).toBe('/tmp/models');
  });
});
