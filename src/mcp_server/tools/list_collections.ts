/**
 * MCP Tool：list_collections（DEV_SPEC E4）
 *
 * 课 1 的占位实现返回空数组；课 5 切片 2 换成**真数据源**：
 *
 *   摄取历史（sqlite `ingestion_history`）→ `listCollectionStats()` 按集合聚合
 *     → Markdown（人读）+ `structuredContent.collections`（Client 解析）
 *
 * 为什么拿「摄取历史」当集合注册表（面试可讲）：
 *  - **它就是唯一知道全貌的地方**：集合名、成功摄取了几篇、切出多少片段、最后一次什么时候
 *    —— 这些统计只有 `ingestion_history` 有（LanceDB 只有表名，BM25 只有倒排）；
 *  - 课 3 的主键是 `(file_hash, collection)` → 天然按集合可分组，**不需要再造一个集合表**；
 *  - 代价（写在明处）：如果只删了 sqlite 而保留 LanceDB/BM25 索引，集合会「隐身」。
 *    真出现这个场景，再补「扫 `bm25_dir/*.json`」的兜底来源 —— 别提前造复杂度。
 *
 * 依赖可注入（`deps.listStats`）：单测塞假数据就能覆盖「有集合 / 空 / 抛错」三条路径，
 * 不用往真库里写测试数据。
 */
import { z } from 'zod';

import { createLazyProvider } from '@/core/lazy';
import { loadSettings } from '@/core/settings';
import { SQLiteIntegrityChecker, type CollectionStatsRow } from '@/libs/loader/file_integrity';
import {
  JSON_RPC_ERROR_CODES,
  ProtocolError,
  type ToolDefinition,
} from '@/mcp_server/protocol_handler';

/** 无入参：给个空对象 schema，客户端传 {} 或不传都能过校验 */
export const ListCollectionsInputSchema = z.object({});

/** 一个集合（对外契约；字段名用 snake_case，与 citations / 配置保持一致） */
export interface CollectionInfo {
  name: string;
  /** 成功摄取的文件数 */
  document_count: number;
  /** 这些文件切出的片段数之和 */
  chunk_count: number;
  /** 最近一次摄取时间（ISO 字符串）；历史里没有就不带（不编造） */
  last_ingested_at?: string;
}

export interface ListCollectionsDeps {
  /** 集合聚合数据源（默认：读 `settings.ingestion.paths.integrity_db` 的 sqlite） */
  readonly listStats?: () => Promise<CollectionStatsRow[]>;
  /** 配置路径（只有用默认数据源时才有意义） */
  readonly settingsPath?: string;
}

/** 默认数据源：懒加载 + 缓存那个 sqlite 连接（每次 `tools/call` 不重建） */
function defaultListStats(settingsPath: string): () => Promise<CollectionStatsRow[]> {
  const getChecker = createLazyProvider(() => {
    const settings = loadSettings(settingsPath);
    return new SQLiteIntegrityChecker({
      dbPath: settings.ingestion.paths?.integrity_db ?? 'data/db/ingestion_history.db',
    });
  });

  return async () => await (await getChecker()).listCollectionStats();
}

export function createListCollectionsTool(
  deps: ListCollectionsDeps = {},
): ToolDefinition<typeof ListCollectionsInputSchema> {
  const listStats = deps.listStats ?? defaultListStats(deps.settingsPath ?? 'config/settings.yaml');

  return {
    name: 'list_collections',
    description: '列出知识库中可用的文档集合（名称、文档数、片段数、最近摄取时间）。',
    inputSchema: ListCollectionsInputSchema,
    handler: async () => {
      let collections: CollectionInfo[];
      try {
        collections = (await listStats()).map(toCollectionInfo);
      } catch (error) {
        throw new ProtocolError(
          JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
          `列举集合失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }

      return {
        content: [{ type: 'text', text: buildMarkdown(collections) }],
        structuredContent: { collections: [...collections] },
      };
    },
  };
}

/** 行 → 对外契约（可选字段「没有就不带」，避免 undefined 进 JSON） */
function toCollectionInfo(row: CollectionStatsRow): CollectionInfo {
  const info: CollectionInfo = {
    name: row.collection,
    document_count: row.document_count,
    chunk_count: row.chunk_count,
  };
  return row.last_updated_at === undefined
    ? info
    : { ...info, last_ingested_at: row.last_updated_at };
}

/** 人类可读的 Markdown（与 structuredContent 同源，数字不会两处不一致） */
function buildMarkdown(collections: readonly CollectionInfo[]): string {
  if (collections.length === 0) {
    return [
      '# 知识库集合',
      '',
      '当前没有任何集合：知识库为空（尚未执行 Ingestion 摄取）。',
      '',
      '- 先摄取文档：`pnpm ingest --collection corpus --path <文件或目录>`',
    ].join('\n');
  }

  const lines = ['# 知识库集合', '', `共 ${collections.length} 个集合：`, ''];
  for (const c of collections) {
    const when = c.last_ingested_at === undefined ? '' : `，最近摄取 ${c.last_ingested_at}`;
    lines.push(`- **${c.name}**：${c.document_count} 篇文档 / ${c.chunk_count} 个片段${when}`);
  }
  return lines.join('\n');
}
