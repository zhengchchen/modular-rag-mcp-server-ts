/**
 * 课 8 · Dashboard HTTP 路由（**不定义数据来源**，只定义「怎么问」）
 *
 * 为什么把 `DashboardBackend` 抽成接口：
 *  - 服务端单测/集成测试可以注入**内存 Fake**（不碰 sqlite / lancedb / 网络）；
 *  - 生产实现（`backend.ts` 的 `createLocalBackend`）负责「按配置懒造客户端」，
 *    路由层对「哪个配置造哪个对象」一无所知（同 MCP 工具层的做法）。
 */
export interface DashboardBackend {
  overview(): Promise<unknown>;
  collections(): Promise<unknown>;
  documents(collection?: string): Promise<unknown>;
  documentDetail(docId: string, collection?: string): Promise<unknown | null>;
  deleteDocument(docId: string, collection: string): Promise<unknown>;
  /** chunk_id → 来源文件名（Query 追踪页把 `chunk_id` 显示成文件用的轻量反查） */
  resolveChunks(ids: readonly string[]): Promise<unknown>;
  listTraces(query: { type?: string; limit?: number; q?: string }): Promise<unknown>;
  getTrace(traceId: string): Promise<unknown | null>;
  evalHistory(): Promise<unknown>;
  startIngest(input: { path: string; collection: string; force?: boolean }): Promise<{ job_id: string }>;
  startEvaluate(input: {
    testSetPath?: string;
    collection?: string;
    topK?: number;
    useRerank?: boolean;
    gate?: boolean;
  }): Promise<{ job_id: string }>;
  job(jobId: string): Promise<unknown | null>;
  jobs(): Promise<unknown>;
}

/** 统一的错误体：`{ error: { code, message } }` */
export interface ApiErrorBody {
  readonly error: { readonly code: string; readonly message: string };
}
