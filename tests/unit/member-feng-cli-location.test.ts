// 覆盖：member-feng 打包版 CLI 定位（FENG_BUNDLE_ROOT 优先、空白变量与旧插件根兼容）
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveFengCli } from '../../plugins/member-feng/agent/acp-agent.mjs';

const sourceCli = fileURLToPath(new URL('../../apps/风/src/cli.ts', import.meta.url));
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function withBuiltCli(): { bundleRoot: string; pluginsRoot: string; cli: string } {
  const temp = mkdtempSync(join(tmpdir(), 'feng-acp-cli-'));
  temps.push(temp);
  const bundleRoot = join(temp, 'bundle');
  const cli = join(bundleRoot, 'apps', '风', 'cli.mjs');
  mkdirSync(join(bundleRoot, 'apps', '风'), { recursive: true });
  writeFileSync(cli, '');
  const pluginsRoot = join(bundleRoot, 'plugins');
  mkdirSync(pluginsRoot, { recursive: true });
  return { bundleRoot, pluginsRoot, cli };
}

describe('打包版风命令行入口', () => {
  it('FENG_BUNDLE_ROOT 下有 build-servers 打出的单文件：直接指过去', () => {
    const { bundleRoot, pluginsRoot, cli } = withBuiltCli();
    expect(resolveFengCli({ FENG_BUNDLE_ROOT: bundleRoot, FENG_PLUGINS_ROOT: pluginsRoot })).toBe(
      cli,
    );
    expect(existsSync(cli)).toBe(true);
  });

  it('FENG_BUNDLE_ROOT 是空白、旧插件根旁有 cli.mjs：仍可用旧路径', () => {
    const { bundleRoot, pluginsRoot } = withBuiltCli();
    expect(resolveFengCli({ FENG_BUNDLE_ROOT: '   ', FENG_PLUGINS_ROOT: pluginsRoot })).toBe(
      join(bundleRoot, 'apps', '风', 'cli.mjs'),
    );
  });

  it('两条环境变量都没有产物：退回源码 cli.ts', () => {
    expect(resolveFengCli({})).toBe(sourceCli);
  });
});
