/**
 * B3 · Splitter 抽象接口（DEV_SPEC 3.3.3 / B3）
 *
 * 切分决定「一篇文档 → 哪些可检索的语义单元」：
 *  - 切太大：命中后上下文太长、噪声多，还浪费 token
 *  - 切太小：一句话被拦腰截断，语义不完整，检索不到
 *
 * 契约（4 条，测试里逐条钉死）：
 *  1. 空文本 / 纯空白 → 返回 `[]`（不是 `['']`，也不报错）
 *  2. **不增不删**：每个 chunk 都应是原文的片段（清洗/改写是 Transform 层的活，不是切分）
 *  3. 每个 chunk 长度 ≤ `chunk_size`（除非单个不可再分片段本身就超长）
 *  4. 构造期校验：`chunk_size > 0` 且 `0 ≤ chunk_overlap < chunk_size`
 *     —— overlap ≥ size 会让切分原地打转（死循环/永远切不完）
 *
 * 为什么把 chunkSize / chunkOverlap 放基类（而不是每个子类各写一份）：
 *   它们是所有切分策略共有的「形状」，基类构造器**统一校验一次**，
 *   子类只需要关心自己的切分算法（这是 abstract class 相对 interface 的实际收益）。
 */
import { LibsError } from '@/libs/errors';

export abstract class BaseSplitter {
  /** 策略名：'recursive' | 'semantic' | 'fixed_length'（与 settings.ingestion.splitter 一致） */
  abstract readonly strategy: string;

  readonly chunkSize: number;
  readonly chunkOverlap: number;

  protected constructor(chunkSize: number, chunkOverlap: number) {
    if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
      throw new LibsError(`chunk_size 必须是正整数，收到：${chunkSize}`);
    }
    if (!Number.isInteger(chunkOverlap) || chunkOverlap < 0) {
      throw new LibsError(`chunk_overlap 必须是非负整数，收到：${chunkOverlap}`);
    }
    if (chunkOverlap >= chunkSize) {
      throw new LibsError(
        `chunk_overlap(${chunkOverlap}) 必须小于 chunk_size(${chunkSize})，否则切分会原地打转`,
      );
    }

    this.chunkSize = chunkSize;
    this.chunkOverlap = chunkOverlap;
  }

  /** 把文本切成若干片段（顺序与原文一致） */
  abstract splitText(text: string): Promise<string[]>;

  /** 空文本 / 纯空白：统一短路成 `[]`，避免每个实现各写一遍判断 */
  protected isEmpty(text: string): boolean {
    return text.trim() === '';
  }
}
