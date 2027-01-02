/**
 * 课 8 · Dashboard HTTP 服务（`node:http` + 正则路由）
 *
 * 测试**注入内存 Fake backend**（不碰 sqlite / lancedb / 网络）：路由层要验的是
 * 「参数怎么解、状态码对不对、错误体长什么样」，不是「存储里有什么」。
 *
 * 约定（本文件钉住）：
 *  - 成功 200；起任务 202（返回 `job_id`，不等它跑完）；
 *  - 参数错 400、找不到 404、方法不对 405，错误体统一 `{ error: { code, message } }`；
 *  - 静态资源（`web/dist`）走同一台服务器，SPA 未命中的路径回落 index.html。
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { DashboardBackend } from '@/dashboard/server/routes';
import { createDashboardServer } from '@/dashboard/server/server';
import { UploadService } from '@/dashboard/services/upload_service';

const servers: Array<() => Promise<void>> = [];
const dirs: string[] = [];

afterAll(async () => {
  for (const close of servers) {
    await close();
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 内存 Fake：记下「调用过哪个方法、带了什么参数」，好断言路由层传对了 */
function fakeBackend(): DashboardBackend & { calls: Array<{ method: string; args: unknown[] }> } {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const record = (method: string, args: unknown[]): void => {
    calls.push({ method, args });
  };
  return {
    calls,
    overview: async () => {
      record('overview', []);
      return { components: [], collections: [], trace_stats: { total: 0 } };
    },
    collections: async () => {
      record('collections', []);
      return [{ collection: 'docs', document_count: 2 }];
    },
    documents: async (collection) => {
      record('documents', [collection]);
      return [{ doc_id: 'aaaa1111bbbb2222', collection: collection ?? 'docs' }];
    },
    documentDetail: async (docId, collection) => {
      record('documentDetail', [docId, collection]);
      return docId === 'missing' ? null : { info: { doc_id: docId }, chunks: [], images: [] };
    },
    deleteDocument: async (docId, collection) => {
      record('deleteDocument', [docId, collection]);
      return { doc_id: docId, collection, vector_deleted: 2, complete: true, errors: [] };
    },
    resolveChunks: async (ids) => {
      record('resolveChunks', [ids]);
      return ids.map((chunk_id) => ({
        chunk_id,
        doc_id: 'aaaa1111bbbb2222',
        file_path: 'docs/a.md',
        collection: 'docs',
        chunk_index: 0,
      }));
    },
    listTraces: async (query) => {
      record('listTraces', [query]);
      return { traces: [], total: 0, skipped_lines: 0 };
    },
    getTrace: async (traceId) => {
      record('getTrace', [traceId]);
      return traceId === 'nope' ? null : { trace_id: traceId, trace_type: 'query', stages: [] };
    },
    evalHistory: async () => {
      record('evalHistory', []);
      return [{ trace_id: 'e1', metrics: { hit_rate: 1 } }];
    },
    startIngest: async (input) => {
      record('startIngest', [input]);
      return { job_id: 'job-ingest' };
    },
    startEvaluate: async (input) => {
      record('startEvaluate', [input]);
      return { job_id: 'job-eval' };
    },
    job: async (jobId) => {
      record('job', [jobId]);
      return jobId === 'nope' ? null : { id: jobId, status: 'running', progress: [] };
    },
    jobs: async () => {
      record('jobs', []);
      return [{ id: 'job-ingest', status: 'running' }];
    },
  };
}

interface Harness {
  readonly base: string;
  readonly backend: ReturnType<typeof fakeBackend>;
}

async function start(
  options: { staticDir?: string; uploads?: UploadService } = {},
): Promise<Harness> {
  const backend = fakeBackend();
  const server = createDashboardServer(backend, options);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(
    async () =>
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );
  return { base: `http://127.0.0.1:${port}`, backend };
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe('课 8 · Dashboard API · 读接口', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await start();
  });

  it('GET /api/overview → 200 + JSON', async () => {
    const response = await fetch(`${h.base}/api/overview`);

    expect(response.status).toBe(200);
    expect(await json(response)).toHaveProperty('components');
  });

  it('GET /api/documents?collection=docs → collection 透传给 backend', async () => {
    const response = await fetch(`${h.base}/api/documents?collection=docs`);

    expect(response.status).toBe(200);
    expect(h.backend.calls.at(-1)).toEqual({ method: 'documents', args: ['docs'] });
  });

  it('空串查询参数当「没给」（`?collection=` 不该被当成集合名）', async () => {
    await fetch(`${h.base}/api/documents?collection=`);

    expect(h.backend.calls.at(-1)).toEqual({ method: 'documents', args: [undefined] });
  });

  it('GET /api/documents/:docId → 200；找不到 → 404 + 统一错误体', async () => {
    const ok = await fetch(`${h.base}/api/documents/aaaa1111bbbb2222`);
    const missing = await fetch(`${h.base}/api/documents/missing`);

    expect(ok.status).toBe(200);
    expect(missing.status).toBe(404);
    expect(await json(missing)).toEqual({ error: { code: 'not_found', message: '文档不存在' } });
  });

  it('GET /api/traces?type=query&limit=5&q=BM25 → 三个参数都透传', async () => {
    const response = await fetch(`${h.base}/api/traces?type=query&limit=5&q=BM25`);

    expect(response.status).toBe(200);
    expect(h.backend.calls.at(-1)).toEqual({
      method: 'listTraces',
      args: [{ type: 'query', limit: 5, q: 'BM25' }],
    });
  });

  it('limit 不是正整数 → 400（不把 NaN 传给服务层）', async () => {
    const response = await fetch(`${h.base}/api/traces?limit=abc`);

    expect(response.status).toBe(400);
    expect((await json(response))['error']).toMatchObject({ code: 'bad_request' });
  });

  it('GET /api/traces/:traceId 找不到 → 404', async () => {
    const response = await fetch(`${h.base}/api/traces/nope`);

    expect(response.status).toBe(404);
  });

  it('GET /api/eval-history → 200（评估面板的历史趋势）', async () => {
    const response = await fetch(`${h.base}/api/eval-history`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ trace_id: 'e1', metrics: { hit_rate: 1 } }]);
  });

  it('GET /api/chunks/resolve?ids=a,b → 200（chunk_id → 文件名的轻量反查）', async () => {
    const response = await fetch(`${h.base}/api/chunks/resolve?ids=aaaa1111bbbb2222_0000_beef,cccc3333dddd4444_0001_cafe`);

    expect(response.status).toBe(200);
    expect(h.backend.calls.at(-1)).toEqual({
      method: 'resolveChunks',
      args: [['aaaa1111bbbb2222_0000_beef', 'cccc3333dddd4444_0001_cafe']],
    });
    expect((await response.json()) as unknown[]).toHaveLength(2);
  });

  it('ids 去重（同一条快照里同一个 chunk 出现两次只查一次）', async () => {
    await fetch(`${h.base}/api/chunks/resolve?ids=a1,a1,a2`);

    expect(h.backend.calls.at(-1)).toEqual({ method: 'resolveChunks', args: [['a1', 'a2']] });
  });

  it('缺 ids / ids 全是空串 → 400（不把空数组丢给服务层）', async () => {
    const missing = await fetch(`${h.base}/api/chunks/resolve`);
    const empty = await fetch(`${h.base}/api/chunks/resolve?ids=,,`);

    expect(missing.status).toBe(400);
    expect(empty.status).toBe(400);
    expect((await json(missing))['error']).toMatchObject({ code: 'bad_request' });
  });

  it('一次要的 id 太多（> 200）→ 400（不给无界 URL 和后端）', async () => {
    const many = Array.from({ length: 201 }, (_, index) => `id${String(index)}`).join(',');
    const response = await fetch(`${h.base}/api/chunks/resolve?ids=${many}`);

    expect(response.status).toBe(400);
    expect((await json(response))['error']).toMatchObject({ code: 'bad_request' });
  });
});

describe('课 8 · Dashboard API · 写接口（任务 + 轮询）', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await start();
  });

  it('POST /api/ingest → 202 + job_id（不等摄取跑完）', async () => {
    const response = await fetch(`${h.base}/api/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'docs/a.md', collection: 'docs' }),
    });

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ job_id: 'job-ingest' });
    expect(h.backend.calls.at(-1)).toEqual({
      method: 'startIngest',
      args: [{ path: 'docs/a.md', collection: 'docs' }],
    });
  });

  it('POST /api/ingest 缺 collection → 400 + 指出哪个字段', async () => {
    const response = await fetch(`${h.base}/api/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'docs/a.md' }),
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(JSON.stringify(body)).toContain('collection');
  });

  it('POST /api/ingest 请求体不是 JSON → 400', async () => {
    const response = await fetch(`${h.base}/api/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    });

    expect(response.status).toBe(400);
    expect((await json(response))['error']).toMatchObject({ code: 'bad_request' });
  });

  it('POST /api/evaluate → 202 + job_id，可选参数按原样下传', async () => {
    const response = await fetch(`${h.base}/api/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection: 'golden', topK: 3, useRerank: false }),
    });

    expect(response.status).toBe(202);
    expect(h.backend.calls.at(-1)).toEqual({
      method: 'startEvaluate',
      args: [{ collection: 'golden', topK: 3, useRerank: false }],
    });
  });

  it('GET /api/jobs/:id → 200；不存在的 job → 404（提示进程重启会丢历史）', async () => {
    const ok = await fetch(`${h.base}/api/jobs/job-ingest`);
    const missing = await fetch(`${h.base}/api/jobs/nope`);

    expect(ok.status).toBe(200);
    expect(missing.status).toBe(404);
    expect(JSON.stringify(await json(missing))).toContain('任务不存在');
  });

  it('DELETE /api/documents/:docId 不带 collection → 400（不敢瞎删）', async () => {
    const response = await fetch(`${h.base}/api/documents/aaaa1111bbbb2222`, { method: 'DELETE' });

    expect(response.status).toBe(400);
    expect(JSON.stringify(await json(response))).toContain('collection');
  });

  it('DELETE /api/documents/:docId?collection=docs → 200 + 删除统计', async () => {
    const response = await fetch(`${h.base}/api/documents/aaaa1111bbbb2222?collection=docs`, {
      method: 'DELETE',
    });

    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ vector_deleted: 2, complete: true });
  });
});

describe('课 8 · Dashboard API · 错误分档与 404/405', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await start();
  });

  it('不存在的 API 路径 → 404 + 统一错误体', async () => {
    const response = await fetch(`${h.base}/api/nope`);

    expect(response.status).toBe(404);
    expect((await json(response))['error']).toMatchObject({ code: 'not_found' });
  });

  it('路径存在但方法不对 → 405（不是 404，否则调用方以为接口写错了）', async () => {
    const response = await fetch(`${h.base}/api/overview`, { method: 'DELETE' });

    expect(response.status).toBe(405);
    expect((await json(response))['error']).toMatchObject({ code: 'method_not_allowed' });
  });

  it('backend 抛错 → 500 + 统一错误体（不把堆栈甩给浏览器）', async () => {
    const backend = fakeBackend();
    backend.overview = async () => {
      throw new Error('sqlite 打不开');
    };
    const server = createDashboardServer(backend);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    servers.push(
      async () =>
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    );

    const response = await fetch(`http://127.0.0.1:${port}/api/overview`);
    const body = await json(response);

    expect(response.status).toBe(500);
    expect(JSON.stringify(body)).toContain('sqlite 打不开');
    expect(JSON.stringify(body)).not.toContain('at ');
  });
});

describe('课 8 · Dashboard API · 静态资源（生产模式托管 web/dist）', () => {
  it('根路径 → index.html；未命中的前端路由也回落 index.html（SPA）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rag-dashboard-dist-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'index.html'), '<html>dashboard</html>', 'utf8');
    writeFileSync(join(dir, 'app.js'), 'console.log(1)', 'utf8');
    const h = await start({ staticDir: dir });

    const root = await fetch(`${h.base}/`);
    const deep = await fetch(`${h.base}/traces/query`);
    const asset = await fetch(`${h.base}/app.js`);

    expect(await root.text()).toContain('dashboard');
    expect(await deep.text()).toContain('dashboard');
    expect(asset.headers.get('content-type')).toContain('javascript');
  });

  it('目录穿越（../）拿不到仓库里的其它文件', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rag-dashboard-dist-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'index.html'), '<html>index</html>', 'utf8');
    writeFileSync(join(dir, '..', 'secret.txt'), 'TOP-SECRET', 'utf8');
    const h = await start({ staticDir: dir });

    const response = await fetch(`${h.base}/..%2Fsecret.txt`);

    expect(await response.text()).not.toContain('TOP-SECRET');
  });
});

// ---------------------------------------------------------------------------
// 课 8 · 切片 10：浏览器上传（原始字节流）
// ---------------------------------------------------------------------------

describe('课 8 · Dashboard API · 上传（POST /api/uploads）', () => {
  async function uploadHarness(maxBytes?: number): Promise<{
    h: Harness;
    uploadDir: string;
  }> {
    const uploadDir = mkdtempSync(join(tmpdir(), 'rag-dashboard-uploads-'));
    dirs.push(uploadDir);
    const h = await start({
      uploads: new UploadService({ dir: uploadDir, ...(maxBytes === undefined ? {} : { maxBytes }) }),
    });
    return { h, uploadDir };
  }

  it('POST 原始字节 → 201 + {path, filename, size, sha256}，文件真的落盘', async () => {
    const { h, uploadDir } = await uploadHarness();

    const response = await fetch(`${h.base}/api/uploads?filename=report.pdf`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from('%PDF-1.4 hello'),
    });
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(201);
    expect(body['filename']).toBe('report.pdf');
    expect(body['size']).toBe(14);
    expect(String(body['path']).startsWith(uploadDir)).toBe(true);
    expect(readFileSync(String(body['path']), 'utf8')).toBe('%PDF-1.4 hello');
  });

  it('文件名也可以走 X-Upload-Filename 头（query 没给时；非 ASCII 名字请走 query 编码）', async () => {
    const { h } = await uploadHarness();

    const response = await fetch(`${h.base}/api/uploads`, {
      method: 'POST',
      headers: { 'x-upload-filename': 'notes.md' },
      body: Buffer.from('hello'),
    });

    expect(response.status).toBe(201);
    expect(((await response.json()) as Record<string, unknown>)['filename']).toBe('notes.md');
  });

  it('路径穿越的文件名 → 201 但只落在 uploads 目录里（文件名不入路径）', async () => {
    const { h, uploadDir } = await uploadHarness();

    const response = await fetch(
      `${h.base}/api/uploads?filename=${encodeURIComponent('../../etc/cron.d/evil.pdf')}`,
      { method: 'POST', body: Buffer.from('x') },
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(201);
    expect(String(body['path']).startsWith(uploadDir)).toBe(true);
    expect(readdirSync(uploadDir)).toHaveLength(1);
  });

  it('没有文件名 → 400（消息里说清怎么给）', async () => {
    const { h } = await uploadHarness();

    const response = await fetch(`${h.base}/api/uploads`, {
      method: 'POST',
      body: Buffer.from('x'),
    });

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('filename');
  });

  it('扩展名不在白名单（.exe）→ 400 + 列出已支持类型', async () => {
    const { h } = await uploadHarness();

    const response = await fetch(`${h.base}/api/uploads?filename=virus.exe`, {
      method: 'POST',
      body: Buffer.from('x'),
    });
    const text = JSON.stringify(await response.json());

    expect(response.status).toBe(400);
    expect(text).toContain('.pdf');
  });

  it('超过大小上限 → 413（不是 500），且目录里不留半截文件', async () => {
    const { h, uploadDir } = await uploadHarness(8);

    const response = await fetch(`${h.base}/api/uploads?filename=big.pdf`, {
      method: 'POST',
      body: Buffer.from('0123456789'),
    });

    expect(response.status).toBe(413);
    expect(JSON.stringify(await response.json())).toContain('上限');
    expect(readdirSync(uploadDir)).toEqual([]);
  });

  it('服务端没注入 uploads → 500 + uploads_disabled（不是 404，页面能给出可读提示）', async () => {
    const h = await start();

    const response = await fetch(`${h.base}/api/uploads?filename=a.pdf`, {
      method: 'POST',
      body: Buffer.from('x'),
    });

    expect(response.status).toBe(500);
    expect((await json(response))['error']).toMatchObject({ code: 'uploads_disabled' });
  });

  it('上传产出的 path 可直接喂给 POST /api/ingest（同一条链路）', async () => {
    const { h, uploadDir } = await uploadHarness();

    const uploaded = (await (
      await fetch(`${h.base}/api/uploads?filename=guide.md`, {
        method: 'POST',
        body: Buffer.from('# 标题\n\n正文'),
      })
    ).json()) as { path: string };

    const ingest = await fetch(`${h.base}/api/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: uploaded.path, collection: 'docs' }),
    });

    expect(uploaded.path.startsWith(uploadDir)).toBe(true);
    expect(ingest.status).toBe(202);
    expect(h.backend.calls.at(-1)).toEqual({
      method: 'startIngest',
      args: [{ path: uploaded.path, collection: 'docs' }],
    });
  });
});
