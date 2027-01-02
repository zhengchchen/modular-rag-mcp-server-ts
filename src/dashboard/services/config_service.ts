/**
 * 课 8 · ConfigService（DEV_SPEC 3.4.5「页面 1：系统总览 → 组件配置卡片」/ G1）
 *
 * 把「当前这套系统是怎么配的」摊平成页面能直接渲染的卡片。
 *
 * **为什么是白名单取值，而不是「取出来再把 api_key 删掉」**：
 * 这份数据会被浏览器拿到，而 `settings.llm.api_key` 就在同一个对象上 ——
 * 黑名单式脱敏（`delete obj.api_key`）漏一个字段就是泄露；白名单式（只抄我们要的那几个）
 * 漏一个字段只是「少显示一行」。安全方向相反，所以选白名单（`tests/unit/config-service.test.ts` 钉住）。
 */
import type { Settings } from '@/core/settings';

export interface ConfigDetail {
  readonly label: string;
  readonly value: string;
}

export interface ComponentCard {
  /** 卡片标识（前端按它排序 / 点图标用） */
  readonly key: 'llm' | 'embedding' | 'splitter' | 'reranker' | 'evaluator';
  readonly title: string;
  /** 选型的那个值：provider / backend / splitter 类型 */
  readonly provider: string;
  /** 模型名；没有（reranker=none 之类）就是 undefined，页面显示「—」 */
  readonly model?: string;
  readonly details: readonly ConfigDetail[];
}

export interface OverviewConfig {
  readonly components: readonly ComponentCard[];
  readonly vector_store: {
    readonly backend: string;
    readonly collection_name: string;
    readonly persist_directory: string;
  };
  readonly observability: {
    readonly trace_enabled: boolean;
    readonly trace_file: string;
    readonly log_level: string;
  };
  readonly retrieval: {
    readonly fusion_algorithm: string;
    readonly dense_top_k: number;
    readonly sparse_top_k: number;
    readonly fusion_top_k: number;
    readonly rrf_k: number;
    readonly k1: number;
    readonly b: number;
  };
  readonly ingestion: {
    readonly splitter: string;
    readonly batch_size: number;
    readonly image_captioning_enabled: boolean;
    readonly paths: Readonly<Record<string, string>>;
  };
}

/** Settings → 页面可直接渲染的配置视图（**不含任何凭据**） */
export function describeConfig(settings: Settings): OverviewConfig {
  return {
    components: [
      {
        key: 'llm',
        title: 'LLM',
        provider: settings.llm.provider,
        model: settings.llm.model,
        details: [
          { label: '温度', value: String(settings.llm.temperature) },
          { label: '最大输出', value: String(settings.llm.max_tokens) },
          { label: 'API Key', value: keyStateOf(settings.llm.api_key) },
        ],
      },
      {
        key: 'embedding',
        title: 'Embedding',
        provider: settings.embedding.provider,
        model: settings.embedding.model,
        details: [
          {
            label: '维度',
            value:
              settings.embedding.dimensions === undefined
                ? '由模型决定'
                : String(settings.embedding.dimensions),
          },
          { label: 'API Key', value: keyStateOf(settings.embedding.api_key) },
        ],
      },
      {
        key: 'splitter',
        title: 'Splitter',
        provider: settings.ingestion.splitter,
        details: [
          { label: 'chunk_size', value: String(settings.ingestion.chunk_size) },
          { label: 'chunk_overlap', value: String(settings.ingestion.chunk_overlap) },
          { label: 'batch_size', value: String(settings.ingestion.batch_size) },
        ],
      },
      {
        key: 'reranker',
        title: 'Reranker',
        provider: settings.rerank.backend,
        ...(settings.rerank.model === undefined ? {} : { model: settings.rerank.model }),
        details: [
          { label: 'top_k', value: String(settings.rerank.top_k) },
          { label: '说明', value: settings.rerank.backend === 'none' ? '不精排（只用融合顺序）' : '精排后截断' },
        ],
      },
      {
        key: 'evaluator',
        title: 'Evaluator',
        provider: settings.evaluation.backends.join(', '),
        details: [
          { label: 'backends', value: settings.evaluation.backends.join(', ') },
          { label: 'metrics', value: settings.evaluation.metrics.join(', ') || '（默认）' },
          {
            label: 'hit_rate ≥',
            value: String(settings.evaluation.thresholds.hit_rate),
          },
          { label: 'mrr ≥', value: String(settings.evaluation.thresholds.mrr) },
          { label: 'ndcg ≥', value: String(settings.evaluation.thresholds.ndcg) },
        ],
      },
    ],
    vector_store: {
      backend: settings.vector_store.backend,
      collection_name: settings.vector_store.collection_name,
      persist_directory: settings.vector_store.persist_directory,
    },
    observability: {
      trace_enabled: settings.observability.trace_enabled,
      trace_file: settings.observability.trace_file,
      log_level: settings.observability.log_level,
    },
    retrieval: {
      fusion_algorithm: settings.retrieval.fusion_algorithm,
      dense_top_k: settings.retrieval.dense_top_k,
      sparse_top_k: settings.retrieval.sparse_top_k,
      fusion_top_k: settings.retrieval.fusion_top_k,
      rrf_k: settings.retrieval.rrf_k,
      k1: settings.retrieval.k1,
      b: settings.retrieval.b,
    },
    ingestion: {
      splitter: settings.ingestion.splitter,
      batch_size: settings.ingestion.batch_size,
      image_captioning_enabled: settings.ingestion.image_captioning.enabled,
      paths: { ...settings.ingestion.paths },
    },
  };
}

/** 只报「配没配」，绝不回显值本身 */
function keyStateOf(apiKey: string | undefined): string {
  return apiKey !== undefined && apiKey.trim() !== '' ? '已配置' : '未配置';
}
