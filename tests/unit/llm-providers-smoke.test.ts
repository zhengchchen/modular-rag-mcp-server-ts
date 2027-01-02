/**
 * B7.1 · OpenAI-Compatible provider 冒烟测试（本轮先做 DeepSeek）
 *
 * 不打网络：SDK 官方支持注入 fetch（`new OpenAI({ fetch })`），
 * 所以可以断言「真正发出去的请求长什么样」「响应怎么映射成 ChatResponse」
 * 「HTTP 错误怎么变成可读错误且不泄露 api_key」。
 *
 * 覆盖 spec B7.1 的验收标准：
 *  - 配置不同 provider 时工厂路由正确
 *  - chat(messages) 对输入 shape 校验清晰，异常信息可读（包含 provider 与错误类型）
 */
import { describe, expect, it } from 'vitest';

import { ProviderCallError, ProviderConfigError } from '@/libs/errors';
import { createAzureLLM } from '@/libs/llm/azure_llm';
import { BaseLLM } from '@/libs/llm/base_llm';
import { createDeepSeekLLM, DEEPSEEK_DEFAULT_BASE_URL } from '@/libs/llm/deepseek_llm';
import { createLLM, defaultLLMRegistry, type LlmSettings } from '@/libs/llm/llm_factory';
import { createOllamaLLM, OLLAMA_DEFAULT_BASE_URL } from '@/libs/llm/ollama_llm';
import { createOpenAILLM, OPENAI_DEFAULT_BASE_URL } from '@/libs/llm/openai_llm';

import { stubFetch } from '../fixtures/stub_fetch';

/** 一份「DeepSeek 风格的 /chat/completions 响应」 */
const COMPLETION = {
  id: 'chatcmpl-test',
  object: 'chat.completion',
  created: 1_700_000_000,
  model: 'deepseek-chat',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: '你好，我是 DeepSeek' },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
};

const API_KEY = 'sk-deepseek-test-key';

function deepseekSettings(overrides: Partial<LlmSettings> = {}): LlmSettings {
  return {
    provider: 'deepseek',
    model: 'deepseek-chat',
    api_key: API_KEY,
    temperature: 0.2,
    max_tokens: 1024,
    ...overrides,
  };
}

describe('B7.1 · DeepSeek（OpenAI-Compatible）LLM', () => {
  it('缺 api_key → 构造期 fail-fast：ProviderConfigError 带 provider 与字段名', () => {
    let caught: unknown;
    try {
      createDeepSeekLLM(deepseekSettings({ api_key: undefined }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProviderConfigError);
    const typed = caught as ProviderConfigError;
    expect(typed.provider).toBe('deepseek');
    expect(typed.missing).toEqual(['api_key']);
    expect(typed.message).toContain('deepseek');
    expect(typed.message).toContain('api_key');
  });

  it('默认注册表已注册 deepseek：createLLM(settings.llm) 能造出实例', async () => {
    const llm = await createLLM(deepseekSettings());

    expect(llm).toBeInstanceOf(BaseLLM);
    expect(llm.provider).toBe('deepseek');
    expect(llm.model).toBe('deepseek-chat');
  });

  it('chat() 请求形状：URL / Bearer 头 / model / messages / temperature / max_tokens', async () => {
    const { fetch, requests } = stubFetch(200, COMPLETION);
    const llm = createDeepSeekLLM(deepseekSettings(), { fetch });

    await llm.chat([
      { role: 'system', content: '你是知识库助手' },
      { role: 'user', content: 'MCP 是什么？' },
    ]);

    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.url).toBe(`${DEEPSEEK_DEFAULT_BASE_URL}/chat/completions`);
    expect(request?.method).toBe('POST');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(request?.body.model).toBe('deepseek-chat');
    expect(request?.body.messages).toEqual([
      { role: 'system', content: '你是知识库助手' },
      { role: 'user', content: 'MCP 是什么？' },
    ]);
    // 没有传 ChatOptions 时，用 settings.llm 里的默认值
    expect(request?.body.temperature).toBe(0.2);
    expect(request?.body.max_tokens).toBe(1024);
  });

  it('chat() 响应映射：content / model / usage（snake_case → camelCase）', async () => {
    const { fetch } = stubFetch(200, COMPLETION);
    const llm = createDeepSeekLLM(deepseekSettings(), { fetch });

    const response = await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(response.content).toBe('你好，我是 DeepSeek');
    expect(response.model).toBe('deepseek-chat');
    expect(response.usage).toEqual({ promptTokens: 12, completionTokens: 8 });
  });

  it('后端不回 usage 时 ChatResponse.usage 为 undefined（不伪造 0）', async () => {
    const { fetch } = stubFetch(200, { ...COMPLETION, usage: undefined });
    const llm = createDeepSeekLLM(deepseekSettings(), { fetch });

    const response = await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(response.content).toBe('你好，我是 DeepSeek');
    expect(response.usage).toBeUndefined();
  });

  it('ChatOptions 覆盖配置默认值：temperature / max_tokens / stop', async () => {
    const { fetch, requests } = stubFetch(200, COMPLETION);
    const llm = createDeepSeekLLM(deepseekSettings(), { fetch });

    await llm.chat([{ role: 'user', content: 'hi' }], {
      temperature: 0.9,
      max_tokens: 64,
      stop: ['\n\n'],
    });

    expect(requests[0]?.body.temperature).toBe(0.9);
    expect(requests[0]?.body.max_tokens).toBe(64);
    expect(requests[0]?.body.stop).toEqual(['\n\n']);
  });

  it('配置里的 base_url 优先于默认值（走网关 / 代理时用）', async () => {
    const { fetch, requests } = stubFetch(200, COMPLETION);
    const llm = createDeepSeekLLM(deepseekSettings({ base_url: 'https://gateway.internal/v1' }), {
      fetch,
    });

    await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(requests[0]?.url).toBe('https://gateway.internal/v1/chat/completions');
  });

  it('HTTP 401 → ProviderCallError（带 provider + 状态码），且消息里不出现 api_key', async () => {
    const { fetch } = stubFetch(401, {
      error: {
        // 故意让服务端把 key 回显在错误里：验证我们自己的孩子会抹掉它
        message: `Authentication Fails (invalid api key ${API_KEY})`,
        type: 'authentication_error',
      },
    });
    const llm = createDeepSeekLLM(deepseekSettings(), { fetch });

    const error = await llm.chat([{ role: 'user', content: 'hi' }]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.provider).toBe('deepseek');
    expect(typed.status).toBe(401);
    expect(typed.message).toContain('deepseek');
    expect(typed.message).toContain('401');
    expect(typed.message).not.toContain(API_KEY); // 脱敏
  });

  it('网络错误（fetch 抛异常）→ ProviderCallError，status 为 undefined', async () => {
    const fetchStub = (async (): Promise<Response> => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:443');
    }) as typeof fetch;
    const llm = createDeepSeekLLM(deepseekSettings(), { fetch: fetchStub });

    const error = await llm.chat([{ role: 'user', content: 'hi' }]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.provider).toBe('deepseek');
    expect(typed.status).toBeUndefined();
    expect(typed.message).toContain('deepseek');
    expect(typed.message).not.toContain(API_KEY);
  });
});

function openaiSettings(overrides: Partial<LlmSettings> = {}): LlmSettings {
  return {
    provider: 'openai',
    model: 'gpt-4o',
    api_key: API_KEY,
    temperature: 0,
    max_tokens: 256,
    ...overrides,
  };
}

function azureSettings(overrides: Partial<LlmSettings> = {}): LlmSettings {
  return {
    provider: 'azure',
    // Azure 里 model 就是「部署名」（见 azure_llm.ts 文件头说明）
    model: 'gpt-4o-deploy',
    api_key: API_KEY,
    endpoint: 'https://my-resource.openai.azure.com',
    api_version: '2024-10-21',
    temperature: 0,
    max_tokens: 256,
    ...overrides,
  };
}

describe('B7.1 · OpenAI LLM', () => {
  it('默认 baseURL = api.openai.com/v1，用 Authorization: Bearer 认证', async () => {
    const { fetch, requests } = stubFetch(200, COMPLETION);
    const llm = createOpenAILLM(openaiSettings(), { fetch });

    await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(requests[0]?.url).toBe(`${OPENAI_DEFAULT_BASE_URL}/chat/completions`);
    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(requests[0]?.headers.get('api-key')).toBeNull();
    expect(requests[0]?.body.model).toBe('gpt-4o');
  });

  it('默认注册表能路由 openai：provider / model 正确', async () => {
    const llm = await createLLM(openaiSettings());

    expect(llm.provider).toBe('openai');
    expect(llm.model).toBe('gpt-4o');
  });

  it('默认注册表已注册 4 个 provider（与 settings.ts 的 llm.provider 枚举一致）', () => {
    expect(defaultLLMRegistry.names).toEqual(['azure', 'deepseek', 'ollama', 'openai']);
  });
});

describe('B7.1 · Azure OpenAI LLM', () => {
  it('缺 endpoint / api_version / api_key → 构造期一次列出所有缺失字段', () => {
    let caught: unknown;
    try {
      createAzureLLM(azureSettings({ api_key: undefined, endpoint: undefined, api_version: undefined }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProviderConfigError);
    const typed = caught as ProviderConfigError;
    expect(typed.provider).toBe('azure');
    expect(typed.missing).toEqual(['api_key', 'endpoint', 'api_version']);
    expect(typed.message).toContain('azure');
    expect(typed.message).toContain('endpoint');
  });

  it('只缺 api_version 时 missing 只有它（不误报其它字段）', () => {
    let caught: unknown;
    try {
      createAzureLLM(azureSettings({ api_version: undefined }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProviderConfigError);
    expect((caught as ProviderConfigError).missing).toEqual(['api_version']);
  });

  it('URL 拼法：/openai/deployments/{部署名}/chat/completions?api-version=...，认证用 api-key 头', async () => {
    const { fetch, requests } = stubFetch(200, COMPLETION);
    const llm = createAzureLLM(azureSettings(), { fetch });

    await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(requests[0]?.url).toBe(
      'https://my-resource.openai.azure.com/openai/deployments/gpt-4o-deploy/chat/completions?api-version=2024-10-21',
    );
    expect(requests[0]?.headers.get('api-key')).toBe(API_KEY);
    // Azure 不用 Authorization: Bearer
    expect(requests[0]?.headers.get('authorization')).toBeNull();
    expect(requests[0]?.body.model).toBe('gpt-4o-deploy');
  });

  it('响应映射与错误处理复用同一份逻辑（响应 → ChatResponse）', async () => {
    const { fetch } = stubFetch(200, COMPLETION);
    const llm = createAzureLLM(azureSettings(), { fetch });

    const response = await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(response.content).toBe('你好，我是 DeepSeek');
    expect(response.usage).toEqual({ promptTokens: 12, completionTokens: 8 });
  });

  it('默认注册表能路由 azure：provider / model（部署名）正确', async () => {
    const llm = await createLLM(azureSettings());

    expect(llm).toBeInstanceOf(BaseLLM);
    expect(llm.provider).toBe('azure');
    expect(llm.model).toBe('gpt-4o-deploy');
  });
});

function ollamaSettings(overrides: Partial<LlmSettings> = {}): LlmSettings {
  return {
    provider: 'ollama',
    model: 'qwen2.5:7b',
    // 注意：Ollama 是本地服务，**不需要 api_key**
    temperature: 0.3,
    max_tokens: 512,
    ...overrides,
  };
}

/** 一份 Ollama /api/chat 的响应（非流式） */
const OLLAMA_CHAT_RESPONSE = {
  model: 'qwen2.5:7b',
  created_at: '2026-12-31T00:00:00Z',
  message: { role: 'assistant', content: '你好，我是本地模型' },
  done: true,
  prompt_eval_count: 20,
  eval_count: 10,
};

describe('B7.2 · Ollama LLM（本地后端）', () => {
  it('请求形状：POST {base_url}/api/chat，max_tokens 映射成 options.num_predict', async () => {
    const { fetch, requests } = stubFetch(200, OLLAMA_CHAT_RESPONSE);
    const llm = createOllamaLLM(ollamaSettings(), { fetch });

    await llm.chat([
      { role: 'system', content: '你是知识库助手' },
      { role: 'user', content: 'MCP 是什么？' },
    ]);

    const request = requests[0];
    expect(request?.url).toBe(`${OLLAMA_DEFAULT_BASE_URL}/api/chat`);
    expect(request?.method).toBe('POST');
    expect(request?.body.model).toBe('qwen2.5:7b');
    expect(request?.body.stream).toBe(false);
    expect(request?.body.messages).toEqual([
      { role: 'system', content: '你是知识库助手' },
      { role: 'user', content: 'MCP 是什么？' },
    ]);
    // 与 OpenAI 的参数名不同：temperature 在 options 里，max_tokens → num_predict
    expect(request?.body.options).toEqual({ temperature: 0.3, num_predict: 512 });
  });

  it('配置里的 base_url 优先，且会去掉末尾斜杠（避免拼出 //api/chat）', async () => {
    const { fetch, requests } = stubFetch(200, OLLAMA_CHAT_RESPONSE);
    const llm = createOllamaLLM(ollamaSettings({ base_url: 'http://127.0.0.1:11434/' }), {
      fetch,
    });

    await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(requests[0]?.url).toBe('http://127.0.0.1:11434/api/chat');
  });

  it('响应映射：message.content / model / usage（prompt_eval_count + eval_count）', async () => {
    const { fetch } = stubFetch(200, OLLAMA_CHAT_RESPONSE);
    const llm = createOllamaLLM(ollamaSettings(), { fetch });

    const response = await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(response.content).toBe('你好，我是本地模型');
    expect(response.model).toBe('qwen2.5:7b');
    expect(response.usage).toEqual({ promptTokens: 20, completionTokens: 10 });
  });

  it('缺少计数时 usage 为 undefined（只给一半数据不伪造 0）', async () => {
    const { fetch } = stubFetch(200, { ...OLLAMA_CHAT_RESPONSE, eval_count: undefined });
    const llm = createOllamaLLM(ollamaSettings(), { fetch });

    const response = await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(response.usage).toBeUndefined();
  });

  it('ChatOptions 覆盖：temperature / max_tokens → num_predict / stop', async () => {
    const { fetch, requests } = stubFetch(200, OLLAMA_CHAT_RESPONSE);
    const llm = createOllamaLLM(ollamaSettings(), { fetch });

    await llm.chat([{ role: 'user', content: 'hi' }], {
      temperature: 0.9,
      max_tokens: 64,
      stop: ['\n\n'],
    });

    expect(requests[0]?.body.options).toEqual({
      temperature: 0.9,
      num_predict: 64,
      stop: ['\n\n'],
    });
  });

  it('不需要 api_key：默认注册表能直接路由 ollama（provider/model 正确）', async () => {
    const llm = await createLLM(ollamaSettings());

    expect(llm).toBeInstanceOf(BaseLLM);
    expect(llm.provider).toBe('ollama');
    expect(llm.model).toBe('qwen2.5:7b');
  });

  /**
   * `llm.think`（可选，ollama 专用）：思考型模型（qwen3 / deepseek-r1）默认会先想一大段再答，
   * 实测 qwen3:32b 同一条问题：开思考 **25s**（思考吃满 num_predict）→ `think:false` **2s**。
   * 我们这条链路（精炼 / 元数据 / 精排 JSON）要的是「快且能解析」，所以本地档关掉它。
   * 约定：**没配就不发这个键** —— 不改其它（非思考型）模型的默认行为。
   */
  it('llm.think 没配时请求体里没有 think 键（不改变模型默认行为）', async () => {
    const { fetch, requests } = stubFetch(200, OLLAMA_CHAT_RESPONSE);
    const llm = createOllamaLLM(ollamaSettings(), { fetch });

    await llm.chat([{ role: 'user', content: 'hi' }]);

    expect(Object.hasOwn(requests[0]?.body ?? {}, 'think')).toBe(false);
  });

  it('llm.think=false 会写进 /api/chat 请求体顶层（关掉思考）', async () => {
    const { fetch, requests } = stubFetch(200, OLLAMA_CHAT_RESPONSE);
    const llm = createOllamaLLM(ollamaSettings({ think: false }), { fetch });

    await llm.chat([{ role: 'user', content: 'hi' }]);

    const body = requests[0]?.body as Record<string, unknown>;
    expect(body['think']).toBe(false);
    // 它在顶层（不是塞进 options）—— Ollama 的协议如此
    expect((body['options'] as Record<string, unknown>)['think']).toBeUndefined();
  });
});

describe('B7.2 · Ollama 失败路径（连接失败 / 超时 / 服务端错误都要给出可读错误）', () => {
  it('HTTP 500 → ProviderCallError（status 500），消息含 provider 与服务端摘要', async () => {
    const { fetch } = stubFetch(500, { error: 'model "qwen2.5:7b" not found' });
    const llm = createOllamaLLM(ollamaSettings(), { fetch });

    const error = await llm.chat([{ role: 'user', content: 'hi' }]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.provider).toBe('ollama');
    expect(typed.status).toBe(500);
    expect(typed.message).toContain('ollama');
    expect(typed.message).toContain('500');
  });

  it('连接失败（fetch 抛异常）→ ProviderCallError，status 为 undefined', async () => {
    const fetchStub = (async (): Promise<Response> => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
    }) as typeof fetch;
    const llm = createOllamaLLM(ollamaSettings(), { fetch: fetchStub });

    const error = await llm.chat([{ role: 'user', content: 'hi' }]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.provider).toBe('ollama');
    expect(typed.status).toBeUndefined();
    expect(typed.message).toContain('连接失败');
  });

  it('超时（AbortSignal.timeout）→ ProviderCallError，消息里点明超时毫秒数', async () => {
    // 一个「永远不会自己返回」的 fetch：只有收到 abort 信号才 reject（模拟本地模型卡住）
    const hangingFetch = ((
      _input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('aborted'));
        });
      })) as typeof fetch;

    const llm = createOllamaLLM(ollamaSettings(), { fetch: hangingFetch, timeout_ms: 10 });

    const error = await llm.chat([{ role: 'user', content: 'hi' }]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.provider).toBe('ollama');
    expect(typed.status).toBeUndefined();
    expect(typed.message).toContain('超时');
    expect(typed.message).toContain('10ms');
  });

  it('响应格式不符合 /api/chat 契约（缺少 message.content）→ 可读错误而不是崩在 undefined', async () => {
    const { fetch } = stubFetch(200, { unexpected: true });
    const llm = createOllamaLLM(ollamaSettings(), { fetch });

    const error = await llm.chat([{ role: 'user', content: 'hi' }]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    expect((error as ProviderCallError).message).toContain('响应格式');
  });
});
