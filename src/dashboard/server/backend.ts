/**
 * 课 8 · Dashboard 的**本地实现**（`DashboardBackend` 的生产版）
 *
 * 职责只有一件：**按 `settings` 懒造客户端**，把路由层的「问什么」落到真服务上。
 * 懒加载用课 5 就有的 `createLazyProvider`（缓存 promise）：LanceDB 连接、SQLite 句柄、
 * 摄取管线都等到**第一次真的用到**才建 —— 否则「只想看一眼总览页」也要连一遍向量库。
 *
 * 两个刻意的边界：
 *  1. 这里**不碰 HTTP**（不读 req / 不写 res），所以能被单测直接调；
 *  2. 摄取/评估是长任务 → 一律走 `JobRegistry`（POST 立刻回 `job_id`，进度靠轮询）。
 */
import { runEvaluation } from '@/core/evaluation/evaluate_run';
import { loadGoldenTestSet } from '@/core/evaluation/golden_test_set';
import { createLazyProvider } from '@/core/lazy';
import type { Settings } from '@/core/settings';
import { JobRegistry } from '@/dashboard/jobs';
import type { DashboardBackend } from '@/dashboard/server/routes';
import { describeConfig } from '@/dashboard/services/config_service';
import { TraceService } from '@/dashboard/services/trace_service';
import { DocumentManager } from '@/ingestion/document_manager';
import { createIngestionPipeline } from '@/ingestion/pipeline';
import { createBm25Indexer } from '@/ingestion/storage/bm25_indexer';
import { createImageStorage } from '@/ingestion/storage/image_storage';
import { SQLiteIntegrityChecker } from '@/libs/loader/file_integrity';
import { createVectorStore } from '@/libs/vector_store/vector_store_factory';

/** 与 `pnpm evaluate` 的默认值一致（页面不填就是它） */
export const DEFAULT_DASHBOARD_TEST_SET = 'tests/fixtures/golden_test_set.json';

export interface LocalBackendOptions {
  readonly settings: Settings;
}

export function createLocalBackend(options: LocalBackendOptions): DashboardBackend {
  const settings = options.settings;
  const paths = settings.ingestion.paths;
  const jobs = new JobRegistry();
  const traces = new TraceService({ traceFile: settings.observability.trace_file });

  // 这些都是「有 IO 的客户端」：等第一次用到再造
  const getIntegrity = createLazyProvider(
    () =>
      new SQLiteIntegrityChecker({
        dbPath: paths.integrity_db,
        defaultCollection: settings.vector_store.collection_name,
      }),
  );
  const getImages = createLazyProvider(() => createImageStorage(settings.ingestion));
  const getBm25 = createLazyProvider(() => createBm25Indexer(settings.ingestion));
  const getVectorStore = createLazyProvider(
    async () => await createVectorStore(settings.vector_store),
  );
  const getDocuments = createLazyProvider(async () => {
    const [integrity, imageStorage, bm25Indexer, vectorStore] = await Promise.all([
      getIntegrity(),
      getImages(),
      getBm25(),
      getVectorStore(),
    ]);
    return new DocumentManager({ integrity, bm25Indexer, imageStorage, vectorStore });
  });

  return {
    overview: async () => {
      const documents = await getDocuments();
      const [collections, traceStats] = await Promise.all([
        documents.getCollectionStats(),
        traces.stats(),
      ]);
      return { config: describeConfig(settings), collections, trace_stats: traceStats };
    },

    collections: async () => await (await getDocuments()).getCollectionStats(),

    documents: async (collection) =>
      await (await getDocuments()).listDocuments(collection === undefined ? {} : { collection }),

    documentDetail: async (docId, collection) =>
      await (await getDocuments()).getDocumentDetail(
        docId,
        collection === undefined ? {} : { collection },
      ),

    deleteDocument: async (docId, collection) =>
      await (await getDocuments()).deleteDocument({ docId, collection }),

    resolveChunks: async (ids) => await (await getDocuments()).resolveChunks(ids),

    listTraces: async (query) =>
      await traces.list({
        ...(query.type === undefined ? {} : { type: query.type as never }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.q === undefined ? {} : { query: query.q }),
      }),

    getTrace: async (traceId) => await traces.get(traceId),

    evalHistory: async () => {
      const { traces: rows } = await traces.list({ type: 'evaluation', limit: 50 });
      return rows.map((trace) => ({
        trace_id: trace.trace_id,
        created_at: trace.created_at,
        total_elapsed_ms: trace.total_elapsed_ms,
        ...(trace.meta === undefined ? {} : { meta: trace.meta }),
      }));
    },

    startIngest: async (input) => {
      const job = jobs.start('ingest', async (handle) => {
        // 管线在任务体里造：POST 要立刻返回 job_id，不能等它连向量库
        const pipeline = await createIngestionPipeline(settings);
        try {
          return await pipeline.ingest(
            {
              path: input.path,
              collection: input.collection,
              ...(input.force === undefined ? {} : { force: input.force }),
            },
            { onProgress: (progress) => handle.progress(progress) },
          );
        } finally {
          pipeline.close();
        }
      });
      return { job_id: job.id };
    },

    startEvaluate: async (input) => {
      const job = jobs.start('evaluation', async (handle) => {
        const testSetPath = input.testSetPath ?? DEFAULT_DASHBOARD_TEST_SET;
        const testSet = loadGoldenTestSet(testSetPath);
        // 评估没有 per-case 进度回调（EvalRunner 没这个口子）→ 只报「开始了 / 几条样本」
        handle.progress({ stage: 'eval', current: 0, total: testSet.test_cases.length });
        const outcome = await runEvaluation(settings, {
          testSet,
          testSetPath,
          ...(input.collection === undefined ? {} : { collection: input.collection }),
          ...(input.topK === undefined ? {} : { topK: input.topK }),
          ...(input.useRerank === undefined ? {} : { useRerank: input.useRerank }),
          ...(input.gate === undefined ? {} : { gate: input.gate }),
        });
        handle.progress({
          stage: 'eval',
          current: testSet.test_cases.length,
          total: testSet.test_cases.length,
        });
        return {
          trace_id: outcome.traceId,
          duration_ms: outcome.durationMs,
          verdict: outcome.verdict ?? null,
          reports: outcome.run.reports,
          per_query: outcome.run.perQuery,
        };
      });
      return { job_id: job.id };
    },

    job: async (jobId) => jobs.get(jobId),

    jobs: async () => jobs.list(),
  };
}
