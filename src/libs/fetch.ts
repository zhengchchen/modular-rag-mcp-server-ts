/**
 * 全局 fetch 的类型别名。
 *
 * 单独放一个文件的原因：provider 实现（OpenAI / DeepSeek / Azure / Ollama / Embedding…）
 * 都需要「可注入 fetch」的类型标注，但 **Ollama 不应该为了一个类型就 import openai 的包**。
 * 放这里，谁都能引用，互不牵连。
 */
export type FetchLike = typeof globalThis.fetch;
