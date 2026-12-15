import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ledgerJsonlPath,
  mergeResults,
  readLedger,
  resultsFromJsonl,
  runCopy,
  runE2eGroup,
} from '../../scripts/e2e-ledger.mjs';

const helperUrl = new URL('../e2e/helpers/ledger-reporter.mjs', import.meta.url).href;
const temps: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, maxRetries: 6, force: true });
});

interface ReporterInstance {
  onBegin(config: unknown, suite: unknown): void;
  onEnd(): Promise<void>;
  onTestEnd(
    test: { id?: string; location?: { file?: string } },
    result: { status: string; retry?: number },
  ): void;
}
type ReporterClass = new (options?: { root?: string; argv?: string[] }) => ReporterInstance;

async function reporterClass(): Promise<ReporterClass> {
  const mod = (await import(helperUrl)) as { default: ReporterClass };
  return mod.default;
}

function suiteOf(files: readonly string[], rootDir: string, perFile = 1) {
  return {
    suites: files.map((file) => ({
      specs: [
        {
          tests: Array.from({ length: perFile }, () => ({
            location: { file: join(rootDir, file) },
          })),
        },
      ],
    })),
  };
}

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

function makeRepo(root: string): string[] {
  mkdirSync(join(root, 'tests', 'e2e'), { recursive: true });
  mkdirSync(join(root, 'docs', '测试状态'), { recursive: true });
  git(['init', '-q'], root);
  git(['config', 'user.email', 'test@example.com'], root);
  git(['config', 'user.name', '某人'], root);
  const specs = ['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts'];
  for (const spec of specs)
    writeFileSync(join(root, spec), "// 覆盖：全部\nimport { test } from '@playwright/test';\n");
  writeFileSync(
    join(root, 'docs', '测试状态', '账本.json'),
    JSON.stringify({ specs: {}, manual: {} }) + '\n',
  );
  git(['add', '.'], root);
  git(['commit', '-qm', '第一版'], root);
  return specs;
}

describe('台账逐条结果的真实 reporter', () => {
  it('onBegin 按真实 rootDir 写计划条数，半途退出的一条 passed 判成没跑完', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-ledger-reporter-plan-'));
    temps.push(dir);
    const reportPath = join(dir, '报告.json');
    vi.stubEnv('FENG_E2E_LEDGER_JSONL', ledgerJsonlPath(reportPath));
    const Reporter = await reporterClass();
    const reporter = new Reporter();
    const repo = 'D:/repo';
    const rootDir = repo + '/tests/e2e';
    const a = 'tests/e2e/a.spec.ts';
    const b = 'tests/e2e/b.spec.ts';
    reporter.onBegin(
      { rootDir },
      {
        suites: [
          {
            specs: [
              {
                tests: [
                  { location: { file: repo + '/tests/e2e/a.spec.ts' } },
                  { location: { file: repo + '/tests/e2e/a.spec.ts' } },
                ],
              },
            ],
          },
          { specs: [{ tests: [{ location: { file: 'b.spec.ts' } }] }] },
        ],
      },
    );
    reporter.onTestEnd({ location: { file: repo + '/tests/e2e/a.spec.ts' } }, { status: 'passed' });
    const text = readFileSync(ledgerJsonlPath(reportPath), 'utf8');
    const lines = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([
      { kind: 'plan', file: a, planned: 2 },
      { kind: 'plan', file: b, planned: 1 },
      { kind: 'test', file: a, testId: '', retry: 0, status: 'passed' },
    ]);
    const byFile = resultsFromJsonl(text);
    expect(byFile.get(a)).toEqual({ failed: false, count: 1, incomplete: true });
    expect(byFile.get(b)).toEqual({ failed: false, count: 0, incomplete: true });
  });

  it('云端重试：同一用例先失败、重试一次过了，按最后一次记过；重试还挂才算没过（复审 R19）', async () => {
    const file = 'tests/e2e/a.spec.ts';
    const flaky = resultsFromJsonl(
      [
        JSON.stringify({ kind: 'plan', file, planned: 2 }),
        JSON.stringify({ kind: 'test', file, testId: 't1', retry: 0, status: 'failed' }),
        JSON.stringify({ kind: 'test', file, testId: 't2', retry: 0, status: 'passed' }),
        JSON.stringify({ kind: 'test', file, testId: 't1', retry: 1, status: 'passed' }),
      ].join('\n'),
    );
    expect(flaky.get(file)).toEqual({ failed: false, count: 2 });

    const broken = resultsFromJsonl(
      [
        JSON.stringify({ kind: 'plan', file, planned: 1 }),
        JSON.stringify({ kind: 'test', file, testId: 't1', retry: 0, status: 'failed' }),
        JSON.stringify({ kind: 'test', file, testId: 't1', retry: 1, status: 'timedOut' }),
      ].join('\n'),
    );
    expect(broken.get(file)).toEqual({ failed: true, count: 1 });

    // reporter 真的把用例编号和第几次重试写进行里。
    const Reporter = await reporterClass();
    const reporter = new Reporter() as ReporterInstance & { writeEntry: (entry: unknown) => void };
    const lines: unknown[] = [];
    reporter.writeEntry = (entry: unknown) => {
      lines.push(entry);
    };
    reporter.onTestEnd(
      { id: 'abc', location: { file: 'D:/x/tests/e2e/a.spec.ts' } },
      { status: 'passed', retry: 1 },
    );
    expect(lines).toEqual([{ kind: 'test', file, testId: 'abc', retry: 1, status: 'passed' }]);
  });

  it('合并按保守口径：报告里的失败盖不成过，条数取大，没跑完也留着', () => {
    const file = 'tests/e2e/a.spec.ts';
    const jsonl = resultsFromJsonl(
      [
        JSON.stringify({ kind: 'plan', file, planned: 2 }),
        JSON.stringify({ kind: 'test', file, status: 'passed' }),
        '{坏行',
      ].join('\n'),
    );
    // 报告记了 2 条失败、逐条只剩 1 条 passed：失败盖不成过，条数取大，没跑完留着。
    expect(mergeResults(jsonl, new Map([[file, { failed: true, count: 2 }]])).get(file)).toEqual({
      failed: true,
      count: 2,
      incomplete: true,
    });
    expect(mergeResults(jsonl, new Map([[file, { failed: false, count: 2 }]])).get(file)).toEqual({
      failed: false,
      count: 2,
      incomplete: true,
    });
    expect(
      mergeResults(
        new Map([[file, { failed: true, count: 2 }]]),
        new Map([[file, { failed: false, count: 3 }]]),
      ).get(file),
    ).toEqual({ failed: true, count: 3 });
  });

  it('逐条只跑一半就触发单 worker 重跑，重跑仍不够时退出码照旧、结果不记过', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-ledger-reporter-retry-'));
    temps.push(dir);
    const reportPath = join(dir, '报告.json');
    vi.stubEnv('FENG_E2E_LEDGER_JSONL', ledgerJsonlPath(reportPath));
    const Reporter = await reporterClass();
    const reporter = new Reporter();
    const spec = 'tests/e2e/a.spec.ts';
    const rootDir = join(dir, 'tests', 'e2e');
    const seen: string[] = [];
    const run = runE2eGroup({
      deps: {
        env: { FENG_E2E_WORKERS: '2' },
        runTests: ({ workers }) => {
          seen.push(workers);
          // 计划 2 条，只跑完 1 条就半途退出。
          reporter.onBegin({ rootDir }, suiteOf(['a.spec.ts'], rootDir, 2));
          reporter.onTestEnd(
            { location: { file: join(rootDir, 'a.spec.ts') } },
            { status: 'passed' },
          );
          return { status: 7, tail: '工作进程半途退出' };
        },
      },
      dir,
      specs: [spec],
      reportPath,
      label: '这次',
      log: () => undefined,
    });
    expect(seen).toEqual(['2', '1']);
    expect(run.retried).toBe(true);
    expect(run.byFile.get(spec)).toEqual({ failed: false, count: 1, incomplete: true });
    expect(run.status).toBe(7);
  });

  it('副本跑半途退出只剩一条 passed 时不记进账本，退出码非零并打出诊断', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'feng-ledger-reporter-copy-'));
    temps.push(tmp);
    const root = join(tmp, 'main');
    const copy = join(tmp, 'copy');
    const specs = makeRepo(root);
    const Reporter = await reporterClass();
    const logs: string[] = [];
    const result = await runCopy({
      root,
      dir: copy,
      deps: {
        git,
        install: () => {
          mkdirSync(join(copy, 'node_modules'), { recursive: true });
        },
        build: () => undefined,
        log: (msg: string) => logs.push(msg),
        runTests: ({ specs: group, reportPath }) => {
          vi.stubEnv('FENG_E2E_LEDGER_JSONL', ledgerJsonlPath(reportPath));
          const reporter = new Reporter();
          reporter.onBegin(
            { rootDir: join(copy, 'tests', 'e2e') },
            suiteOf(
              group.map((spec) => spec.replace('tests/e2e/', '')),
              join(copy, 'tests', 'e2e'),
              2,
            ),
          );
          reporter.onTestEnd(
            { location: { file: join(copy, group[0] ?? '') } },
            { status: 'passed' },
          );
          return { status: 7, tail: '工作进程半途退出' };
        },
      },
    });
    expect(result.recorded).toEqual([]);
    expect(Object.keys(readLedger(root).specs)).toEqual([]);
    expect(result.exitCode).toBe(1);
    const joined = logs.join('\n');
    expect(joined).toContain('读不到测试报告');
    expect(joined).toContain('退出码 7');
    expect(specs).toHaveLength(2);
  });
});

describe('直接跑 npx playwright test 也记进测过账本', () => {
  const cli = ['node', 'playwright/cli.js', 'test', '--config', 'config/playwright.config.ts'];

  it('没给逐条文件时收尾按 HEAD 指纹记账：过的记过、挂的记没过，来源写直接跑', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-ledger-direct-'));
    temps.push(dir);
    const [a, b] = makeRepo(dir);
    vi.stubEnv('FENG_E2E_LEDGER_JSONL', '');
    vi.stubEnv('CI', '');
    const Reporter = await reporterClass();
    const reporter = new Reporter({ root: dir, argv: cli });
    reporter.onBegin({ rootDir: join(dir, 'tests', 'e2e') }, suiteOf([a!, b!], dir));
    reporter.onTestEnd({ id: 'a1', location: { file: join(dir, a!) } }, { status: 'passed' });
    reporter.onTestEnd({ id: 'b1', location: { file: join(dir, b!) } }, { status: 'failed' });
    await reporter.onEnd();
    const ledger = readLedger(dir) as { specs: Record<string, { result: string; 来源?: string }> };
    expect(ledger.specs[a!]?.result).toBe('过');
    expect(ledger.specs[b!]?.result).toBe('没过');
    expect(ledger.specs[a!]?.来源).toBe('直接跑');
  });

  it('只跑了部分用例、更新基线、只列用例、云端的都不记', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-ledger-direct-skip-'));
    temps.push(dir);
    const [a] = makeRepo(dir);
    vi.stubEnv('FENG_E2E_LEDGER_JSONL', '');
    vi.stubEnv('CI', '');
    const Reporter = await reporterClass();
    const reporter = new Reporter({ root: dir, argv: [...cli, '-g', '某一条'] });
    reporter.onBegin({ rootDir: join(dir, 'tests', 'e2e') }, suiteOf([a!], dir));
    reporter.onTestEnd({ id: 'a1', location: { file: join(dir, a!) } }, { status: 'passed' });
    await reporter.onEnd();
    expect(readLedger(dir).specs).toEqual({});

    const { directSkipReason } = (await import(helperUrl)) as {
      directSkipReason: (argv: string[], env: Record<string, string>) => string;
    };
    expect(directSkipReason(cli, {})).toBe('');
    expect(directSkipReason([...cli, 'tests/e2e/a.spec.ts'], {})).toBe('');
    expect(directSkipReason([...cli, '--grep=x'], {})).not.toBe('');
    expect(directSkipReason([...cli, 'tests/e2e/a.spec.ts:42'], {})).not.toBe('');
    expect(directSkipReason([...cli, '--last-failed'], {})).not.toBe('');
    expect(directSkipReason([...cli, '--update-snapshots'], {})).not.toBe('');
    expect(directSkipReason([...cli, '--list'], {})).not.toBe('');
    expect(directSkipReason(cli, { CI: 'true' })).not.toBe('');
  });
});
