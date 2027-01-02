/**
 * 课 8 · 切片 10 · 浏览器上传（UploadService）
 *
 * 为什么是「原始字节流」而不是 `multipart/form-data`：
 *  - Node 没有内置 multipart 解析器（要自己按 boundary 切，或引 busboy）；
 *  - `fetch(url, { method:'POST', body: file })` 天然就是把 `File` 当 body 发原始字节；
 *  - base64 塞 JSON 更差：体积 +33%，还要把整个文件读成字符串再 parse。
 *
 * 四条安全约定（本文件钉住）：
 *  1. **文件名不入路径**：落盘名 = `{sha256 前 12 位}-{净化后的 basename}`，
 *     净化后断言不含路径分隔符、不含 `..` —— 从根上消灭「上传到 ../../etc/xxx」；
 *  2. **扩展名白名单** = loader 能吃的（`.pdf/.md/.markdown/.txt`）：
 *     传上来不能解析的文件，等到摄取才炸就太晚了；
 *  3. **边读边计数**，超限立刻中断并**不留半截文件**（不「先落盘再判断」）；
 *  4. 命名的 sha 前缀让**同内容天然幂等**（同 sha 同路径，重复上传就覆盖）。
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  UploadRejectedError,
  UploadService,
  UploadTooLargeError,
  sanitizeUploadName,
} from '@/dashboard/services/upload_service';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-upload-test-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 把若干段文本做成「请求体流」（模拟 HTTP body 的分块到达） */
function body(...chunks: string[]): AsyncIterable<Buffer> {
  return (async function* generate() {
    for (const chunk of chunks) {
      yield Buffer.from(chunk, 'utf8');
    }
  })();
}

describe('课 8 · 上传 · sanitizeUploadName（文件名净化 + 扩展名白名单）', () => {
  it('正常文件名保留（中文、空格、括号都能过）', () => {
    expect(sanitizeUploadName('report.pdf')).toBe('report.pdf');
    expect(sanitizeUploadName('混合检索 指南.md')).toBe('混合检索-指南.md');
  });

  it('路径穿越被拆掉：`../../etc/passwd.pdf` 只剩 basename（且不含 / 与 ..）', () => {
    const safe = sanitizeUploadName('../../etc/passwd.pdf');

    expect(safe).not.toContain('/');
    expect(safe).not.toContain('..');
    expect(safe.endsWith('.pdf')).toBe(true);
    expect(safe).toContain('passwd');
  });

  it('Windows 风格路径同样拆掉（`C:\\tmp\\x.pdf`）', () => {
    const safe = sanitizeUploadName('C:\\tmp\\x.pdf');

    expect(safe).not.toContain('\\');
    expect(safe.endsWith('.pdf')).toBe(true);
  });

  it('扩展名不在 loader 白名单 → UploadRejectedError（消息里带已支持列表）', () => {
    expect(() => sanitizeUploadName('virus.exe')).toThrow(UploadRejectedError);
    expect(() => sanitizeUploadName('virus.exe')).toThrow(/\.pdf/);
  });

  it('没有扩展名 / 空文件名 → UploadRejectedError', () => {
    expect(() => sanitizeUploadName('noext')).toThrow(UploadRejectedError);
    expect(() => sanitizeUploadName('   ')).toThrow(UploadRejectedError);
    expect(() => sanitizeUploadName(undefined)).toThrow(UploadRejectedError);
  });

  it('净化后变成空的（只有一个 `.pdf` 或只有符号）→ 拒绝，不硬造名字', () => {
    expect(() => sanitizeUploadName('.pdf')).toThrow(UploadRejectedError);
    expect(() => sanitizeUploadName('@@@@.pdf')).toThrow(UploadRejectedError);
  });
});

describe('课 8 · 上传 · UploadService.save（流式落盘）', () => {
  it('落盘成功：返回 path / size / sha256，且文件内容与上传字节一致', async () => {
    const dir = tempDir();
    const service = new UploadService({ dir });

    const result = await service.save('report.pdf', body('%PDF-1.4 ', 'hello'));

    expect(result.size).toBe(14);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(result.path, 'utf8')).toBe('%PDF-1.4 hello');
    expect(result.path.startsWith(dir)).toBe(true);
  });

  it('落盘名 = `{sha256 前 12 位}-{净化名}`（文件名不进路径的目录部分）', async () => {
    const dir = tempDir();
    const service = new UploadService({ dir });

    const result = await service.save('../../evil/report.pdf', body('x'));

    expect(result.filename).toBe('report.pdf');
    expect(result.path).toBe(join(dir, `${result.sha256.slice(0, 12)}-report.pdf`));
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('同名同内容上传两次 → 同一个 path（内容寻址 → 幂等），目录里也只有 1 个文件', async () => {
    const dir = tempDir();
    const service = new UploadService({ dir });

    const first = await service.save('a.pdf', body('same-bytes'));
    const second = await service.save('a.pdf', body('same-bytes'));

    expect(second.path).toBe(first.path);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('内容相同但**名字不同** → 两个 path（不去重别人的文件；sha 前缀只负责「同名不串味」）', async () => {
    const dir = tempDir();
    const service = new UploadService({ dir });

    const first = await service.save('a.pdf', body('same-bytes'));
    const second = await service.save('b.pdf', body('same-bytes'));

    expect(second.sha256).toBe(first.sha256);
    expect(second.path).not.toBe(first.path);
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it('分块到达也算得对（size / sha 不受分块影响）', async () => {
    const dir = tempDir();
    const service = new UploadService({ dir });

    const whole = await new UploadService({ dir: tempDir() }).save('x.pdf', body('abcdefghij'));
    const chunked = await service.save('x.pdf', body('abc', 'def', 'ghij'));

    expect(chunked.sha256).toBe(whole.sha256);
    expect(chunked.size).toBe(10);
  });

  it('超过上限 → UploadTooLargeError，且**不留半截文件**（.tmp 也要清掉）', async () => {
    const dir = tempDir();
    const service = new UploadService({ dir, maxBytes: 8 });

    await expect(service.save('big.pdf', body('1234', '5678', '999'))).rejects.toThrow(
      UploadTooLargeError,
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it('恰好等于上限 → 允许（边界不 off-by-one）', async () => {
    const dir = tempDir();
    const service = new UploadService({ dir, maxBytes: 8 });

    const result = await service.save('edge.pdf', body('12345678'));

    expect(result.size).toBe(8);
  });

  it('空文件 → 允许（0 字节，但会记 size=0；内容由后续摄取去报错）', async () => {
    const dir = tempDir();
    const service = new UploadService({ dir });

    const result = await service.save('empty.md', body());

    expect(result.size).toBe(0);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('目录不存在时自动创建（不预建空目录的约定）', async () => {
    const dir = join(tempDir(), 'nested', 'uploads');
    const service = new UploadService({ dir });

    const result = await service.save('a.md', body('hi'));

    expect(result.path.startsWith(dir)).toBe(true);
  });

  it('未规范化的 dir（含 `..` / 相对路径）也能落盘 —— 构造函数先 resolve 成绝对路径', async () => {
    // 回归用例：真机烟测踩过「配置写 `./data/uploads`，join 规范化掉 `./` 后
    // 和相对 dir 比 startsWith → 误判越界」。所以 dir 必须统一 resolve。
    const base = tempDir();
    const service = new UploadService({ dir: join(base, 'nested', '..', 'uploads') });

    const result = await service.save('a.pdf', body('hi'));

    expect(result.path).toBe(join(base, 'uploads', `${result.sha256.slice(0, 12)}-a.pdf`));
    expect(readFileSync(result.path, 'utf8')).toBe('hi');
  });
});
