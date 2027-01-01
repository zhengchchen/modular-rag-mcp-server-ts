/**
 * Libs 层统一错误（DEV_SPEC 阶段 B 的公共约定）
 *
 * 为什么要有统一基类：
 *  - 上层（ingestion / retrieval / mcp tool）可以 `catch (e) { if (e instanceof LibsError) ... }`
 *    一次性识别「这是配置/后端选型问题」，而不是到处 catch 各种具体错误。
 *  - 错误消息必须包含「用户能拿去修配置」的信息：哪个 provider、支持哪些、缺哪个字段。
 *    （这类错误几乎都是人写错配置导致的，消息不好用 = 白报错）
 */
export class LibsError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LibsError';
  }
}

/**
 * 配置里写了工厂不认识 / 尚未实现的 provider。
 * 例：`llm.provider: opneai`（拼错）或 `vector_store.backend: qdrant`（还没做）。
 *
 * 注意：这里**不静默兜底**。回退只允许「显式配置」（如 `rerank.backend: none`）。
 */
export class UnsupportedProviderError extends LibsError {
  /** 哪个组件（LLM / Embedding / ...），用于错误消息与上层分类 */
  readonly component: string;
  /** 配置里写的那个（不认识的）名字 */
  readonly provider: string;
  /** 当前注册表实际支持的名字（字典序） */
  readonly supported: readonly string[];

  constructor(
    component: string,
    provider: string,
    supported: readonly string[],
    options?: ErrorOptions,
  ) {
    const list = supported.length > 0 ? supported.join(', ') : '（无）';
    super(`不支持的 ${component} provider："${provider}"；已支持：${list}`, options);
    this.name = 'UnsupportedProviderError';
    this.component = component;
    this.provider = provider;
    this.supported = [...supported];
  }
}

/**
 * provider 的配置不完整 / 不合法，**在构造期 fail-fast**（不等真正发请求才炸）。
 * 例：`provider: deepseek` 但没写 `api_key`；`provider: azure` 缺 `endpoint` / `api_version`。
 *
 * 与课上「Settings 的 zod 校验」分工：
 *  - Settings 负责**结构**（字段有没有、类型对不对、provider 是否在枚举里）；
 *  - provider 构造负责**语义 / 凭据**（这个 provider 到底需要哪些字段）。
 */
export class ProviderConfigError extends LibsError {
  readonly provider: string;
  /** 缺的（或不合法的）配置字段名，便于测试断言与日志检索 */
  readonly missing: readonly string[];

  constructor(provider: string, missing: readonly string[], options?: ErrorOptions) {
    super(`${provider} 配置不完整，缺少字段：${missing.join(', ')}`, options);
    this.name = 'ProviderConfigError';
    this.provider = provider;
    this.missing = [...missing];
  }
}

/**
 * provider 的远程调用失败（HTTP 错误 / 网络错误 / 响应格式不对）。
 *
 * 安全约束：**消息里绝不允许出现 api_key**（B7.2 的验收要求「不泄露敏感配置」）。
 * 所以这里只接受「已经脱敏的 detail」，并且只额外带上 provider 名与 HTTP 状态码。
 */
export class ProviderCallError extends LibsError {
  readonly provider: string;
  readonly status?: number;

  constructor(provider: string, detail: string, status?: number, options?: ErrorOptions) {
    const suffix = status === undefined ? '' : `（HTTP ${status}）`;
    super(`${provider} 调用失败${suffix}：${detail}`, options);
    this.name = 'ProviderCallError';
    this.provider = provider;
    if (status !== undefined) {
      this.status = status;
    }
  }
}

// ---------------------------------------------------------------------------
// 错误处理的两个共享小工具（LLM / Embedding 的错误出口都用它们）
// ---------------------------------------------------------------------------

/** 从任意异常里取出 HTTP 状态码（SDK 的 APIError 带 status；网络错误没有） */
export function statusOfError(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : undefined;
  }
  return undefined;
}

/**
 * 把任意异常压成一行可读 detail，并把 `secret`（如 api_key）抹成 `***`。
 *
 * 这是「不泄露敏感配置」的统一出口：服务端错误信息里**可能**把 key 回显出来
 * （有些网关会这么干），所以所有 provider 拼错误消息前都必须先过这里。
 */
export function describeProviderError(error: unknown, secret = ''): string {
  const raw = error instanceof Error ? error.message : String(error);
  const redacted = secret === '' ? raw : raw.split(secret).join('***');
  return redacted.replace(/\s+/g, ' ').trim();
}
