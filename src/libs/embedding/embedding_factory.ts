/**
 * B2 · Embedding 工厂（配置驱动选型，DEV_SPEC 3.3.3 / B2）
 *
 * 用法（业务层唯一需要的一行）：
 *   const embedding = await createEmbedding(settings.embedding);
 *
 * 与 LLM 工厂同构的三个约定：
 *  1. 只吃 `settings.embedding` 这一段，不吃整个 Settings。
 *  2. 默认注册表 `defaultEmbeddingRegistry` 由真实 provider 逐个注册：
 *     现已注册 openai / azure / ollama —— 与 settings.ts 的 embedding.provider 枚举一致。
 *     **未注册的 provider 一律报错**（不静默兜底）。
 *  3. 第二个参数 registry 可注入：测试用 Fake 表，不污染生产表。
 */
import type { Settings } from '@/core/settings';
import { createAzureEmbedding } from '@/libs/embedding/azure_embedding';
import type { BaseEmbedding } from '@/libs/embedding/base_embedding';
import { createOllamaEmbedding } from '@/libs/embedding/ollama_embedding';
import { createOpenAIEmbedding } from '@/libs/embedding/openai_embedding';
import { ProviderRegistry } from '@/libs/provider_registry';

/** Embedding 配置段（由 core/settings 的 zod schema 推导，避免两处定义） */
export type EmbeddingSettings = Settings['embedding'];

/** 建一张空的 Embedding 注册表（测试用；生产用下面的 defaultEmbeddingRegistry） */
export function createEmbeddingRegistry(): ProviderRegistry<EmbeddingSettings, BaseEmbedding> {
  return new ProviderRegistry<EmbeddingSettings, BaseEmbedding>('Embedding');
}

/** 默认注册表：真实 provider 注册于此（新增后端 = 这里加一行 register） */
export const defaultEmbeddingRegistry = createEmbeddingRegistry()
  .register('openai', (cfg) => createOpenAIEmbedding(cfg))
  .register('azure', (cfg) => createAzureEmbedding(cfg))
  .register('ollama', (cfg) => createOllamaEmbedding(cfg));

/**
 * 按 `cfg.provider` 造出一个 Embedding 实例。
 * @throws UnsupportedProviderError 该 provider 还没实现 / 没注册（消息里带已支持列表）
 */
export async function createEmbedding(
  cfg: EmbeddingSettings,
  registry: ProviderRegistry<EmbeddingSettings, BaseEmbedding> = defaultEmbeddingRegistry,
): Promise<BaseEmbedding> {
  return await registry.create(cfg.provider, cfg);
}
