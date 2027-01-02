/**
 * C15 · 摄取 CLI 端到端（DEV_SPEC C15 / 行 2655-2661）
 *
 * 验收点两条：
 *  1. **命令行能跑并在 `data/db` 产生产物** —— 这里把路径改到 tmpdir（spec 说「尽量用临时目录」），
 *     断言 BM25 索引 / integrity 库 / 图片索引真的落盘；
 *  2. **重复运行在未变更时跳过** —— 第二次必须 `status: skipped`，且不再调 embedding。
 *
 * 为什么是「进程内调用 `runIngestCli`」而不是全程起子进程：
 *  - 真跑要联网调 embedding（要 key、要钱、还会抖），单测不该依赖它；
 *  - 所以这里注入 FakeEmbedding + InMemoryVectorStore（逻辑一条不省：参数解析、配置加载、
 *    目录展开、pipeline 编排、退出码全走真代码）；
 *  - 「入口本身能不能被 node+tsx 拉起」由最后一个 `--help` 子进程用例覆盖（不联网）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';

import { loadSettings, mergeConfig, validateSettings, type Settings } from '@/core/settings';
import { createIngestionPipeline } from '@/ingestion/pipeline';
import { collectFiles, parseIngestArgs, runIngestCli } from '../../scripts/ingest';

import { FakeEmbedding } from '../fixtures/embedding';
import { InMemoryVectorStore } from '../fixtures/vector_store';

const REPO_ROOT = process.cwd();
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-cli-test-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 造一份「路径全在 tmpdir」的 settings.yaml（其余沿用仓库模板） */
function writeTmpSettings(dir: string): string {
  const base = loadSettings(join(REPO_ROOT, 'config/settings.yaml'), { withLocal: false });
  const settings = validateSettings(
    mergeConfig(base, {
      ingestion: {
        paths: {
          images_dir: join(dir, 'images'),
          bm25_dir: join(dir, 'db', 'bm25'),
          integrity_db: join(dir, 'db', 'integrity.db'),
          image_db: join(dir, 'db', 'image.db'),
        },
      },
      vector_store: { persist_directory: join(dir, 'db', 'lancedb') },
      // 课 6：trace 落盘也指到 tmpdir（默认的 ./logs/traces.jsonl 会污染仓库）
      observability: { log_level: 'ERROR', trace_file: join(dir, 'logs', 'traces.jsonl') },
    }),
  );
  const path = join(dir, 'settings.yaml');
  writeFileSync(path, stringify(settings), 'utf8');
  return path;
}

/** 跑一次 CLI（注入 Fake embedding / 内存向量库），返回退出码 + 输出 */
async function runCli(
  argv: readonly string[],
  embedding: FakeEmbedding,
  store: InMemoryVectorStore,
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runIngestCli(argv, {
    createPipeline: (settings: Settings) =>
      createIngestionPipeline(settings, { embedding, vectorStore: store }),
    write: (line) => out.push(line),
    writeError: (line) => err.push(line),
  });
  return { code, out, err };
}

/** 写一个 md 文件，返回路径 */
function writeMd(dir: string, name: string, text: string): string {
  const path = join(dir, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text, 'utf8');
  return path;
}

describe('C15 · 参数解析（parseIngestArgs / collectFiles）', () => {
  it('默认值：collection=default、settings=config/settings.yaml、force=false', () => {
    expect(parseIngestArgs(['--path', 'docs/a.md'])).toEqual({
      collection: 'default',
      paths: ['docs/a.md'],
      force: false,
      settingsPath: 'config/settings.yaml',
      help: false,
    });
  });

  it('--path 可重复、--force / --collection / --settings 都认', () => {
    const args = parseIngestArgs([
      '--collection',
      'docs',
      '--path',
      'a.md',
      '--path',
      'b.pdf',
      '--force',
      '--settings',
      'x.yaml',
    ]);

    expect(args.collection).toBe('docs');
    expect(args.paths).toEqual(['a.md', 'b.pdf']);
    expect(args.force).toBe(true);
    expect(args.settingsPath).toBe('x.yaml');
  });

  it('缺 --path / 未知参数 / 参数缺值 → 抛错（退出码 2）', () => {
    expect(() => parseIngestArgs([])).toThrow(/缺少 --path/);
    expect(() => parseIngestArgs(['--nope'])).toThrow(/未知参数/);
    expect(() => parseIngestArgs(['--path'])).toThrow(/要跟一个值/);
    expect(() => parseIngestArgs(['--collection', '--path', 'a.md'])).toThrow(/要跟一个值/);
  });

  it('目录展开：递归 + 按字典序 + 跳过不支持的类型（.png 不进）', async () => {
    const dir = tempDir();
    writeMd(dir, 'b.md', '# b');
    writeMd(dir, 'a.md', '# a');
    writeMd(dir, 'nested/c.txt', 'nested');
    writeFileSync(join(dir, 'logo.png'), Buffer.from([0x89, 0x50]));

    const files = await collectFiles([dir]);

    expect(files).toEqual([join(dir, 'a.md'), join(dir, 'b.md'), join(dir, 'nested', 'c.txt')]);
  });
});

describe('C15 · CLI 真跑（注入 Fake，tmpdir 落盘）', () => {
  it('--help → 退出码 0，打印用法与支持的类型', async () => {
    const { code, out, err } = await runCli(
      ['--help'],
      new FakeEmbedding(),
      new InMemoryVectorStore(),
    );

    expect(code).toBe(0);
    expect(out.join('\n')).toContain('用法：');
    expect(out.join('\n')).toContain('.pdf');
    expect(err).toEqual([]);
  });

  it('缺 --path → 退出码 2，stderr 给出用法（不是异常栈）', async () => {
    const { code, out, err } = await runCli([], new FakeEmbedding(), new InMemoryVectorStore());

    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(err.join('\n')).toContain('缺少 --path');
    expect(err.join('\n')).toContain('用法：');
  });

  it('配置路径不存在 → 退出码 2 并说明读不了配置', async () => {
    const dir = tempDir();
    const { code, err } = await runCli(
      [
        '--collection',
        'docs',
        '--path',
        writeMd(dir, 'a.md', '# a'),
        '--settings',
        join(dir, 'nope.yaml'),
      ],
      new FakeEmbedding(),
      new InMemoryVectorStore(),
    );

    expect(code).toBe(2);
    expect(err.join('\n')).toContain('配置读不了');
  });

  it('第一次跑：退出码 0 + JSON 摘要 + data/db 产物落盘', async () => {
    const dir = tempDir();
    const settingsPath = writeTmpSettings(dir);
    const file = writeMd(dir, 'docs/guide.md', '# 混合检索\n\n向量 + 关键词两路召回。\n');
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const store = new InMemoryVectorStore();

    const { code, out, err } = await runCli(
      ['--collection', 'e2e_docs', '--path', file, '--settings', settingsPath],
      embedding,
      store,
    );

    expect(code).toBe(0);
    const summary = JSON.parse(out[0] ?? '{}') as Record<string, unknown>;
    expect(summary.status).toBe('success');
    expect(summary.collection).toBe('e2e_docs');
    expect(summary.chunk_count).toBeGreaterThan(0);
    expect(await store.count()).toBe(summary.chunk_count);

    // 产物：BM25 索引 + 两个 SQLite（integrity 历史 / 图片索引）
    expect(existsSync(join(dir, 'db', 'bm25', 'e2e_docs.json'))).toBe(true);
    expect(existsSync(join(dir, 'db', 'integrity.db'))).toBe(true);
    expect(existsSync(join(dir, 'db', 'image.db'))).toBe(true);
    expect(err.join('\n')).toContain('成功 1 / 跳过 0 / 失败 0');

    // 课 6 F4：CLI 跑完 traces.jsonl 落了一行 ingestion trace（settingsPath 透传到 collector）
    const traceFile = join(dir, 'logs', 'traces.jsonl');
    expect(existsSync(traceFile)).toBe(true);
    const traces = readFileSync(traceFile, 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line) as { trace_type?: string; stages?: Array<{ stage: string }> });
    expect(traces).toHaveLength(1);
    expect(traces[0]?.trace_type).toBe('ingestion');
    expect(traces[0]?.stages?.map((stage) => stage.stage)).toContain('store');
  });

  it('第二次跑（内容未变）→ 跳过，且不再调 embedding', async () => {
    const dir = tempDir();
    const settingsPath = writeTmpSettings(dir);
    const file = writeMd(dir, 'docs/guide.md', '# 混合检索\n\n第二轮应该跳过。\n');
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const store = new InMemoryVectorStore();
    const argv = ['--collection', 'e2e_docs', '--path', file, '--settings', settingsPath];

    const first = await runCli(argv, embedding, store);
    const callsAfterFirst = embedding.calls.length;
    const second = await runCli(argv, embedding, store);

    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    expect(embedding.calls.length).toBe(callsAfterFirst);
    const summary = JSON.parse(second.out[0] ?? '{}') as Record<string, unknown>;
    expect(summary.status).toBe('skipped');
    expect(second.err.join('\n')).toContain('成功 0 / 跳过 1 / 失败 0');
  });

  it('--force → 跳过幂等检查重跑（status 回到 success）', async () => {
    const dir = tempDir();
    const settingsPath = writeTmpSettings(dir);
    const file = writeMd(dir, 'docs/guide.md', '# 强制重跑\n');
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const store = new InMemoryVectorStore();
    const base = ['--collection', 'e2e_docs', '--path', file, '--settings', settingsPath];

    await runCli(base, embedding, store);
    const forced = await runCli([...base, '--force'], embedding, store);

    expect((JSON.parse(forced.out[0] ?? '{}') as { status?: string }).status).toBe('success');
  });

  it('一批里有一个坏文件（未知扩展名）→ 退出码 1，好的那个照常完成', async () => {
    const dir = tempDir();
    const settingsPath = writeTmpSettings(dir);
    const goodFile = writeMd(dir, 'docs/a.md', '# A 文档\n');
    const badFile = join(dir, 'docs', 'weird.xyz');
    writeFileSync(badFile, 'x', 'utf8');
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const store = new InMemoryVectorStore();

    // 显式传两个文件：目录展开会过滤未知扩展名，所以这里直接传文件路径
    const { code, out, err } = await runCli(
      [
        '--collection',
        'e2e_docs',
        '--path',
        goodFile,
        '--path',
        badFile,
        '--settings',
        settingsPath,
      ],
      embedding,
      store,
    );

    expect(code).toBe(1);
    expect(out).toHaveLength(1); // 好的那个照常输出摘要
    expect((JSON.parse(out[0] ?? '{}') as { status?: string }).status).toBe('success');
    expect(err.join('\n')).toContain('（阶段 load）');
    expect(err.join('\n')).toContain('成功 1 / 跳过 0 / 失败 1');
  });
});

describe('C15 · 入口可被 node+tsx 直接拉起（子进程）', () => {
  it('scripts/ingest.ts --help → 退出码 0，stdout 有用法（不联网）', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/ingest.ts', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('用法：');
  });
});
