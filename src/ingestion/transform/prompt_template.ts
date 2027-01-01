/**
 * Prompt 模板的三个小工具（课 3 Transform 层共用，课 6 的 LLM-as-judge 也会用）
 *
 * 为什么模板要有 `{text}` 占位符并在构造期校验：
 *  - 没有占位符的模板 = 只把指令发给模型、不把内容发过去，结果一定跑偏，
 *    而且**不会报错**（模型会很热心地编一段），所以必须 fail-fast；
 *  - 文件读不到时用内置兜底模板而不是直接抛错：prompt 是「可调优资产」，
 *    仓库里被误删/改路径不该让整条摄取链断掉（warn 一条日志已经足够）。
 */
import { readFile } from 'node:fs/promises';

import { LibsError } from '@/libs/errors';
import { getLogger } from '@/observability/logger';

/** 文本占位符（所有 prompt 模板共用同一个写法，别再造 `{{text}}`） */
export const TEXT_PLACEHOLDER = '{text}';

export interface LoadPromptTemplateOptions {
  /** prompt 文件路径，例：config/prompts/chunk_refinement.txt */
  readonly path: string;
  /** 文件读不到时用的内置模板（必须含 {text}） */
  readonly fallback: string;
}

/** 模板必须能塞进文本，否则调用方拿到的永远是一段没有正文的指令 */
export function assertTextPlaceholder(template: string, source: string): void {
  if (!template.includes(TEXT_PLACEHOLDER)) {
    throw new LibsError(
      `prompt 模板必须包含 ${TEXT_PLACEHOLDER} 占位符（来源：${source}）`,
    );
  }
}

/**
 * 把 `{text}` 替换成真实文本。
 * 用函数式 replaceAll 而不是字符串替换：chunk 里出现 `$&`/`$1` 时字符串替换会被当成
 * 特殊模式处理（JS 的经典坑），函数返回值不会被二次解释。
 */
export function renderPrompt(template: string, text: string): string {
  return template.replaceAll(TEXT_PLACEHOLDER, () => text);
}

/**
 * 读 prompt 文件并校验占位符。
 * - 文件不存在 / 读不了 → warn 一条，用 fallback（不抛错）；
 * - 文件在但内容是空 / 缺 `{text}` → **抛错**（这是配置写错了，不能静默兜底）。
 */
export async function loadPromptTemplate(options: LoadPromptTemplateOptions): Promise<string> {
  const logger = getLogger();
  let content: string;
  try {
    content = await readFile(options.path, 'utf8');
  } catch (error) {
    logger.warn('prompt 文件读不到，改用内置兜底模板', {
      prompt_path: options.path,
      error: error instanceof Error ? error.message : String(error),
    });
    assertTextPlaceholder(options.fallback, 'builtin fallback');
    return options.fallback;
  }

  if (content.trim() === '') {
    throw new LibsError(`prompt 文件是空的：${options.path}`);
  }
  assertTextPlaceholder(content, options.path);
  return content;
}
