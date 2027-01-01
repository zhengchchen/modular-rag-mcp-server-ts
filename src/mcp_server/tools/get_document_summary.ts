/**
 * MCP Tool：get_document_summary（DEV_SPEC E5）
 *
 * 课 1 的占位实现返回空壳；课 5 切片 3 换成真数据源。一句话链路：
 *
 *   doc_id ─(ingestion_history: substr(file_hash,1,16))→ source_path / collection / chunk_count
 *          └(BM25 倒排 postings 的 chunk_id 前缀)→ chunk ids ─(vectorStore.getByIds)→ metadata
 *                                                              └→ title / summary / tags（C6 写的）
 *
 * 四条要能讲清的取舍：
 *  1. **doc_id = `sha256(文件)[:16]`**（C3 loader 契约，也是 chunk id 的前缀）。表里存的是完整
 *     64 位 hash → `substr` 比前 16 位。顺手接受 **chunk_id**：抠掉 `_{index}_{hash8}` 即可
 *     （Agent 常把检索结果里的 chunk_id 当文档 id 传，报错不如兼容）。
 *  2. **知识库里没有「文档级摘要」这个字段** —— C6 的 title / summary 是**按 chunk** 生成的。
 *     v1 口径：首块（`chunk_index` 最小）的 summary 当文档摘要，所有块的 tags 合并去重当文档标签。
 *     要真文档级摘要得在 ingestion 里加一步 summarize（等课 7 评估有指标后再做）。
 *  3. **枚举 chunk 靠 BM25 的 `listChunkIds`**，不动 `BaseVectorStore` 契约（它没有「列 id」）。
 *     代价：没进 BM25 的 chunk 看不见 → 那时仍用历史信息返回（标题退回文件名），不报错。
 *  4. **`not_found` 是正常返回**（`isError: true` + `status: 'not_found'`），不是 JSON-RPC 错误：
 *     工具跑通了，只是知识库里没有这份文档 —— Agent 该读到这句话去换思路。
 */
import { basename } from 'node:path';

import { z } from 'zod';

import { createLazyProvider } from '@/core/lazy';
import { loadSettings } from '@/core/settings';
import { createBm25Indexer } from '@/ingestion/storage/bm25_indexer';
import { SQLiteIntegrityChecker, type IngestionHistoryRecord } from '@/libs/loader/file_integrity';
import type { Metadata } from '@/libs/vector_store/base_vector_store';
import { createVectorStore } from '@/libs/vector_store/vector_store_factory';
import {
  JSON_RPC_ERROR_CODES,
  ProtocolError,
  type ToolDefinition,
} from '@/mcp_server/protocol_handler';

export const GetDocumentSummaryInputSchema = z.object({
  doc_id: z
    .string()
    .min(1)
    .describe('文档 ID（sha256(文件) 前 16 位）；也接受该文档任意 chunk 的 chunk_id'),
});

export type GetDocumentSummaryInput = z.infer<typeof GetDocumentSummaryInputSchema>;

/** 对外契约（字段名 snake_case，与 citations / 配置一致） */
export interface DocumentSummary {
  doc_id: string;
  status: 'ok' | 'not_found';
  title: string;
  summary: string;
  tags: string[];
  source_path?: string;
  collection?: string;
  chunk_count?: number;
  last_ingested_at?: string;
}

/** vector store 里一条 chunk 记录中工具真正会用到的部分（metadata 是 C12 压平后的标量） */
export interface DocumentChunkRow {
  readonly id: string;
  readonly metadata: Metadata;
}

/** 数据源交给工具的一手材料：历史 + 该文档的 chunk（都可能是空的） */
export interface DocumentMaterial {
  readonly history?: Pick<
    IngestionHistoryRecord,
    'file_path' | 'collection' | 'chunk_count' | 'updated_at'
  >;
  readonly chunks: readonly DocumentChunkRow[];
}

export interface GetDocumentSummaryDeps {
  /** 取一手材料（默认：sqlite 历史 + BM25 chunk 名册 + vector store 记录） */
  readonly loadDocument?: (docId: string) => Promise<DocumentMaterial>;
  /** 配置路径（只有用默认数据源时才有意义） */
  readonly settingsPath?: string;
}

const MAX_DOC_TAGS = 10;

/** 默认数据源：懒加载三个客户端，只连一次 */
function defaultLoadDocument(settingsPath: string): (docId: string) => Promise<DocumentMaterial> {
  const getContext = createLazyProvider(async () => {
    const settings = loadSettings(settingsPath);
    return {
      checker: new SQLiteIntegrityChecker({
        dbPath: settings.ingestion.paths?.integrity_db ?? 'data/db/ingestion_history.db',
      }),
      bm25: createBm25Indexer(settings.ingestion),
      vectorStore: await createVectorStore(settings.vector_store),
    };
  });

  return async (docId) => {
    const { checker, bm25, vectorStore } = await getContext();

    const history = (await checker.listHistoryByDocId(docId))[0];
    if (history === undefined) {
      return { chunks: [] }; // 历史里没有 → 就是没摄过，不必再查索引
    }

    const prefix = `${docId}_`;
    const chunkIds = (await bm25.listChunkIds(history.collection)).filter((id) =>
      id.startsWith(prefix),
    );
    const records = chunkIds.length === 0 ? [] : await vectorStore.getByIds(chunkIds);

    return {
      history,
      chunks: records.map((record) => ({ id: record.id, metadata: record.metadata ?? {} })),
    };
  };
}

export function createGetDocumentSummaryTool(
  deps: GetDocumentSummaryDeps = {},
): ToolDefinition<typeof GetDocumentSummaryInputSchema> {
  const loadDocument =
    deps.loadDocument ?? defaultLoadDocument(deps.settingsPath ?? 'config/settings.yaml');

  return {
    name: 'get_document_summary',
    description: '获取指定文档的摘要与元信息（标题、摘要、标签、来源、片段数、最近摄取时间）。',
    inputSchema: GetDocumentSummaryInputSchema,
    handler: async (args) => {
      const docId = normalizeDocId(args.doc_id);

      let material: DocumentMaterial;
      try {
        material = await loadDocument(docId);
      } catch (error) {
        throw new ProtocolError(
          JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
          `获取文档摘要失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }

      const summary = summarizeDocument(docId, material);
      const found = summary.status === 'ok';

      return {
        content: [{ type: 'text', text: buildMarkdown(summary) }],
        structuredContent: { ...summary },
        ...(found ? {} : { isError: true }),
      };
    },
  };
}

/**
 * `doc_id` 归一化：chunk id（`{doc_id}_{index:04d}_{hash8}`）→ 取 `doc_id` 前缀。
 * 只认 16 位十六进制前缀，其它形状原样返回（不猜、不猜错）。
 */
export function normalizeDocId(raw: string): string {
  const trimmed = raw.trim();
  const match = /^([0-9a-f]{16})(?:_|$)/.exec(trimmed.toLowerCase());
  return match?.[1] ?? trimmed;
}

/** 纯函数：一手材料 → 对外契约（单测直接断言它，不用起 sqlite / 向量库） */
export function summarizeDocument(docId: string, material: DocumentMaterial): DocumentSummary {
  const { history, chunks } = material;
  if (history === undefined && chunks.length === 0) {
    return { doc_id: docId, status: 'not_found', title: '', summary: '', tags: [] };
  }

  const ordered = [...chunks].sort(compareChunkOrder);
  const first = ordered[0];

  const title = firstChunkTitle(first) ?? fileTitle(history?.file_path) ?? docId;
  const summary = first === undefined ? '' : (asText(first.metadata['summary']) ?? '');

  const result: DocumentSummary = {
    doc_id: docId,
    status: 'ok',
    title,
    summary,
    tags: collectTags(ordered),
  };
  if (history !== undefined) {
    result.source_path = history.file_path;
    result.collection = history.collection;
    if (history.chunk_count !== null && history.chunk_count !== undefined) {
      result.chunk_count = history.chunk_count;
    }
    result.last_ingested_at = history.updated_at;
  }
  return result;
}

/** 块顺序：先按 `chunk_index`（C4 继承的），缺了退回 id 字典序（id 里含零填充的序号） */
function compareChunkOrder(a: DocumentChunkRow, b: DocumentChunkRow): number {
  const ai = a.metadata['chunk_index'];
  const bi = b.metadata['chunk_index'];
  if (typeof ai === 'number' && typeof bi === 'number' && ai !== bi) {
    return ai - bi;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 块的标题：`doc_title`（C6 挪走的文档级标题）优先，其次 chunk 级 `title` */
function firstChunkTitle(chunk: DocumentChunkRow | undefined): string | undefined {
  if (chunk === undefined) {
    return undefined;
  }
  return asText(chunk.metadata['doc_title']) ?? asText(chunk.metadata['title']);
}

/** 文件名去扩展名（`sample_documents/guide.md` → `guide`） */
function fileTitle(path: string | undefined): string | undefined {
  if (path === undefined || path.trim() === '') {
    return undefined;
  }
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** 合并各块 `tags_json`（C12 把数组压成了 JSON 字符串）：保序去重、最多 MAX_DOC_TAGS 个 */
function collectTags(chunks: readonly DocumentChunkRow[]): string[] {
  const tags: string[] = [];
  for (const chunk of chunks) {
    for (const tag of parseTags(chunk.metadata['tags_json'])) {
      if (!tags.includes(tag)) {
        tags.push(tag);
      }
      if (tags.length >= MAX_DOC_TAGS) {
        return tags;
      }
    }
  }
  return tags;
}

function parseTags(value: unknown): string[] {
  if (typeof value !== 'string') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      : [];
  } catch {
    return []; // 坏 JSON 不该让整个工具挂掉（宁可少 tags）
  }
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** 人类可读的 Markdown（与 structuredContent 同源） */
function buildMarkdown(summary: DocumentSummary): string {
  if (summary.status === 'not_found') {
    return [
      `# 文档摘要：\`${summary.doc_id}\``,
      '',
      `未找到该文档：\`${summary.doc_id}\`。`,
      '',
      '- 确认 doc_id（sha256(文件) 前 16 位）是否正确，或先摄取：`pnpm ingest --collection corpus --path <文件>`',
      '- 用 `list_collections` 看当前有哪些集合；`query_knowledge_hub` 的 citations 里也能拿到来源路径',
    ].join('\n');
  }

  const lines = [`# ${summary.title}`, '', `> doc_id：\`${summary.doc_id}\``, ''];
  lines.push(
    '## 摘要',
    '',
    summary.summary === '' ? '（无摘要：没有取到该文档的片段）' : summary.summary,
    '',
  );
  lines.push(
    '## 标签',
    '',
    summary.tags.length === 0 ? '（无）' : summary.tags.map((t) => `\`${t}\``).join('、'),
    '',
  );
  lines.push('## 元信息', '');
  if (summary.source_path !== undefined) {
    lines.push(`- 来源：\`${summary.source_path}\``);
  }
  if (summary.collection !== undefined) {
    lines.push(`- 集合：\`${summary.collection}\``);
  }
  if (summary.chunk_count !== undefined) {
    lines.push(`- 片段数：${summary.chunk_count}`);
  }
  if (summary.last_ingested_at !== undefined) {
    lines.push(`- 最近摄取：${summary.last_ingested_at}`);
  }
  return lines.join('\n');
}
