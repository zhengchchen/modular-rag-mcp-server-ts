/**
 * E2 · ProtocolHandler 协议解析与能力协商（对应 spec 的 tests/unit/test_protocol_handler.py）
 *
 * 这一层是「纯逻辑」：不碰 stdio、不碰网络，所以可以单测。
 * 职责边界：
 *  - 工具注册表（name / description / inputSchema）
 *  - tools/call 路由 + 参数校验（zod）
 *  - 错误码映射：未知工具 / 参数错 → -32602，内部异常 → -32603（且不泄露堆栈）
 *  - 声明 serverInfo 与 capabilities（initialize 的应答内容由 SDK 的 Server 发出）
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { JSON_RPC_ERROR_CODES, ProtocolError, ProtocolHandler } from '@/mcp_server/protocol_handler';
import type { Logger } from '@/observability/logger';

/** 测试用的 Fake 工具：记录收到的参数，方便断言「有没有被路由到」 */
function createFakeEchoTool() {
  const handler = vi.fn(async (args: { echo: string }) => ({
    content: [{ type: 'text' as const, text: `echo:${args.echo}` }],
  }));

  return {
    definition: {
      name: 'fake_echo',
      description: '测试用回显工具',
      inputSchema: z.object({ echo: z.string().min(1).describe('要回显的文本') }),
      handler,
    },
    handler,
  };
}

/** 静默 logger：只记录调用，方便断言「真实错误进了日志」 */
function createSpyLogger(): Logger & { errors: unknown[][] } {
  const errors: unknown[][] = [];
  return {
    errors,
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (...args: unknown[]) => {
      errors.push(args);
    },
  } as Logger & { errors: unknown[][] };
}

describe('E2 · ProtocolHandler 工具注册表', () => {
  it('listTools 返回 name / description / inputSchema（JSON Schema）', () => {
    const handler = new ProtocolHandler();
    handler.registerTool(createFakeEchoTool().definition);

    const tools = handler.listTools();
    expect(tools).toHaveLength(1);

    const tool = tools[0];
    expect(tool?.name).toBe('fake_echo');
    expect(tool?.description).toBe('测试用回显工具');
    // zod schema → JSON Schema（tools/list 只认 JSON Schema，不认 zod）
    expect(tool?.inputSchema.type).toBe('object');
    expect(tool?.inputSchema.properties).toHaveProperty('echo');
    expect(tool?.inputSchema.required).toContain('echo');
  });

  it('重复注册同名工具直接报错（避免静默覆盖）', () => {
    const handler = new ProtocolHandler();
    const { definition } = createFakeEchoTool();
    handler.registerTool(definition);

    expect(() => handler.registerTool(definition)).toThrowError(/fake_echo/);
  });

  it('声明 serverInfo 与 capabilities（initialize 握手用）', () => {
    const handler = new ProtocolHandler();

    expect(handler.serverInfo).toMatchObject({ name: 'modular-rag-mcp-server' });
    expect(handler.serverInfo.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(handler.capabilities.tools).toBeDefined();
  });
});

describe('E2 · ProtocolHandler.callTool 路由与错误码', () => {
  it('路由到已注册工具，并把校验后的参数传进去', async () => {
    const handler = new ProtocolHandler();
    const fake = createFakeEchoTool();
    handler.registerTool(fake.definition);

    const result = await handler.callTool('fake_echo', { echo: 'hi' });

    expect(result.content).toEqual([{ type: 'text', text: 'echo:hi' }]);
    expect(fake.handler).toHaveBeenCalledTimes(1);
    expect(fake.handler).toHaveBeenCalledWith({ echo: 'hi' });
  });

  it('未知工具 → -32602（Invalid params），消息含工具名', async () => {
    const handler = new ProtocolHandler();

    await expect(handler.callTool('no_such_tool', {})).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    });
    await expect(handler.callTool('no_such_tool', {})).rejects.toThrowError(/no_such_tool/);
  });

  it('参数非法 → -32602，消息含字段路径（echo）', async () => {
    const handler = new ProtocolHandler();
    handler.registerTool(createFakeEchoTool().definition);

    const error = await handler.callTool('fake_echo', { echo: '' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProtocolError);
    expect((error as ProtocolError).code).toBe(JSON_RPC_ERROR_CODES.INVALID_PARAMS);
    expect((error as ProtocolError).message).toContain('echo');
  });

  it('参数缺失（undefined 当成 {}）同样走参数校验 → -32602', async () => {
    const handler = new ProtocolHandler();
    handler.registerTool(createFakeEchoTool().definition);

    await expect(handler.callTool('fake_echo', undefined)).rejects.toMatchObject({
      code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    });
  });

  it('工具内部异常 → -32603，且返回消息不泄露堆栈/内部细节，真实原因进日志', async () => {
    const logger = createSpyLogger();
    const handler = new ProtocolHandler({ logger });
    handler.registerTool({
      name: 'boom',
      description: '总是抛异常',
      inputSchema: z.object({}),
      handler: () => {
        throw new Error('SECRET_DETAIL at /Users/someone/secret.ts:42');
      },
    });

    const error = await handler.callTool('boom', {}).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProtocolError);
    expect((error as ProtocolError).code).toBe(JSON_RPC_ERROR_CODES.INTERNAL_ERROR);
    expect((error as ProtocolError).message).not.toContain('SECRET_DETAIL');
    expect((error as ProtocolError).message).not.toContain('secret.ts');

    // 真实错误必须留在服务端日志里，否则线上没法排查
    expect(logger.errors).toHaveLength(1);
    expect(JSON.stringify(logger.errors[0])).toContain('SECRET_DETAIL');
  });

  it('工具主动抛出的 ProtocolError 原样透传（不被包成 -32603）', async () => {
    const handler = new ProtocolHandler();
    handler.registerTool({
      name: 'teapot',
      description: '主动报错',
      inputSchema: z.object({}),
      handler: () => {
        throw new ProtocolError(JSON_RPC_ERROR_CODES.INVALID_PARAMS, '参数不合法：xxx');
      },
    });

    const error = await handler.callTool('teapot', {}).catch((e: unknown) => e);

    expect((error as ProtocolError).code).toBe(JSON_RPC_ERROR_CODES.INVALID_PARAMS);
    expect((error as ProtocolError).message).toBe('参数不合法：xxx');
  });
});

describe('E2 · JSON-RPC 错误码常量（对齐 JSON-RPC 2.0 / MCP 规范）', () => {
  it('数值与规范一致', () => {
    expect(JSON_RPC_ERROR_CODES.INVALID_REQUEST).toBe(-32600);
    expect(JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND).toBe(-32601);
    expect(JSON_RPC_ERROR_CODES.INVALID_PARAMS).toBe(-32602);
    expect(JSON_RPC_ERROR_CODES.INTERNAL_ERROR).toBe(-32603);
  });
});
