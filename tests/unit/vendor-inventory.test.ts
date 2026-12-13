import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const vendorRoot = fileURLToPath(new URL('../../vendor/cordis/', import.meta.url));

const VENDORED_PACKAGES = [
  'cordis',
  'cosmokit',
  'schemastery',
  'loader',
  'include',
  'group',
  'timer',
  'hmr',
  'logger-console',
] as const;

describe('Cordis 快照入库', () => {
  it('九个包目录齐全', () => {
    for (const name of VENDORED_PACKAGES) {
      expect(existsSync(join(vendorRoot, name)), `${name} 目录缺失`).toBe(true);
    }
  });

  it.each(VENDORED_PACKAGES)('%s 带 package.json 与 LICENSE', (name) => {
    expect(existsSync(join(vendorRoot, name, 'package.json'))).toBe(true);
    expect(existsSync(join(vendorRoot, name, 'LICENSE'))).toBe(true);
  });

  it.each(VENDORED_PACKAGES)('%s 的包名在 @deepseek-ai 作用域下', (name) => {
    const manifest = JSON.parse(readFileSync(join(vendorRoot, name, 'package.json'), 'utf8')) as {
      name: string;
    };
    expect(manifest.name).toMatch(/^@deepseek-ai\//);
  });

  it('总版本表随快照入库，记着上游 commit', () => {
    const readme = readFileSync(join(vendorRoot, 'README.md'), 'utf8');
    expect(readme).toContain('Manifest');
    expect(readme).toContain('https://github.com/cordiverse/cordis');
  });
});
