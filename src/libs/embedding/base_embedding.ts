/**
 * B2 · Embedding 抽象接口（DEV_SPEC 3.3.3 / B2）
 *
 * 为什么需要这一层：
 *   向量化是 Ingestion（写入）与 Retrieval（查询）**两条链路共用**的能力。
 *   不同 provider（OpenAI / Azure / Ollama / 以后可能本地 BGE）差异在于：
 *   端点、批量上限、是否支持自定义维度、返回结构。
 *   上层只该问一件事：「给我一批文本，给我一批等长向量」。
 *
 * 契约（**必须兑现的三条**）：
 *  1. **输出长度 === 输入长度**，顺序一一对应（第 i 条文本 → 第 i 个向量）。
 *     这条是后续能对上的前提：chunk 与向量错位是 RAG 里最难查的 bug 之一。
 *  2. 空输入 → 返回 `[]`（**不发请求**）。上游可能过滤后变空，不应该因此报错或打网络。
 *  3. 每个向量的维度稳定（同一次会话内不能一次 1536 一次 768，
 *     否则向量库里新旧数据无法比较）。
 *
 * 设计取舍：
 *  - 用 abstract class：可以放**共享实现**（`embedOne` 就是把单条包成批量的薄壳）。
 *  - `dimensions` 可选：有的模型维度写死（如 text-embedding-ada-002 = 1536），
 *    有的可配（text-embedding-3 系列支持 dimensions 参数），不知道就留 undefined。
 *  - 方法名用 `embed`（与 spec B2 一致），不是 `embedBatch` —— 契约本身就是批量的。
 */
import { LibsError } from '@/libs/errors';

export abstract class BaseEmbedding {
  /** provider 身份：'openai' | 'azure' | 'ollama'（日志 / trace 用来区分后端） */
  abstract readonly provider: string;

  /** 模型名（Azure 下是部署名） */
  abstract readonly model: string;

  /** 向量维度：未知时为 undefined（不要瞎猜，猜错会让向量库校验失效） */
  abstract readonly dimensions?: number;

  /**
   * 批量向量化。
   * @param texts 待向量化文本（顺序敏感）
   * @returns 与 `texts` 等长、顺序一致的向量数组
   */
  abstract embed(texts: readonly string[]): Promise<number[][]>;

  /**
   * 单条向量化的便捷方法（查询链路用得多：一次只 embed 一个问题）。
   * 放在基类里，避免每个 provider 各写一遍「包成数组再取第 0 个」。
   */
  async embedOne(text: string): Promise<number[]> {
    const [vector] = await this.embed([text]);
    if (vector === undefined) {
      throw new LibsError(`${this.provider} embed 返回了空结果（期望 1 条向量）`);
    }
    return vector;
  }
}
