/**
 * D7 · 查询 CLI 端到端（DEV_SPEC D7 / 行 2756-2765）
 *
 * 走的是**真链路**：`HybridSearch`（D1→D2/D3→D4→过滤）→ `CoreReranker`（D6），
 * 只把「要联网 / 要钱」的两件换成 Fixture：FakeEmbedding + 内存向量库。
 * BM25 索引是真的写到 tmpdir 的文件（跟 ingest 一样，路径改到 tmp 不碰 data/）。
 *
 * 退出码口径（与 C15 ingest 一致）：
 *   0 有命中 / 1 检索失败或 0 命中 / 2 参数或配置错
 * 「0 命中」给 1 是刻意的：脚本能 `if pnpm query …; then` 判断，人还能在 stderr 看到提示。
 *
 * 入口本身能不能被 tsx 拉起 → 最后一个 `--help` 子进程用例（不联网）覆盖。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';

import { QueryProcessor } from '@/core/query_engine/query_processor';
import { createQueryEngine, type QueryEngine } from '@/core/query_engine/query_engine';
import { loadSettings, mergeConfig, validateSettings, type Settings } from '@/core/settings';
import { SparseEncoder } from '@/ingestion/embedding/sparse_encoder';
import { BM25Indexer } from '@/ingestion/storage/bm25_indexer';

import { parseQueryArgs, runQueryCli } from '../../scripts/query';
import { FakeEmbedding } from '../fixtures/embedding';
import { InMemoryVectorStore } from '../fixtures/vector_store';

const REPO_ROOT = process.cwd();
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-query-cli-test-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 按空格切：与建 BM25 索引时的切法一致（断言与 ICU 分词解耦） */
const whitespace = (text: string): string[] => text.split(/\s+/).filter((token) => token !== '');

const DOCS = [
  { id: 'd1', text: '向量 召回 擅长 语义 相似', vector: [1, 0, 0], metadata: { collection: 'docs', doc_type: 'md', source_path: 'a.md' } },
  { id: 'd2', text: 'bm25 擅长 关键词 精确 匹配', vector: [0, 1, 0], metadata: { collection: 'docs', doc_type: 'md', source_path: 'b.md' } },
  { id: 'o1', text: '向量 召回 其他 集合 内容', vector: [0.9, 0.1, 0], metadata: { collection: 'other', doc_type: 'txt', source_path: 'c.txt' } },
];

interface Harness {
  settingsPath: string;
  /** 课 6：trace 落盘位置（指到 tmpdir，不污染仓库 logs/） */
  traceFile: string;
  createEngine: (settings: Settings) => Promise<QueryEngine>;
}

/** 造 tmp 配置 + 真 BM25 索引 + 内存向量库，返回注入用的 createEngine */
async function harness(): Promise<Harness> {
  const dir = tempDir();
  const bm25Dir = join(dir, 'db', 'bm25');

  const encoder = new SparseEncoder({ tokenize: whitespace });
  const docsChunks = DOCS.filter((doc) => doc.metadata.collection === 'docs').map((doc) => ({
    id: doc.id,
    text: doc.text,
    metadata: doc.metadata,
    start_offset: 0,
    end_offset: doc.text.length,
  }));
  await new BM25Indexer({ bm25Dir }).build('docs', encoder.encode(docsChunks));

  const base = loadSettings(join(REPO_ROOT, 'config/settings.yaml'), { withLocal: false });
  const traceFile = join(dir, 'logs', 'traces.jsonl');
  const settings = validateSettings(
    mergeConfig(base, {
      ingestion: { paths: { bm25_dir: bm25Dir } },
      observability: { log_level: 'ERROR', trace_file: traceFile },
    }),
  );
  const settingsPath = join(dir, 'settings.yaml');
  writeFileSync(settingsPath, stringify(settings), 'utf8');

  const store = new InMemoryVectorStore('knowledge_hub');
  await store.upsert(DOCS);
  const embedding = new FakeEmbedding({ dimensions: 3, onEmbed: () => [[1, 0, 0]] });

  return {
    settingsPath,
    traceFile,
    createEngine: async (loaded) =>
      await createQueryEngine(loaded, {
        embedding,
        vectorStore: store,
        queryProcessor: new QueryProcessor({ tokenize: whitespace }),
      }),
  };
}

interface RunResult {
  code: number;
  out: string[];
  err: string[];
  /** stdout 的 JSON 行解析后的对象（每行一条结果） */
  rows: Array<Record<string, unknown>>;
}

async function run(args: readonly string[], h: Harness): Promise<RunResult> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runQueryCli([...args, '--settings', h.settingsPath], {
    createEngine: h.createEngine,
    write: (line) => out.push(line),
    writeError: (line) => err.push(line),
  });
  return { code, out, err, rows: out.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

describe('课 4 · D7 查询 CLI 参数解析', () => {
  it('默认值：rerank 开、verbose 关、settings 用仓库模板', () => {
    const args = parseQueryArgs(['--query', '怎么融合']);

    expect(args).toEqual({
      query: '怎么融合',
      rerank: true,
      verbose: false,
      settingsPath: 'config/settings.yaml',
      help: false,
    });
  });

  it('--collection / --top-k / --no-rerank / --verbose 都能解析', () => {
    const args = parseQueryArgs([
      '--query',
      '问题',
      '--collection',
      'corpus',
      '--top-k',
      '3',
      '--no-rerank',
      '--verbose',
    ]);

    expect(args.collection).toBe('corpus');
    expect(args.topK).toBe(3);
    expect(args.rerank).toBe(false);
    expect(args.verbose).toBe(true);
  });

  it('缺 --query / --top-k 非法 / 未知参数 → CliUsageError', () => {
    expect(() => parseQueryArgs([])).toThrow(/缺少 --query/);
    expect(() => parseQueryArgs(['--query', '  '])).toThrow(/缺少 --query/);
    expect(() => parseQueryArgs(['--query', 'x', '--top-k', '0'])).toThrow(/正整数/);
    expect(() => parseQueryArgs(['--query', 'x', '--top-k', 'abc'])).toThrow(/正整数/);
    expect(() => parseQueryArgs(['--query', 'x', '--nope'])).toThrow(/未知参数/);
  });
});

describe('课 4 · D7 查询 CLI（真链路 + Fake embedding/内存向量库）', () => {
  it('--query 缺值：退出码 2，stderr 有用法', async () => {
    const h = await harness();

    const result = await run(['--no-rerank'], h);

    expect(result.code).toBe(2);
    expect(result.err[0]).toContain('缺少 --query');
    expect(result.err.join('\n')).toContain('用法：pnpm query');
  });

  it('正常查询：退出码 0，stdout 每行一条 JSON 结果（带 rank / chunk_id / text）', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'docs'], h);

    expect(result.code).toBe(0);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows[0]?.rank).toBe(1);
    expect(result.rows[0]?.chunk_id).toBe('d1'); // 与 hybrid-search 集成测试同一个夹具结论
    expect(result.rows[0]?.text).toBe('向量 召回 擅长 语义 相似');
    expect(result.rows[0]?.collection).toBe('docs');
    expect(result.rows[0]?.source_path).toBe('a.md');
    expect(typeof result.rows[0]?.score).toBe('number');
  });

  it('stderr 有一行摘要（hits / top_k / rerank_backend / fallback / 耗时）', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'docs'], h);
    const summary = JSON.parse(result.err[0] ?? '{}') as Record<string, unknown>;

    expect(summary['hits']).toBe(result.rows.length);
    expect(summary['top_k']).toBe(5); // 默认 = settings.rerank.top_k
    expect(summary['collection']).toBe('docs');
    expect(summary['rerank_backend']).toBe('none'); // 模板配置默认 rerank.backend=none
    expect(summary['fallback']).toBe(false);
    expect(typeof summary['duration_ms']).toBe('number');
  });

  it('--top-k 1 → 只返回一条', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'docs', '--top-k', '1'], h);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.chunk_id).toBe('d1');
  });

  it('--no-rerank → 跳过精排（摘要里 rerank_backend=skipped），顺序仍是融合顺序', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'docs', '--no-rerank'], h);
    const summary = JSON.parse(result.err[0] ?? '{}') as Record<string, unknown>;

    expect(result.code).toBe(0);
    expect(summary['rerank_backend']).toBe('skipped');
    expect(result.rows[0]?.chunk_id).toBe('d1');
  });

  it('--collection other → 只命中 other 集合（dense 全表命中被过滤掉）', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'other'], h);

    expect(result.rows.map((row) => row['chunk_id'])).toEqual(['o1']);
    expect(result.rows[0]?.collection).toBe('other');
  });

  it('0 命中（集合不存在）→ 退出码 1，并提示先 ingest', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'nope'], h);

    expect(result.code).toBe(1);
    expect(result.rows).toEqual([]);
    expect(result.err.join('\n')).toContain('没有命中任何片段');
    expect(result.err.join('\n')).toContain('pnpm ingest --collection nope');
  });

  it('--verbose → stderr 打出 trace（含 dense.embed / sparse.* / rerank.rank 段）', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'docs', '--verbose'], h);
    const traceLine = result.err.find((line) => line.includes('"trace_type"'));
    const trace = JSON.parse(traceLine ?? '{}') as {
      trace_type?: string;
      stages?: Array<{ stage: string }>;
    };
    const stages = (trace.stages ?? []).map((stage) => stage.stage);

    expect(trace.trace_type).toBe('query');
    expect(stages).toEqual(
      expect.arrayContaining([
        'dense.embed',
        'dense.query',
        'sparse.load',
        'sparse.score',
        'sparse.fetch',
        'rerank.rank',
      ]),
    );
  });

  it('检索链路抛错 → 退出码 1 + 「检索失败」（不是崩栈）', async () => {
    const h = await harness();
    const out: string[] = [];
    const err: string[] = [];

    const code = await runQueryCli(['--query', 'x', '--settings', h.settingsPath], {
      createEngine: async () => {
        throw new Error('向量库打不开');
      },
      write: (line) => out.push(line),
      writeError: (line) => err.push(line),
    });

    expect(code).toBe(1);
    expect(err[0]).toContain('检索失败：向量库打不开');
    expect(out).toEqual([]);
  });

  it('入口能被 tsx 拉起：scripts/query.ts --help → 退出码 0、stdout 有用法（不联网）', () => {
    const child = spawnSync('pnpm', ['exec', 'tsx', 'scripts/query.ts', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });

    expect(child.status).toBe(0);
    expect(child.stdout).toContain('用法：pnpm query');
    expect(child.stdout).toContain('--no-rerank');
  });
});

// ---------------------------------------------------------------------------
// 课 6 · Query trace 落盘（`--verbose` 不再是「要不要有 trace」的开关）
// ---------------------------------------------------------------------------

/** 读 traces.jsonl → 解析每行 */
interface TraceRow {
  trace_id?: string;
  trace_type?: string;
  total_elapsed_ms?: number | null;
  meta?: Record<string, unknown>;
  stages?: Array<{ stage: string; parent_span_id: string | null }>;
}

function readTraces(file: string): TraceRow[] {
  return readFileSync(file, 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as TraceRow);
}

describe('课 6 · D7 Query trace 落盘', () => {
  it('不加 --verbose 也会落一行 trace：trace_type=query，含 F3 三段 + rerank.rank', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'docs'], h);

    expect(result.code).toBe(0);
    expect(existsSync(h.traceFile)).toBe(true);
    const traces = readTraces(h.traceFile);
    expect(traces).toHaveLength(1);
    expect(traces[0]?.trace_type).toBe('query');
    expect(traces[0]?.stages?.map((stage) => stage.stage)).toEqual(
      expect.arrayContaining(['query_processing', 'hybrid.recall', 'fusion', 'rerank.rank']),
    );
    expect(typeof traces[0]?.total_elapsed_ms).toBe('number');
  });

  it('--verbose：stderr 里额外给 trace_id 与阶段耗时小结（哪一段最慢）', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'docs', '--verbose'], h);
    const stderr = result.err.join('\n');

    expect(stderr).toContain('trace_summary');
    const summaryLine = result.err.find((line) => line.includes('trace_summary'));
    const summary = JSON.parse(summaryLine ?? '{}') as {
      trace_summary?: Array<{ stage: string; total_ms: number }>;
    };
    expect(Array.isArray(summary.trace_summary)).toBe(true);
    expect(summary.trace_summary?.length).toBeGreaterThan(0);
  });

  it('检索失败也落一行（失败留痕：卡在哪一段有据可查）', async () => {
    const h = await harness();
    const out: string[] = [];
    const err: string[] = [];

    const code = await runQueryCli(['--query', 'x', '--settings', h.settingsPath], {
      createEngine: async () => {
        throw new Error('向量库打不开');
      },
      write: (line) => out.push(line),
      writeError: (line) => err.push(line),
    });

    expect(code).toBe(1);
    expect(readTraces(h.traceFile)).toHaveLength(1);
  });
});

describe('课 8 · Query trace 的 meta（Dashboard 列表页的「这次问的是什么」）', () => {
  it('落盘的那一行带 meta：query / collection / top_k / rerank_backend / hits', async () => {
    const h = await harness();

    const result = await run(['--query', '向量 召回', '--collection', 'docs'], h);

    expect(result.code).toBe(0);
    const [row] = readTraces(h.traceFile);
    expect(row?.meta?.['query']).toBe('向量 召回');
    expect(row?.meta?.['collection']).toBe('docs');
    expect(row?.meta?.['top_k']).toBe(5); // settings.rerank.top_k
    expect(row?.meta?.['rerank']).toBe(true);
    expect(typeof row?.meta?.['rerank_backend']).toBe('string');
    expect(typeof row?.meta?.['hits']).toBe('number');
  });

  it('失败的那一行也有 meta（失败留痕要能看出是哪次问句炸的）', async () => {
    const h = await harness();

    await runQueryCli(['--query', '向量 召回', '--settings', h.settingsPath], {
      createEngine: async () => {
        throw new Error('向量库打不开');
      },
      write: () => undefined,
      writeError: () => undefined,
    });

    const [row] = readTraces(h.traceFile);
    expect(row?.meta?.['query']).toBe('向量 召回');
  });
});


