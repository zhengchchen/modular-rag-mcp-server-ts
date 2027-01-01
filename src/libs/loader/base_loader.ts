/**
 * C3 · BaseLoader 抽象（DEV_SPEC C3 / 行 2389-2410）
 *
 * 职责：**把一种文件变成一个 Document**（文本 + 元数据）。再往下（切分 / 清洗 /
 * 向量化）都不归它管 —— 那是 C4 之后的层。
 *
 * 为什么抽象类里放 `readSource` / `titleOf`：
 *  - 所有 loader 都要「读字节 + 算 SHA256」，而且**算法必须一致**：
 *    C2 的幂等键、C4 的 chunk id、图片 id 全都依赖这个 hash。
 *    让每个子类各写一遍 = 迟早有一处忘加 `new Uint8Array` 或算错编码。
 *  - `titleOf` 是「没更好的标题时用文件名」，放进基类就当默认约定。
 *
 * 为什么 loader 自己不读 settings：libs 层只吃「传进来的东西」（同课 2 的工厂约定），
 * 图片落盘目录由调用方（课 3 的 pipeline）从 `settings.ingestion.paths` 传进来。
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';

import type { Document } from '@/core/types';
import { LibsError } from '@/libs/errors';

export abstract class BaseLoader {
  /** 支持的扩展名（小写、带点）；工厂按它路由 */
  abstract readonly extensions: readonly string[];

  /** 读文件并产出 Document（实现负责解析与降级） */
  abstract load(path: string): Promise<Document>;

  /**
   * 读原始字节 + 算 SHA256（共享实现）。
   * 读不到文件 → LibsError（带路径与 cause），不让裸 ENONT 冒到上层。
   */
  protected async readSource(path: string): Promise<{ bytes: Buffer; docHash: string }> {
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (cause) {
      throw new LibsError(`无法读取文件：${path}`, { cause });
    }
    return { bytes, docHash: createHash('sha256').update(bytes).digest('hex') };
  }

  /** 默认标题：文件名去掉扩展名（`knowledge-hub.pdf` → `knowledge-hub`） */
  protected titleOf(path: string): string {
    return basename(path, extname(path));
  }
}
