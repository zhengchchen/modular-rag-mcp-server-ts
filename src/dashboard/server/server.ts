/**
 * 课 8 · Dashboard HTTP 服务（`node:http`，零新依赖）
 *
 * 为什么不用 express / fastify：路由不到 15 条、没有中间件需求、没有鉴权 ——
 * 一个 `(req, res)` + 正则路由表就够，还能在面试里讲清「HTTP 服务器本质是什么」。
 *
 * 三条约定：
 *  1. **只绑 loopback**（`127.0.0.1`）：这个面板能触发摄取/删除/评估（花钱、能动数据），
 *     不该暴露到局域网 —— 这是默认值，要改必须显式传 host；
 *  2. 错误统一 `{ error: { code, message } }`；状态码对语义（400 参数 / 404 找不到 / 405 方法不对 / 500 内部）；
 *  3. 入参一律 **zod** 校验（同仓库其它入口），不信任任何 query / body。
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';

import { z } from 'zod';

import type { ApiErrorBody, DashboardBackend } from '@/dashboard/server/routes';
import {
  UploadRejectedError,
  UploadTooLargeError,
  type UploadService,
} from '@/dashboard/services/upload_service';

export interface DashboardServerOptions {
  /** 构建好的前端目录（`web/dist`）；不传 = 只提供 API（开发时用 Vite dev server 代理） */
  readonly staticDir?: string;
  /**
   * 浏览器上传的落盘服务（课 8 切片 10）。不传 → `POST /api/uploads` 回 500 `uploads_disabled`
   * （而不是「路由不存在」，这样页面能给出「服务端没开上传」这种可读提示）。
   */
  readonly uploads?: UploadService;
}

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8501;

const MAX_BODY_BYTES = 1024 * 1024;

/**
 * `GET /api/chunks/resolve?ids=a,b,c` 一次最多反查多少个 id。
 * 一条 query trace 的排名快照最多 4 段 × 10 条 = 40 个（去重后更少），200 是宽裕的上限；
 * 再大就该分页了 —— 与其让 URL 无限长，不如明确拒绝。
 */
const MAX_RESOLVE_IDS = 200;

const IngestBodySchema = z.object({
  path: z.string().trim().min(1, 'path 不能为空'),
  collection: z.string().trim().min(1, 'collection 不能为空'),
  force: z.boolean().optional(),
});

const EvaluateBodySchema = z.object({
  testSetPath: z.string().trim().min(1).optional(),
  collection: z.string().trim().min(1).optional(),
  topK: z.number().int().positive().optional(),
  useRerank: z.boolean().optional(),
  gate: z.boolean().optional(),
});

interface RouteContext {
  readonly url: URL;
  readonly params: readonly string[];
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
}

interface Route {
  readonly method: string;
  readonly pattern: RegExp;
  readonly handle: (context: RouteContext) => Promise<void>;
}

/** 造一个 Dashboard HTTP 服务（**不 listen**，由调用方 / 测试决定端口） */
export function createDashboardServer(
  backend: DashboardBackend,
  options: DashboardServerOptions = {},
): Server {
  const routes: Route[] = [
    { method: 'GET', pattern: /^\/api\/overview$/, handle: async ({ res }) => sendJson(res, 200, await backend.overview()) },
    { method: 'GET', pattern: /^\/api\/collections$/, handle: async ({ res }) => sendJson(res, 200, await backend.collections()) },
    {
      method: 'GET',
      pattern: /^\/api\/documents$/,
      handle: async ({ url, res }) =>
        sendJson(res, 200, await backend.documents(readOptional(url, 'collection'))),
    },
    {
      method: 'GET',
      pattern: /^\/api\/documents\/([^/]+)$/,
      handle: async ({ params, url, res }) => {
        const detail = await backend.documentDetail(params[0] ?? '', readOptional(url, 'collection'));
        if (detail === null) {
          sendError(res, 404, 'not_found', '文档不存在');
          return;
        }
        sendJson(res, 200, detail);
      },
    },
    {
      method: 'DELETE',
      pattern: /^\/api\/documents\/([^/]+)$/,
      handle: async ({ params, url, res }) => {
        const collection = readOptional(url, 'collection');
        if (collection === undefined) {
          sendError(res, 400, 'bad_request', 'DELETE /api/documents/:docId 需要 collection 查询参数');
          return;
        }
        sendJson(res, 200, await backend.deleteDocument(params[0] ?? '', collection));
      },
    },
    {
      // 课 8 补丁：Query 追踪页把 `chunk_id` 显示成文件名用（**轻量**反查，不取正文）。
      // ids 走 query 而不是 body：它是纯读操作，且 URL 长度对这种量级（≤40 个）完全够用。
      method: 'GET',
      pattern: /^\/api\/chunks\/resolve$/,
      handle: async ({ url, res }) => {
        const raw = readOptional(url, 'ids');
        if (raw === undefined) {
          sendError(res, 400, 'bad_request', 'GET /api/chunks/resolve 需要 ids 查询参数（逗号分隔）');
          return;
        }
        // 去重 + 去空（`?ids=a,,b` 这种不该算三条）
        const ids = [...new Set(raw.split(',').map((id) => id.trim()).filter((id) => id !== ''))];
        if (ids.length === 0) {
          sendError(res, 400, 'bad_request', 'ids 里没有有效的 chunk_id');
          return;
        }
        if (ids.length > MAX_RESOLVE_IDS) {
          sendError(
            res,
            400,
            'bad_request',
            `一次最多反查 ${MAX_RESOLVE_IDS} 个 chunk_id（收到 ${ids.length}）`,
          );
          return;
        }
        sendJson(res, 200, await backend.resolveChunks(ids));
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/ingest$/,
      handle: async ({ req, res }) => {
        const body = await readJsonBody(req, IngestBodySchema, res);
        if (body === undefined) {
          return;
        }
        sendJson(res, 202, await backend.startIngest(body));
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/evaluate$/,
      handle: async ({ req, res }) => {
        const body = await readJsonBody(req, EvaluateBodySchema, res);
        if (body === undefined) {
          return;
        }
        sendJson(res, 202, await backend.startEvaluate(body));
      },
    },
    { method: 'GET', pattern: /^\/api\/jobs$/, handle: async ({ res }) => sendJson(res, 200, await backend.jobs()) },
    {
      method: 'POST',
      pattern: /^\/api\/uploads$/,
      handle: async ({ req, url, res }) => {
        if (options.uploads === undefined) {
          sendError(res, 500, 'uploads_disabled', '服务端未启用上传（缺少 uploads 配置）');
          return;
        }
        // 文件名走 query 或头（一次只传一个文件 —— 原始字节流上传的代价，见 upload_service 注释）
        const filename = readOptional(url, 'filename') ?? readHeader(req, 'x-upload-filename');
        try {
          sendJson(res, 201, await options.uploads.save(filename, req));
        } catch (error) {
          if (error instanceof UploadRejectedError) {
            sendError(res, 400, 'bad_request', error.message);
            return;
          }
          if (error instanceof UploadTooLargeError) {
            sendError(res, 413, 'payload_too_large', error.message);
            // 已经把该说的说完了：把剩余请求体排掉，避免客户端看到 ECONNRESET 而不是 413
            req.resume();
            return;
          }
          throw error;
        }
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/jobs\/([^/]+)$/,
      handle: async ({ params, res }) => {
        const job = await backend.job(params[0] ?? '');
        if (job === null) {
          sendError(res, 404, 'not_found', '任务不存在（进程重启会丢历史）');
          return;
        }
        sendJson(res, 200, job);
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/traces$/,
      handle: async ({ url, res }) => {
        const limitRaw = readOptional(url, 'limit');
        const limit = limitRaw === undefined ? undefined : Number(limitRaw);
        if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
          sendError(res, 400, 'bad_request', 'limit 必须是正整数');
          return;
        }
        const type = readOptional(url, 'type');
        const q = readOptional(url, 'q');
        sendJson(
          res,
          200,
          await backend.listTraces({
            ...(type === undefined ? {} : { type }),
            ...(limit === undefined ? {} : { limit }),
            ...(q === undefined ? {} : { q }),
          }),
        );
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/traces\/([^/]+)$/,
      handle: async ({ params, res }) => {
        const trace = await backend.getTrace(params[0] ?? '');
        if (trace === null) {
          sendError(res, 404, 'not_found', '没有这条 trace');
          return;
        }
        sendJson(res, 200, trace);
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/eval-history$/,
      handle: async ({ res }) => sendJson(res, 200, await backend.evalHistory()),
    },
  ];

  return createServer((req, res) => {
    void handleRequest(req, res, routes, options).catch((error: unknown) => {
      sendError(res, 500, 'internal_error', reasonOf(error));
    });
  });
}

// ---------------------------------------------------------------------------
// 请求分发
// ---------------------------------------------------------------------------

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  routes: readonly Route[],
  options: DashboardServerOptions,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const method = (req.method ?? 'GET').toUpperCase();

  const pathMatched = routes.filter((route) => route.pattern.test(url.pathname));
  const route = pathMatched.find((candidate) => candidate.method === method);
  if (route !== undefined) {
    const match = route.pattern.exec(url.pathname);
    const params = (match ?? []).slice(1).map((value) => decodeURIComponent(value));
    await route.handle({ url, params, req, res });
    return;
  }
  if (pathMatched.length > 0) {
    sendError(res, 405, 'method_not_allowed', `${method} 不支持：${url.pathname}`);
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    sendError(res, 404, 'not_found', `没有这个接口：${url.pathname}`);
    return;
  }
  if (options.staticDir === undefined || !serveStatic(url.pathname, res, options.staticDir, method)) {
    sendError(res, 404, 'not_found', `没有这个资源：${url.pathname}`);
  }
}

// ---------------------------------------------------------------------------
// 响应 / 入参
// ---------------------------------------------------------------------------

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  const body: ApiErrorBody = { error: { code, message } };
  sendJson(res, status, body);
}

/** 读 JSON body 并按 schema 校验；出错时自己写响应并返回 `undefined` */
async function readJsonBody<T extends z.ZodType>(
  req: IncomingMessage,
  schema: T,
  res: ServerResponse,
): Promise<z.infer<T> | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) {
      sendError(res, 413, 'payload_too_large', `请求体超过 ${MAX_BODY_BYTES} 字节`);
      return undefined;
    }
    chunks.push(buffer);
  }

  const text = Buffer.concat(chunks).toString('utf8').trim();
  let raw: unknown = {};
  if (text !== '') {
    try {
      raw = JSON.parse(text);
    } catch {
      sendError(res, 400, 'bad_request', '请求体不是合法 JSON');
      return undefined;
    }
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    sendError(res, 400, 'bad_request', `参数校验失败：${issues}`);
    return undefined;
  }
  return parsed.data;
}

/** 空串当「没给」（`?collection=` 不该被当成集合名） */
function readOptional(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key);
  return value === null || value.trim() === '' ? undefined : value.trim();
}

/** 从请求头取一个字符串（`X-Upload-Filename` 用；空串同样当没给） */
function readHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.trim() === '' ? undefined : first.trim();
}

// ---------------------------------------------------------------------------
// 静态资源（生产模式托管 `web/dist`）
// ---------------------------------------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** 命中就写响应并返回 true；没命中返回 false（交给 404） */
function serveStatic(pathname: string, res: ServerResponse, dir: string, method: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') {
    return false;
  }
  const relative = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const candidate = join(dir, relative);
  // 目录穿越防线：拼出来的绝对路径必须还在 dist 目录里
  if (!candidate.startsWith(dir)) {
    return false;
  }
  const file = existsSync(candidate) && statSync(candidate).isFile() ? candidate : join(dir, 'index.html');
  if (!existsSync(file)) {
    return false;
  }
  const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
  if (method === 'HEAD') {
    res.end();
    return true;
  }
  createReadStream(file).pipe(res);
  return true;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
