/**
 * collection 名字校验（C11 / C13 共用）
 *
 * 为什么需要它：`collection` 会被**拼进文件路径**
 *   - C11：`{bm25_dir}/{collection}.json`
 *   - C13：`{images_dir}/{collection}/{image_id}.png`
 * 而它来自用户输入（`scripts/ingest --collection` / MCP 工具参数）。
 * 不校验的话 `--collection ../../etc` 就成了任意路径写文件。
 *
 * 规则故意保守：只允许 `[A-Za-z0-9._-]`，且不许以 `.` 开头、不许含 `..`。
 * 中文集合名暂不支持（路径/表名/JSON 文件名三处都更安全；将来要支持再放开白名单）。
 */
import { LibsError } from '@/libs/errors';

/** 合法 collection 名：字母数字开头，其余为字母数字 . _ - */
export const COLLECTION_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * 校验并原样返回 collection 名。
 * @throws LibsError 名字非法（空 / 含路径分隔符 / 以 `.` 开头 / 含 `..`）
 */
export function assertCollectionName(name: string): string {
  if (typeof name !== 'string' || name.trim() !== name || name === '') {
    throw new LibsError(`collection 名不能为空或带首尾空格：${JSON.stringify(name)}`);
  }
  if (name.includes('..') || !COLLECTION_NAME_RE.test(name)) {
    throw new LibsError(
      `collection 名不合法："${name}"；只允许字母数字与 . _ -（首字符不能是 . 或 _），不要带路径分隔符`,
    );
  }
  return name;
}
