/**
 * B3 · Splitter 工厂（配置驱动选型，DEV_SPEC 3.3.3 / B3）
 *
 * 用法（业务层唯一需要的一行）：
 *   const splitter = await createSplitter(settings.ingestion);
 *
 * 注意一个与其他工厂不同的地方：
 *   **切分参数住在 `settings.ingestion` 里**（`splitter` + `chunk_size` + `chunk_overlap`），
 *   并没有单独的 `splitter:` 配置段（见 DEV_SPEC 5.5 / config/settings.yaml）。
 *   所以这里的配置类型是 `Settings['ingestion']`，选型键是 `cfg.splitter`。
 *
 * 其余约定与 LLM / Embedding 工厂一致：
 *  - 只吃这一段配置；
 *  - 默认注册表由真实 provider 逐个注册（本切片注册 recursive；
 *    semantic / fixed_length 尚未实现 → 配置写它们会得到明确的「不支持」错误）；
 *  - 第二个参数 registry 可注入：测试用 Fake 表，不污染生产表。
 */
import type { Settings } from '@/core/settings';
import { ProviderRegistry } from '@/libs/provider_registry';
import type { BaseSplitter } from '@/libs/splitter/base_splitter';
import { createRecursiveSplitter } from '@/libs/splitter/recursive_splitter';

/** Splitter 的配置段（切分参数在 ingestion 段里，由 zod schema 推导） */
export type SplitterSettings = Settings['ingestion'];

/** 建一张空的 Splitter 注册表（测试用；生产用下面的 defaultSplitterRegistry） */
export function createSplitterRegistry(): ProviderRegistry<SplitterSettings, BaseSplitter> {
  return new ProviderRegistry<SplitterSettings, BaseSplitter>('Splitter');
}

/** 默认注册表：真实 provider 注册于此（新增策略 = 这里加一行 register） */
export const defaultSplitterRegistry = createSplitterRegistry().register('recursive', (cfg) =>
  createRecursiveSplitter(cfg),
);

/**
 * 按 `cfg.splitter` 造出一个 Splitter 实例。
 * @throws UnsupportedProviderError 该策略还没实现 / 没注册（消息里带已支持列表）
 */
export async function createSplitter(
  cfg: SplitterSettings,
  registry: ProviderRegistry<SplitterSettings, BaseSplitter> = defaultSplitterRegistry,
): Promise<BaseSplitter> {
  return await registry.create(cfg.splitter, cfg);
}
