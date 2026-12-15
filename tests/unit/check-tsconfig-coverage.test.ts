import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

interface CoverageModule {
  tsconfigFiles: (root?: string) => string[];
  parseProjects: (typecheck: string) => string[];
  collectProblems: (options?: { root?: string; packageText?: string }) => string[];
}

// 路径在运行期算出来：脚本是 .mjs、没配 .d.mts，写死字面量会被 TS7016 拦下。
const scriptUrl = new URL('../../scripts/check-tsconfig-coverage.mjs', import.meta.url).href;
const { collectProblems, parseProjects, tsconfigFiles } = (await import(
  scriptUrl
)) as CoverageModule;

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

const tempDirs: string[] = [];

function git(args: string[], cwd: string): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error('git ' + args.join(' ') + ' 失败：' + result.stderr);
}

/** 造一个假仓库：按相对路径放空 tsconfig 和一份 package.json，交给 git 跟踪，返回仓库根。
 * ignored 里的文件也放上，但写进 .gitignore、不跟踪。 */
function fakeRepo(
  files: readonly string[],
  typecheck: string,
  ignored: readonly string[] = [],
): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-tsconfig-check-'));
  tempDirs.push(dir);
  for (const file of [...files, ...ignored]) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { typecheck } }));
  if (ignored.length > 0) writeFileSync(join(dir, '.gitignore'), ignored.join('\n') + '\n');
  git(['init', '-q'], dir);
  git(['add', '.'], dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('tsconfig 覆盖检查', () => {
  it('vendor 外的 tsconfig 算数，vendor 和 node_modules 里的不算', () => {
    const dir = fakeRepo(
      [
        'tsconfig.json',
        'packages/a/tsconfig.json',
        'vendor/x/tsconfig.json',
        'node_modules/y/tsconfig.json',
      ],
      'tsc -p tsconfig.json --noEmit',
    );
    expect(tsconfigFiles(dir)).toEqual(['packages/a/tsconfig.json', 'tsconfig.json']);
  });

  it('只认 git 跟踪的：忽略目录里放的副本 tsconfig 不报', () => {
    const dir = fakeRepo(['tsconfig.json'], 'tsc -p tsconfig.json --noEmit', [
      '运行数据/缓存/临时/副本/tsconfig.json',
      '运行数据/缓存/临时/副本/apps/ui/tsconfig.json',
    ]);
    expect(tsconfigFiles(dir)).toEqual(['tsconfig.json']);
    expect(collectProblems({ root: dir })).toEqual([]);
  });

  it('从 typecheck 里读出每一份 -p 的路径', () => {
    expect(
      parseProjects('tsc -p tsconfig.json --noEmit && tsc -p plugins/a/tsconfig.json --noEmit'),
    ).toEqual(['tsconfig.json', 'plugins/a/tsconfig.json']);
  });

  it('typecheck 没接的 tsconfig 报出来；接进去后不报', () => {
    const dir = fakeRepo(
      ['tsconfig.json', 'plugins/a/tsconfig.json'],
      'tsc -p tsconfig.json --noEmit',
    );
    const problems = collectProblems({ root: dir });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('plugins/a/tsconfig.json');
    expect(problems[0]).toContain('typecheck');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        scripts: {
          typecheck: 'tsc -p tsconfig.json --noEmit && tsc -p plugins/a/tsconfig.json --noEmit',
        },
      }),
    );
    expect(collectProblems({ root: dir })).toEqual([]);
  });

  it('把一份 tsconfig 从 typecheck 里拿掉会报出来', () => {
    const dir = fakeRepo(
      ['tsconfig.json', 'plugins/a/tsconfig.json'],
      'tsc -p tsconfig.json --noEmit && tsc -p plugins/a/tsconfig.json --noEmit',
    );
    expect(collectProblems({ root: dir })).toEqual([]);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ scripts: { typecheck: 'tsc -p tsconfig.json --noEmit' } }),
    );
    const problems = collectProblems({ root: dir });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('plugins/a/tsconfig.json');
  });

  it('登记了理由的 extends 基础配置不报', () => {
    const dir = fakeRepo(
      ['tsconfig.json', 'config/tsconfig.base.json'],
      'tsc -p tsconfig.json --noEmit',
    );
    expect(collectProblems({ root: dir })).toEqual([]);
  });

  it('真实仓库现在一处不剩：vendor 外没登记的 tsconfig 全在 typecheck 里', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: { typecheck: string };
    };
    expect(collectProblems({ root: repoRoot, packageText: JSON.stringify(pkg) })).toEqual([]);
  });
});
