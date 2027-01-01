#!/usr/bin/env node
/**
 * C15 · 摄取脚本（DEV_SPEC C15 / 行 2655-2661）
 *
 * 用法：
 *   pnpm ingest --collection docs --path docs/                  # 目录（递归，只挑支持的类型）
 *   pnpm ingest --collection docs --path a.md --path b.pdf      # 可重复传
 *   pnpm ingest --collection docs --path docs/ --force          # 忽略幂等历史重跑
 *   pnpm ingest --help
 *   pnpm ingest --settings /tmp/settings.yaml ...               # 换一份配置（默认 config/settings.yaml）
 *
 * 两个设计点：
 *  1. **逻辑全在 `runIngestCli(argv, deps)` 里**，底部才判断「是不是被直接执行」。
 *     这样 e2e 能 import 它、注入 Fake embedding / 内存向量库（不联网、不写 `data/`），
 *     同时又不影响命令行真跑。
 *  2. **退出码有语义**：0 全成功 / 1 有文件失败（继续处理其余文件）/ 2 参数或配置错。
 *     批量摄取要「坏一个不影响其余」，所以文件级失败是 continue + 计数，不是 throw。
 */
import { readdir, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadSettings, type Settings } from '@/core/settings';
import {
  IngestionError,
  createIngestionPipeline,
  type IngestionPipeline,
  type IngestionResult,
} from '@/ingestion/pipeline';
import { supportedExtensions } from '@/libs/loader/loader_factory';

export const USAGE = `用法：pnpm ingest --collection <集合> --path <文件或目录> [选项]

选项：
  --collection <name>   目标集合（默认 default）
  --path <path>         要摄取的文件或目录（可重复；目录会递归并只挑支持的扩展名）
  --force               忽略幂等历史，强制重新摄取
  --settings <path>     配置文件（默认 config/settings.yaml，会自动合并同目录 *.local.yaml）
  --help                显示本帮助

支持的文件类型：${supportedExtensions().join(', ')}`;

/** 参数写错（退出码 2），与「运行期失败」（退出码 1）区分开 */
export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export interface ParsedIngestArgs {
  readonly collection: string;
  readonly paths: readonly string[];
  readonly force: boolean;
  readonly settingsPath: string;
  readonly help: boolean;
}

export interface IngestCliDeps {
  /** 造管线（e2e 注入 Fake embedding / 内存向量库；默认按 settings 造真的） */
  readonly createPipeline?: (settings: Settings) => Promise<IngestionPipeline>;
  /** 正常输出（默认 console.log） */
  readonly write?: (line: string) => void;
  /** 错误输出（默认 console.error；注意不能污染 MCP 的 stdout，这里是独立 CLI） */
  readonly writeError?: (line: string) => void;
}

/** 解析 argv（不碰磁盘）：未知参数 / 缺值 / 无 --path 都抛 CliUsageError */
export function parseIngestArgs(argv: readonly string[]): ParsedIngestArgs {
  let collection = 'default';
  let settingsPath = 'config/settings.yaml';
  let force = false;
  let help = false;
  const paths: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--force':
        force = true;
        break;
      case '--collection':
        collection = requireValue(argv, index, '--collection');
        index += 1;
        break;
      case '--path':
        paths.push(requireValue(argv, index, '--path'));
        index += 1;
        break;
      case '--settings':
        settingsPath = requireValue(argv, index, '--settings');
        index += 1;
        break;
      default:
        throw new CliUsageError(`未知参数：${String(arg)}`);
    }
  }

  if (!help && paths.length === 0) {
    throw new CliUsageError('缺少 --path（要摄取哪个文件或目录？）');
  }

  return { collection, paths, force, settingsPath, help };
}

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new CliUsageError(`${flag} 后面要跟一个值`);
  }
  return value;
}

/**
 * 把 `--path` 展开成待处理文件列表。
 * - 目录：递归、按字典序、只保留 loader 支持的扩展名（避免把 .DS_Store 之类交给 loader 报错）；
 * - 文件：**原样保留**（哪怕是未知扩展名 —— 让 pipeline 抛出带「已支持列表」的明确错误）。
 */
export async function collectFiles(paths: readonly string[]): Promise<string[]> {
  const collected: string[] = [];
  for (const path of paths) {
    const info = await stat(path);
    if (info.isDirectory()) {
      collected.push(...(await walkSupportedFiles(path)));
    } else {
      collected.push(path);
    }
  }
  return collected;
}

async function walkSupportedFiles(dir: string): Promise<string[]> {
  const supported = new Set(supportedExtensions());
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkSupportedFiles(full)));
      continue;
    }
    if (entry.isFile() && supported.has(extname(entry.name).toLowerCase())) {
      files.push(full);
    }
  }
  return files;
}

/** 每个文件的摘要行（JSON Lines，方便 `| jq`，将来也能直接喂 Dashboard） */
export function summaryLine(result: IngestionResult): string {
  return JSON.stringify({
    status: result.status,
    collection: result.collection,
    file_path: result.file_path,
    chunk_count: result.chunk_count,
    vector_count: result.vector_count,
    bm25_term_count: result.bm25_term_count,
    image_count: result.image_count,
    duration_ms: result.duration_ms,
  });
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * CLI 主函数（返回退出码，不自己调 process.exit —— 好测）。
 * 退出码：0 全成功 / 1 有文件失败 / 2 参数或配置错。
 */
export async function runIngestCli(argv: readonly string[], deps: IngestCliDeps = {}): Promise<number> {
  const write = deps.write ?? ((line: string) => console.log(line));
  const writeError = deps.writeError ?? ((line: string) => console.error(line));

  let args: ParsedIngestArgs;
  try {
    args = parseIngestArgs(argv);
  } catch (error) {
    writeError(reasonOf(error));
    writeError(USAGE);
    return 2;
  }
  if (args.help) {
    write(USAGE);
    return 0;
  }

  let settings: Settings;
  try {
    settings = loadSettings(args.settingsPath);
  } catch (error) {
    writeError(`配置读不了：${reasonOf(error)}`);
    return 2;
  }

  let files: string[];
  try {
    files = await collectFiles(args.paths);
  } catch (error) {
    writeError(`路径读不了：${reasonOf(error)}`);
    return 2;
  }
  if (files.length === 0) {
    writeError('没有找到可摄取的文件');
    return 0;
  }

  const pipeline = await (deps.createPipeline ?? ((loaded: Settings) => createIngestionPipeline(loaded)))(
    settings,
  );

  let failed = 0;
  let succeeded = 0;
  let skipped = 0;

  try {
    for (const file of files) {
      try {
        const result = await pipeline.ingest({
          path: file,
          collection: args.collection,
          force: args.force,
        });
        if (result.status === 'skipped') {
          skipped += 1;
        } else {
          succeeded += 1;
        }
        write(summaryLine(result));
      } catch (error) {
        failed += 1;
        // IngestionError 自带 stage：排障第一眼就看它
        const stage = error instanceof IngestionError ? `（阶段 ${error.stage}）` : '';
        writeError(`失败${stage}：${file} → ${reasonOf(error)}`);
      }
    }
  } finally {
    pipeline.close();
  }

  writeError(`完成：成功 ${succeeded} / 跳过 ${skipped} / 失败 ${failed}`);
  return failed === 0 ? 0 : 1;
}

/** 只有被直接执行时才跑（被 import 时不触发副作用） */
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  process.exitCode = await runIngestCli(process.argv.slice(2));
}
