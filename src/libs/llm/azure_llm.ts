/**
 * B7.1 · Azure OpenAI LLM 实现
 *
 * 与 OpenAI / DeepSeek 的差异（全部集中在「怎么发请求」，所以只影响构造阶段）：
 *  1. 认证头是 `api-key: <key>`，不是 `Authorization: Bearer`
 *  2. URL 带部署名与 api-version 查询参数：
 *     {endpoint}/openai/deployments/{deployment}/chat/completions?api-version=2024-10-21
 *  3. 必填 `endpoint` + `api_version`（SDK 自己也会抛，但那不是我们统一的
 *     ProviderConfigError，所以这里先挡一层，报错信息里直接点名字段）
 *
 * 实现策略：把差异关进 `AzureOpenAI` 客户端，再把它注入 `OpenAICompatibleLLM`，
 * 这样 chat() 的请求组装 / 响应映射 / 错误脱敏只写一份（`AzureOpenAI extends OpenAI`）。
 *
 * 约定（见课 2 ADR）：本项目把 `settings.llm.model` 当作 **Azure 部署名**使用 ——
 * Azure 里"用哪个模型"是通过部署名定位的。
 */
import { AzureOpenAI } from 'openai';

import { missingAzureFields } from '@/libs/azure_config';
import { ProviderConfigError } from '@/libs/errors';
import type { FetchLike } from '@/libs/fetch';
import type { LlmSettings } from '@/libs/llm/llm_factory';
import { OpenAICompatibleLLM } from '@/libs/llm/openai_llm';

export interface AzureLLMOptions {
  /** 测试注入 stub fetch；生产不传 */
  readonly fetch?: FetchLike;
}

export function createAzureLLM(
  cfg: LlmSettings,
  options: AzureLLMOptions = {},
): OpenAICompatibleLLM {
  const missing = missingAzureFields(cfg);
  if (missing.length > 0) {
    throw new ProviderConfigError('azure', missing);
  }

  const client = new AzureOpenAI({
    apiKey: cfg.api_key ?? '',
    endpoint: cfg.endpoint ?? '',
    apiVersion: cfg.api_version ?? '',
    // model 即部署名：SDK 用它拼出 /deployments/{deployment}/...
    deployment: cfg.model,
    maxRetries: 0, // 与 OpenAI/DeepSeek 一致：重试/限流中间层本项目暂不实现
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  return new OpenAICompatibleLLM(cfg, { provider: 'azure', client });
}
