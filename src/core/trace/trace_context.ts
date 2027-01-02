/**
 * TraceContext · 追踪上下文（DEV_SPEC F1 / 3.4.2）
 *
 * 课 3 先做了「最小兼容层」（`recordStage` / `measure` / `toDict`）—— 那时只有 C5 的
 * `transform(chunks, trace)` 需要一个 trace 参数。课 6（spec 阶段 F）把它补成真的：
 *
 *  1. `elapsedMs(stage?)` / `toDict().total_elapsed_ms`：总算得清「这次一共多久」；
 *  2. `summarize()`：按阶段名聚合（次数 / 合计 / 最大）→「哪一段最慢」一眼可见；
 *  3. **父子 span**：每个阶段带 `span_id` / `parent_span_id` / `depth` / `started_ms`，
 *     于是「两路并行召回」在瀑布图上能画成两条**并排**的条，而不是两条先后相接的条。
 *
 * ── 为什么父子关系用 `AsyncLocalStorage`，而不是实例里的一个数组当栈 ──────────
 * 栈是「全局单点」的：`hybrid.recall` 里 dense / sparse 是 `Promise.allSettled` 并行跑的，
 * 两条异步流会**交错**压栈 —— dense 压栈后 await，sparse 这时压栈，它的 `parent` 就被
 * 认成了 dense 的 span（错）。ALS 把「当前活跃 span」挂在**异步上下文**上，`await` 之后
 * 还能找回自己那条流，并行天然安全。这正是 OpenTelemetry JS 关联 span 的做法。
 * 代价：多一个内置模块（`node:async_hooks`，零依赖）+ 必须有一条「并行不串味」的测试钉住。
 *
 * `measure()` 的**签名没变**（课 3/4 的 20 多个调用方一行都不用改），父子关系是自动得出的。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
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
  /** 本 span 的唯一 id（同一 trace 内不重复） */
  span_id: string;
  /** 父 span；顶层阶段为 null。并行的两条流各自指向自己的父（ALS 保证） */
  parent_span_id: string | null;
  /** 树深度：顶层 0，子层 +1（渲染缩进用） */
  depth: number;
  /** 相对 trace 起点的偏移毫秒（画瀑布图要知道「什么时候开始」，只有 measure 知道） */
  started_ms?: number;
}

/** `toDict()` 的产物：可直接 JSON.stringify 写进 traces.jsonl */
export interface TraceDict {
  trace_id: string;
  trace_type: TraceType;
  created_at: string;
  finished_at: string | null;
  /** 端到端总耗时；**没 finish 就是 null**（不编造一个「到此刻为止」的假总数） */
  total_elapsed_ms: number | null;
  /**
   * 这条 trace 的「是什么」（课 8 新增，**可选**）：
   *  - query：`{ query, collection, top_k, rerank_backend }`
   *  - ingestion：`{ file_path, collection }`
   *  - evaluation：`{ collection, test_set, case_count, metrics, verdict }`
   *
   * 为什么需要它：Dashboard 的两个列表页要显示「是哪次问句 / 哪个文件」，
   * 而 stage data 里只有计数（`id_count` / `filtered`）—— 靠翻 stage 反推太脆。
   * 为什么不填就**没有这个键**：课 6 那批 trace 的 JSON 形状保持不变（老断言全部安全）。
   */
  meta?: Record<string, unknown>;
  stages: TraceStage[];
}

/** 按阶段名聚合的耗时小结（`summarize()` 的元素，按 total_ms 降序） */
export interface StageSummary {
  stage: string;
  /** 同名阶段出现次数（分批 / 逐条会重复出现） */
  count: number;
  total_ms: number;
  max_ms: number;
}

export interface TraceContextOptions {
  traceType?: TraceType;
  /** 只在测试里显式给；生产一律 uuid */
  traceId?: string;
  /** 课 8 · 「这条 trace 是什么」（query 文本 / 文件路径 / 评估指标） */
  meta?: Record<string, unknown>;
}

export interface RecordStageOptions {
  data?: Record<string, unknown>;
  durationMs?: number;
  error?: string;
  /** 相对 trace 起点的偏移毫秒（`measure` 会自动算；手工记录可不给） */
  startedMs?: number;
}

/**
 * `measure` 的第三参也可以是函数：**拿结果算 data**。
 * 为什么需要：像「融合后剩几条 / 过滤后剩几条」这种数字，跑完才知道；
 * 提前写死只能写成静态常量（那是假的）。抛错时不调用它（没有结果可算）。
 */
export type StageDataBuilder<T> = (result: T) => Record<string, unknown>;

/** 挂在异步上下文上的「当前活跃 span」 */
interface ActiveSpan {
  readonly spanId: string;
  readonly depth: number;
}

export class TraceContext {
  readonly traceId: string;
  readonly traceType: TraceType;
  readonly createdAt: string;

  private readonly createdAtMs: number;
  private readonly stageRecords: TraceStage[] = [];
  /** 当前活跃 span（异步上下文）：measure 嵌套时自动成为父子关系，并行安全 */
  private readonly spanStorage = new AsyncLocalStorage<ActiveSpan>();
  private finishedAtMs: number | null = null;
  private spanSeq = 0;
  /** 课 8 · undefined = 没设过（`toDict()` 里连键都没有，老 trace 形状不变） */
  private metaRecord: Record<string, unknown> | undefined;

  constructor(options: TraceContextOptions = {}) {
    this.traceId = options.traceId ?? randomUUID();
    this.traceType = options.traceType ?? 'ingestion';
    this.createdAtMs = Date.now();
    this.createdAt = new Date(this.createdAtMs).toISOString();
    if (options.meta !== undefined) {
      this.metaRecord = { ...options.meta };
    }
  }

  /**
   * 课 8 · 补/改 meta（**浅合并**）。
   * 允许在跑完之后调用 —— 评估的指标、命中数这类值跑完才知道（同 `measure` 的「结果驱动 data」）。
   */
  setMeta(patch: Record<string, unknown>): void {
    this.metaRecord = { ...this.metaRecord, ...patch };
  }

  /** 记录一个阶段（耗时由调用方测好传进来；不传记 0） */
  recordStage(stage: string, options: RecordStageOptions = {}): void {
    const parent = this.spanStorage.getStore();
    const record: TraceStage = {
      stage,
      duration_ms: options.durationMs ?? 0,
      span_id: this.nextSpanId(),
      // 手工埋点也认当前活跃 span：measure 里 recordStage 会自动成为子 span
      parent_span_id: parent?.spanId ?? null,
      depth: parent === undefined ? 0 : parent.depth + 1,
    };
    if (options.startedMs !== undefined) {
      record.started_ms = options.startedMs;
    }
    if (options.data !== undefined) {
      record.data = { ...options.data };
    }
    if (options.error !== undefined) {
      record.error = options.error;
    }
    this.stageRecords.push(record);
  }

  /**
   * 跑一段活并计时（pipeline / 检索链路每个阶段用它）：
   * 成功 → 记耗时；失败 → 记耗时 + error 消息，然后**原样抛出**（不吞异常）。
   *
   * 本方法内部把这一层 span 放进 `AsyncLocalStorage`：`fn` 里再调用 `measure`
   * 会自动认它当父（`parent_span_id`）。**并行安全**：两条并发流各自拿到自己的父。
   */
  async measure<T>(
    stage: string,
    fn: () => Promise<T> | T,
    data?: Record<string, unknown> | StageDataBuilder<T>,
  ): Promise<T> {
    const parent = this.spanStorage.getStore();
    const spanId = this.nextSpanId();
    const depth = parent === undefined ? 0 : parent.depth + 1;
    const parentSpanId = parent?.spanId ?? null;
    const startedAt = Date.now();
    const staticData = typeof data === 'function' ? undefined : data;
    const builder = typeof data === 'function' ? data : undefined;
    const base = {
      stage,
      spanId,
      parentSpanId,
      depth,
      startedAt,
      ...(staticData === undefined ? {} : { data: staticData }),
    };

    try {
      const result = await this.spanStorage.run({ spanId, depth }, async () => await fn());
      // data 给的是函数时就地算（候选数 / 过滤后条数这类只能事后才知道）
      const resolved = builder === undefined ? staticData : builder(result);
      this.pushMeasured(resolved === undefined ? base : { ...base, data: resolved }, Date.now() - startedAt);
      return result;
    } catch (error) {
      // 抛错时没有结果可算 → 只留静态 data（函数式 data 放弃，不留半截数据）
      this.pushMeasured(base, Date.now() - startedAt, error);
      throw error;
    }
  }

  /** 总耗时（无参）或某阶段同名耗时之和（有参）；阶段不存在 → undefined */
  elapsedMs(stageName?: string): number | undefined {
    if (stageName === undefined) {
      return Math.max(0, (this.finishedAtMs ?? Date.now()) - this.createdAtMs);
    }
    const matches = this.stageRecords.filter((record) => record.stage === stageName);
    if (matches.length === 0) {
      return undefined;
    }
    return matches.reduce((total, record) => total + record.duration_ms, 0);
  }

  /**
   * 按阶段名聚合的耗时小结（按 total_ms 降序；合计相同按 stage 名定序保证确定性）。
   * 「哪一段最慢」是排障的第一个问题，这条方法直接给答案。
   */
  summarize(): StageSummary[] {
    const buckets = new Map<string, StageSummary>();
    for (const record of this.stageRecords) {
      const existing = buckets.get(record.stage);
      if (existing === undefined) {
        buckets.set(record.stage, {
          stage: record.stage,
          count: 1,
          total_ms: record.duration_ms,
          max_ms: record.duration_ms,
        });
        continue;
      }
      existing.count += 1;
      existing.total_ms += record.duration_ms;
      existing.max_ms = Math.max(existing.max_ms, record.duration_ms);
    }
    return [...buckets.values()].sort(
      (a, b) => b.total_ms - a.total_ms || a.stage.localeCompare(b.stage),
    );
  }

  /** 收尾：填 finished_at。幂等（第二次不覆盖第一次，否则耗时会被截短） */
  finish(): void {
    this.finishedAtMs ??= Date.now();
  }

  /** 导出为纯数据（深拷贝一层：调用方改了不影响 trace 自身） */
  toDict(): TraceDict {
    return {
      trace_id: this.traceId,
      trace_type: this.traceType,
      created_at: this.createdAt,
      finished_at: this.finishedAtMs === null ? null : new Date(this.finishedAtMs).toISOString(),
      total_elapsed_ms:
        this.finishedAtMs === null ? null : Math.max(0, this.finishedAtMs - this.createdAtMs),
      ...(this.metaRecord === undefined ? {} : { meta: { ...this.metaRecord } }),
      stages: this.stageRecords.map((record) => ({
        ...record,
        ...(record.data !== undefined ? { data: { ...record.data } } : {}),
      })),
    };
  }

  // -------------------------------------------------------------------------

  private nextSpanId(): string {
    this.spanSeq += 1;
    return `sp-${this.spanSeq}`;
  }

  /** `measure` 用：把「完成后的阶段」写成一条记录（耗时由 measure 自己算好了） */
  private pushMeasured(
    base: {
      stage: string;
      spanId: string;
      parentSpanId: string | null;
      depth: number;
      startedAt: number;
      data?: Record<string, unknown>;
    },
    durationMs: number,
    error?: unknown,
  ): void {
    const record: TraceStage = {
      stage: base.stage,
      duration_ms: durationMs,
      span_id: base.spanId,
      parent_span_id: base.parentSpanId,
      depth: base.depth,
      started_ms: base.startedAt - this.createdAtMs,
    };
    if (base.data !== undefined) {
      record.data = { ...base.data };
    }
    if (error !== undefined) {
      record.error = error instanceof Error ? error.message : String(error);
    }
    this.stageRecords.push(record);
  }
}
