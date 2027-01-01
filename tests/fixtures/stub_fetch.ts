/**
 * 测试夹具：stub fetch（记录请求 + 回放响应）
 *
 * 为什么放在 fixtures 而不是某个测试文件里：
 *   LLM 与 Embedding 的 provider 冒烟测试都要它，复制两份迟早会漂移
 *   （一边改了断言能力、另一边没改）。测试夹具也是代码，同样要避免重复。
 *
 * 用法：
 *   const { fetch, requests } = stubFetch(200, payload);
 *   const llm = createOpenAILLM(cfg, { fetch });   // 注入
 *   ...
 *   expect(requests[0]?.url).toBe('...');
 */

/** 被 stub fetch 记下来的一次请求（已解析好的形状，便于断言） */
export interface CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
}

/** 造一个 stub fetch：记录请求，返回给定的 JSON 响应 */
export function stubFetch(
  status: number,
  payload: unknown,
): { fetch: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];

  // 用 Parameters<typeof fetch> 而不是 DOM 的 RequestInfo：本项目 tsconfig 只引了 ES2023 + node 类型
  const fetchStub = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const rawBody = typeof init?.body === 'string' ? init.body : '';

    requests.push({
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: rawBody === '' ? {} : (JSON.parse(rawBody) as Record<string, unknown>),
    });

    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  return { fetch: fetchStub, requests };
}
