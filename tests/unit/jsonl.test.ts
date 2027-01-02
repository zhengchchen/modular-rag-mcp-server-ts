/**
 * 课 6 · F2：JSON Lines 追加写（`logs/traces.jsonl` 的地基）
 *
 * 为什么单独抽一个只有几行的函数：**写文件是唯一有副作用的环节**，
 * 抽出来才能被 TraceCollector 替换成假 sink（测试不碰磁盘、不污染仓库 `logs/`）。
 *
 * 行为契约：
 *  - 一行一个 JSON 对象，**只追加不覆盖**；
 *  - 父目录不存在会自动创建（`logs/` 是被 gitignore 的运行时目录，实现到哪建到哪）；
 *  - 文件写失败**照原样抛**（吞错是 collector 的职责，不是这一层）。
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { appendJsonl } from '@/observability/jsonl';

const tempDir = async (): Promise<string> =>
  await mkdtemp(join(tmpdir(), 'rag-jsonl-test-'));

describe('课 6 F2 · appendJsonl', () => {
  it('父目录不存在会自动创建，文件里留下一行合法 JSON（行末有换行）', async () => {
    const dir = await tempDir();
    const file = join(dir, 'nested/logs/traces.jsonl');

    await appendJsonl(file, { trace_id: 't1', trace_type: 'query' });

    const lines = (await readFile(file, 'utf8')).split('\n');
    expect(lines[1]).toBe('');
    expect(JSON.parse(lines[0] ?? '')).toEqual({ trace_id: 't1', trace_type: 'query' });
  });

  it('只追加不覆盖：写两次 → 文件两行，且顺序就是写入顺序', async () => {
    const dir = await tempDir();
    const file = join(dir, 'traces.jsonl');

    await appendJsonl(file, { n: 1 });
    await appendJsonl(file, { n: 2 });

    const lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => JSON.parse(line) as { n: number })).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('字符串里的换行不会把一条记录拆成两行（JSON.stringify 会转义成 \\n）', async () => {
    const dir = await tempDir();
    const file = join(dir, 'traces.jsonl');

    await appendJsonl(file, { text: '第一行\n第二行' });

    const lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({ text: '第一行\n第二行' });
  });

  it('写不进去就抛错（这里不吞 —— 吞掉是 collector 的事）', async () => {
    const dir = await tempDir();

    // 路径本身就是个目录 → EISDIR
    await expect(appendJsonl(dir, { n: 1 })).rejects.toThrow();
  });
});
