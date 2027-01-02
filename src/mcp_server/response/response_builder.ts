/**
 * E3 · ResponseBuilder（DEV_SPEC E3 / 3.2.5 的返回形状）
 *
 * MCP 的工具返回有两份**同源**的产物（课 1 就把形状定死在这里，课 5 只把内容换成真的）：
 *  - `content[0]`：人类 / 模型可读的 **Markdown**（带 `[1] [2]` 引用标注）；
 *  - `structuredContent`：给高级 Client 解析的 `{ answer, citations, query, status }`。
 *
 * 为什么两份而不是只给 Markdown：MCP 的 `content` 是「最低兼容性」通道（任何 Client 都能显示），
 * `structuredContent` 让前端 / 评估脚本不必去正则解析 Markdown。代价是两处要保持一致 ——
 * 所以它们由同一个 `BuildResponseInput`（同一批 results + citations）生成。
 *
 * 两处刻意的「不隐藏」：
 *  - **无命中**时给可读提示 + 下一步建议（`status: 'no_results'`），不是抛错、也不是空字符串；
 *  - **精排回退**时在 Markdown 末尾明写 `backend` 与原因 —— 与课 4 `fallback` 标记同一个原则：
 *    降级可以让用户看到结果，但不能让用户以为「这是精排的结果」。
 */
import type { RetrievalResult } from '@/core/types';
import type { ToolResult } from '@/mcp_server/protocol_handler';
import type { Citation } from '@/mcp_server/response/citation_generator';

/** 精排小结（可选：`--no-rerank` / 未启用精排时不传） */
export interface RerankSummary {
  readonly backend: string;
  readonly fallback: boolean;
  readonly fallback_reason?: string;
}

/** 一次查询响应的原料 */
export interface BuildResponseInput {
  readonly query: string;
  readonly results: readonly RetrievalResult[];
  readonly citations: readonly Citation[];
  /** 限定检索的集合（只影响无命中时的提示文案） */
  readonly collection?: string;
  readonly rerank?: RerankSummary;
  /** 课 6：这次检索的 trace id（凭它去 `logs/traces.jsonl` 回查耗时瀑布图） */
  readonly trace_id?: string;
}

/** `structuredContent` 的契约（spec 3.2.5） */
export interface QueryKnowledgeHubData {
  /** 与 `content[0]` 同一份 Markdown */
  answer: string;
  citations: Citation[];
  query: string;
  status: 'ok' | 'no_results';
  /**
   * 课 6：trace id。**只进 structuredContent，不进 Markdown** ——
   * 正文是给模型/人读的，ID 是给程序排障用的。
   */
  trace_id?: string;
}

/** 生成人类可读的 Markdown（`[n]` 编号与 `citations[].id` 同号） */
export function buildMarkdown(input: BuildResponseInput): string {
  if (input.results.length === 0) {
    return buildEmptyMarkdown(input);
  }

  const lines: string[] = [
    `### 检索结果：${input.query}`,
    '',
    `共 ${input.results.length} 条片段（编号与 \`structuredContent.citations\` 的 \`id\` 一致）：`,
  ];

  for (const citation of input.citations) {
    const page = citation.page === undefined ? '' : `（第 ${citation.page} 页）`;
    lines.push('', `#### [${citation.id}] ${citation.source}${page}`, '', citation.text);
  }

  if (input.rerank?.fallback === true) {
    lines.push('', `> ⚠️ 精排（backend: ${input.rerank.backend}）未生效，已回退为融合排序：${input.rerank.fallback_reason ?? '未知原因'}`);
  }

  return lines.join('\n');
}

/** 组装完整的 `ToolResult`（content + structuredContent） */
export function buildQueryResponse(input: BuildResponseInput): ToolResult {
  const answer = buildMarkdown(input);
  const structured: QueryKnowledgeHubData = {
    answer,
    citations: [...input.citations],
    query: input.query,
    status: input.results.length === 0 ? 'no_results' : 'ok',
    ...(input.trace_id === undefined ? {} : { trace_id: input.trace_id }),
  };

  return {
    content: [{ type: 'text', text: answer }],
    structuredContent: { ...structured },
  };
}

/** 无命中：可读提示 + 下一步建议（不抛错，也别给一个空字符串） */
function buildEmptyMarkdown(input: BuildResponseInput): string {
  const collection = input.collection ?? 'default';
  return [
    `未找到与 \`${input.query}\` 相关的文档片段。`,
    '',
    `- 如果还没摄取过文档，先运行：\`pnpm ingest --collection ${collection} --path <文件或目录>\``,
    '- 或者换个更具体的说法再问一次（当前集合里可能没有覆盖这个问题的内容）',
  ].join('\n');
}
