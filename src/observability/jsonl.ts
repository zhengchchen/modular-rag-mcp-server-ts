/**
 * JSON Lines 追加写（课 6 F2 / DEV_SPEC F2 的 `write_trace`）
 *
 * 一行一个 JSON 对象，**只追加不覆盖**。为什么用 jsonl 而不是 sqlite / JSON 数组：
 *  - **append-only 抗崩**：进程半路挂掉，最坏丢最后一行，前面读到的都是完整记录
 *    （JSON 数组要么整体重写，要么半截非法）；
 *  - **人可读可 grep**：`tail -f logs/traces.jsonl | jq '.stages[]'` 是最轻的排障手段；
 *  - **零依赖**：课 8 的 Dashboard 直接按行读，不需要数据库服务（同 spec 3.4.3 的选型理由）。
 * 代价：文件会一直长 —— v1 不做轮转，已写进 `docs/lessons/lesson-06.md` 的「已知上限」。
 *
 * 这一层只管「把一行写下去」，**写失败照原样抛**（吞错 + 降级是 collector 的职责）。
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

/** 追加一行 JSON。父目录不存在时自动创建（`logs/` 是 gitignore 的运行时目录）。 */
export async function appendJsonl(filePath: string, record: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  // JSON.stringify 对 undefined 返回 undefined（不是字符串）→ 兜成 "null" 保证仍是合法 JSON
  const line = JSON.stringify(record) ?? 'null';
  await appendFile(filePath, `${line}\n`, 'utf8');
}
