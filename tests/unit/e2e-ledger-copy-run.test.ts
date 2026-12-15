import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  jsonReportEnv,
  ledgerJsonlPath,
  playwrightArgs,
  readLedger,
  runCopy,
  runE2eGroup,
  type Ledger,
} from '../../scripts/e2e-ledger.mjs';
import { e2eDirOf } from '../../scripts/build-dir.mjs';

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 6 });
});

function git(args: string[], cwd: string): string {
  const result = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0)
    throw new Error('git ' + args.join(' ') + ' 失败：' + String(result.stderr ?? '').trim());
  return String(result.stdout ?? '').trim();
}

function makeRepo(specCount = 3): {
  root: string;
  dir: string;
  head: string;
  specs: string[];
  mainLedger: string;
} {
  const tmp = mkdtempSync(join(tmpdir(), 'feng-copy-run-test-'));
  temps.push(tmp);
  const root = join(tmp, 'main');
  const dir = join(tmp, 'copy');
  mkdirSync(join(root, 'tests', 'e2e'), { recursive: true });
  mkdirSync(join(root, 'docs', '测试状态'), { recursive: true });
  git(['init', '-q'], root);
  git(['config', 'user.email', 'test@example.com'], root);
  git(['config', 'user.name', '某人'], root);
  const specs: string[] = [];
  for (let i = 0; i < specCount; i++) {
    const spec = `tests/e2e/copy-${i}.spec.ts`;
    specs.push(spec);
    writeFileSync(
      join(root, spec),
      `// 覆盖：全部\nimport { test } from '@playwright/test';\ntest('t${i}', () => {});\n`,
    );
  }
  const mainLedger = join(root, 'docs', '测试状态', '账本.json');
  writeFileSync(mainLedger, JSON.stringify({ specs: {}, manual: {} }) + '\n');
  git(['add', '.'], root);
  git(['commit', '-qm', '第一版'], root);
  const head = git(['rev-parse', 'HEAD'], root);
  return { root, dir, head, specs, mainLedger };
}

function depsOf(calls: {
  builds: string[];
  groups: string[][];
  runs: string[];
  installs: string[];
}) {
  const makeReport = (_dir: string, specs: string[], reportPath: string) => {
    const suites = specs.map((spec) => ({
      file: spec.replace('tests/e2e/', ''),
      specs: [
        {
          file: spec.replace('tests/e2e/', ''),
          tests: [{ results: [{ status: 'passed' }] }],
        },
      ],
    }));
    writeFileSync(reportPath, JSON.stringify({ suites }));
  };
  return {
    git,
    install: (dir: string) => {
      calls.installs.push(dir);
      mkdirSync(join(dir, 'node_modules'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', 'dep.txt'), '独立装依赖');
    },
    build: (dir: string) => {
      calls.builds.push(dir);
      writeFileSync(join(dir, 'build-ok.txt'), '编好了');
    },
    runTests: ({
      dir,
      specs,
      reportPath,
    }: {
      dir: string;
      specs: string[];
      reportPath: string;
    }) => {
      calls.groups.push(specs);
      calls.runs.push(specs.join(' '));
      makeReport(dir, specs, reportPath);
      return 0;
    },
  };
}

describe('副本跑端到端', () => {
  it('报告缺套或工作进程崩了就用 1 个工作进程重跑，并保住重跑报告', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'feng-e2e-group-')), '报告.json');
    temps.push(dirname(path));
    const logs: string[] = [];
    const specs = ['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts'];
    const seen: string[] = [];
    const runE2e = runE2eGroup({
      deps: {
        env: { FENG_E2E_WORKERS: '2' },
        runTests: ({ specs: group, reportPath, workers }) => {
          seen.push(workers);
          writeFileSync(
            reportPath,
            JSON.stringify({
              suites: group.map((spec) => ({
                file: spec.replace('tests/e2e/', ''),
                specs: [{ tests: [{ results: [{ status: 'passed' }] }] }],
              })),
            }),
          );
          return seen.length === 1
            ? {
                status: 1,
                tail: [
                  '[1/2] [端到端] › tests\\e2e\\a.spec.ts:1:1 › 第一套',
                  '    Error: worker process exited unexpectedly (code=3221225794, signal=null)',
                  '[2/2] [端到端] › tests\\e2e\\b.spec.ts:1:1 › 第二套',
                ].join('\n'),
              }
            : 0;
        },
      },
      dir: path,
      specs,
      reportPath: path,
      label: '第 1 组',
      log: (msg) => logs.push(msg),
    });
    expect(runE2e.workersSeen).toEqual(['2', '1']);
    expect(runE2e.retried).toBe(true);
    expect(runE2e.crashedSpecs).toEqual(['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts']);
    expect(runE2e.status).toBe(0);
    expect([...runE2e.byFile.keys()].sort()).toEqual(specs);
    const report = JSON.parse(runE2e.report) as { suites: unknown[] };
    expect(report.suites).toHaveLength(2);
    const joined = logs.join('\n');
    expect(joined).toContain('tests/e2e/a.spec.ts、tests/e2e/b.spec.ts');
    expect(joined).toContain('3221225794');
  });

  it('首跑报告空也重跑一次，重跑拿到了结果', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'feng-e2e-group-empty-')), '报告.json');
    temps.push(dirname(path));
    const logs: string[] = [];
    const specs = ['tests/e2e/a.spec.ts'];
    const seen: string[] = [];
    const runE2e = runE2eGroup({
      deps: {
        runTests: ({ reportPath, workers }) => {
          seen.push(workers);
          if (seen.length === 2) {
            writeFileSync(
              reportPath,
              JSON.stringify({
                suites: [
                  {
                    file: 'a.spec.ts',
                    specs: [{ tests: [{ results: [{ status: 'passed' }] }] }],
                  },
                ],
              }),
            );
          }
          return 1;
        },
      },
      dir: path,
      specs,
      reportPath: path,
      label: '这次',
      log: (msg) => logs.push(msg),
    });
    expect(runE2e.workersSeen).toEqual(['', '1']);
    expect(runE2e.retried).toBe(true);
    expect(runE2e.status).toBe(0);
    expect(runE2e.byFile.get('tests/e2e/a.spec.ts')?.count).toBe(1);
    expect(logs.join('\n')).toContain('报告里没有结果或工作进程崩了');
  });

  it('重跑也读不到报告时打出退出码和最后 20 行', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'feng-e2e-group-missing-')), '报告.json');
    temps.push(dirname(path));
    const logs: string[] = [];
    const lines = Array.from({ length: 30 }, (_, i) => '第 ' + (i + 1) + ' 行');
    const runE2e = runE2eGroup({
      deps: {
        runTests: () => ({ status: 7, tail: lines.join('\n') }),
      },
      dir: path,
      specs: ['tests/e2e/a.spec.ts'],
      reportPath: path,
      label: '这次',
      log: (msg) => logs.push(msg),
    });
    expect(runE2e.status).toBe(7);
    expect(runE2e.byFile.size).toBe(0);
    expect(runE2e.report).toBe('');
    const joined = logs.join('\n');
    expect(joined).toContain('退出码 7');
    expect(joined).toContain('第 11 行');
    expect(joined).not.toContain('第 10 行\n');
  });
  it('台账起 Playwright 不带 --reporter，reporter 全交给配置', () => {
    const args = playwrightArgs(['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts']);
    expect(args.join(' ')).toBe(
      'npx playwright test --config config/playwright.config.ts tests/e2e/a.spec.ts tests/e2e/b.spec.ts',
    );
    expect(args.some((arg) => arg.includes('--reporter'))).toBe(false);
  });

  it('配置设了 PLAYWRIGHT_JSON_OUTPUT_FILE 就产出 json reporter，outputFile 是那个绝对路径', async () => {
    const path = 'D:/repo/.cache/e2e-报告-1.json';
    const jsonl = 'D:/repo/.cache/e2e-报告-1.jsonl';
    try {
      vi.stubEnv('PLAYWRIGHT_JSON_OUTPUT_FILE', path);
      vi.stubEnv('FENG_E2E_LEDGER_JSONL', jsonl);
      vi.resetModules();
      const ledgerRun = await import('../../config/playwright.config');
      expect((ledgerRun.default as { reporter: unknown }).reporter).toEqual([
        ['line'],
        ['json', { outputFile: path }],
        ['../tests/e2e/helpers/ledger-reporter.mjs'],
      ]);
      vi.unstubAllEnvs();
      vi.resetModules();
      const plain = await import('../../config/playwright.config');
      // 直接跑也挂逐条 reporter：没给逐条文件时它收尾自己记账。
      expect((plain.default as { reporter: unknown }).reporter).toEqual([
        ['line'],
        ['../tests/e2e/helpers/ledger-reporter.mjs'],
      ]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('逐条 reporter 记的套名和账本一个口径（rootDir 是 testDir 时也得回到 tests/e2e/…）', async () => {
    const helperUrl = new URL('../e2e/helpers/ledger-reporter.mjs', import.meta.url).href;
    const { specFileOf } = (await import(helperUrl)) as {
      specFileOf: (rootDir: string, file: string) => string;
    };
    const repo = 'D:/repo';
    // 这台机器上 config.rootDir 是 testDir 本身（tests/e2e），从它上级拼会得到 e2e/a.spec.ts，账本一套都对不上。
    expect(specFileOf(`${repo}/tests/e2e`, `${repo}/tests/e2e/a.spec.ts`)).toBe(
      'tests/e2e/a.spec.ts',
    );
    expect(specFileOf(`${repo}/config`, `${repo}/tests/e2e/b.spec.ts`)).toBe('tests/e2e/b.spec.ts');
    expect(specFileOf(`${repo}/tests/e2e`, 'a.spec.ts')).toBe('tests/e2e/a.spec.ts');
    expect(specFileOf('D:\\repo\\tests\\e2e', 'D:\\repo\\tests\\e2e\\c.spec.ts')).toBe(
      'tests/e2e/c.spec.ts',
    );
  });

  it('逐条结果和 JSON 报告都有时以逐条为准', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'feng-e2e-group-jsonl-')), '报告.json');
    temps.push(dirname(path));
    const specs = ['tests/e2e/a.spec.ts'];
    const runE2e = runE2eGroup({
      deps: {
        runTests: ({ reportPath }: { reportPath: string }) => {
          writeFileSync(
            reportPath,
            JSON.stringify({
              suites: [
                {
                  file: 'a.spec.ts',
                  specs: [{ file: 'a.spec.ts', tests: [{ results: [{ status: 'passed' }] }] }],
                },
              ],
            }),
          );
          writeFileSync(
            ledgerJsonlPath(reportPath),
            JSON.stringify({ file: specs[0], status: 'failed' }) + '\n',
          );
          return 0;
        },
      },
      dir: path,
      specs,
      reportPath: path,
      label: '这次',
    });
    expect(runE2e.source).toBe('逐条');
    expect(runE2e.byFile.get(specs[0]!)?.failed).toBe(true);
  });

  it('JSON 报告没写出来时以逐条结果为准，这组照样并回主仓账本', async () => {
    const { root, dir, specs } = makeRepo(2);
    const calls = {
      builds: [] as string[],
      groups: [] as string[][],
      runs: [] as string[],
      installs: [] as string[],
    };
    const logs: string[] = [];
    const result = await runCopy({
      root,
      dir,
      deps: {
        ...depsOf(calls),
        log: (msg: string) => logs.push(msg),
        // 收尾报错、JSON 报告没写出来，只剩逐条结果。
        runTests: ({ specs: group, reportPath }: { specs: string[]; reportPath: string }) => {
          const file = ledgerJsonlPath(reportPath);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(
            file,
            group.map((spec) => JSON.stringify({ file: spec, status: 'passed' }) + '\n').join(''),
          );
          return { status: 1, tail: '[e2e 收尾] 1 个临时目录删不掉' };
        },
      },
    });
    expect(result.recorded).toEqual(specs);
    expect(Object.keys(readLedger(root).specs).sort()).toEqual([...specs].sort());
    expect(logs.join('\n')).not.toContain('读不到测试报告');
    // 报告和逐条结果跑完就收掉，不留到下一轮。
    expect(readdirSync(join(dir, '.cache')).filter((name) => name.startsWith('e2e-报告'))).toEqual(
      [],
    );
  });

  it('JSON 报告用 OUTPUT_FILE 传完整路径，不塞进 OUTPUT_NAME', () => {
    const path = 'D:/x/.cache/e2e-报告.json';
    expect(jsonReportEnv(path)['PLAYWRIGHT_JSON_OUTPUT_FILE']).toBe(path);
    expect(jsonReportEnv(path)['PLAYWRIGHT_JSON_OUTPUT_NAME']).toBe('报告.json');
    const windows = jsonReportEnv('C:\\\\repo\\\\.cache\\\\报告.json');
    expect(windows['PLAYWRIGHT_JSON_OUTPUT_FILE']).toBe('C:/repo/.cache/报告.json');
  });

  it('副本目录和出包目录同级、名字不同', () => {
    expect(e2eDirOf('D:/x/Feng')).toBe(join('D:/x', 'Feng-e2e'));
  });

  it('在干净副本里编译、分组跑、每组并回主仓账本；主仓工作区不动', async () => {
    const { root, dir, head, specs } = makeRepo(3);
    // 别人的半成品留在主仓：副本和账本都不能带上它。
    writeFileSync(join(root, '半成品.txt'), '别人没提交的代码');
    writeFileSync(join(root, specs[0]!), '// 覆盖：全部\n主仓改到一半的测试\n');
    const calls = {
      builds: [] as string[],
      groups: [] as string[][],
      runs: [] as string[],
      installs: [] as string[],
    };
    const result = await runCopy({
      root,
      dir,
      groupSize: 2,
      deps: depsOf(calls),
    });
    expect(result.created).toBe(true);
    expect(result.commit).toBe(head);
    expect(result.groups).toBe(2);
    expect(calls.installs).toEqual([dir]);
    expect(calls.builds).toEqual([dir]);
    expect(calls.groups.map((g) => g.length)).toEqual([2, 1]);
    expect(result.recorded).toEqual(specs);
    expect(result.exitCode).toBe(0);
    // 副本里是已提交的内容，不是主仓半成品
    expect(existsSync(join(dir, '半成品.txt'))).toBe(false);
    expect(readFileSync(join(dir, specs[0]!), 'utf8')).toContain(`test('t0'`);
    expect(readFileSync(join(dir, 'build-ok.txt'), 'utf8')).toBe('编好了');
    // 主仓账本并进了三套，提交号是副本 HEAD 的 12 位
    const ledger: Ledger = readLedger(root);
    expect(Object.keys(ledger.specs).sort()).toEqual([...specs].sort());
    for (const spec of specs) {
      expect(ledger.specs[spec]?.result).toBe('过');
      expect(ledger.specs[spec]?.commit).toBe(head.slice(0, 12));
      expect(ledger.specs[spec]?.ownFingerprint).toMatch(/^[0-9a-f]{16}$/u);
    }
    // 主仓里的半成品没被碰
    expect(readFileSync(join(root, '半成品.txt'), 'utf8')).toBe('别人没提交的代码');
    expect(readFileSync(join(root, specs[0]!), 'utf8')).toContain('主仓改到一半的测试');
    expect(existsSync(join(root, 'build-ok.txt'))).toBe(false);
  });

  it('按文件名挑待测：没列出的不跑、不并进账本', async () => {
    const { root, dir, specs } = makeRepo(3);
    const calls = {
      builds: [] as string[],
      groups: [] as string[][],
      runs: [] as string[],
      installs: [] as string[],
    };
    const result = await runCopy({
      root,
      dir,
      names: ['copy-1.spec.ts'],
      deps: depsOf(calls),
    });
    expect(result.picked).toEqual([specs[1]]);
    expect(result.recorded).toEqual([specs[1]]);
    expect(Object.keys(readLedger(root).specs)).toEqual([specs[1]]);
  });

  it('编译失败就停下报提交号，不跑测试、不改主仓账本', async () => {
    const { root, dir, head } = makeRepo(2);
    const calls = {
      builds: [] as string[],
      groups: [] as string[][],
      runs: [] as string[],
      installs: [] as string[],
    };
    const deps = depsOf(calls);
    await expect(
      runCopy({
        root,
        dir,
        deps: {
          ...deps,
          build: (target: string) => {
            calls.builds.push(target);
            throw new Error('apps/base/src/kernel/loader.ts(3,5): error TS2322');
          },
        },
      }),
    ).rejects.toThrow(`副本编译失败（提交 ${head.slice(0, 12)}）`);
    expect(calls.groups).toEqual([]);
    expect(readLedger(root).specs).toEqual({});
  });

  it('副本账本被改过时切提交不重建副本，账本改动原样保住', async () => {
    const { root, dir } = makeRepo(2);
    const calls = {
      builds: [] as string[],
      groups: [] as string[][],
      runs: [] as string[],
      installs: [] as string[],
    };
    const deps = depsOf(calls);
    await runCopy({ root, dir, groupSize: 2, deps });
    // 切到新提交前，副本里账本已被副本跑改过；下次切提交该照旧依赖，不删目录重装。
    writeFileSync(join(dir, 'docs', '测试状态', '账本.json'), '{"specs":{"本地改动":{}}}');
    const logs: string[] = [];
    writeFileSync(join(root, '新文件.txt'), '下一版');
    git(['add', '.'], root);
    git(['commit', '-qm', '第二版'], root);
    const result = await runCopy({
      root,
      dir,
      groupSize: 2,
      deps: { ...deps, log: (msg: string) => logs.push(msg) },
    });
    expect(result.created).toBe(false);
    expect(result.switched).toBe(true);
    expect(calls.installs.length).toBe(2);
    expect(logs.join('\n')).not.toContain('删掉重建');
    expect(readFileSync(join(dir, 'docs', '测试状态', '账本.json'), 'utf8')).toContain('本地改动');
    expect(existsSync(join(dir, '.cache', '副本跑账本备份'))).toBe(false);
  });

  it('报告目录不存在时先建，报告读得到并并回账本', async () => {
    const { root, dir, specs } = makeRepo(1);
    const calls = {
      builds: [] as string[],
      groups: [] as string[][],
      runs: [] as string[],
      installs: [] as string[],
    };
    const deps = depsOf(calls);
    rmSync(join(dir, '.cache'), { recursive: true, force: true });
    // 真跑靠 config 里的 json reporter 写报告；这里模拟 reporter 写盘时顺手建目录。
    const result = await runCopy({
      root,
      dir,
      deps: {
        ...deps,
        runTests: ({ specs: group, reportPath }: { specs: string[]; reportPath: string }) => {
          mkdirSync(dirname(reportPath), { recursive: true });
          writeFileSync(
            reportPath,
            JSON.stringify({
              suites: group.map((spec) => ({
                file: spec.replace('tests/e2e/', ''),
                specs: [{ tests: [{ results: [{ status: 'passed' }] }] }],
              })),
            }),
          );
          return 0;
        },
      },
    });
    expect(result.recorded).toEqual(specs);
    expect(Object.keys(readLedger(root).specs)).toEqual(specs);
  });

  it('读不到报告时打出退出码和最后 20 行，这组照旧留在待测', async () => {
    const { root, dir } = makeRepo(1);
    const calls = {
      builds: [] as string[],
      groups: [] as string[][],
      runs: [] as string[],
      installs: [] as string[],
    };
    const logs: string[] = [];
    const lines = Array.from({ length: 30 }, (_, i) => '第 ' + (i + 1) + ' 行');
    const result = await runCopy({
      root,
      dir,
      deps: {
        ...depsOf(calls),
        log: (msg: string) => logs.push(msg),
        runTests: () => ({ status: 7, tail: lines.join('\n') }),
      },
    });
    expect(result.recorded).toEqual([]);
    expect(result.exitCode).toBe(1);
    expect(Object.keys(readLedger(root).specs)).toEqual([]);
    const joined = logs.join('\n');
    expect(joined).toContain('Playwright 退出码 7');
    expect(joined).toContain('第 11 行');
    expect(joined).not.toContain('第 10 行\n');
    expect(joined).toContain('这组照旧留在待测');
  });

  it('有一套没过也把结果并回主仓，退出码非零', async () => {
    const { root, dir, specs } = makeRepo(2);
    const calls = {
      builds: [] as string[],
      groups: [] as string[][],
      runs: [] as string[],
      installs: [] as string[],
    };
    const deps = depsOf(calls);
    const result = await runCopy({
      root,
      dir,
      deps: {
        ...deps,
        runTests: ({ specs: group, reportPath }: { specs: string[]; reportPath: string }) => {
          calls.groups.push(group);
          writeFileSync(
            reportPath,
            JSON.stringify({
              suites: group.map((spec) => ({
                file: spec.replace('tests/e2e/', ''),
                specs: [
                  {
                    file: spec.replace('tests/e2e/', ''),
                    tests: [
                      {
                        results: [
                          {
                            status: spec === specs[1] ? 'timedOut' : 'passed',
                          },
                        ],
                      },
                    ],
                  },
                ],
              })),
            }),
          );
          return 1;
        },
      },
    });
    expect(result.failed).toEqual([specs[1]]);
    expect(result.exitCode).toBe(1);
    const ledger: Ledger = readLedger(root);
    expect(ledger.specs[specs[0]!]?.result).toBe('过');
    expect(ledger.specs[specs[1]!]?.result).toBe('没过');
  });
});
