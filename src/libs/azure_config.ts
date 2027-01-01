/**
 * Azure 三类配置（LLM / Embedding / 以后的 Vision LLM）共用同一组必填字段检查。
 *
 * 为什么单独一个文件：Azure 的「多要求三个字段」是**平台特性**，不是某个组件的特性。
 * 放在这里，azure_llm.ts / azure_embedding.ts 都只写一行调用，规则只有一份。
 */
export interface AzureRequiredConfig {
  readonly api_key?: string;
  readonly endpoint?: string;
  readonly api_version?: string;
}

/** 返回缺失/为空的必填字段名（保持固定顺序，便于测试断言与报错稳定） */
export function missingAzureFields(cfg: AzureRequiredConfig): string[] {
  const missing: string[] = [];
  if ((cfg.api_key ?? '').trim() === '') missing.push('api_key');
  if ((cfg.endpoint ?? '').trim() === '') missing.push('endpoint');
  if ((cfg.api_version ?? '').trim() === '') missing.push('api_version');
  return missing;
}
