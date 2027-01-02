/**
 * 课 8 · 前端 API 客户端（fetch 薄封装）
 *
 * 三件事集中在这里，页面只调方法：
 *  1. **错误统一**：后端错误体是 `{ error: { code, message } }` → 抛成 `Error(message)`，
 *     页面 catch 到的是能直接显示的中文消息（不是 `[object Object]`）；
 *  2. query 拼接时**空值不发送**（`?collection=` 与不传在后端语义相同，别制造噪音）；
 *  3. 所有方法都带类型（`types.ts`），页面对字段名写错会被 tsc 抓到。
 */
import type {
  ChunkRef,
  CollectionStats,
  DeleteResult,
  DocumentDetail,
  DocumentInfo,
  EvalHistoryRow,
  JobSnapshot,
  OverviewResponse,
  TraceDict,
  TraceListResult,
  UploadResult,
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  const body: unknown = text === '' ? {} : JSON.parse(text);
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string } }).error;
    throw new ApiError(
      response.status,
      error?.code ?? 'unknown',
      error?.message ?? `请求失败（HTTP ${response.status}）`,
    );
  }
  return body as T;
}

function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  return query === '' ? path : `${path}?${query}`;
}

export const api = {
  overview: async (): Promise<OverviewResponse> => await request<OverviewResponse>('/api/overview'),

  collections: async (): Promise<CollectionStats[]> =>
    await request<CollectionStats[]>('/api/collections'),

  documents: async (collection?: string): Promise<DocumentInfo[]> =>
    await request<DocumentInfo[]>(withQuery('/api/documents', { collection })),

  documentDetail: async (docId: string, collection?: string): Promise<DocumentDetail> =>
    await request<DocumentDetail>(
      withQuery(`/api/documents/${encodeURIComponent(docId)}`, { collection }),
    ),

  deleteDocument: async (docId: string, collection: string): Promise<DeleteResult> =>
    await request<DeleteResult>(
      withQuery(`/api/documents/${encodeURIComponent(docId)}`, { collection }),
      { method: 'DELETE' },
    ),

  /**
   * 课 8 补丁 · `chunk_id` → 文件名（**轻量**反查，不取正文）。
   * trace 的排名快照里只有 `chunk_id` + `score`，页面要显示文件名只能靠这个接口。
   * 调用方负责去重（后端也会去重，但少传点字节总是好的）。
   */
  resolveChunks: async (ids: readonly string[]): Promise<ChunkRef[]> =>
    await request<ChunkRef[]>(withQuery('/api/chunks/resolve', { ids: ids.join(',') })),

  traces: async (query: { type?: string; limit?: number; q?: string }): Promise<TraceListResult> =>
    await request<TraceListResult>(withQuery('/api/traces', query)),

  trace: async (traceId: string): Promise<TraceDict> =>
    await request<TraceDict>(`/api/traces/${encodeURIComponent(traceId)}`),

  evalHistory: async (): Promise<EvalHistoryRow[]> =>
    await request<EvalHistoryRow[]>('/api/eval-history'),

  /**
   * 课 8 切片 10 · 浏览器上传：**把 `File` 直接当 body 发原始字节**（不是 multipart，也不 base64）。
   * 文件名走 query（非 ASCII 名字必须编码；HTTP 头只允许 latin1）。
   */
  uploadFile: async (file: File): Promise<UploadResult> =>
    await request<UploadResult>(withQuery('/api/uploads', { filename: file.name }), {
      method: 'POST',
      body: file,
      headers: { 'content-type': 'application/octet-stream' },
    }),

  startIngest: async (input: {
    path: string;
    collection: string;
    force?: boolean;
  }): Promise<{ job_id: string }> =>
    await request<{ job_id: string }>('/api/ingest', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  startEvaluate: async (input: {
    testSetPath?: string;
    collection?: string;
    topK?: number;
    useRerank?: boolean;
    gate?: boolean;
  }): Promise<{ job_id: string }> =>
    await request<{ job_id: string }>('/api/evaluate', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  job: async (jobId: string): Promise<JobSnapshot> =>
    await request<JobSnapshot>(`/api/jobs/${encodeURIComponent(jobId)}`),
};
