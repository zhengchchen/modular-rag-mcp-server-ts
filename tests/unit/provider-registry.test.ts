/**
 * B · 共用骨架：ProviderRegistry（6 个工厂共用的「配置名 → 实现」路由表）
 *
 * 这一层是纯逻辑：不碰网络、不碰文件，只做三件事：
 *  1. register：把 provider 名字绑定到一个创建函数
 *  2. create：按名字找到创建函数并调用（未知 provider → UnsupportedProviderError）
 *  3. has / names：让错误信息与调试能看到「支持哪些」
 *
 * 验收标准（DEV_SPEC B1~B6 的公共要求）：
 *  - 未知 provider 报可读错误，且消息里带 provider 名 + 已支持列表
 *  - 不静默兜底（没有默认实现）
 *  - 注册表可注入：每个测试用独立实例，互不污染
 */
import { describe, expect, it } from 'vitest';

import { LibsError, UnsupportedProviderError } from '@/libs/errors';
import { ProviderRegistry } from '@/libs/provider_registry';

/** 测试用的假配置 / 假实现：故意不用真实 LLM 类型，避免把骨架耦合到任何具体组件 */
interface FakeConfig {
  readonly name: string;
  readonly tag?: string;
}

class FakeClient {
  constructor(readonly cfg: FakeConfig) {}
}

function createRegistry(): ProviderRegistry<FakeConfig, FakeClient> {
  return new ProviderRegistry<FakeConfig, FakeClient>('Fake');
}

describe('共用骨架 · ProviderRegistry', () => {
  it('register 之后 create 能拿到对应实现，并把配置原样透传', async () => {
    const registry = createRegistry().register('alpha', (cfg) => new FakeClient(cfg));

    const cfg: FakeConfig = { name: 'alpha-1', tag: 't' };
    const client = await registry.create('alpha', cfg);

    expect(client).toBeInstanceOf(FakeClient);
    // 同一个对象被透传：工厂不做隐式改写（改写配置会让测试很难断言语义）
    expect(client.cfg).toBe(cfg);
  });

  it('register 支持链式调用；names 按字典序稳定返回', () => {
    const registry = createRegistry()
      .register('zeta', (cfg) => new FakeClient(cfg))
      .register('alpha', (cfg) => new FakeClient(cfg));

    expect(registry.names).toEqual(['alpha', 'zeta']);
    expect(registry.has('alpha')).toBe(true);
    expect(registry.has('nope')).toBe(false);
  });

  it('未知 provider 抛 UnsupportedProviderError：消息含 provider 名 + 已支持列表', async () => {
    const registry = createRegistry().register('alpha', (cfg) => new FakeClient(cfg));

    const error = await registry.create('typo', { name: 'x' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    expect(error).toBeInstanceOf(LibsError); // Libs 层统一错误基类，便于上层 catch
    const typed = error as UnsupportedProviderError;
    expect(typed.provider).toBe('typo');
    expect(typed.supported).toEqual(['alpha']);
    expect(typed.component).toBe('Fake');
    expect(typed.message).toContain('typo');
    expect(typed.message).toContain('alpha');
  });

  it('空注册表不静默兜底：直接报错，并说明没有任何可用 provider', async () => {
    const registry = createRegistry();

    const error = await registry.create('typo', { name: 'x' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    const typed = error as UnsupportedProviderError;
    expect(typed.supported).toEqual([]);
    expect(typed.message).toContain('（无）');
  });

  it('两个注册表互不影响（测试注入隔离）', async () => {
    const withAlpha = createRegistry().register('alpha', (cfg) => new FakeClient(cfg));
    const empty = createRegistry();

    await expect(withAlpha.create('alpha', { name: 'a' })).resolves.toBeInstanceOf(FakeClient);
    await expect(empty.create('alpha', { name: 'a' })).rejects.toBeInstanceOf(
      UnsupportedProviderError,
    );
    expect(empty.names).toEqual([]);
  });

  it('creator 抛出的错误原样冒泡，不被吞掉或改写', async () => {
    const boom = new Error('provider init failed');
    const registry = createRegistry().register('bad', () => {
      throw boom;
    });

    await expect(registry.create('bad', { name: 'x' })).rejects.toBe(boom);
  });

  it('create 支持 async creator（真实后端初始化要连库 / 读文件）', async () => {
    const registry = createRegistry().register('slow', async (cfg) => {
      await Promise.resolve();
      return new FakeClient(cfg);
    });

    await expect(registry.create('slow', { name: 's' })).resolves.toBeInstanceOf(FakeClient);
  });
});
