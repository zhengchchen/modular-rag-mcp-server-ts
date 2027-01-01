/**
 * TraceContext · **最小兼容层**（DEV_SPEC C5 / 行 2454、2477）
 *
 * 为什么课 3 就要有它：C5 的 `transform(chunks, trace)` 签名要收一个 trace，
 * 而「完整的 Trace 系统」（采集器、落盘 traces.jsonl、检索链路埋点、Dashboard 展示）
 * 属于阶段 F（课 5）。所以这里只做**最小可用**：能给阶段计时、能序列化成 JSON，
 * 接口先定下来，课 5 只换实现不换调用方。
 *
 * 和 Python 原版的差别：原版用 dataclass + 显式 trace_id / trace_type 字符串，
 * TS 版把它写成一个类，`measure()` 顺手把「计时 + 异常留痕 + 原样抛出」包好 ——
 * 因为 pipeline 里每个阶段都要写这三行，包成一处最不容易漏。
 */
import { randomUUID } from 'node:crypto';

/** 三种 trace 类型（对应三条链路：摄取 / 检索 / 评估） */
export type TraceType = 'ingestion' | 'query' | 'evaluation';

/** 一个阶段的记录（输出字段用 snake_case，和 traces.jsonl / spec 对齐） */
export interface TraceStage {
  stage: string;
  /** 耗时毫秒；调用方没测就给 0（不编造） */
  duration_ms: number;
  /** 阶段附加信息（chunk 数、批次、命中的 id ...） */
  data?: Record<string, unknown>;
  /** 该阶段失败时的错误消息（失败也要留痕，否则排障时 trace 是空的） */
  error?: string;
}

/** `toDict()` 的产物：可直接 JSON.stringify 写进 traces.jsonl */
export interface TraceDict {
  trace_id: string;
  trace_type: TraceType;
  created_at: string;
  finished_at: string | null;
  stages: TraceStage[];
}

export interface TraceContextOptions {
  traceType?: TraceType;
  /** 只在测试里显式给；生产一律 uuid */
  traceId?: string;
}

export interface RecordStageOptions {
  data?: Record<string, unknown>;
  durationMs?: number;
  error?: string;
}

export class TraceContext {
  readonly traceId: string;
  readonly traceType: TraceType;
  readonly createdAt: string;

  private readonly stageRecords: TraceStage[] = [];
  private finishedAt: string | null = null;

  constructor(options: TraceContextOptions = {}) {
    this.traceId = options.traceId ?? randomUUID();
    this.traceType = options.traceType ?? 'ingestion';
    this.createdAt = new Date().toISOString();
  }

  /** 记录一个阶段（耗时由调用方测好传进来；不传记 0） */
  recordStage(stage: string, options: RecordStageOptions = {}): void {
    const record: TraceStage = { stage, duration_ms: options.durationMs ?? 0 };
    if (options.data !== undefined) {
      record.data = { ...options.data };
    }
    if (options.error !== undefined) {
      record.error = options.error;
    }
    this.stageRecords.push(record);
  }

  /**
   * 跑一段活并计时（pipeline 每个阶段用它）：
   * 成功 → 记耗时；失败 → 记耗时 + error 消息，然后**原样抛出**（不吞异常）。
   */
  async measure<T>(
    stage: string,
    fn: () => Promise<T> | T,
    data?: Record<string, unknown>,
  ): Promise<T> {
    const startedAt = Date.now();
    try {
      const result = await fn();
      this.recordStage(stage, { durationMs: Date.now() - startedAt, data });
      return result;
    } catch (error) {
      this.recordStage(stage, {
        durationMs: Date.now() - startedAt,
        data,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /** 收尾：填 finished_at。幂等（第二次不覆盖第一次，否则耗时会被截短） */
  finish(): void {
    this.finishedAt ??= new Date().toISOString();
  }

  /** 导出为纯数据（深拷贝一层：调用方改了不影响 trace 自身） */
  toDict(): TraceDict {
    return {
      trace_id: this.traceId,
      trace_type: this.traceType,
      created_at: this.createdAt,
      finished_at: this.finishedAt,
      stages: this.stageRecords.map((record) => ({
        ...record,
        ...(record.data !== undefined ? { data: { ...record.data } } : {}),
      })),
    };
  }
}
