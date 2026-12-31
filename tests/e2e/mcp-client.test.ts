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

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const SERVER_ENTRY = 'src/cli.ts';
const START_BANNER = 'Modular RAG MCP Server (TS) - Starting...';

/** Server 子进程启动参数（tsx loader 让 Node 直接认 TS + `@/` 别名） */
function serverParams() {
  return {
    command: process.execPath,
    args: ['--import', 'tsx', SERVER_ENTRY],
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
    transport = new StdioClientTransport(serverParams());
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

  it('tools/call query_knowledge_hub 返回规范 content + structuredContent.citations', async () => {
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
    expect(result.isError).toBeFalsy();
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
