/**
 * 懒加载 + 缓存的 provider（课 5 抽出，E3/E4 共用）
 *
 * 为什么需要它：查询引擎（读配置 + 连 LanceDB）、集合数据源（连 sqlite）这类对象
 * **建一次就够了**，但 MCP 工具是在 `tools/list` 阶段就注册好的 —— 那时建会白碰磁盘/配置。
 * 所以「什么时候建」交给第一次真正调用。
 *
 * 两个细节：
 *  1. **缓存的是 promise 而不是结果**：并发两个请求会同时触发构建，缓存 promise 才能让它们
 *     共享同一次构建（缓存结果则会各建一遍）。
 *  2. **构建失败也会被缓存**：对「配置读不了 / 库打不开」这类错误，每次重试都白等，
 *     报错一次比反复重试好。（需要重试语义时重新 new 一个 provider 即可。）
 */
export function createLazyProvider<T>(build: () => T | Promise<T>): () => Promise<T> {
  let cached: Promise<T> | undefined;
  return async () => {
    cached ??= Promise.resolve().then(build);
    return await cached;
  };
}
