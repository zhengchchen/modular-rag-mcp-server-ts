#!/usr/bin/env node
/**
 * 课 8 · Dashboard 启动脚本（DEV_SPEC G1 的 `scripts/start_dashboard.py` 的 TS 版）
 *
 * 用法：
 *   pnpm dashboard                                   # 默认 config/settings.yaml，127.0.0.1:8501
 *   pnpm dashboard --port 8600 --settings config/settings.ollama.yaml
 *   pnpm dashboard --help
 *
 * 两件事：起 HTTP 服务（API + 静态托管 `web/dist`）；日志写 **stderr**（全仓库同一条纪律）。
 *
 * 为什么只绑 `127.0.0.1`：这个面板能触发摄取 / 删除 / 评估（花钱、能动数据）。
 * 要暴露到局域网必须显式 `--host 0.0.0.0`（自己承担风险）。
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadSettings } from '@/core/settings';
import { createLocalBackend } from '@/dashboard/server/backend';
import { DEFAULT_HOST, DEFAULT_PORT, createDashboardServer } from '@/dashboard/server/server';
import { UploadService } from '@/dashboard/services/upload_service';

export const USAGE = `用法：pnpm dashboard [选项]

选项：
  --port <n>         监听端口（默认 ${DEFAULT_PORT}）
  --host <addr>      监听地址（默认 ${DEFAULT_HOST}，只允许本机访问）
  --settings <path>  配置文件（默认 config/settings.yaml，会自动合并同目录 *.local.yaml）
  --no-static        不托管 web/dist（前端用 vite dev server 时）
  --help             显示本帮助`;

export class DashboardUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DashboardUsageError';
  }
}

export interface ParsedDashboardArgs {
  readonly port: number;
  readonly host: string;
  readonly settingsPath: string;
  readonly serveStatic: boolean;
  readonly help: boolean;
}

export function parseDashboardArgs(argv: readonly string[]): ParsedDashboardArgs {
  let port = DEFAULT_PORT;
  let host = DEFAULT_HOST;
  let settingsPath = 'config/settings.yaml';
  let serveStatic = true;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--no-static':
        serveStatic = false;
        break;
      case '--port': {
        const value = argv[index + 1];
        index += 1;
        const parsed = Number(value);
        if (value === undefined || !Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
          throw new DashboardUsageError(`--port 需要一个 1~65535 的整数，收到：${String(value)}`);
        }
        port = parsed;
        break;
      }
      case '--host': {
        const value = argv[index + 1];
        index += 1;
        if (value === undefined || value.trim() === '') {
          throw new DashboardUsageError('--host 需要一个地址');
        }
        host = value.trim();
        break;
      }
      case '--settings': {
        const value = argv[index + 1];
        index += 1;
        if (value === undefined || value.trim() === '') {
          throw new DashboardUsageError('--settings 需要一个配置文件路径');
        }
        settingsPath = value.trim();
        break;
      }
      default:
        throw new DashboardUsageError(`不认识的参数：${String(arg)}`);
    }
  }

  return { port, host, settingsPath, serveStatic, help };
}

export interface DashboardCliDeps {
  /** 日志出口（默认 stderr；e2e 注入数组收集） */
  readonly writeError?: (line: string) => void;
}

/** 默认静态目录：`web/dist`（`pnpm --dir web build` 的产物） */
export const DEFAULT_STATIC_DIR = resolve('web', 'dist');

/**
 * 起 Dashboard（返回退出码，不自己 `process.exit`）。
 * 退出码：0 正常（含 --help）/ 2 参数或配置错 / 1 端口被占用等启动失败。
 */
export async function runDashboardCli(
  argv: readonly string[],
  deps: DashboardCliDeps = {},
): Promise<number> {
  const writeError = deps.writeError ?? ((line: string) => console.error(line));

  let args: ParsedDashboardArgs;
  try {
    args = parseDashboardArgs(argv);
  } catch (error) {
    writeError(error instanceof Error ? error.message : String(error));
    writeError(USAGE);
    return 2;
  }
  if (args.help) {
    writeError(USAGE);
    return 0;
  }

  let settings;
  try {
    settings = loadSettings(args.settingsPath);
  } catch (error) {
    writeError(error instanceof Error ? error.message : String(error));
    return 2;
  }

  const staticDir =
    args.serveStatic && existsSync(DEFAULT_STATIC_DIR) ? DEFAULT_STATIC_DIR : undefined;
  // 课 8 切片 10：浏览器上传的落盘目录来自配置（`ingestion.paths.uploads_dir`）
  const uploads = new UploadService({ dir: settings.ingestion.paths.uploads_dir });
  const server = createDashboardServer(createLocalBackend({ settings }), {
    ...(staticDir === undefined ? {} : { staticDir }),
    uploads,
  });

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(args.port, args.host, () => {
        server.removeListener('error', rejectListen);
        resolveListen();
      });
    });
  } catch (error) {
    writeError(`Dashboard 启动失败：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  writeError(`Dashboard 已启动：http://${args.host}:${args.port}`);
  writeError(`  配置：${args.settingsPath}`);
  writeError(
    staticDir === undefined
      ? '  前端：未找到 web/dist（开发模式请另开 `pnpm --dir web dev`，它会把 /api 代理到本服务）'
      : `  前端：${staticDir}`,
  );
  writeError(`  trace：${settings.observability.trace_file}`);
  return 0;
}

// 被直接执行时才启动（被 import 时不执行 —— 同其它 CLI 的做法）
const invokedPath = process.argv[1] === undefined ? '' : pathToFileURL(process.argv[1]).href;
if (import.meta.url === invokedPath) {
  void runDashboardCli(process.argv.slice(2)).then((code) => {
    if (code !== 0) {
      process.exitCode = code;
    }
  });
}

