import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

interface CollectModule {
  vitestConfigFile: (root?: string) => string;
  readTestInclude: (configText: string, configFile?: string) => string[];
  uncollectedTests: (options: { root?: string; include: readonly string[] }) => string[];
  collectProblems: (options: {
    root?: string;
    include: readonly string[];
    configFile?: string;
  }) => string[];
}

// 路径在运行期算出来：脚本是 .mjs、没配 .d.mts，写死字面量会被 TS7016 拦下。
const scriptUrl = new URL('../../scripts/check-test-collect.mjs', import.meta.url).href;
const { collectProblems, readTestInclude, uncollectedTests, vitestConfigFile } = (await import(
  scriptUrl
)) as CollectModule;

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const CONFIG_FILE = 'config/vitest.config.ts';
const UNIT_DIR = 'tests/unit';
/** 只收 .ts 的假配置：.test.tsx 落在外面，正是要报的那种。 */
const TS_ONLY = ['tests/unit/**/*.test.ts'];

const tempDirs: string[] = [];

/** 造一个假仓库：tests/unit 下按名字放空文件，返回仓库根。 */
function fakeRepo(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-collect-check-'));
  tempDirs.push(root);
  for (const file of files) {
    const path = join(root, UNIT_DIR, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
  }
  return root;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('单测收得进检查', () => {
  it('include 只收 .ts 时，.test.ts 不报、.test.tsx 报出来并说清改法', () => {
    const root = fakeRepo(['kept.test.ts', 'missed.test.tsx']);
    expect(uncollectedTests({ root, include: TS_ONLY })).toEqual(['tests/unit/missed.test.tsx']);
    const problems = collectProblems({ root, include: TS_ONLY, configFile: CONFIG_FILE });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('tests/unit/missed.test.tsx');
    expect(problems[0]).toContain("'tests/unit/**/*.test.tsx'");
  });

  it('文件名写成 .tests. 的也报，改法是改成 .test.', () => {
    const problems = collectProblems({
      root: fakeRepo(['typo.tests.ts']),
      include: TS_ONLY,
      configFile: CONFIG_FILE,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('tests/unit/typo.tests.ts');
    expect(problems[0]).toContain('改成 .test.');
  });

  it('子目录里的测试也算；名字里不带 .test. 的辅助文件不管', () => {
    const root = fakeRepo(['helpers/sample.test.ts', 'helpers/sample.ts', 'plain.ts']);
    expect(uncollectedTests({ root, include: TS_ONLY })).toEqual([]);
  });

  it('仓库现在一处不剩：tests/unit 下带 .test. 的全在 include 里', () => {
    const configFile = vitestConfigFile(repoRoot);
    expect(configFile).toBe(CONFIG_FILE);
    const include = readTestInclude(readFileSync(join(repoRoot, configFile), 'utf8'), configFile);
    expect(include).toContain('tests/unit/**/*.test.ts');
    expect(collectProblems({ root: repoRoot, include, configFile })).toEqual([]);
  });
});
