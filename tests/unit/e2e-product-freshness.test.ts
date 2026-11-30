import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const helperUrl = new URL('../e2e/helpers/e2eProductFreshness.mjs', import.meta.url).href;

let mod: {
  findStaleProducts: (
    root: string,
    checks: { name: string; srcRel: string | string[]; distRel: string }[],
  ) => string[];
  staleProductMessage: (names: string[]) => string;
};
let root: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'e2e-fresh-check-'));
  mod = (await import(helperUrl)) as typeof mod;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('e2e 产物新旧检查', () => {
  it('产物比源码新时照跑，不拦', () => {
    const checks = [{ name: '壳', srcRel: 'src', distRel: 'dist' }];
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'src', 'a.ts'), 'x');
    writeFileSync(join(root, 'dist', 'a.js'), 'x');
    utimesSync(join(root, 'src', 'a.ts'), new Date(1_000), new Date(1_000));
    utimesSync(join(root, 'dist', 'a.js'), new Date(2_000), new Date(2_000));
    expect(mod.findStaleProducts(root, checks)).toEqual([]);
  });

  it('产物比源码旧时拦下，并给出提示句', () => {
    const checks = [{ name: '契约包', srcRel: 'src', distRel: 'dist' }];
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'src', 'a.ts'), 'x');
    writeFileSync(join(root, 'dist', 'a.js'), 'x');
    utimesSync(join(root, 'src', 'a.ts'), new Date(2_000), new Date(2_000));
    utimesSync(join(root, 'dist', 'a.js'), new Date(1_000), new Date(1_000));
    expect(mod.findStaleProducts(root, checks)).toEqual(['契约包']);
    expect(mod.staleProductMessage(['契约包', '基座'])).toBe(
      '产物比源码旧：契约包、基座，先跑 npx pnpm run build',
    );
  });

  it('界面把契约包产物和插件界面代码都算作源：契约包后编、插件界面后改都拦', () => {
    const checks = [
      {
        name: '界面',
        srcRel: ['ui/src', 'contracts/dist', 'plugins/*/client'],
        distRel: 'ui/dist',
      },
    ];
    for (const dir of [
      'ui/src',
      'ui/dist',
      'contracts/dist',
      'plugins/chat/client',
      'plugins/chat/server',
    ]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    const at = (rel: string, ms: number) => {
      writeFileSync(join(root, rel), 'x');
      utimesSync(join(root, rel), new Date(ms), new Date(ms));
    };
    at('ui/src/a.ts', 1_000);
    at('contracts/dist/index.js', 1_000);
    at('plugins/chat/client/a.tsx', 1_000);
    at('plugins/chat/server/a.mjs', 9_000);
    at('ui/dist/index.js', 2_000);
    // 插件服务端代码不进界面包，改了也不算界面旧
    expect(mod.findStaleProducts(root, checks)).toEqual([]);
    at('contracts/dist/index.js', 3_000);
    expect(mod.findStaleProducts(root, checks)).toEqual(['界面']);
    at('contracts/dist/index.js', 1_000);
    at('plugins/chat/client/a.tsx', 3_000);
    expect(mod.findStaleProducts(root, checks)).toEqual(['界面']);
  });

  it('只改了单测文件不算源码变了，不拦', () => {
    const checks = [{ name: '壳', srcRel: 'src', distRel: 'dist' }];
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'dist'));
    const at = (rel: string, ms: number) => {
      writeFileSync(join(root, rel), 'x');
      utimesSync(join(root, rel), new Date(ms), new Date(ms));
    };
    at('src/a.ts', 1_000);
    at('dist/a.js', 2_000);
    at('src/a.test.ts', 9_000);
    at('src/b.spec.mjs', 9_000);
    expect(mod.findStaleProducts(root, checks)).toEqual([]);
    at('src/a.ts', 3_000);
    expect(mod.findStaleProducts(root, checks)).toEqual(['壳']);
  });

  it('源可以是单个文件：壳根目录的 main.ts 改了也拦', () => {
    const checks = [{ name: '壳', srcRel: ['src', 'main.ts'], distRel: 'dist' }];
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'dist'));
    const at = (rel: string, ms: number) => {
      writeFileSync(join(root, rel), 'x');
      utimesSync(join(root, rel), new Date(ms), new Date(ms));
    };
    at('src/a.ts', 1_000);
    at('main.ts', 1_000);
    at('dist/main.js', 2_000);
    expect(mod.findStaleProducts(root, checks)).toEqual([]);
    at('main.ts', 3_000);
    expect(mod.findStaleProducts(root, checks)).toEqual(['壳']);
  });

  it('没有构建产物时也拦下', () => {
    const checks = [{ name: '基座', srcRel: 'src', distRel: 'dist' }];
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'a.ts'), 'x');
    expect(mod.findStaleProducts(root, checks)).toEqual(['基座']);
  });
});
