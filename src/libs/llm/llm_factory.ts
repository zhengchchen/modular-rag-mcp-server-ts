/**
 * B1 · LLM 工厂（配置驱动选型，DEV_SPEC 3.3.2 / B1）
 *
 * 用法（业务层唯一需要的一行）：
 *   const llm = await createLLM(settings.llm);
 *
 * 三个约定：
 *  1. 只吃 `settings.llm` 这一段，不吃整个 Settings —— 依赖面更小，测试不用拼一份完整配置。
 *  2. 默认注册表 `defaultLLMRegistry` 由真实 provider 逐个注册（切片 3 起）：
 *     现已注册 deepseek / openai / azure / ollama —— 与 settings.ts 的 llm.provider 枚举一致。
 *     **未注册的 provider 一律报错**（不静默兜底），这条被测试钉死。
 *  3. 第二个参数 registry 可注入：测试传自己的 Fake 表，不污染生产表。
 */
import type { Settings } from '@/core/settings';
import type { BaseLLM } from '@/libs/llm/base_llm';
import { createAzureLLM } from '@/libs/llm/azure_llm';
import { createDeepSeekLLM } from '@/libs/llm/deepseek_llm';
import { createOllamaLLM } from '@/libs/llm/ollama_llm';
import { createOpenAILLM } from '@/libs/llm/openai_llm';
import { ProviderRegistry } from '@/libs/provider_registry';

/** LLM 配置段（由 core/settings 的 zod schema 推导而来，避免两处定义）
 *  注意 tsconfig 开了 `noUncheckedIndexedAccess`，这里用索引访问类型仍然得到确定类型。 */
export type LlmSettings = Settings['llm'];

/** 建一张空的 LLM 注册表（测试用；生产用下面的 defaultLLMRegistry） */
export function createLLMRegistry(): ProviderRegistry<LlmSettings, BaseLLM> {
  return new ProviderRegistry<LlmSettings, BaseLLM>('LLM');
}

/** 默认注册表：真实 provider 注册于此（新增后端 = 这里加一行 register） */
export const defaultLLMRegistry = createLLMRegistry()
  .register('deepseek', (cfg) => createDeepSeekLLM(cfg))
  .register('openai', (cfg) => createOpenAILLM(cfg))
  .register('azure', (cfg) => createAzureLLM(cfg))
  .register('ollama', (cfg) => createOllamaLLM(cfg));

/**
 * 按 `cfg.provider` 造出一个 LLM 实例。
 * @throws UnsupportedProviderError 该 provider 还没实现 / 没注册（消息里带已支持列表）
 */
export async function createLLM(
  cfg: LlmSettings,
  registry: ProviderRegistry<LlmSettings, BaseLLM> = defaultLLMRegistry,
): Promise<BaseLLM> {
  return await registry.create(cfg.provider, cfg);
}
