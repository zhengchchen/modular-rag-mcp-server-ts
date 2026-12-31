/**
 * E3 · 内置 MCP 工具（对应 spec 的 tests/unit/test_response_builder.py 的最小切片）
 *
 * 课 1 只打通「协议链路」：三个工具的 handler 都是**占位实现**，
 * 目的是先让 tools/list、tools/call 的返回形状（content + structuredContent）稳定下来。
 *  - query_knowledge_hub → 课 4（HybridSearch + Reranker）替换真实实现
 *  - list_collections / get_document_summary → 阶段 E 的 E4 / E5 实现
 */
import { describe, expect, it } from 'vitest';

import { JSON_RPC_ERROR_CODES, ProtocolHandler } from '@/mcp_server/protocol_handler';
import { registerBuiltinTools } from '@/mcp_server/tools/index';

function createHandler(): ProtocolHandler {
  return registerBuiltinTools(new ProtocolHandler());
}

describe('E3 · 内置工具注册', () => {
  it('tools/list 恰好暴露 3 个工具', () => {
    const tools = createHandler().listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'get_document_summary',
      'list_collections',
      'query_knowledge_hub',
    ]);
  });

  it('query_knowledge_hub 的 inputSchema 必填 query，可选 top_k / collection', () => {
    const tool = createHandler().listTools().find((t) => t.name === 'query_knowledge_hub');

    expect(tool?.inputSchema.required).toEqual(['query']);
    expect(tool?.inputSchema.properties).toHaveProperty('top_k');
    expect(tool?.inputSchema.properties).toHaveProperty('collection');
  });

  it('get_document_summary 的 inputSchema 必填 doc_id', () => {
    const tool = createHandler().listTools().find((t) => t.name === 'get_document_summary');

    expect(tool?.inputSchema.required).toEqual(['doc_id']);
  });
});

describe('E3 · query_knowledge_hub（课 1 占位实现）', () => {
  it('返回 content[0] 为可读 Markdown，且 structuredContent.citations 是数组', async () => {
    const result = await createHandler().callTool('query_knowledge_hub', {
      query: 'Hybrid Search',
      top_k: 3,
    });

    const first = result.content[0];
    expect(first).toMatchObject({ type: 'text' });
    expect((first as { text: string }).text).toContain('Hybrid Search');
    // 无结果时是「友好提示 + 空 citations」，而不是抛错或 undefined
    expect(result.structuredContent?.citations).toEqual([]);
    expect(result.isError).toBeUndefined();
  });

  it('query 为空字符串 → 参数校验失败（-32602）', async () => {
    await expect(createHandler().callTool('query_knowledge_hub', { query: '' })).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    });
  });
});

describe('E3 · 其余两个工具（课 1 占位实现）', () => {
  it('list_collections 无参数可调用，返回占位响应', async () => {
    const result = await createHandler().callTool('list_collections', {});

    expect(result.content[0]).toMatchObject({ type: 'text' });
    expect(result.structuredContent?.collections).toEqual([]);
  });

  it('get_document_summary 缺 doc_id → -32602；给了 doc_id 返回占位响应', async () => {
    await expect(createHandler().callTool('get_document_summary', {})).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    });

    const result = await createHandler().callTool('get_document_summary', { doc_id: 'doc_001' });
    expect(result.content[0]).toMatchObject({ type: 'text' });
    expect(result.structuredContent?.doc_id).toBe('doc_001');
  });
});
