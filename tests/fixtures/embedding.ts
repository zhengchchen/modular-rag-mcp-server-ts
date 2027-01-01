/**
 * FakeEmbedding（测试夹具）
 *
 * 为什么需要它：C8 DenseEncoder / C10 BatchProcessor 的**契约**（条数、顺序、维度、
 * 空输入短路）与用哪个 provider 无关。真调 embedding 要花钱、要网络、还不确定
 * （bge-m3 同文本两次都有 ~3e-4 抖动）。所以这里给一个**确定性**替身：
 * 同一段文本永远得到同一个向量，不同文本不同向量。
 *
 * 另外记下每次 embed() 的入参 —— 断言「批是怎么分的」靠它（C10 的 batch_size）。
 */
import { BaseEmbedding } from '@/libs/embedding/base_embedding';

export interface FakeEmbeddingOptions {
  /** 声称的维度（undefined = 不声明，模拟「不知道维度的模型」） */
  readonly dimensions?: number;
  /** 实际吐出的维度，默认 = dimensions ?? 4（可以故意和 dimensions 不一致来测校验） */
  readonly actualDimensions?: number;
  /** 覆盖行为：抛错 / 返回自定义向量（测降级与维度校验） */
  readonly onEmbed?: (texts: readonly string[]) => Promise<number[][]> | number[][];
}

/** 把文本压成一个可复现的数（简单的滚动 hash，不求质量只求确定） */
function seedOf(text: string): number {
  let seed = 7;
  for (const char of text) {
    seed = (seed * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003;
  }
  return seed;
}

/** 确定性向量：同文本同向量，长度 = dim */
export function fakeVector(text: string, dim: number): number[] {
  const seed = seedOf(text);
  return Array.from({ length: dim }, (_, index) => Number((((seed + index * 17) % 97) / 97).toFixed(4)));
}

export class FakeEmbedding extends BaseEmbedding {
  readonly provider = 'fake';
  readonly model = 'fake-embedding';
  readonly dimensions?: number;

  /** 每次调用的入参（顺序敏感 → 用来断言 batch 边界） */
  readonly calls: string[][] = [];

  private readonly actualDimensions: number;
  private readonly onEmbed?: FakeEmbeddingOptions['onEmbed'];

  constructor(options: FakeEmbeddingOptions = {}) {
    super();
    this.dimensions = options.dimensions;
    this.actualDimensions = options.actualDimensions ?? options.dimensions ?? 4;
    this.onEmbed = options.onEmbed;
  }

  override async embed(texts: readonly string[]): Promise<number[][]> {
    this.calls.push([...texts]);
    if (this.onEmbed !== undefined) {
      return await this.onEmbed(texts);
    }
    return texts.map((text) => fakeVector(text, this.actualDimensions));
  }
}
