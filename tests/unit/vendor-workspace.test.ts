import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const vendorRoot = join(repoRoot, 'vendor', 'cordis');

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

interface Manifest {
  name: string;
  main?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  exports?: Record<string, Record<string, string>>;
}

function readManifest(name: string): Manifest {
  return JSON.parse(readFileSync(join(vendorRoot, name, 'package.json'), 'utf8')) as Manifest;
}

describe('Cordis 快照进工作区', () => {
  it('pnpm-workspace.yaml 登记了 vendor/cordis/*', () => {
    const workspace = readFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
    expect(workspace).toContain('- vendor/cordis/*');
  });

  it.each(VENDORED_PACKAGES)('%s 有 build 脚本且入口指向 lib', (name) => {
    const manifest = readManifest(name);
    expect(manifest.scripts?.['build']).toBe('tsc -b');
    expect(manifest.main).toBe('./lib/types/index.js');
    expect(manifest.exports?.['.']?.['default']).toBe('./lib/types/index.js');
    expect(manifest.exports?.['.']?.['types']).toBe('./lib/types/index.d.ts');
  });

  it('内部依赖用 workspace:~ ，第三方依赖用 catalog:', () => {
    for (const name of VENDORED_PACKAGES) {
      const manifest = readManifest(name);
      for (const [dep, range] of Object.entries(manifest.dependencies ?? {})) {
        if (dep.startsWith('@deepseek-ai/')) {
          expect(range, `${name} 依赖 ${dep}`).toBe('workspace:~');
        } else {
          expect(range, `${name} 第三方依赖 ${dep}`).toBe('catalog:');
        }
      }
      for (const [dep, range] of Object.entries(manifest.peerDependencies ?? {})) {
        if (dep.startsWith('@deepseek-ai/')) {
          expect(range, `${name} peer ${dep}`).toBe('workspace:~');
        }
      }
    }
  });

  it('根构建串里排好快照编译，且带产物核对脚本', () => {
    const root = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(root.scripts['build:vendor']).toContain('--filter "@deepseek-ai/*"');
    const buildScript = root.scripts['build'] ?? '';
    expect(buildScript).toContain('build:vendor');
    expect(buildScript.indexOf('build:vendor')).toBeLessThan(buildScript.indexOf('build:base'));
    expect(existsSync(join(vendorRoot, 'scripts', 'check-build.mjs'))).toBe(true);
  });

  it('快照编译用的 tsconfig 基线在 vendor 层', () => {
    const base = JSON.parse(
      readFileSync(join(repoRoot, 'vendor', 'tsconfig.base.json'), 'utf8'),
    ) as {
      compilerOptions: Record<string, unknown>;
    };
    expect(base.compilerOptions['composite']).toBe(true);
    expect(base.compilerOptions['rewriteRelativeImportExtensions']).toBe(true);
  });

  it('lint 与格式化跳过第三方快照', () => {
    const eslint = readFileSync(join(repoRoot, 'config', 'eslint.config.js'), 'utf8');
    expect(eslint).toContain("'vendor/**'");
    const prettier = readFileSync(join(repoRoot, 'config', '.prettierignore'), 'utf8');
    expect(prettier).toContain('vendor/');
  });
});
