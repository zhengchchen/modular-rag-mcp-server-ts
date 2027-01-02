#!/usr/bin/env node
/**
 * D7 · 查询脚本（DEV_SPEC D7 / 行 2756-2765）
 *
 * 用法：
 *   pnpm query --query "混合检索是怎么做的" --collection corpus
 *   pnpm query --query "..." --top-k 3 --no-rerank --verbose
 *   pnpm query --help
 *
 * 链路（全部走课 4 的真代码，一行不省）：
 *   HybridSearch（D1 预处理 → D2/D3 并行召回 → D4 RRF → metadata 过滤）
 *     → CoreReranker（D6 精排 + top_k 截断 + 失败回退）
 *
 * 三个设计点（与 C15 的 ingest 脚本同一套思路）：
 *  1. **逻辑全在 `runQueryCli(argv, deps)`**，底部才判断「是不是被直接执行」；
 *     e2e 注入 Fake embedding / 内存向量库就能跑，不联网、不花钱。
 *  2. **退出码有语义**：0 有命中 / 1 检索失败或 0 命中 / 2 参数或配置错。
 *     「0 命中」给 1 是为了让脚本能 `if pnpm query ...; then` 判断（附带人话提示）。
 *  3. **结果走 stdout（JSON Lines），诊断走 stderr** —— 与 ingest 一致，方便 `| jq`。
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { TraceContext } from '@/core/trace/trace_context';
import { createTraceCollector, type TraceCollector } from '@/core/trace/trace_collector';
import { createQueryEngine, type QueryEngine } from '@/core/query_engine/query_engine';
import { loadSettings, type Settings } from '@/core/settings';
import type { RetrievalResult } from '@/core/types';

export const USAGE = `用法：pnpm query --query <问题> [选项]

选项：
  --query <text>        要检索的问题（必填）
  --collection <name>   只在这个集合里搜（不给：只走语义路，dense 会命中全表）
  --top-k <n>           最终返回条数（默认：rerank 时 settings.rerank.top_k，否则 retrieval.fusion_top_k）
  --no-rerank           跳过精排（等价于只看 RRF 融合排序）
  --verbose             把 trace（各阶段耗时）打到 stderr
  --settings <path>     配置文件（默认 config/settings.yaml，会自动合并同目录 *.local.yaml）
  --help                显示本帮助`;

/** 参数写错（退出码 2） */
export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export interface ParsedQueryArgs {
  readonly query: string;
  readonly collection?: string;
  readonly topK?: number;
  readonly rerank: boolean;
  readonly verbose: boolean;
  readonly settingsPath: string;
  readonly help: boolean;
}

export interface QueryCliDeps {
  /** 造查询链路（e2e 注入 Fake；默认按 settings 造真的） */
  readonly createEngine?: (settings: Settings) => Promise<QueryEngine>;
  /** 课 6：trace 落盘器（e2e 注入内存 sink；默认按 settings.observability 造文件 sink） */
  readonly collector?: TraceCollector;
  readonly write?: (line: string) => void;
  readonly writeError?: (line: string) => void;
}

export function parseQueryArgs(argv: readonly string[]): ParsedQueryArgs {
  let query: string | undefined;
  let collection: string | undefined;
  let topK: number | undefined;
  let rerank = true;
  let verbose = false;
  let settingsPath = 'config/settings.yaml';
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--query':
        query = requireValue(argv, index, '--query');
        index += 1;
        break;
      case '--collection':
        collection = requireValue(argv, index, '--collection');
        index += 1;
        break;
      case '--top-k':
        topK = parsePositiveInt(requireValue(argv, index, '--top-k'), '--top-k');
        index += 1;
        break;
      case '--no-rerank':
        rerank = false;
        break;
      case '--verbose':
        verbose = true;
        break;
      case '--settings':
        settingsPath = requireValue(argv, index, '--settings');
        index += 1;
        break;
      default:
        throw new CliUsageError(`未知参数：${String(arg)}`);
    }
  }

  if (!help && (query === undefined || query.trim() === '')) {
    throw new CliUsageError('缺少 --query（要检索什么？）');
  }

  return {
    query: query ?? '',
    ...(collection === undefined ? {} : { collection }),
    ...(topK === undefined ? {} : { topK }),
    rerank,
    verbose,
    settingsPath,
    help,
  };
}

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new CliUsageError(`${flag} 后面要跟一个值`);
  }
  return value;
}

function parsePositiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new CliUsageError(`${flag} 必须是正整数，收到 ${raw}`);
  }
  return value;
}

/** 每条结果一行 JSON（stdout） */
export function resultLine(result: RetrievalResult, rank: number): string {
  return JSON.stringify({
    rank,
    chunk_id: result.chunk_id,
    score: result.score,
    collection: result.metadata['collection'],
    source_path: result.metadata['source_path'],
    text: result.text,
  });
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * CLI 主函数（返回退出码，不自己调 process.exit —— 好测）。
 * 退出码：0 有命中 / 1 检索失败或 0 命中 / 2 参数或配置错。
 */
export async function runQueryCli(
  argv: readonly string[],
  deps: QueryCliDeps = {},
): Promise<number> {
  const write = deps.write ?? ((line: string) => console.log(line));
  const writeError = deps.writeError ?? ((line: string) => console.error(line));

  let args: ParsedQueryArgs;
  try {
    args = parseQueryArgs(argv);
  } catch (error) {
    writeError(reasonOf(error));
    writeError(USAGE);
    return 2;
  }
  if (args.help) {
    write(USAGE);
    return 0;
  }

  let settings: Settings;
  try {
    settings = loadSettings(args.settingsPath);
  } catch (error) {
    writeError(`配置读不了：${reasonOf(error)}`);
    return 2;
  }

  // 最终条数：默认「精排看 rerank.top_k，不精排看 fusion_top_k」
  const topK =
    args.topK ?? (args.rerank ? settings.rerank.top_k : settings.retrieval.fusion_top_k);
  const filters = args.collection === undefined ? undefined : { collection: args.collection };
  // 课 6：trace **始终**创建 —— 落盘与否由 `observability.trace_enabled` 决定；
  // `--verbose` 只是「顺手把这一条打到 stderr」，不再决定要不要有 trace。
  // 课 8：meta 记下「这次问的是什么」—— Dashboard 的 Query 追踪列表页直接读它。
  const trace = new TraceContext({
    traceType: 'query',
    meta: {
      query: args.query,
      collection: args.collection ?? null,
      top_k: topK,
      rerank: args.rerank,
    },
  });
  const collector = deps.collector ?? createTraceCollector(settings.observability);

  const startedAt = Date.now();
  let results: RetrievalResult[];
  let fallback = false;
  let backend = 'skipped';

  try {
    const engine = await (deps.createEngine ?? createQueryEngine)(settings);

    // 候选取 fusion_top_k（默认 10）→ 再让精排挑出 top_k（默认 5）
    const candidates = await engine.hybridSearch.search(
      args.query,
      settings.retrieval.fusion_top_k,
      filters,
      trace,
    );

    if (args.rerank) {
      const outcome = await engine.coreReranker.rerank(args.query, candidates, {
        topK,
        trace,
      });
      results = outcome.results;
      fallback = outcome.fallback;
      backend = outcome.backend;
    } else {
      results = candidates.slice(0, topK);
    }
  } catch (error) {
    // 失败也留痕：trace 里记着卡在哪一段（collect 自己吞异常，不会掩盖真正的错）
    trace.finish();
    await collector.collect(trace);
    writeError(`检索失败：${reasonOf(error)}`);
    return 1;
  }

  const durationMs = Date.now() - startedAt;

  // 结果 → stdout（JSON Lines）；诊断 → stderr
  for (const [index, result] of results.entries()) {
    write(resultLine(result, index + 1));
  }

  writeError(
    JSON.stringify({
      hits: results.length,
      top_k: topK,
      collection: args.collection ?? null,
      rerank_backend: args.rerank ? backend : 'skipped',
      fallback: fallback,
      duration_ms: durationMs,
    }),
  );

  trace.setMeta({ rerank_backend: args.rerank ? backend : 'skipped', fallback, hits: results.length });
  trace.finish();
  await collector.collect(trace); // 落盘（`trace_enabled: false` 时是 no-op）
  if (args.verbose) {
    writeError(JSON.stringify({ trace_id: trace.traceId }));
    writeError(JSON.stringify(trace.toDict()));
    writeError(JSON.stringify({ trace_summary: trace.summarize() }));
  }

  if (results.length === 0) {
    const where = args.collection === undefined ? '' : ` 集合 ${args.collection}`;
    writeError(
      `没有命中任何片段${where}：先确认已经摄取过 —— pnpm ingest --collection ${args.collection ?? 'default'} --path <文件或目录>`,
    );
    return 1;
  }
  return 0;
}

/** 只有被直接执行时才跑（被 import 时不触发副作用） */
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  process.exitCode = await runQueryCli(process.argv.slice(2));
}
