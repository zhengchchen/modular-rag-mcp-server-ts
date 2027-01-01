/**
 * C6 · MetadataEnricher（DEV_SPEC C6 / 行 2520-2529）
 *
 * 两层：**规则兜底（保证有）→ LLM 增强（保证好）**，失败退回规则层。
 * 为什么这三个字段必须非空：`title / summary / tags` 是检索侧要展示与过滤的字段
 * （MCP 返回里就带它们）。LLM 会挂、会吐垃圾 JSON —— 那时不能让 ingestion 崩，
 * 也不能让字段变空，所以规则层永远先算出一份可用结果。
 *
 * 规则版怎么算（确定性，便于测试）：
 *  - `title`：chunk 里第一个 Markdown 标题 → 文档级 title → 正文首行 → `chunk.id`；
 *  - `summary`：正文折叠空白后取前 120 字（超长加 `…`）；正文为空就用 title；
 *  - `tags`：文档级已标注的 tags → 否则 Markdown 标题 + 正文高频词（Intl.Segmenter 分词）→ 兜底 title。
 * 文档级 title 不丢：先挪到 `doc_title`（只写一次），再覆盖 `title`。
 */
import { z } from 'zod';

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
import { extractJsonBody, preview } from '@/libs/json_output';
import type { BaseLLM } from '@/libs/llm/base_llm';

export const DEFAULT_METADATA_PROMPT_PATH = 'config/prompts/metadata_enrichment.txt';

export const FALLBACK_METADATA_PROMPT = [
  '你是知识库编目助手。请为下面这段文档片段生成语义元数据。',
  '只输出一个 JSON 对象，不要解释、不要 markdown 围栏：',
  '{"title":"<片段标题>","summary":"<不超过 120 字的摘要>","tags":["<关键词>"]}',
  '',
  '【待处理文本】',
  '{text}',
].join('\n');

/** LLM 输出的形状（zod 校验；字段不合格就降级 —— 模型说的话不算证据） */
const EnrichmentReplySchema = z.object({
  title: z.string(),
  summary: z.string(),
  tags: z.array(z.string()),
});

export interface EnrichmentResult {
  readonly title: string;
  readonly summary: string;
  readonly tags: string[];
}

export interface MetadataEnricherOptions {
  /** 对应 settings.ingestion.metadata_enricher.use_llm */
  readonly useLlm: boolean;
  readonly llm?: BaseLLM;
  /** useLlm=true 时必填，且必须含 `{text}` */
  readonly promptTemplate?: string;
}

export type EnrichOutcome =
  | { readonly ok: true; readonly value: EnrichmentResult }
  | { readonly ok: false; readonly reason: string };

const TITLE_MAX_CHARS = 40;
const SUMMARY_MAX_CHARS = 120;
const MAX_TAGS = 5;

export class MetadataEnricher extends BaseTransform {
  readonly name = 'metadata_enricher';

  private readonly useLlm: boolean;
  private readonly llm?: BaseLLM;
  private readonly promptTemplate?: string;

  constructor(options: MetadataEnricherOptions) {
    super();
    this.useLlm = options.useLlm;
    this.llm = options.llm;
    this.promptTemplate = options.promptTemplate;

    if (this.useLlm) {
      if (this.llm === undefined) {
        throw new LibsError('MetadataEnricher 打开 use_llm 时必须注入 llm 实例');
      }
      if (this.promptTemplate === undefined) {
        throw new LibsError(
          `MetadataEnricher 打开 use_llm 时需要 prompt 模板（默认 ${DEFAULT_METADATA_PROMPT_PATH}）`,
        );
      }
      assertTextPlaceholder(this.promptTemplate, 'MetadataEnricherOptions.promptTemplate');
    }
  }

  override async transform(chunks: readonly Chunk[], trace: TraceContext): Promise<Chunk[]> {
    if (this.isEmpty(chunks)) {
      return [];
    }

    let llmCalls = 0;
    let llmFallbacks = 0;

    const results = await trace.measure(
      this.name,
      async () =>
        await this.transformEach(chunks, trace, async (chunk) => {
          const ruled = this.ruleResult(chunk);
          let chosen = ruled;
          let enrichedBy: 'rule' | 'llm' = 'rule';
          let fallbackReason: string | undefined;

          if (this.useLlm) {
            llmCalls += 1;
            const outcome = await this.enrichWithLlm(chunk.text);
            if (outcome.ok) {
              chosen = outcome.value;
              enrichedBy = 'llm';
            } else {
              llmFallbacks += 1;
              fallbackReason = outcome.reason;
            }
          }

          const next = this.copyChunk(chunk);
          // 文档级 title 先存一份，再写 chunk 级 title（无损覆盖）
          const docTitle = asNonEmptyString(chunk.metadata['title']);
          if (docTitle !== undefined && next.metadata['doc_title'] === undefined) {
            next.metadata['doc_title'] = docTitle;
          }
          next.metadata['title'] = chosen.title;
          next.metadata['summary'] = chosen.summary;
          next.metadata['tags'] = chosen.tags;
          next.metadata['enriched_by'] = enrichedBy;
          if (fallbackReason !== undefined) {
            next.metadata['enrich_fallback_reason'] = fallbackReason;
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

  /** 单块 chunk 的规则版结果（确定性、无 IO；测试直接断言它） */
  ruleResult(chunk: Chunk): EnrichmentResult {
    const title = ruleTitle(chunk);
    return {
      title,
      summary: ruleSummary(chunk.text, title),
      tags: ruleTags(chunk, title),
    };
  }

  /** 调 LLM 并校验输出；任何失败都返回 `{ ok: false }`（不抛，降级由调用方决定） */
  private async enrichWithLlm(text: string): Promise<EnrichOutcome> {
    const { llm, promptTemplate } = this;
    if (llm === undefined || promptTemplate === undefined) {
      return { ok: false, reason: '未注入 llm 或 prompt 模板' };
    }

    let content: string;
    try {
      const response = await llm.chat([
        { role: 'user', content: renderPrompt(promptTemplate, text) },
      ]);
      content = response.content;
    } catch (error) {
      return {
        ok: false,
        reason: `LLM 调用失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }

    try {
      return { ok: true, value: parseEnrichment(content) };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }
}

export interface MetadataEnricherDeps {
  readonly llm?: BaseLLM;
  readonly promptPath?: string;
}

/** 生产入口：按 `settings.ingestion.metadata_enricher` 造 enricher */
export async function createMetadataEnricher(
  cfg: Settings['ingestion']['metadata_enricher'],
  deps: MetadataEnricherDeps = {},
): Promise<MetadataEnricher> {
  if (!cfg.use_llm) {
    return new MetadataEnricher({ useLlm: false });
  }
  if (deps.llm === undefined) {
    throw new LibsError(
      '配置了 ingestion.metadata_enricher.use_llm=true，但没有可用的 LLM 实例（先按 settings.llm 造一个再注入）',
    );
  }
  const promptTemplate = await loadPromptTemplate({
    path: deps.promptPath ?? DEFAULT_METADATA_PROMPT_PATH,
    fallback: FALLBACK_METADATA_PROMPT,
  });
  return new MetadataEnricher({ useLlm: true, llm: deps.llm, promptTemplate });
}

// ---------------------------------------------------------------------------
// 纯函数区：规则版的三件套 + LLM 输出的解析校验
// ---------------------------------------------------------------------------

const HEADING_RE = /^#{1,6}\s+(.+)$/m;
const ALL_HEADINGS_RE = /^#{1,6}\s+(.+)$/gm;
/** 中文分词用 Intl.Segmenter（C9 的 sparse_encoder 也会用它；先在这里把口径定下来） */
const WORD_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/** title：chunk 内的 Markdown 标题 → 文档级 title → 正文首行 → chunk.id（保证非空） */
function ruleTitle(chunk: Chunk): string {
  const heading = asNonEmptyString(HEADING_RE.exec(chunk.text)?.[1]);
  if (heading !== undefined) {
    return truncate(heading, TITLE_MAX_CHARS);
  }
  const docTitle = asNonEmptyString(chunk.metadata['title']);
  if (docTitle !== undefined) {
    return truncate(docTitle, TITLE_MAX_CHARS);
  }
  const firstLine = chunk.text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');
  if (firstLine !== undefined) {
    return truncate(firstLine, TITLE_MAX_CHARS);
  }
  return chunk.id;
}

/** summary：折叠空白后取前 120 字；正文为空时用 title（宁可退化成标题，也不给空串） */
function ruleSummary(text: string, title: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed === '') {
    return title;
  }
  return truncate(collapsed, SUMMARY_MAX_CHARS);
}

/** tags：文档级已标注 → Markdown 标题 + 正文高频词 → 兜底 title */
function ruleTags(chunk: Chunk, title: string): string[] {
  const existing = normalizeTags(Array.isArray(chunk.metadata['tags']) ? chunk.metadata['tags'] : []);
  if (existing.length > 0) {
    return existing;
  }
  const headings = [...chunk.text.matchAll(ALL_HEADINGS_RE)]
    .map((match) => (match[1] ?? '').trim())
    .filter((heading) => heading !== '');
  return normalizeTags([...headings, ...topWords(chunk.text, 3), title]);
}

/** 高频词：按出现次数降序，同频按首次出现顺序（稳定 → 结果可预测） */
function topWords(text: string, limit: number): string[] {
  const counts = new Map<string, { count: number; first: number }>();
  let position = 0;
  for (const segment of WORD_SEGMENTER.segment(text)) {
    position += 1;
    if (segment.isWordLike !== true) continue;
    const word = segment.segment.trim();
    if (word.length < 2 || /^\d+$/.test(word)) continue;
    const entry = counts.get(word);
    if (entry === undefined) {
      counts.set(word, { count: 1, first: position });
    } else {
      entry.count += 1;
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)
    .slice(0, limit)
    .map(([word]) => word);
}

/** 去空、去重、截到 MAX_TAGS（LLM 和文档级 tags 都走这一条口径） */
function normalizeTags(raw: readonly unknown[], limit = MAX_TAGS): string[] {
  const tags: string[] = [];
  for (const item of raw) {
    const tag = asNonEmptyString(item);
    if (tag === undefined || tags.includes(tag)) continue;
    tags.push(tag);
    if (tags.length >= limit) break;
  }
  return tags;
}

/**
 * 解析 LLM 的 metadata 输出。
 * 三道关：是 JSON → 字段类型对（zod）→ 语义合格（title / summary / tags 都不能空）。
 * 任何一道不过都抛 LibsError，由调用方降级到规则结果。
 */
function parseEnrichment(content: string): EnrichmentResult {
  let raw: unknown;
  try {
    raw = JSON.parse(extractJsonBody(content));
  } catch (cause) {
    throw new LibsError(`LLM metadata 输出不是合法 JSON：${preview(content)}`, { cause });
  }

  const parsed = EnrichmentReplySchema.safeParse(raw);
  if (!parsed.success) {
    throw new LibsError(
      `LLM metadata 输出字段不合格（需要 {"title","summary","tags"}）：${preview(content)}`,
    );
  }

  const title = parsed.data.title.trim();
  const summary = parsed.data.summary.trim();
  const tags = normalizeTags(parsed.data.tags);
  if (title === '') {
    throw new LibsError('LLM metadata 输出的 title 为空');
  }
  if (summary === '') {
    throw new LibsError('LLM metadata 输出的 summary 为空');
  }
  if (tags.length === 0) {
    throw new LibsError('LLM metadata 输出的 tags 为空');
  }
  return { title, summary, tags };
}
