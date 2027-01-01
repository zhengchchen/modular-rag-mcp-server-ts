/**
 * Ollama HTTP 的共享部分（LLM 的 /api/chat 与 Embedding 的 /api/embed 都要用）
 *
 * 抽出来的原因：「连不上 / 超时 / HTTP 错误 / 响应不是 JSON」这四类错误
 * 在两个文件里各写一遍，就一定会有漂移（比如一边修了超时文案、另一边没修）。
 * 这里统一成一次 POST + 统一错误翻译，调用方只管「校验响应形状」。
 */
import { ProviderCallError } from '@/libs/errors';
import type { FetchLike } from '@/libs/fetch';

/** Ollama 默认监听地址 */
export const OLLAMA_DEFAULT_BASE_URL = 'http://localhost:11434';

/** 本地模型首次加载可能十几秒 → 默认给 120s，可用 options.timeout_ms 覆写（测试用） */
export const OLLAMA_DEFAULT_TIMEOUT_MS = 120_000;

export interface OllamaEndpoint {
  /** 'ollama' 之类，进错误消息 */
  readonly provider: string;
  /** 已去尾斜杠的 base url */
  readonly baseURL: string;
  readonly fetchImpl: FetchLike;
  readonly timeoutMs: number;
}

/** 配置里的 base_url 优先；统一去掉末尾斜杠，避免拼出 //api/xxx */
export function resolveOllamaBaseURL(baseURL: string | undefined): string {
  return (baseURL ?? OLLAMA_DEFAULT_BASE_URL).replace(/\/+$/, '');
}

/** 判断是不是「超时/被取消」这一类错误：不同运行时抛的名字不同（TimeoutError / AbortError） */
function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

/** 把任意异常压成一行可读文本（不把整个 config 对象打出去，避免敏感配置泄漏） */
function oneLine(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * 向 Ollama 发一个 JSON POST，返回已解析的 JSON（**形状未校验**，由调用方用 zod 校验）。
 *
 * 统一把四类失败翻译成带 provider 信息的可读错误：
 *  连接失败 / 超时 / HTTP 非 2xx / 响应不是合法 JSON
 */
export async function postOllamaJson(
  endpoint: OllamaEndpoint,
  path: string,
  body: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await endpoint.fetchImpl(`${endpoint.baseURL}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(endpoint.timeoutMs),
    });
  } catch (error) {
    const reason = isAbortLike(error)
      ? `请求超时（${endpoint.timeoutMs}ms）`
      : `连接失败：${oneLine(error)}`;
    throw new ProviderCallError(endpoint.provider, reason, undefined, { cause: error });
  }

  if (!response.ok) {
    const detail = await response
      .text()
      .then((text) => text.replace(/\s+/g, ' ').trim())
      .catch(() => '');
    throw new ProviderCallError(
      endpoint.provider,
      `服务端返回错误：${detail.slice(0, 200) || '（空响应）'}`,
      response.status,
    );
  }

  try {
    return await response.json();
  } catch (error) {
    throw new ProviderCallError(endpoint.provider, '响应不是合法 JSON', response.status, {
      cause: error,
    });
  }
}
