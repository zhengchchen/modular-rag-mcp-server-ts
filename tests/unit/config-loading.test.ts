/**
 * A3 · 配置加载与校验（对应 spec 的 tests/unit/test_config_loading.py）
 *
 * 验收标准（来自 DEV_SPEC A3）：
 *  1. 能成功加载 config/settings.yaml 并拿到 Settings 对象
 *  2. 缺失关键字段（如 embedding.provider）时抛「可读错误」，
 *     错误信息明确指出缺的是哪个字段
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  loadSettings,
  localSettingsPath,
  mergeConfig,
  SettingsError,
} from '@/core/settings';

const VALID_CONFIG = resolve(process.cwd(), 'config/settings.yaml');

const tempDirs: string[] = [];

function writeTempConfig(yamlContent: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-settings-'));
  tempDirs.push(dir);
  const file = join(dir, 'settings.yaml');
  writeFileSync(file, yamlContent, 'utf8');
  return file;
}

/** 同上，但顺手在同目录写一个 settings.local.yaml（模拟「模板 + 本地凭据」） */
function writeTempConfigWithLocal(baseYaml: string, localYaml: string): string {
  const file = writeTempConfig(baseYaml);
  writeFileSync(join(dirname(file), 'settings.local.yaml'), localYaml, 'utf8');
  return file;
}

/** 一个「只有必填项」的最小配置，用于验证默认值逻辑 */
const MINIMAL_CONFIG = `
llm:
  provider: openai
  model: gpt-4o
embedding:
  provider: openai
  model: text-embedding-3-small
vector_store:
  backend: lancedb
  persist_directory: ./data/db/lancedb
retrieval: {}
rerank: {}
evaluation: {}
observability: {}
ingestion: {}
`;

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('A3 · loadSettings', () => {
  it('加载仓库内 config/settings.yaml，返回类型化 Settings', () => {
    const settings = loadSettings(VALID_CONFIG);

    // 注意：provider / model / api_key 是会随部署环境改的字段（本地要填真凭据），
    // 所以这里只断言「枚举合法 + 形状正确」，**不断言具体值** ——
    // 否则你填了别的 provider 测试就会无故变红（踩过：llm.provider 改成 deepseek 后本用例红）。
    expect(['azure', 'openai', 'ollama', 'deepseek']).toContain(settings.llm.provider);
    expect(['openai', 'azure', 'ollama']).toContain(settings.embedding.provider);
    expect(settings.llm.model.length).toBeGreaterThan(0);
    expect(settings.embedding.model.length).toBeGreaterThan(0);

    // 这些是「结构约定」字段，改了才说明配置契约变了
    expect(settings.vector_store.backend).toBe('lancedb');
    expect(settings.vector_store.collection_name).toBe('knowledge_hub');
    expect(settings.retrieval.rrf_k).toBe(60);
    expect(settings.observability.log_level).toBe('INFO');
    expect(settings.ingestion.chunk_size).toBe(1000);
  });

  it('可调参数缺省时落回默认值，而不是报错', () => {
    const settings = loadSettings(writeTempConfig(MINIMAL_CONFIG));

    expect(settings.retrieval.dense_top_k).toBe(20);
    expect(settings.retrieval.rrf_k).toBe(60);
    expect(settings.rerank.backend).toBe('none');
    expect(settings.rerank.top_k).toBe(5);
    expect(settings.observability.log_level).toBe('INFO');
    expect(settings.ingestion.chunk_size).toBe(1000);
    expect(settings.ingestion.splitter).toBe('recursive');
  });

  it('缺失关键字段（embedding）时抛 SettingsError，且错误信息含字段路径', () => {
    const file = writeTempConfig(`
llm:
  provider: openai
  model: gpt-4o
vector_store:
  backend: lancedb
  persist_directory: ./data/db/lancedb
`);

    expect(() => loadSettings(file)).toThrowError(SettingsError);
    // 错误信息必须能指出「缺的是哪个字段」
    expect(() => loadSettings(file)).toThrowError(/embedding/);
  });

  it('字段值非法时错误可读（含字段路径）', () => {
    const file = writeTempConfig(`
llm:
  provider: nonsense
  model: gpt-4o
embedding:
  provider: openai
  model: text-embedding-3-small
vector_store:
  backend: lancedb
  persist_directory: ./data/db/lancedb
`);

    expect(() => loadSettings(file)).toThrowError(/llm\.provider/);
  });

  it('配置文件不存在 → SettingsError', () => {
    expect(() => loadSettings('/definitely/not/here/settings.yaml')).toThrowError(SettingsError);
  });

  it('YAML 语法错误 → SettingsError', () => {
    const file = writeTempConfig('llm: [unclosed\n');
    expect(() => loadSettings(file)).toThrowError(SettingsError);
  });
});

describe('A3 · 模板 + 本地覆盖（凭据不入库）', () => {
  it('localSettingsPath：settings.yaml → settings.local.yaml', () => {
    expect(localSettingsPath('/repo/config/settings.yaml')).toBe('/repo/config/settings.local.yaml');
    expect(localSettingsPath('settings.yml')).toBe('settings.local.yaml');
    expect(localSettingsPath('noext')).toBe('noext.local.yaml');
  });

  it('mergeConfig：对象深合并，数组 / 标量 / null 整体替换', () => {
    expect(
      mergeConfig(
        { llm: { provider: 'openai', temperature: 0 }, retrieval: { rrf_k: 60 } },
        { llm: { provider: 'deepseek' } },
      ),
    ).toEqual({ llm: { provider: 'deepseek', temperature: 0 }, retrieval: { rrf_k: 60 } });

    // 数组不合并：想删掉某项要能删掉
    expect(
      mergeConfig({ evaluation: { metrics: ['hit_rate', 'mrr'] } }, { evaluation: { metrics: ['mrr'] } }),
    ).toEqual({ evaluation: { metrics: ['mrr'] } });

    expect(mergeConfig({ a: { b: 1 } }, { a: null })).toEqual({ a: null });
  });

  it('没有 local 文件时行为不变（只读 base）', () => {
    const settings = loadSettings(writeTempConfig(MINIMAL_CONFIG));

    expect(settings.llm.provider).toBe('openai');
  });

  it('local 覆盖 llm 凭据，其余字段继承 base（含默认值）', () => {
    const file = writeTempConfigWithLocal(
      MINIMAL_CONFIG,
      'llm:\n  provider: deepseek\n  api_key: secret-key\n',
    );

    const settings = loadSettings(file);

    expect(settings.llm.provider).toBe('deepseek');
    expect(settings.llm.api_key).toBe('secret-key');
    expect(settings.llm.model).toBe('gpt-4o'); // 继承 base
    expect(settings.vector_store.backend).toBe('lancedb'); // 继承 base
    expect(settings.retrieval.rrf_k).toBe(60); // 默认值仍在
  });

  it('local 写错字段 → 合并后仍 fail-fast，错误含字段路径', () => {
    const file = writeTempConfigWithLocal(MINIMAL_CONFIG, 'llm:\n  provider: openai-typo\n');

    expect(() => loadSettings(file)).toThrowError(SettingsError);
    expect(() => loadSettings(file)).toThrowError(/llm\.provider/);
  });

  it('withLocal: false 时忽略 local 文件', () => {
    const file = writeTempConfigWithLocal(MINIMAL_CONFIG, 'llm:\n  provider: deepseek\n');

    expect(loadSettings(file, { withLocal: false }).llm.provider).toBe('openai');
  });

  it('仓库里的 config/settings.yaml 是模板：api_key 保持占位值', () => {
    const settings = loadSettings(VALID_CONFIG, { withLocal: false });

    expect(settings.llm.api_key).toBe('YOUR_API_KEY_HERE');
  });
});
