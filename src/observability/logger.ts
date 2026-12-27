/**
 * 结构化日志（对应 DEV_SPEC A3 的 logger 占位；F 阶段再扩展为完整 JSON Lines）
 *
 * 关键约定：**日志一律写 stderr**，stdout 只留给 MCP 的 JSON-RPC 消息（见课 1）。
 * 现在就用 JSON Lines 形态，后面 Dashboard / Trace 可以直接复用同一套格式。
 */
export type LogLevel = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
};

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export function getLogger(level: LogLevel = 'INFO'): Logger {
  const minWeight = LEVEL_WEIGHT[level];

  const write = (logLevel: LogLevel, message: string, meta?: Record<string, unknown>): void => {
    if (LEVEL_WEIGHT[logLevel] < minWeight) return;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level: logLevel,
      message,
      ...meta,
    });
    process.stderr.write(`${line}\n`);
  };

  return {
    debug: (message, meta) => write('DEBUG', message, meta),
    info: (message, meta) => write('INFO', message, meta),
    warn: (message, meta) => write('WARNING', message, meta),
    error: (message, meta) => write('ERROR', message, meta),
  };
}
