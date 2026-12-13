import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { missingPluginReadmes } from '../../scripts/check-readme-status.mjs';

const tempDirs: string[] = [];

function repo(plugins: Record<string, { fengApp: boolean; readme: boolean }>): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-readme-check-'));
  tempDirs.push(root);
  mkdirSync(join(root, 'plugins'), { recursive: true });
  for (const [name, plugin] of Object.entries(plugins)) {
    const dir = join(root, 'plugins', name);
    mkdirSync(dir, { recursive: true });
    const pkg = { name: '@feng/' + name, ...(plugin.fengApp ? { fengApp: { id: name } } : {}) };
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
    if (plugin.readme) writeFileSync(join(dir, 'README.md'), '# ' + name + '\n');
  }
  return root;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('说明书检查：能装载的插件都要有 README', () => {
  it('带 fengApp 却没有 README 的插件报出来', () => {
    const root = repo({ 'sample-panel': { fengApp: true, readme: false } });
    expect(missingPluginReadmes(root)).toEqual(['plugins/sample-panel：缺说明书']);
  });

  it('有 README 的不报', () => {
    const root = repo({ 'sample-panel': { fengApp: true, readme: true } });
    expect(missingPluginReadmes(root)).toEqual([]);
  });

  it('没有 fengApp 的目录不算插件，不报', () => {
    const root = repo({ __tests__: { fengApp: false, readme: false } });
    expect(missingPluginReadmes(root)).toEqual([]);
  });

  it('仓库里能装载的插件现在都写了说明书', () => {
    const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
    expect(missingPluginReadmes(repoRoot)).toEqual([]);
  });
});
