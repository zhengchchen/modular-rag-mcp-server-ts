/**
 * B1 · LLM 抽象接口与工厂（对应 spec 的 tests/unit/test_llm_factory.py）
 *
 * 这一层是纯逻辑：不碰网络（真实 provider 的 HTTP 在切片 3/4 实现，各自 mock）。
 * 本切片要证明三件事：
 *  1. 工厂按 cfg.provider 路由到注册表里的实现，并把配置原样透传
 *  2. 未注册的 provider 不静默兜底：抛可读错误（默认表随实现推进逐个填充）
 *  3. BaseLLM 契约：身份字段 provider / model + chat() 返回 ChatResponse
 *
 * 注意：测试里**不需要**伪造非法 provider 名 —— `settings.ts` 的 zod enum 已经把
 * 「拼错 provider」（如 opneai）挡在配置加载阶段了；工厂这层要防的是「名字合法但尚未实现」。
 */
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadSettings } from '@/core/settings';
import { UnsupportedProviderError } from '@/libs/errors';
import { BaseLLM, type ChatMessage, type ChatOptions, type ChatResponse } from '@/libs/llm/base_llm';
import {
  createLLM,
  createLLMRegistry,
  defaultLLMRegistry,
  type LlmSettings,
} from '@/libs/llm/llm_factory';

const SETTINGS_PATH = resolve(process.cwd(), 'config/settings.yaml');

/** 测试用 Fake LLM：实现契约，并把收到的调用记下来供断言 */
class FakeLLM extends BaseLLM {
  readonly provider: string;
  readonly model: string;
  readonly calls: { messages: readonly ChatMessage[]; options?: ChatOptions }[] = [];

  constructor(cfg: LlmSettings) {
    super();
    this.provider = cfg.provider;
    this.model = `fake:${cfg.model}`;
  }

  async chat(messages: readonly ChatMessage[], options?: ChatOptions): Promise<ChatResponse> {
    this.calls.push(options === undefined ? { messages } : { messages, options });
    return {
      content: `echo:${messages.at(-1)?.content ?? ''}`,
      model: this.model,
      usage: { promptTokens: 1, completionTokens: 1 },
    };
  }
}

/** 最小可用的 llm 配置段（对齐 config/settings.yaml 的默认值） */
function llmSettings(overrides: Partial<LlmSettings> = {}): LlmSettings {
  return { provider: 'openai', model: 'gpt-4o', temperature: 0, max_tokens: 512, ...overrides };
}

describe('B1 · LLMFactory 配置驱动路由', () => {
  it('注入注册表注册 openai → createLLM 造出对应实现，并把配置原样透传', async () => {
    const cfg = llmSettings();
    const registry = createLLMRegistry().register('openai', (c) => new FakeLLM(c));

    const llm = await createLLM(cfg, registry);

    expect(llm).toBeInstanceOf(BaseLLM);
    expect(llm).toBeInstanceOf(FakeLLM);
    expect(llm.model).toBe('fake:gpt-4o'); // 由 cfg.model 派生 → 说明配置确实透传了
  });

  it('空注册表不静默兜底：报错并说明没有任何可用 provider', async () => {
    const error = await createLLM(llmSettings({ provider: 'openai' }), createLLMRegistry()).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    const typed = error as UnsupportedProviderError;
    expect(typed.component).toBe('LLM');
    expect(typed.provider).toBe('openai');
    expect(typed.supported).toEqual([]);
    expect(typed.message).toContain('openai');
    expect(typed.message).toContain('（无）');
  });

  it('部分注册也不兜底：未注册的 provider 报错并列出已支持项', async () => {
    const registry = createLLMRegistry().register('deepseek', (c) => new FakeLLM(c));

    const error = await createLLM(llmSettings({ provider: 'openai' }), registry).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    const typed = error as UnsupportedProviderError;
    expect(typed.provider).toBe('openai');
    expect(typed.supported).toEqual(['deepseek']);
    expect(typed.message).toContain('openai');
    expect(typed.message).toContain('deepseek');
  });

  it('注入表与默认注册表互相隔离（测试不污染生产表）', async () => {
    const registry = createLLMRegistry()
      .register('fake', (c) => new FakeLLM(c))
      .register('deepseek', (c) => new FakeLLM(c));

    expect(registry.has('fake')).toBe(true);
    // 默认表没有我们临时注册的 fake；但它自己注册了真实 deepseek（切片 3 起）
    expect(defaultLLMRegistry.has('fake')).toBe(false);
    expect(defaultLLMRegistry.has('deepseek')).toBe(true);
    // 同一个 provider 名，在两个表里造出的是不同实现
    await expect(createLLM(llmSettings({ provider: 'deepseek' }), registry)).resolves.toBeInstanceOf(
      FakeLLM,
    );
  });

  it('用真实 config/settings.yaml 的 settings.llm 驱动选型（一份 YAML 决定用哪个实现）', async () => {
    const settings = loadSettings(SETTINGS_PATH);
    // 真实配置里的 provider 会随部署环境变（本地填真凭据），所以按它的值注册 Fake
    const registry = createLLMRegistry().register(settings.llm.provider, (c) => new FakeLLM(c));

    const llm = await createLLM(settings.llm, registry);

    expect(llm).toBeInstanceOf(FakeLLM);
    expect(llm.provider).toBe(settings.llm.provider);
    expect(llm.model).toBe(`fake:${settings.llm.model}`);
  });

  it('provider / model 身份字段可读（日志与 trace 需要区分后端）', async () => {
    const registry = createLLMRegistry().register('openai', (c) => new FakeLLM(c));

    const llm = await createLLM(llmSettings({ provider: 'openai', model: 'gpt-4o-mini' }), registry);

    expect(llm.provider).toBe('openai');
    expect(llm.model).toBe('fake:gpt-4o-mini');
  });

  it('chat() 返回 ChatResponse 契约：content / model / usage 可选', async () => {
    const registry = createLLMRegistry().register('openai', (c) => new FakeLLM(c));
    const llm = await createLLM(llmSettings(), registry);

    const response = await llm.chat([
      { role: 'system', content: '你是助手' },
      { role: 'user', content: '问题' },
    ]);

    expect(response.content).toBe('echo:问题'); // 最后一条 user 消息被消费
    expect(response.model).toBe('fake:gpt-4o');
    expect(response.usage).toEqual({ promptTokens: 1, completionTokens: 1 });
  });

  it('调用级 ChatOptions 会原样传给实现（便于单次覆写 temperature 等）', async () => {
    const registry = createLLMRegistry().register('openai', (c) => new FakeLLM(c));
    const llm = await createLLM(llmSettings(), registry);

    const options: ChatOptions = { temperature: 0.7, max_tokens: 128, stop: ['\n\n'] };
    await llm.chat([{ role: 'user', content: 'hi' }], options);

    const fake = llm as FakeLLM;
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.options).toBe(options);
  });

  it('BaseLLM 是抽象类：不能直接实例化（由 tsc 把关）', () => {
    // 下面这行在类型层必须报错；如果哪天有人去掉 abstract，tsc 会因“多余的 @ts-expect-error”报错，
    // 也就是说这条契约真的由编译器在守，而不是靠注释。
    // @ts-expect-error BaseLLM 是抽象类，不能被 new
    const instance = new BaseLLM();

    // 运行时它只是普通类，这里只确认“确实是构造函数（类）”
    expect(instance).toBeInstanceOf(BaseLLM);
  });
});
