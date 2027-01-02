/**
 * 课 8 · 切片 10 · 浏览器上传（`POST /api/uploads` 的落地实现）
 *
 * **为什么是「原始字节流」而不是 `multipart/form-data`**：
 *  - Node 没有内置 multipart 解析器（要自己按 boundary 切，或引 `busboy` 这类依赖）；
 *  - `fetch(url, { method: 'POST', body: file })` 天然就是把 `File` 当 body 发原始字节；
 *  - base64 塞进 JSON 更差：体积 +33%，还要把整个文件读成字符串再 `JSON.parse`（内存翻倍）。
 *  代价：一次请求只能传一个文件（`filename` 走 query / 头），对「上传一份 PDF 去摄取」够用。
 *
 * 四条安全约定（`tests/unit/upload-service.test.ts` 钉住）：
 *  1. **文件名不进路径**：落盘名 = `{sha256 前 12 位}-{净化后的 basename}`，
 *     净化 = 拆掉所有路径 + 只留 `[A-Za-z0-9 中文 _ -]` + 折叠空白为 `-`；
 *     于是「上传到 `../../etc/cron.d/x`」这条路从根上不存在（没有目录部分可穿越）；
 *  2. **扩展名白名单 = loader 能吃的**（`supportedExtensions()`）：传上来解析不了的文件，
 *     等到摄取才炸就太晚了（而且那时已经花了 embedding 的钱）；
 *  3. **边读边计数**，超限立刻中断并清掉 `.tmp`（不「先落盘再判断」，那样磁盘会被打满）；
 *  4. **sha256 做命名前缀 = 内容寻址**：同内容重复上传落到同一个 path（天然幂等），
 *     也顺手给「这份文件是不是重复的」留了个凭据。
 */
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, mkdirSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';

import { supportedExtensions } from '@/libs/loader/loader_factory';

/** 默认上限 50MB：够放一份带图的 PDF，又不至于把磁盘打满 */
export const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** 文件名 / 扩展名不合法 → 400 */
export class UploadRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadRejectedError';
  }
}

/** 超过大小上限 → 413（带 maxBytes，方便页面提示「最大 50MB」） */
export class UploadTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`文件超过上限：最大 ${Math.floor(maxBytes / (1024 * 1024))} MB`);
    this.name = 'UploadTooLargeError';
    this.maxBytes = maxBytes;
  }
}

export interface UploadServiceOptions {
  /** 落盘目录（`settings.ingestion.paths.uploads_dir`）；不存在会自动创建 */
  readonly dir: string;
  /** 大小上限（字节），默认 50MB */
  readonly maxBytes?: number;
  /** 允许的扩展名；不传 = loader 支持的那些（白名单在 `sanitizeUploadName` 里就卡住了） */
  readonly allowedExtensions?: readonly string[];
}

export interface UploadResult {
  /** 服务器上的路径 —— **直接喂给 `POST /api/ingest` 的 `path`** */
  readonly path: string;
  /** 净化后的文件名（前端可以拿来显示） */
  readonly filename: string;
  readonly size: number;
  readonly sha256: string;
}

/**
 * 净化文件名并校验扩展名；不合法就抛 `UploadRejectedError`。
 * @param raw 客户端给的名字（**不可信输入**：可能带路径、可能是空串）
 */
export function sanitizeUploadName(raw: string | undefined): string {
  const original = (raw ?? '').trim();
  if (original === '') {
    throw new UploadRejectedError(
      '缺少文件名（用 ?filename=report.pdf 或 X-Upload-Filename 头指定）',
    );
  }
  // 先把 Windows 反斜杠统一成 /，再取最后一段 —— 目录部分一律丢掉，只留文件名
  const base = basename(original.replace(/\\/g, '/'));
  const extension = extname(base).toLowerCase();
  const supported = supportedExtensions();
  if (extension === '' || !supported.includes(extension)) {
    throw new UploadRejectedError(
      `不支持的文件类型 "${extension === '' ? '(无扩展名)' : extension}"；已支持：${supported.join(', ')}`,
    );
  }
  const stem = base.slice(0, base.length - extname(base).length);
  const safeStem = stem
    .replace(/[^A-Za-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '');
  if (safeStem === '') {
    throw new UploadRejectedError(`文件名净化后为空：${original}`);
  }
  return `${safeStem}${extension}`;
}

export class UploadService {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly allowedExtensions: readonly string[] | undefined;

  constructor(options: UploadServiceOptions) {
    // **必须 resolve 成绝对路径**：配置里写的是 `./data/uploads` 这种相对路径，
    // 而 `join('./data/uploads', 'a.pdf')` 会把开头的 `./` 规范化掉 →
    // 拿规范化后的路径去和相对 dir 比 `startsWith` 会误判「越界」（真机烟测抓到的 bug）。
    this.dir = resolve(options.dir);
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    this.allowedExtensions = options.allowedExtensions;
  }

  /**
   * 把请求体流式写到磁盘：先写 `.tmp`（边算 sha256 + 计数），读完再 `rename` 成最终名。
   * **任何失败都不留半截文件**（`.tmp` 会被删掉）。
   */
  async save(
    filename: string | undefined,
    stream: AsyncIterable<Buffer | Uint8Array | string>,
  ): Promise<UploadResult> {
    const safeName = sanitizeUploadName(filename);
    if (this.allowedExtensions !== undefined) {
      const extension = extname(safeName).toLowerCase();
      if (!this.allowedExtensions.includes(extension)) {
        throw new UploadRejectedError(
          `当前配置不允许 "${extension}"；允许：${this.allowedExtensions.join(', ')}`,
        );
      }
    }

    mkdirSync(this.dir, { recursive: true });
    const tmpPath = join(this.dir, `.upload-${randomUUID()}.tmp`);
    const hash = createHash('sha256');
    let size = 0;
    const out = createWriteStream(tmpPath);

    try {
      for await (const chunk of stream) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.byteLength;
        if (size > this.maxBytes) {
          throw new UploadTooLargeError(this.maxBytes);
        }
        hash.update(buffer);
        if (!out.write(buffer)) {
          await once(out, 'drain');
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.once('error', reject);
        out.end(() => resolve());
      });
    } catch (error) {
      out.destroy();
      await once(out, 'close').catch(() => undefined);
      await rm(tmpPath, { force: true });
      throw error;
    }

    const sha256 = hash.digest('hex');
    const finalPath = join(this.dir, `${sha256.slice(0, 12)}-${safeName}`);
    // 兜底防线（净化已经保证没有分隔符；这行是「万一将来有人改了净化」时的最后一道闸）。
    // 用 `dirname === dir` 而不是 `startsWith`：后者对「同前缀的兄弟目录」也会放行。
    if (dirname(finalPath) !== this.dir) {
      await rm(tmpPath, { force: true });
      throw new UploadRejectedError('文件名不合法（落盘路径越界）');
    }
    await rename(tmpPath, finalPath);
    return { path: finalPath, filename: safeName, size, sha256 };
  }
}
