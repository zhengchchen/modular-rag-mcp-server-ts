/**
 * B4 · VectorStore 工厂（配置驱动选型，DEV_SPEC 3.3.5 / B4）
 *
 * 用法（业务层唯一需要的一行）：
 *   const store = await createVectorStore(settings.vector_store);
 *
 * 与其他工厂的差别（两个都容易踩）：
 *  1. 选型键是 **`cfg.backend`**（不是 `provider`）—— 与 `config/settings.yaml` 的
 *     `vector_store.backend` 同名；zod 枚举里有 4 个值，但**只注册了 lancedb**。
 *  2. 配置段叫 `settings.vector_store`，里面没有 api_key 之类凭据；但工厂仍然是 async ——
 *     因为 `lancedb.connect(dir)` 本身是 Promise（真实后端的初始化有 IO）。
 *
 * 未注册的 chroma / qdrant / pinecone 一律抛 `UnsupportedProviderError`（不静默回退到 lancedb）：
 * 回退只允许「显式配置」（如 `rerank.backend: none`）。
 */
import type { Settings } from '@/core/settings';
import { ProviderRegistry } from '@/libs/provider_registry';
import type { BaseVectorStore } from '@/libs/vector_store/base_vector_store';
import { createLanceDbStore } from '@/libs/vector_store/lancedb_store';

/** VectorStore 配置段（由 core/settings 的 zod schema 推导，避免两处定义） */
export type VectorStoreSettings = Settings['vector_store'];

/** 建一张空的 VectorStore 注册表（测试用；生产用下面的 defaultVectorStoreRegistry） */
export function createVectorStoreRegistry(): ProviderRegistry<VectorStoreSettings, BaseVectorStore> {
  return new ProviderRegistry<VectorStoreSettings, BaseVectorStore>('VectorStore');
}

/** 默认注册表：真实后端注册于此（新增后端 = 这里加一行 register） */
export const defaultVectorStoreRegistry = createVectorStoreRegistry().register('lancedb', (cfg) =>
  createLanceDbStore(cfg),
);

/**
 * 按 `cfg.backend` 造出一个 VectorStore 实例。
 * @throws UnsupportedProviderError 该后端还没实现 / 没注册（消息里带已支持列表）
 */
export async function createVectorStore(
  cfg: VectorStoreSettings,
  registry: ProviderRegistry<VectorStoreSettings, BaseVectorStore> = defaultVectorStoreRegistry,
): Promise<BaseVectorStore> {
  return await registry.create(cfg.backend, cfg);
}
