/**
 * 课 8 · 前端类型（与后端返回一一对应）
 *
 * 为什么手写一份而不是 `import type` 后端源码：前端的 tsconfig 不带 node 类型，
 * 直接引 `src/**` 会把 node-only 的类型（`Buffer` / `node:fs`）拖进浏览器构建。
 * 这份类型是**契约的副本**——接口一改这里也要改（tsc 会在 pages 里报错，跑不丢）。
 */

export interface ConfigDetail {
  readonly label: string;
  readonly value: string;
}

export interface ComponentCard {
  readonly key: 'llm' | 'embedding' | 'splitter' | 'reranker' | 'evaluator';
  readonly title: string;
  readonly provider: string;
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

export interface CollectionStats {
  readonly collection: string;
  readonly document_count: number;
  readonly chunk_count: number;
  readonly image_count: number;
  readonly last_updated_at: string | null;
}

export interface TraceStats {
  readonly counts: Readonly<Record<string, number>>;
  readonly total: number;
  readonly last_created_at: string | null;
  readonly skipped_lines: number;
}

export interface OverviewResponse {
  readonly config: OverviewConfig;
  readonly collections: readonly CollectionStats[];
  readonly trace_stats: TraceStats;
}

export interface DocumentInfo {
  readonly doc_id: string;
  readonly file_hash: string;
  readonly file_path: string;
  readonly collection: string;
  readonly status: string;
  readonly chunk_count: number;
  readonly updated_at: string;
}

export interface DocumentChunk {
  readonly chunk_id: string;
  readonly text: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ImageRow {
  readonly image_id: string;
  readonly file_path: string;
  readonly page_num: number | null;
}

export interface DocumentDetail {
  readonly info: DocumentInfo;
  readonly chunks: readonly DocumentChunk[];
  readonly images: readonly ImageRow[];
}

/**
 * 课 8 补丁 · `GET /api/chunks/resolve` 的返回（`chunk_id` → 来源文件的**轻量**反查）。
 * `file_path: null` = 反查不到（历史被删 / 老数据）→ 页面显示「未知来源」，不编名字。
 */
export interface ChunkRef {
  readonly chunk_id: string;
  readonly doc_id: string;
  readonly file_path: string | null;
  readonly collection: string | null;
  readonly chunk_index: number | null;
}

export interface DeleteResult {
  readonly doc_id: string;
  readonly collection: string;
  readonly chunk_ids: readonly string[];
  readonly vector_deleted: number;
  readonly bm25_removed: number;
  readonly images_deleted: number;
  readonly history_removed: number;
  readonly errors: readonly string[];
  readonly complete: boolean;
}

export interface TraceStage {
  readonly stage: string;
  readonly duration_ms: number;
  readonly started_ms?: number;
  readonly depth?: number;
  readonly span_id?: string;
  readonly parent_span_id?: string | null;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly error?: string;
}

export interface TraceDict {
  readonly trace_id: string;
  readonly trace_type: 'ingestion' | 'query' | 'evaluation';
  readonly created_at: string;
  readonly finished_at: string | null;
  readonly total_elapsed_ms: number | null;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly stages: readonly TraceStage[];
}

export interface TraceListResult {
  readonly traces: readonly TraceDict[];
  readonly total: number;
  readonly skipped_lines: number;
}

export interface JobProgressEvent {
  readonly stage: string;
  readonly current: number;
  readonly total: number;
  readonly at: string;
}

export interface JobSnapshot {
  readonly id: string;
  readonly kind: 'ingest' | 'evaluation';
  readonly status: 'running' | 'succeeded' | 'failed';
  readonly created_at: string;
  readonly finished_at: string | null;
  readonly progress: readonly JobProgressEvent[];
  readonly result?: unknown;
  readonly error?: string;
}

export interface EvalHistoryRow {
  readonly trace_id: string;
  readonly created_at: string;
  readonly total_elapsed_ms: number | null;
  readonly meta?: Readonly<Record<string, unknown>>;
}

/** 课 8 切片 10 · `POST /api/uploads` 的返回（`path` 直接喂给 `POST /api/ingest`） */
export interface UploadResult {
  readonly path: string;
  readonly filename: string;
  readonly size: number;
  readonly sha256: string;
}
