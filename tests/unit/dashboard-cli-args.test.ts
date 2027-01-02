/**
 * 课 8 · Dashboard 启动脚本的参数解析（`scripts/dashboard.ts`）
 *
 * 只测纯函数（不起服务、不读配置）：这是「退出码 2」那一档的判据。
 * 默认值也是契约的一部分：**host 必须是 `127.0.0.1`**（这个面板能删数据、能花钱）。
 */
import { describe, expect, it } from 'vitest';

import { USAGE, parseDashboardArgs } from '../../scripts/dashboard';

describe('课 8 · dashboard CLI 参数', () => {
  it('默认：127.0.0.1:8501 + config/settings.yaml + 托管静态资源', () => {
    expect(parseDashboardArgs([])).toEqual({
      port: 8501,
      host: '127.0.0.1',
      settingsPath: 'config/settings.yaml',
      serveStatic: true,
      help: false,
    });
  });

  it('--port / --host / --settings / --no-static 都能覆盖', () => {
    expect(
      parseDashboardArgs([
        '--port',
        '8600',
        '--host',
        '0.0.0.0',
        '--settings',
        'config/settings.ollama.yaml',
        '--no-static',
      ]),
    ).toMatchObject({
      port: 8600,
      host: '0.0.0.0',
      settingsPath: 'config/settings.ollama.yaml',
      serveStatic: false,
    });
  });

  it('--port 非法（非整数 / 越界 / 缺值）→ 抛错（CLI 会转成退出码 2）', () => {
    expect(() => parseDashboardArgs(['--port', 'abc'])).toThrow(/--port/);
    expect(() => parseDashboardArgs(['--port', '0'])).toThrow(/--port/);
    expect(() => parseDashboardArgs(['--port', '70000'])).toThrow(/--port/);
    expect(() => parseDashboardArgs(['--port'])).toThrow(/--port/);
  });

  it('不认识的参数 → 抛错（不静默忽略，否则拼错的 flag 会「看起来生效」）', () => {
    expect(() => parseDashboardArgs(['--prot', '8600'])).toThrow(/不认识的参数/);
  });

  it('--help 只需要是 true（调用方打 USAGE 然后返回 0）', () => {
    expect(parseDashboardArgs(['--help']).help).toBe(true);
    expect(USAGE).toContain('pnpm dashboard');
  });
});
