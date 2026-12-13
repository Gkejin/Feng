import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

interface Manifest {
  dependencies: Record<string, string>;
  devDependencies?: Record<string, string>;
  build?: { files: string[] };
}

function manifest(path: string): Manifest {
  return JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as Manifest;
}

/** 风源码（测试和测试夹具除外）运行时真要加载的包名：只认值导入，import type 编译后就没了。 */
function runtimePackagesOfFeng(): string[] {
  const dir = join(ROOT, 'apps', '风', 'src');
  const found = new Set<string>();
  for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!entry.endsWith('.ts') || entry.endsWith('.test.ts') || entry.endsWith('fake-server.ts')) {
      continue;
    }
    const source = readFileSync(join(dir, entry), 'utf8');
    for (const match of source.matchAll(
      /^(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^'.][^']*)'/gmu,
    )) {
      const specifier = match[1]!;
      if (specifier.startsWith('node:') || builtinModules.includes(specifier)) continue;
      const parts = specifier.split('/');
      found.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!);
    }
  }
  return [...found].sort();
}

// 打包只带根包的生产依赖；风执行器从包里的 apps/风/src 跑，依赖都从包的 node_modules 找。
// 2026-11-28 查到打出来的包里没有风的源码，也没带 MCP 的 SDK、QuickJS、typescript，风成员一派活就起不来。
describe('风执行器跟着包走', () => {
  it('风源码运行时加载的包都写在风的 dependencies 里（不是 devDependencies）', () => {
    const feng = manifest('apps/风/package.json');
    expect(runtimePackagesOfFeng().filter((name) => feng.dependencies[name] === undefined)).toEqual(
      [],
    );
  });

  it('风的每个运行时依赖都在根依赖里、版本一样', () => {
    const root = manifest('package.json');
    const feng = manifest('apps/风/package.json');
    for (const [name, version] of Object.entries(feng.dependencies)) {
      expect(root.dependencies[name], `根依赖缺 ${name}`).toBe(
        version.startsWith('workspace:') ? root.dependencies[name] : version,
      );
      expect(root.dependencies[name], `根依赖缺 ${name}`).toBeDefined();
    }
  });

  it('出包带上风的源码（测试除外）、随包默认设置和许可', () => {
    expect(manifest('package.json').build?.files).toEqual(
      expect.arrayContaining([
        'apps/风/src/**/*.ts',
        '!apps/风/src/**/*.test.ts',
        '!apps/风/src/mcp-fake-server.ts',
        'apps/风/设置.json',
        'apps/风/系统提示词.json',
        'apps/风/系统提示词/**/*',
        'apps/风/MCP服务器.json',
        'apps/风/LICENSE-pi',
      ]),
    );
  });
});
