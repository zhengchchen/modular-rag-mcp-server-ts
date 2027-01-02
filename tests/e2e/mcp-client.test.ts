/**
 * E1/E2/E3 · MCP Server 端到端（真实子进程 + JSON-RPC over stdio）
 * 对应 spec 的 tests/integration/test_mcp_server.py + tests/e2e/test_mcp_client.py
 *
 * 两类断言：
 *  1) SDK Client（官方 client）：走完整 initialize 握手 → tools/list → tools/call
 *  2) 裸 JSON-RPC：验证「stdout 只含 JSON-RPC」（任何日志/banner 漏到 stdout 都会红）
 *
 * 启动方式：`node --import tsx src/cli.ts`（直接跑 TS，不依赖先 pnpm build）
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';

import { loadSettings, mergeConfig, validateSettings } from '@/core/settings';

const REPO_ROOT = process.cwd();
const SERVER_ENTRY = 'src/cli.ts';
const START_BANNER = 'Modular RAG MCP Server (TS) - Starting...';

/** 真机用例（要真 embedding + 已摄取语料）→ 默认跳过，见「需要网络的测试一律门控」ADR */
const RUN_MCP_QUERY_TESTS = process.env.RUN_MCP_QUERY_TESTS === '1';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 造一份「**离线** settings」：embedding 指向死端口（`127.0.0.1:1`），路径全在 tmpdir。
 *
 * 为什么 e2e 必须离线：`tools/call query_knowledge_hub` 现在是**真链路**（课 5 切片 1），
 * 用仓库配置跑会真调第三方 embedding —— 违反 `pnpm test` 不联网、不花钱的约定。
 * 指向死端口还有个额外好处：它顺带验证了**降级路径**（dense 挂 → 空结果 → 可读提示，而不是抛栈）。
 */
function writeOfflineSettings(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-mcp-e2e-'));
  dirs.push(dir);
  const base = loadSettings(join(REPO_ROOT, 'config/settings.yaml'), { withLocal: false });
  const settings = validateSettings(
    mergeConfig(base, {
      embedding: { provider: 'ollama', model: 'offline-test', base_url: 'http://127.0.0.1:1' },
      vector_store: { persist_directory: join(dir, 'lancedb') },
      ingestion: {
        paths: {
          images_dir: join(dir, 'images'),
          bm25_dir: join(dir, 'bm25'),
          integrity_db: join(dir, 'integrity.db'),
          image_db: join(dir, 'image.db'),
        },
      },
      // observability 保持模板默认（INFO）：有一条用例要断言「mcp server started」在 stderr；
      // 但 **trace 落盘要指到 tmpdir**（课 6）：子进程 cwd 是仓库根，默认的 ./logs/traces.jsonl
      // 会在仓库里建 logs/ 目录（跑一次 `pnpm test` 就多一个脏目录）。
      observability: { trace_file: join(dir, 'logs', 'traces.jsonl') },
    }),
  );
  const path = join(dir, 'settings.yaml');
  writeFileSync(path, stringify(settings), 'utf8');
  return path;
}

/** Server 子进程启动参数（tsx loader 让 Node 直接认 TS + `@/` 别名） */
function serverParams(settingsPath: string) {
  return {
    command: process.execPath,
    args: ['--import', 'tsx', SERVER_ENTRY, settingsPath],
    cwd: REPO_ROOT,
    stderr: 'pipe' as const,
  };
}

/** 轮询等待条件成立（用于裸 JSON-RPC 测试，避免 sleep 固定时间） */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`等待超时：${label}`);
}

describe('E1 · initialize 握手 + E2 能力协商（SDK Client）', () => {
  let client: Client;
  let transport: StdioClientTransport;
  let stderrText = '';

  beforeAll(async () => {
    transport = new StdioClientTransport(serverParams(writeOfflineSettings()));
    client = new Client({ name: 'mcp-e2e-client', version: '0.1.0' });
    await client.connect(transport);
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString();
    });
  });

  afterAll(async () => {
    await client?.close();
  });

  it('initialize 返回 serverInfo 与 capabilities.tools', () => {
    expect(client.getServerVersion()).toMatchObject({ name: 'modular-rag-mcp-server' });
    expect(client.getServerCapabilities()?.tools).toBeDefined();
  });

  it('tools/list 返回 3 个工具，inputSchema 是合法的 JSON Schema', async () => {
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'get_document_summary',
      'list_collections',
      'query_knowledge_hub',
    ]);

    const queryTool = tools.find((tool) => tool.name === 'query_knowledge_hub');
    expect(queryTool?.inputSchema.type).toBe('object');
    expect(queryTool?.inputSchema.properties).toHaveProperty('query');
    expect(queryTool?.inputSchema.required).toContain('query');
  });

  it('tools/call query_knowledge_hub 返回规范 content + structuredContent.citations（离线：空结果也是可读提示）', async () => {
    // SDK 的 callTool 返回联合类型（标准 ContentBlock 形状 | 旧版 toolResult 形状），
    // 这里断言走的是标准形状，再收窄成结构类型方便断言
    const result = (await client.callTool({
      name: 'query_knowledge_hub',
      arguments: { query: 'Hybrid Search', top_k: 3 },
    })) as {
      content: Array<{ type: string; text?: string }>;
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    };

    const first = result.content[0];
    expect(first).toMatchObject({ type: 'text' });
    expect(first?.text).toContain('Hybrid Search');
    expect(Array.isArray(result.structuredContent?.citations)).toBe(true);
    // 离线配置（embedding 指死端口）→ dense 挂、sparse 无索引 → 降级成空结果，仍是「可读提示」而不是抛栈
    expect(result.structuredContent?.status).toBe('no_results');
    expect(result.isError).toBeFalsy();
  });

  it('tools/call list_collections 走真数据源（离线：空库 → 空数组 + 可读提示）', async () => {
    const result = (await client.callTool({ name: 'list_collections', arguments: {} })) as {
      content: Array<{ type: string; text?: string }>;
      structuredContent?: { collections?: unknown[] };
    };

    // offline settings 把 integrity_db 指到 tmpdir → 空库；能跑到这一步说明 settingsPath 已透传到工具
    expect(result.content[0]?.text).toContain('当前没有任何集合');
    expect(result.structuredContent?.collections).toEqual([]);
  });

  it('tools/call get_document_summary 走真数据源（离线空库 → status not_found + isError）', async () => {
    const result = (await client.callTool({
      name: 'get_document_summary',
      arguments: { doc_id: 'ffffffffffffffff' },
    })) as {
      content: Array<{ type: string; text?: string }>;
      structuredContent?: { status?: string };
      isError?: boolean;
    };

    expect(result.structuredContent?.status).toBe('not_found');
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('未找到');
  });

  it('参数非法 → JSON-RPC 错误 -32602', async () => {
    await expect(
      client.callTool({ name: 'query_knowledge_hub', arguments: {} }),
    ).rejects.toMatchObject({ code: -32602 });
  });

  it('未知工具 → JSON-RPC 错误 -32602', async () => {
    await expect(client.callTool({ name: 'no_such_tool', arguments: {} })).rejects.toMatchObject({
      code: -32602,
    });
  });

  it('日志/启动提示走 stderr（stdout 没有这些内容）', async () => {
    // stderr 是异步流，给它一点时间冲刷
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(stderrText).toContain(START_BANNER);
    expect(stderrText).toContain('mcp server started');
  });
});

describe('E1/E2 · stdout 纯净性 + 未知方法错误码（裸 JSON-RPC）', () => {
  it('stdout 每行都是 JSON-RPC 消息；未知方法返回 -32601', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', SERVER_ENTRY], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const send = (message: unknown): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    try {
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'raw-jsonrpc-client', version: '0.0.1' },
        },
      });
      await waitFor(() => stdout.includes('"id":1'), 'initialize 响应');

      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 2, method: 'no/such/method', params: {} });
      await waitFor(() => stdout.includes('"id":2'), '未知方法响应');

      const lines = stdout.trim().split('\n');
      // stdout 只允许 JSON-RPC：混进一行 banner 或日志，这里就解析失败
      const messages = lines.map((line) => JSON.parse(line) as { jsonrpc?: string; id?: number; error?: { code: number } });

      for (const message of messages) {
        expect(message.jsonrpc).toBe('2.0');
      }

      const initializeResponse = messages.find((message) => message.id === 1);
      expect(initializeResponse).toBeDefined();

      const unknownMethodResponse = messages.find((message) => message.id === 2);
      expect(unknownMethodResponse?.error?.code).toBe(-32601);

      // banner 与日志确实在 stderr
      expect(stderr).toContain(START_BANNER);
    } finally {
      child.kill();
    }
  });
});

/**
 * 真机用例（**默认跳过**）：要真 embedding（第三方 API）+ 已摄取的语料。
 * 跑法：`RUN_MCP_QUERY_TESTS=1 pnpm exec vitest run tests/e2e/mcp-client.test.ts`
 * 这是「客户端 → MCP → 真检索链路 → 带引用的 Markdown」的完整证据。
 */
describe.skipIf(!RUN_MCP_QUERY_TESTS)('E3 真机 · tools/call query_knowledge_hub 命中真实语料', () => {
  let client: Client;
  let transport: StdioClientTransport;

  beforeAll(async () => {
    // 不传 settingsPath → 走仓库配置（含 settings.local.yaml 里的真实凭据）
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', SERVER_ENTRY],
      cwd: REPO_ROOT,
      stderr: 'pipe',
    });
    client = new Client({ name: 'mcp-e2e-real-client', version: '0.1.0' });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
  });

  it('返回 citations（带 source / chunk_id）与 [1] 标注的 Markdown', async () => {
    const result = (await client.callTool({
      name: 'query_knowledge_hub',
      arguments: { query: 'Agent 上下文 工具', collection: 'corpus', top_k: 2 },
    })) as {
      content: Array<{ type: string; text?: string }>;
      structuredContent?: {
        status?: string;
        citations?: Array<{ id: number; source: string; chunk_id: string; text: string }>;
      };
    };

    const citations = result.structuredContent?.citations ?? [];

    expect(result.structuredContent?.status).toBe('ok');
    expect(citations.length).toBeGreaterThan(0);
    expect(citations[0]?.id).toBe(1);
    expect(citations[0]?.chunk_id).not.toBe('');
    expect(result.content[0]?.text).toContain('[1]');
  });
});
