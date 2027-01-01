/**
 * ProviderRegistry：「配置名 → 实现」的路由表，6 个工厂共用这一份。
 *
 * 设计要点（对应 DEV_SPEC 3.3.1 的「配置驱动 + 工厂模式」）：
 *  1. 一个 Map 代替各工厂里重复的 if/else —— 新增后端 = register 一行（开闭原则）。
 *  2. **可注入**：每个工厂的 `createXxx(cfg, registry?)` 都允许传入独立实例。
 *     测试用 Fake 注册表，生产表保持干净；vitest 同进程跑完也不会互相污染。
 *  3. **不静默兜底**：名字不认识就抛 UnsupportedProviderError，并且消息里列出已支持的项。
 *  4. 统一 async：真实后端的初始化可能连数据库 / 读 prompt 文件（课 3 的 lancedb、课 4 的 prompt），
 *     提前统一成 Promise 可以避免到时候改签名。
 */
import { UnsupportedProviderError } from '@/libs/errors';

/** 创建函数：可以是同步（new 一个 client）也可以是异步（连库 / 读文件） */
export type ProviderCreator<TCfg, TOut> = (cfg: TCfg) => TOut | Promise<TOut>;

export class ProviderRegistry<TCfg, TOut> {
  private readonly creators = new Map<string, ProviderCreator<TCfg, TOut>>();

  /** @param component 组件名（LLM / Embedding / ...），只用于错误消息 */
  constructor(private readonly component: string) {}

  /** 注册一个 provider；返回 this 便于链式注册 */
  register(name: string, creator: ProviderCreator<TCfg, TOut>): this {
    this.creators.set(name, creator);
    return this;
  }

  has(name: string): boolean {
    return this.creators.has(name);
  }

  /** 已支持的名字（字典序，保证错误消息与断言稳定） */
  get names(): string[] {
    return [...this.creators.keys()].sort();
  }

  /**
   * 按名字创建实现。
   * @throws UnsupportedProviderError 名字未注册（消息含 provider 名 + 已支持列表）
   */
  async create(name: string, cfg: TCfg): Promise<TOut> {
    const creator = this.creators.get(name);
    if (creator === undefined) {
      throw new UnsupportedProviderError(this.component, name, this.names);
    }
    // creator 自己抛的错原样冒泡（不包装），方便上层区分「选型错」与「初始化失败」
    return await creator(cfg);
  }
}
