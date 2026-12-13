import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/**
 * 壳和基座编成 CommonJS，源码里的值导入编译后都是 require。
 * 2026-11-30 查到：壳引用的脱敏包只写了 import 入口，require 一找就报 ERR_PACKAGE_PATH_NOT_EXPORTED，
 * 应用一加载就停，端到端每条用例都等满 180 秒超时；类型检查和单测都照过，因为它们不走 require。
 */
const CJS_APPS = [
  { name: '壳', dir: 'apps/shell', sources: ['main.ts', 'preload.ts', 'src'] },
  { name: '基座', dir: 'apps/base', sources: ['src'] },
];

/** 运行时由 Electron 自己提供的模块：写在 devDependencies 里就够。 */
const PROVIDED_BY_RUNTIME = new Set(['electron']);

/** Node 在 require 时认的条件；exports 里一个都对不上，就是 ERR_PACKAGE_PATH_NOT_EXPORTED。 */
const REQUIRE_CONDITIONS = new Set(['require', 'node', 'default']);

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports?: unknown;
}

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
}

function sourceFiles(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path, { recursive: true, encoding: 'utf8' })
    .filter((entry) => entry.endsWith('.ts') && !entry.endsWith('.test.ts'))
    .map((entry) => join(path, entry));
}

/** 源码运行时真要加载的包名：值导入和只为副作用的导入；import type 编译后就没了。 */
function runtimePackages(app: (typeof CJS_APPS)[number]): string[] {
  const found = new Set<string>();
  for (const source of app.sources.flatMap((rel) => sourceFiles(join(ROOT, app.dir, rel)))) {
    const text = readFileSync(source, 'utf8');
    const specifiers = [
      ...text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^'.][^']*)'/gmu),
      ...text.matchAll(/^import\s+'([^'.][^']*)'/gmu),
    ].map((match) => match[1]!);
    for (const specifier of specifiers) {
      if (specifier.startsWith('node:') || builtinModules.includes(specifier)) continue;
      const parts = specifier.split('/');
      found.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!);
    }
  }
  return [...found].sort();
}

function hasRequireTarget(entry: unknown): boolean {
  if (typeof entry === 'string') return true;
  if (Array.isArray(entry)) return entry.some(hasRequireTarget);
  if (typeof entry !== 'object' || entry === null) return false;
  return Object.entries(entry).some(
    ([condition, target]) => REQUIRE_CONDITIONS.has(condition) && hasRequireTarget(target),
  );
}

/** 包根入口在 require 下有没有对得上的条件；没写 exports 的走 main，总是找得到。 */
function requirable(manifest: Manifest): boolean {
  const { exports } = manifest;
  if (exports === undefined) return true;
  if (typeof exports !== 'object' || exports === null || Array.isArray(exports)) {
    return hasRequireTarget(exports);
  }
  const subpaths = Object.keys(exports).some((key) => key.startsWith('.'));
  return hasRequireTarget(subpaths ? (exports as Record<string, unknown>)['.'] : exports);
}

/** 照 Node 往上找 node_modules 的顺序：先应用自己的，再仓库根的。 */
function packageManifestOf(appDir: string, name: string): string | undefined {
  return [join(ROOT, appDir, 'node_modules'), join(ROOT, 'node_modules')]
    .map((dir) => join(dir, name, 'package.json'))
    .find((path) => existsSync(path));
}

describe('壳和基座编成 CommonJS：引用的包都写明、都 require 得到', () => {
  for (const app of CJS_APPS) {
    const manifest = readManifest(join(ROOT, app.dir, 'package.json'));
    const used = runtimePackages(app);

    it(`${app.name}：运行时引用的包都写在自己的 dependencies 里`, () => {
      expect(used.length).toBeGreaterThan(0);
      const missing = used.filter((name) =>
        PROVIDED_BY_RUNTIME.has(name)
          ? manifest.devDependencies?.[name] === undefined
          : manifest.dependencies?.[name] === undefined,
      );
      expect(missing).toEqual([]);
    });

    it(`${app.name}：引用的每个包在 require 条件下都有入口`, () => {
      const broken = used.filter((name) => {
        const path = packageManifestOf(app.dir, name);
        return path === undefined || !requirable(readManifest(path));
      });
      expect(broken).toEqual([]);
    });
  }

  it('只写了 import 入口的包算 require 不到；写了 default 或 require 的算得到', () => {
    expect(requirable({ exports: { '.': { types: './a.d.mts', import: './a.mjs' } } })).toBe(false);
    expect(requirable({ exports: { '.': { types: './a.d.mts', default: './a.mjs' } } })).toBe(true);
    expect(requirable({ exports: { import: './a.mjs', require: './a.cjs' } })).toBe(true);
    expect(requirable({ exports: './a.js' })).toBe(true);
    expect(requirable({})).toBe(true);
  });
});
