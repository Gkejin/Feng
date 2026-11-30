import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FENG_MODEL_ENV } from '@feng/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.ts';
import { runSelfCheck } from './self-check.ts';

const made: string[] = [];

function tempHome(withSettings: boolean): string {
  const home = mkdtempSync(join(tmpdir(), 'feng-self-check-'));
  made.push(home);
  if (withSettings) {
    writeFileSync(
      join(home, '设置.json'),
      JSON.stringify({ 模型: { 服务: 'magpie', 模型名: 'g' } }),
    );
  }
  return home;
}

afterEach(() => {
  // 测试自己建的临时家，跑完当场删。
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('风的自检', () => {
  it('家能写、设置在、运行时和依赖都能用时每项都过', async () => {
    const items = await runSelfCheck(tempHome(true));
    expect(items.map((item) => [item.name, item.ok])).toEqual([
      ['家能写', true],
      ['设置读得到', true],
      ['跑程序的运行时', true],
      ['程序语法检查', true],
      ['外部工具（MCP）', true],
    ]);
    expect(items[1]?.detail).toBe('magpie 的 g');
  });

  it('自检按环境变量覆盖后的模型名检查，且结果不包含密钥', async () => {
    const home = tempHome(true);
    writeFileSync(join(home, '设置.json'), JSON.stringify({ 模型: { 服务: 'magpie' } }));
    const secret = 'self-check-env-secret';

    const items = await runSelfCheck(home, {
      [FENG_MODEL_ENV.api]: 'anthropic-messages',
      [FENG_MODEL_ENV.baseUrl]: 'https://example.invalid',
      [FENG_MODEL_ENV.model]: 'self-check-model',
      [FENG_MODEL_ENV.apiKey]: secret,
    });

    expect(items[1]).toMatchObject({ name: '设置读得到', ok: true });
    expect(items[1]?.detail).toBe('custom 的 self-check-model');
    expect(JSON.stringify(items)).not.toContain(secret);
  });

  it('没有设置时那一项报出来，别的照查，命令行退出 1 并给一行机器读的结果', async () => {
    const lines: string[] = [];
    const code = await runCli(
      { selfCheck: true },
      { home: tempHome(false), log: (line) => lines.push(line) },
    );
    expect(code).toBe(1);
    expect(lines.some((line) => line.startsWith('没过：设置读得到'))).toBe(true);
    expect(lines.some((line) => line.startsWith('通过：跑程序的运行时'))).toBe(true);
    const result = JSON.parse(lines.at(-1)!) as { type: string; ok: boolean };
    expect(result).toMatchObject({ type: 'self_check', ok: false });
  });
});
