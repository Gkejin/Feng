// 覆盖：plugins/health/server 的体检报告落盘与读法
/**
 * 体检报告落盘：每次体检写一份带时刻的报告，只留最近 30 份，读法按时间倒序。
 * 全程内存文件口和假执行器，一条真实命令都不跑，也不碰用户数据目录。
 */
import { join, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { HEALTH_SERVICE_NAME, STATUS_PROBLEM } from '../../plugins/health/check.mjs';
import type { CommandExecutor, ExecResult, HealthRow } from '../../plugins/health/check.mjs';
import {
  KEEP_REPORT_COUNT,
  REDACTED,
  reportFileName,
  saveHealthReport,
} from '../../plugins/health/reports.mjs';
import apply from '../../plugins/health/server/index.mjs';
import type { HealthPluginContext, HealthService } from '../../plugins/health/server/index.mjs';

const DATA_DIR = join('C:', '数据', '设置', '插件数据', 'health');

function ok(stdout: string): ExecResult {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

function failed(): ExecResult {
  return { stdout: '', stderr: '', exitCode: 1, timedOut: false };
}

/** 内存文件口：和基座 ScopedFs 的形状一样，只实现体检用到的那几个方法。 */
function memoryFs() {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const fs = {
    resolve: (path: string) => path,
    readText: (path: string) => {
      const text = files.get(path);
      return text === undefined
        ? Promise.reject(new Error('ENOENT ' + path))
        : Promise.resolve(text);
    },
    writeText: (path: string, text: string) => {
      files.set(path, text);
      return Promise.resolve();
    },
    writeTextAtomic: (path: string, text: string) => {
      files.set(path, text);
      return Promise.resolve();
    },
    exists: (path: string) => Promise.resolve(files.has(path) || dirs.has(path)),
    list: (path: string) => {
      const prefix = path.endsWith(sep) ? path : path + sep;
      return Promise.resolve(
        [...files.keys()]
          .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes(sep))
          .map((key) => key.slice(prefix.length)),
      );
    },
    mkdir: (path: string) => {
      dirs.add(path);
      return Promise.resolve();
    },
    remove: (path: string) => {
      files.delete(path);
      return Promise.resolve();
    },
  };
  return { fs, files };
}

interface Harness {
  readonly events: { readonly event: string; readonly payload: Record<string, unknown> }[];
  readonly service: HealthService;
  readonly listeners: Map<string, (payload: Record<string, unknown>) => unknown>;
  readonly dispose: () => void;
}

function makePlugin(fs: ReturnType<typeof memoryFs>['fs'], dataDir: string): Harness {
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const provided = new Map<string, HealthService>();
  const listeners = new Map<string, (payload: Record<string, unknown>) => unknown>();
  const ctx: HealthPluginContext = {
    emit(event, payload) {
      events.push({ event, payload });
    },
    on(event, handler) {
      listeners.set(event, handler);
      return () => {
        listeners.delete(event);
      };
    },
    fs: () => fs,
  };
  const dispose = apply(ctx, {
    provide(name, value) {
      provided.set(name, value);
      return { dispose: () => provided.delete(name) };
    },
    dataDir,
  });
  const service = provided.get(HEALTH_SERVICE_NAME);
  if (service === undefined) {
    throw new Error('没登记 ' + HEALTH_SERVICE_NAME + ' 服务');
  }
  return { events, service, listeners, dispose };
}

function overrides(now: number, executor: CommandExecutor = onlyGitVersion) {
  return {
    executor,
    readEnvironment: () => ({ PATH: '', PATHEXT: '.EXE' }),
    isFile: () => false,
    findMarvis: () => ({ found: false, where: null, how: null }),
    now: () => now,
  };
}

/** 只回 Git 版本，其余一律跑不通：Git 行记「有问题」，报告里一定有修法。 */
const onlyGitVersion: CommandExecutor = (argv) =>
  Promise.resolve(argv[0] === 'git' ? ok('git version 2.45.1.windows.1\n') : failed());

function problemRow(): HealthRow {
  return {
    id: 'git',
    label: 'Git',
    level: 'required',
    status: STATUS_PROBLEM,
    line: 'Git 没装，工作副本功能用不了',
    fix: '按官方安装页装好 Git 后重开风',
    checks: [],
  };
}

describe('每次体检写一份报告', () => {
  it('体检完在插件数据目录写出带时刻的报告，内容是各项结论和修法', async () => {
    const { fs, files } = memoryFs();
    const { service } = makePlugin(fs, DATA_DIR);
    const now = Date.UTC(2026, 11, 12, 15, 23, 3, 123);

    const report = await service.runHealthCheck(overrides(now));

    expect(files.size).toBe(1);
    expect(report.reportFile).toBe(reportFileName(now));
    const text = files.get(join(DATA_DIR, report.reportFile ?? '')) ?? '';
    const document = JSON.parse(text) as Record<string, unknown>;
    expect(document['checkedAt']).toBe(now);
    const rows = document['rows'] as { id: string; line: string; fix: string | null }[];
    expect(rows.map((row) => row.id)).toEqual(report.rows.map((row) => row.id));
    expect(rows.some((row) => typeof row.fix === 'string' && row.fix !== '')).toBe(true);
    expect(rows.some((row) => row.line !== '')).toBe(true);
    const problems = document['problems'] as { id: string; fix: string | null }[];
    expect(problems.map((row) => row.id)).toEqual(
      report.rows.filter((row) => row.status === STATUS_PROBLEM).map((row) => row.id),
    );
    expect(problems[0]?.fix).toContain('按官方安装页装好 Git 后重开风');
  });

  it('报告里不出现令牌、密钥和邮箱样子的字串', async () => {
    const { fs, files } = memoryFs();
    const { service, listeners } = makePlugin(fs, DATA_DIR);
    listeners.get('member-registry/state')?.({ members: [{ id: 'codex', label: 'Codex' }] });
    // 拼出来：源码里不留连续的令牌样子，运行时仍是完整一串，用来验脱敏。
    const secret = ['sk', 'test', '0123456789abcdef0123456789'].join('-');
    const executor: CommandExecutor = (argv) => {
      const command = argv.join(' ');
      if (command === 'codex login status') {
        return Promise.resolve(ok('Logged in as someone@example.com token=' + secret + '\n'));
      }
      if (command === 'codex --version') return Promise.resolve(ok('codex 1.2.3\n'));
      return Promise.resolve(argv[0] === 'git' ? ok('git version 2.45.1.windows.1\n') : failed());
    };

    const report = await service.runHealthCheck({
      ...overrides(Date.UTC(2026, 11, 12, 16, 0, 0, 0), executor),
      isFile: (path: string) => /codex(\.exe)?$/iu.test(path),
      readEnvironment: () => ({ PATH: 'C:\\tools', PATHEXT: '.EXE' }),
    });

    const text = files.get(join(DATA_DIR, report.reportFile ?? '')) ?? '';
    expect(text).toContain('已登录');
    expect(text).toContain(REDACTED);
    expect(text).not.toContain('someone@example.com');
    expect(text).not.toContain(secret);
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/u);
    expect(text).not.toMatch(/sk-[A-Za-z0-9_-]{16,}/u);
  });

  it('超过 30 份就删最旧的，目录里只剩最近 30 份', async () => {
    const { fs, files } = memoryFs();
    const { service } = makePlugin(fs, DATA_DIR);
    const base = Date.UTC(2026, 0, 1, 0, 0, 0);
    for (let index = 0; index < KEEP_REPORT_COUNT; index += 1) {
      const name = reportFileName(base + index * 60_000);
      if (name === null) throw new Error('算不出报告文件名');
      files.set(
        join(DATA_DIR, name),
        JSON.stringify({ version: 1, checkedAt: base + index * 60_000, rows: [] }),
      );
    }

    const report = await service.runHealthCheck(overrides(base + 100 * 60_000));

    const names = [...files.keys()].map((path) => path.slice(DATA_DIR.length + 1));
    expect(names).toHaveLength(KEEP_REPORT_COUNT);
    expect(names).not.toContain(reportFileName(base));
    expect(names).toContain(report.reportFile);
  });
});

describe('读最近几次报告', () => {
  it('按时间倒序取，带出上次几点跑的、几项有问题', async () => {
    const { fs } = memoryFs();
    const { service } = makePlugin(fs, DATA_DIR);
    const base = Date.UTC(2026, 11, 12, 8, 0, 0);
    await saveHealthReport({
      fs,
      dataDir: DATA_DIR,
      report: { checkedAt: base, rows: [], skipped: [], durationMs: 10 },
    });
    await saveHealthReport({
      fs,
      dataDir: DATA_DIR,
      report: { checkedAt: base + 3_600_000, rows: [problemRow()], skipped: [], durationMs: 20 },
    });
    await saveHealthReport({
      fs,
      dataDir: DATA_DIR,
      report: {
        checkedAt: base + 7_200_000,
        rows: [problemRow(), { ...problemRow(), id: 'data-dir' }],
        skipped: [],
        durationMs: 30,
      },
    });

    const recent = await service.recentReports(2);

    expect(recent.map((entry) => entry.checkedAt)).toEqual([base + 7_200_000, base + 3_600_000]);
    expect(recent[0]?.summary.problem).toBe(2);
    expect(recent[0]?.problems).toHaveLength(2);
    expect(recent[1]?.summary.problem).toBe(1);
    expect(recent[0]?.checkedAtText).toBe(recent[0]?.checkedAtText.trim());
    expect(recent[0]?.checkedAtText).not.toBe('时间未知');
  });

  it('还没跑过体检时给空数组，不炸', async () => {
    const { fs } = memoryFs();
    const { service } = makePlugin(fs, DATA_DIR);
    expect(await service.recentReports()).toEqual([]);
  });
});
