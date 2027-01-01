/**
 * FakeSplitter（测试夹具）
 *
 * 为什么需要它：`DocumentChunker`（C4）的 6 条增值职责全是「业务对象转换」，
 * 和「怎么切」无关。用真的 RecursiveSplitter 测 chunk_id / 图片分发 / offset，
 * 断言就得跟着分隔符算法走，一改策略测试全红。所以这里做一个可控的替身：
 * 你给什么片段，它就返回什么片段 —— 把「切分」这一层完全隔离掉。
 *
 * 仍然继承 `BaseSplitter`（不是 `implements`）的原因：DocumentChunker 依赖
 * `chunkOverlap`（算 offset 的回退窗口）与基类构造期校验，这正好验证了
 * 「abstract class 比 interface 更能承载共享契约」这个决定。
 */
import { BaseSplitter } from '@/libs/splitter/base_splitter';

/** 固定片段列表，或按输入文本现算（想验降级/改写时用函数） */
export type FakePieces = readonly string[] | ((text: string) => string[]);

export class FakeSplitter extends BaseSplitter {
  readonly strategy = 'fake';

  /** 记录被调用的入参，用来断言「chunker 确实把 Document.text 交给了 splitter」 */
  readonly calls: string[] = [];

  constructor(
    private readonly pieces: FakePieces,
    chunkSize = 100,
    chunkOverlap = 0,
  ) {
    super(chunkSize, chunkOverlap);
  }

  async splitText(text: string): Promise<string[]> {
    this.calls.push(text);
    return typeof this.pieces === 'function' ? this.pieces(text) : [...this.pieces];
  }
}
