/**
 * 课 3 · Vision 工厂（与 LLM / Embedding / Splitter 工厂同一套约定）
 *
 * 三个约定照旧：
 *  1. 只吃 `settings.vision` 这一段（不是整个 Settings）；
 *  2. 默认注册表 `defaultVisionRegistry` 注册真实 provider（目前只有 openai 兼容协议）；
 *     **未注册的一律抛 UnsupportedProviderError**（不静默兜底）；
 *  3. 第二个参数注册表可注入：测试传 Fake 表，不污染生产表。
 *
 * 注意 `settings.vision` 本身是可选段 → 调用方传的类型是 `VisionSettings`（非空），
 * 「要不要造 vision 实例」是 pipeline / ImageCaptioner 工厂的判断（enabled=false 就不造）。
 */
import type { Settings } from '@/core/settings';
import { ProviderRegistry } from '@/libs/provider_registry';
import type { BaseVisionLLM } from '@/libs/vision/base_vision_llm';
import { createOpenAIVisionLLM } from '@/libs/vision/openai_vision_llm';

/** Vision 配置段（由 core/settings 的 zod schema 推导） */
export type VisionSettings = NonNullable<Settings['vision']>;

/** 建一张空表（测试用） */
export function createVisionRegistry(): ProviderRegistry<VisionSettings, BaseVisionLLM> {
  return new ProviderRegistry<VisionSettings, BaseVisionLLM>('Vision');
}

/** 默认注册表：新增后端 = 这里加一行 register */
export const defaultVisionRegistry = createVisionRegistry().register('openai', (cfg) =>
  createOpenAIVisionLLM(cfg),
);

/** 按 `cfg.provider` 造出 Vision 实例 */
export async function createVisionLLM(
  cfg: VisionSettings,
  registry: ProviderRegistry<VisionSettings, BaseVisionLLM> = defaultVisionRegistry,
): Promise<BaseVisionLLM> {
  return await registry.create(cfg.provider, cfg);
}
