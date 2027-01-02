/**
 * TraceCollector（DEV_SPEC F1 的 `TraceCollector.collect` + F2 的 `write_trace`）
 *
 * 分工：`TraceContext` 只管「把阶段记在内存里」；Collector 管「**要不要**落盘、落到哪、
 * 失败了怎么办」。这样切换开关（`observability.trace_enabled`）不用动任何埋点代码。
 *
 * 三条硬规则（都有测试钉住）：
 *  1. **旁路，永不成为故障源**：`collect` 内部 catch 一切 → `logger.warn` → 返回 `false`。
 *     trace 写不进去，绝不能把用户的检索变成 `-32603` 错误。
 *  2. **自己补 `finish()`**：调用方漏了 `finish` 也能落盘（否则 `total_elapsed_ms` 永远是 null）。
 *  3. **`trace_enabled: false` → 一条都不写**，但 `TraceContext` 照常存在 ——
 *     MCP 响应还要给用户一个 `trace_id`（不落盘也能去日志里对它）。
 */
import type { Settings } from '@/core/settings';
import type { TraceContext, TraceDict } from '@/core/trace/trace_context';
import { appendJsonl } from '@/observability/jsonl';
import { getLogger, type Logger } from '@/observability/logger';

/** 真正落盘的地方（测试给内存实现，生产给文件） */
export interface TraceSink {
  write(record: TraceDict): Promise<void> | void;
}

export interface TraceCollector {
  /** 是否启用（= `observability.trace_enabled`）；禁用时 `collect` 直接返回 false */
  readonly enabled: boolean;
  /**
   * 收一条 trace：写了返回 `true`，没写（禁用 / 重复 / 写失败）返回 `false`。
   * **永不抛异常**（旁路原则）。
   */
  collect(trace: TraceContext): Promise<boolean>;
}

/** 只吃 `observability` 段的两个字段（同项目「工厂吃子配置段」的约定） */
export type TraceCollectorSettings = Pick<
  Settings['observability'],
  'trace_enabled' | 'trace_file'
>;

export interface TraceCollectorDeps {
  /** 默认按 `settings.trace_file` 造文件 sink */
  readonly sink?: TraceSink;
  readonly logger?: Logger;
}

/** 文件 sink：追加一行到 `trace_file`（父目录按需创建） */
export function createFileTraceSink(filePath: string): TraceSink {
  return {
    write: async (record) => {
      await appendJsonl(filePath, record);
    },
  };
}

export function createTraceCollector(
  settings: TraceCollectorSettings,
  deps: TraceCollectorDeps = {},
): TraceCollector {
  const enabled = settings.trace_enabled;
  const sink = deps.sink ?? createFileTraceSink(settings.trace_file);
  const logger = deps.logger ?? getLogger();
  // 幂等靠对象身份：同一个 TraceContext 只写一次（三个出口都调 collect 也不重复）
  const collected = new WeakSet<TraceContext>();

  return {
    enabled,
    collect: async (trace) => {
      if (!enabled) {
        return false;
      }
      if (collected.has(trace)) {
        return false;
      }
      collected.add(trace); // 先占位：并发两次 collect 也只写一次（失败也不重试，避免刷屏）
      trace.finish(); // 漏了 finish 也补上 → total_elapsed_ms 不会是 null
      try {
        await sink.write(trace.toDict());
        return true;
      } catch (error) {
        logger.warn('trace 落盘失败（已忽略，不影响主流程）', {
          trace_id: trace.traceId,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
  };
}
