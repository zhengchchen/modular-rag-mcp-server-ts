/**
 * LLM 输出的小工具：从「模型说的话」里抠出 JSON 主体 + 压一行做错误预览。
 *
 * 为什么抽成公共模块：所有「要 LLM 吐 JSON」的地方都有同样的两个麻烦 ——
 *  1. 模型爱把 JSON 包在 ```json 围栏里，或者在前后加一句解释；
 *  2. 解析失败时错误消息要带上原文片段，但整段贴进去会把日志冲爆。
 * 课 2 的 LLMReranker 先写了一份，课 3 的 MetadataEnricher（以及课 6 的 LLM-as-judge）
 * 都要用 —— 所以搬到这里，避免第二份拷贝开始漂移。
 * （`llm_reranker.ts` 仍然 re-export `extractJsonBody`，老的导入路径不用改。）
 */

/** 从 LLM 回答里抠出 JSON 主体：剥 markdown 围栏，再取第一个 `{`/`[` 到最后一个 `}`/`]` */
export function extractJsonBody(content: string): string {
  const trimmed = content.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const body = (fenced?.[1] ?? trimmed).trim();

  const starts = [body.indexOf('{'), body.indexOf('[')].filter((index) => index !== -1);
  if (starts.length === 0) {
    return body;
  }
  const start = Math.min(...starts);
  const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
  return end > start ? body.slice(start, end + 1) : body;
}

/** 一行 & 截断的原文预览（错误消息里用，别把整段回答打进日志） */
export function preview(content: string, maxChars = 200): string {
  const oneLine = content.replace(/\s+/g, ' ').trim();
  return oneLine.length > maxChars ? `${oneLine.slice(0, maxChars)}…` : oneLine;
}
