/**
 * C5 · ChunkRefiner（DEV_SPEC C5 / 行 2445-2518）
 *
 * 两层：**规则去噪（永远跑，确定性、离线）→ LLM 增强（可选，失败回退到规则）**。
 * 为什么必须先有规则层，而不是「直接让 LLM 洗一遍」：
 *  1. 便宜：页眉页脚 / 连续空行 / HTML 注释用正则就够，不该花 token；
 *  2. 可用：LLM 挂了、超时、返回垃圾，规则结果仍是一份干净的 chunk（降级不降质）；
 *  3. 可测：规则版行为确定，能写成 8 个噪声场景的断言；LLM 版只能验「调用与降级」。
 *
 * 规则的能力边界（分界线很重要）：
 *  - **能删（形状可判定）**：页码行、分隔线、HTML 注释与残留标签、HTML 实体、零宽字符、
 *    行尾 / 行内多余空白、3 个以上连续空行；
 *  - **要上下文**：页眉正文行「RAG 技术白皮书 | 内部资料」单看就是正常文字 →
 *    用**跨块重复统计**（同一短行在多块重复出现即判为页眉），只出现一次的一律保留；
 *  - **不该碰**：OCR 错字（改字 = 编造）、Markdown 结构、代码块内部（一个字节都不动）。
 *
 * 变换边界（spec C1 已声明）：refine 改写 `chunk.text`，但 **id / start_offset / end_offset
 * 仍锚在切分时的原文**。这是故意的 —— id 稳定才能幂等 upsert（LLM 输出不保证一致），
 * offset 指向原文才能「回原文看上下文」。
 */
import type { Settings } from '@/core/settings';
import type { TraceContext } from '@/core/trace/trace_context';
import type { Chunk } from '@/core/types';
import { BaseTransform } from '@/ingestion/transform/base_transform';
import {
  assertTextPlaceholder,
  loadPromptTemplate,
  renderPrompt,
} from '@/ingestion/transform/prompt_template';
import { LibsError } from '@/libs/errors';
import type { BaseLLM } from '@/libs/llm/base_llm';

/** 默认 prompt 文件（仓库内相对路径，vitest / CLI 都从仓库根跑） */
export const DEFAULT_REFINEMENT_PROMPT_PATH = 'config/prompts/chunk_refinement.txt';

/** 文件读不到时的内置兜底模板（必须含 {text}） */
export const FALLBACK_REFINEMENT_PROMPT = [
  '你是文本清洗助手。请在不改变事实的前提下，清理下面这段文档片段里的噪声',
  '（页眉页脚、页码、分隔线、多余空白、HTML 注释与残留标签），保留 Markdown 结构与代码块内部格式。',
  '只输出清理后的正文，不要解释、不要加前后缀。',
  '',
  '【待处理文本】',
  '{text}',
].join('\n');

export interface ChunkRefinerOptions {
  /** 对应 settings.ingestion.chunk_refiner.use_llm */
  readonly useLlm: boolean;
  /** useLlm=true 时必填 */
  readonly llm?: BaseLLM;
  /** useLlm=true 时必填，且必须含 `{text}` */
  readonly promptTemplate?: string;
}

/** LLM 精炼结果：成功给文本，失败给原因（原因写进 metadata，方便排障） */
export type LlmRefineOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

export class ChunkRefiner extends BaseTransform {
  readonly name = 'chunk_refiner';

  private readonly useLlm: boolean;
  private readonly llm?: BaseLLM;
  private readonly promptTemplate?: string;

  constructor(options: ChunkRefinerOptions) {
    super();
    this.useLlm = options.useLlm;
    this.llm = options.llm;
    this.promptTemplate = options.promptTemplate;

    if (this.useLlm) {
      // 打开 LLM 却没接线 → 构造期就炸（否则运行时每块静默退化成规则版，没人知道）
      if (this.llm === undefined) {
        throw new LibsError('ChunkRefiner 打开 use_llm 时必须注入 llm 实例');
      }
      if (this.promptTemplate === undefined) {
        throw new LibsError(
          `ChunkRefiner 打开 use_llm 时需要 prompt 模板（默认 ${DEFAULT_REFINEMENT_PROMPT_PATH}）`,
        );
      }
      assertTextPlaceholder(this.promptTemplate, 'ChunkRefinerOptions.promptTemplate');
    }
  }

  override async transform(chunks: readonly Chunk[], trace: TraceContext): Promise<Chunk[]> {
    if (this.isEmpty(chunks)) {
      return [];
    }

    // 跨块统计：同一条短行在多块重复出现 → 判为页眉页脚（单块看不出来，所以在循环外算一次）
    const noiseLines = collectRepeatedNoiseLines(chunks);
    let llmCalls = 0;
    let llmFallbacks = 0;

    const results = await trace.measure(
      this.name,
      async () =>
        await this.transformEach(chunks, trace, async (chunk) => {
          const ruled = refineTextWith(chunk.text, noiseLines);
          let text = ruled;
          let refinedBy: 'rule' | 'llm' = 'rule';
          let fallbackReason: string | undefined;

          if (this.useLlm) {
            llmCalls += 1;
            const outcome = await this.refineWithLlm(ruled);
            if (outcome.ok) {
              text = outcome.text;
              refinedBy = 'llm';
            } else {
              llmFallbacks += 1;
              fallbackReason = outcome.reason;
            }
          }

          const next = this.copyChunk(chunk);
          next.text = text;
          next.metadata['refined_by'] = refinedBy;
          next.metadata['refined_chars_removed'] = chunk.text.length - text.length;
          if (fallbackReason !== undefined) {
            next.metadata['refine_fallback_reason'] = fallbackReason;
          }
          return next;
        }),
      { chunk_count: chunks.length },
    );

    if (this.useLlm) {
      trace.recordStage(`${this.name}.llm`, {
        data: { llm_calls: llmCalls, llm_fallbacks: llmFallbacks },
      });
    }
    return results;
  }

  /** 单条文本的规则清洗（对外暴露：测试与脚本可直接验 8 个噪声场景） */
  refineText(text: string): string {
    return refineTextWith(text, new Set());
  }

  /**
   * LLM 精炼（对「规则结果」再加工）。任何失败都返回 `{ ok: false, reason }`，
   * **不抛** —— 降级是调用方的既定动作。
   */
  private async refineWithLlm(text: string): Promise<LlmRefineOutcome> {
    const { llm, promptTemplate } = this;
    if (llm === undefined || promptTemplate === undefined) {
      return { ok: false, reason: '未注入 llm 或 prompt 模板' };
    }
    try {
      const response = await llm.chat([
        { role: 'user', content: renderPrompt(promptTemplate, text) },
      ]);
      const refined = response.content.trim();
      if (refined === '') {
        return { ok: false, reason: 'LLM 返回空内容' };
      }
      return { ok: true, text: refined };
    } catch (error) {
      return {
        ok: false,
        reason: `LLM 调用失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}

export interface ChunkRefinerDeps {
  readonly llm?: BaseLLM;
  readonly promptPath?: string;
}

/**
 * 生产入口：按 `settings.ingestion.chunk_refiner` 造 refiner。
 * `use_llm=false` 时**不读 prompt 文件、不需要 llm**（少两个失败点）。
 */
export async function createChunkRefiner(
  cfg: Settings['ingestion']['chunk_refiner'],
  deps: ChunkRefinerDeps = {},
): Promise<ChunkRefiner> {
  if (!cfg.use_llm) {
    return new ChunkRefiner({ useLlm: false });
  }
  if (deps.llm === undefined) {
    throw new LibsError(
      '配置了 ingestion.chunk_refiner.use_llm=true，但没有可用的 LLM 实例（先按 settings.llm 造一个再注入）',
    );
  }
  const promptTemplate = await loadPromptTemplate({
    path: deps.promptPath ?? DEFAULT_REFINEMENT_PROMPT_PATH,
    fallback: FALLBACK_REFINEMENT_PROMPT,
  });
  return new ChunkRefiner({ useLlm: true, llm: deps.llm, promptTemplate });
}

// ---------------------------------------------------------------------------
// 纯函数区：规则去噪（没有状态、没有 IO，所以能直接断言到字符）
// ---------------------------------------------------------------------------

/** 围栏代码块 / 行内代码 → 先用占位符藏起来（占位符里没有分隔符，清洗规则碰不到） */
const FENCED_CODE_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const CODE_PLACEHOLDER_RE = /\u0000CODE(\d+)\u0000/g;

/** 页码行（页眉页脚的常见写法，全部要求 ^...$ 精确匹配，避免误删正文里的数字） */
const PAGE_NUMBER_RE = new RegExp(
  '^(?:' +
    '-+\\s*\\d+\\s*-+' + // - 12 - / -- 12 --
    '|\\d+\\s*/\\s*\\d+' + // 12 / 30
    '|第\\s*\\d+\\s*页(?:\\s*[/,，]?\\s*共?\\s*\\d+\\s*页?)?' + // 第 12 页 / 第 12 页 / 共 30 页
    '|page\\s*\\d+(?:\\s*(?:of|/)\\s*\\d+)?' + // Page 13 of 30
    ')$',
  'i',
);

/** 纯分隔线（--- / === / *** / ___ / ~~~） */
const SEPARATOR_LINE_RE = /^[-=_*~]{3,}$/;

/** 跨块重复行的长度上限：太长的重复更可能是正常段落，不是页眉 */
const MAX_NOISE_LINE_CHARS = 60;
/** 至少要重复出现在几个 chunk 里才算页眉 */
const MIN_NOISE_LINE_CHUNKS = 2;

function protectCode(text: string): { masked: string; blocks: string[] } {
  const blocks: string[] = [];
  const stash = (match: string): string => {
    blocks.push(match);
    return `\u0000CODE${blocks.length - 1}\u0000`;
  };
  // 先围栏（可能跨行）再行内，顺序不能反：反了行内的 ` 会把围栏的 ``` 拆烂
  const masked = text.replace(FENCED_CODE_RE, stash).replace(INLINE_CODE_RE, stash);
  return { masked, blocks };
}

function restoreCode(text: string, blocks: readonly string[]): string {
  return text.replace(CODE_PLACEHOLDER_RE, (_match, index: string) => blocks[Number(index)] ?? '');
}

/**
 * 规则清洗主函数。
 * 空串 / 只剩噪声 → 返回原文（宁可留噪声，也不能把 chunk 清空 —— 空 chunk 没有任何检索价值）。
 */
export function refineTextWith(text: string, noiseLines: ReadonlySet<string> = new Set()): string {
  if (text.trim() === '') {
    return text;
  }
  const { masked, blocks } = protectCode(text);
  const cleaned = cleanMasked(masked, noiseLines);
  const restored = restoreCode(cleaned, blocks).trim();
  return restored === '' ? text : restored;
}

function cleanMasked(text: string, noiseLines: ReadonlySet<string>): string {
  const withoutMarkup = text
    .replace(/<!--[\s\S]*?-->/g, '\n') // HTML 注释
    .replace(/[\uFEFF\u200B\u200C\u200D]/g, '') // BOM / 零宽字符
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/<br\s*\/?>/gi, '\n') // <br> 变真换行
    // 剥常见残留标签（白名单，不要用 /<[^>]+>/ 一把梭：那会把 `a < b > c` 这类正文吃掉）
    .replace(
      /<\/?(?:div|span|p|section|article|b|i|em|strong|ul|ol|li|table|tr|td|th|h[1-6])\b[^>]*>/gi,
      '',
    );

  const keptLines: string[] = [];
  for (const line of withoutMarkup.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') {
      if (PAGE_NUMBER_RE.test(trimmed) || SEPARATOR_LINE_RE.test(trimmed)) continue;
      if (noiseLines.has(trimmed)) continue; // 跨块重复行（页眉）
    }
    keptLines.push(line);
  }

  return keptLines
    .join('\n')
    .replace(/[ \t\u3000]+$/gm, '') // 行尾空白
    .replace(/(\S)[ \t\u3000]{2,}/g, '$1 ') // 行内连续空白 → 单空格（不碰行首缩进）
    .replace(/\n{3,}/g, '\n\n') // 3+ 空行 → 空一行（保留段落结构）
    .trim();
}

/**
 * 跨块重复行统计：同一短行在 ≥2 个 chunk 出现 → 判为页眉页脚。
 * 为什么要排除 Markdown 结构行：`## 小结`、`- 注意事项` 这种小标题在多个 chunk 重复是**正常**的。
 */
function collectRepeatedNoiseLines(chunks: readonly Chunk[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const chunk of chunks) {
    const seenInChunk = new Set<string>();
    for (const raw of chunk.text.split('\n')) {
      const line = raw.trim();
      if (line === '' || line.length > MAX_NOISE_LINE_CHARS) continue;
      if (seenInChunk.has(line)) continue; // 同一块里重复只算一次
      if (!isNoiseLineCandidate(line)) continue;
      seenInChunk.add(line);
      counts.set(line, (counts.get(line) ?? 0) + 1);
    }
  }

  const noiseLines = new Set<string>();
  for (const [line, count] of counts) {
    if (count >= MIN_NOISE_LINE_CHUNKS) {
      noiseLines.add(line);
    }
  }
  return noiseLines;
}

/** 结构行（标题 / 引用 / 列表 / 围栏 / 行内代码）不参与页眉候选 */
function isNoiseLineCandidate(line: string): boolean {
  if (/^[#>\-*+`]/.test(line)) return false;
  if (/^\d+[.)、]\s/.test(line)) return false;
  if (line.includes('`')) return false;
  return true;
}

