/**
 * M13 体检插件的单元测试：全程用临时目录造假的 PATH 和假执行器，一条真实命令都不跑。
 */
import type { execFile } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  HEALTH_COMMAND_EVENT,
  HEALTH_PROGRESS_EVENT,
  HEALTH_REPORT_EVENT,
  HEALTH_SERVICE_NAME,
  RUN_HEALTH_CHECK_OP,
  STATUS_OK,
  STATUS_PROBLEM,
  STATUS_UNKNOWN,
  LEVEL_REQUIRED,
  LEVEL_SUGGESTED,
  LEVEL_OPTIONAL,
  runHealthCheck,
} from '../../plugins/health/check.mjs';
import type {
  CommandExecutor,
  EnvironmentView,
  ExecResult,
  HealthDependency,
  HealthItem,
  HealthItemName,
  HealthReport,
  HealthRow,
  MarvisLookup,
} from '../../plugins/health/check.mjs';
import { createDataDirProbe } from '../../plugins/health/data-dir.mjs';
import apply from '../../plugins/health/server/index.mjs';
import type { HealthPluginContext, HealthService } from '../../plugins/health/server/index.mjs';
import {
  createMarvisFinder,
  createProcessExecutor,
  marvisInstallCandidates,
} from '../../plugins/health/exec.mjs';

const tempDirs: string[] = [];
const marvisMissing: MarvisLookup = { found: false, where: null, how: null };

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeBinDir(files: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'm13-health-'));
  tempDirs.push(dir);
  for (const name of files) {
    writeFileSync(join(dir, name), '');
  }
  return dir;
}

function realIsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** 测试里用真实 fs 读目录名，替代插件运行时由基座注入的 ctx.fs.list。 */
function realReadDirectory(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function makeEnv(dirs: readonly string[]): EnvironmentView {
  return { PATH: dirs.join(';'), PATHEXT: '.EXE;.CMD' };
}

function ok(stdout: string): ExecResult {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

function failed(exitCode: number): ExecResult {
  return { stdout: '', stderr: '', exitCode, timedOut: false };
}

function timedOut(): ExecResult {
  return { stdout: '', stderr: '', exitCode: -1, timedOut: true };
}

interface ExecutorHarness {
  readonly calls: readonly { readonly argv: readonly string[]; readonly timeoutMs: number }[];
  readonly executor: CommandExecutor;
}

function makeExecutor(handle: (argv: readonly string[]) => ExecResult): ExecutorHarness {
  const calls: { argv: readonly string[]; timeoutMs: number }[] = [];
  const executor: CommandExecutor = (argv, options) => {
    calls.push({ argv: [...argv], timeoutMs: options.timeoutMs });
    return Promise.resolve(handle(argv));
  };
  return { calls, executor };
}

interface DependencyOptions {
  readonly executor: CommandExecutor;
  readonly dirs: readonly string[];
  readonly members?: readonly { readonly id: string; readonly label: string }[];
  readonly marvis?: MarvisLookup;
  readonly probeDataDir?: () => { ok: boolean; detail: string; path?: string };
}

function makeDependencies(options: DependencyOptions): HealthDependency {
  const dependencies: HealthDependency = {
    members: options.members ?? [],
    executor: options.executor,
    readEnvironment: () => makeEnv(options.dirs),
    isFile: realIsFile,
    findMarvis: () => options.marvis ?? marvisMissing,
    now: () => 0,
    probeDataDir: options.probeDataDir ?? (() => ({ ok: true, detail: '测试数据目录' })),
  };
  return dependencies;
}

function rowOf(report: HealthReport, id: string): HealthRow {
  const found = report.rows.find((row) => row.id === id);
  if (found === undefined) {
    throw new Error(`报告里没有 ${id}`);
  }
  return found;
}

function itemOf(row: HealthRow, name: HealthItemName): HealthItem {
  const found = row.checks.find((check) => check.name === name);
  if (found === undefined) {
    throw new Error(`${row.id} 没有 ${name} 这一项`);
  }
  return found;
}

interface PluginHarness {
  readonly events: { readonly event: string; readonly payload: Record<string, unknown> }[];
  readonly provided: Map<string, HealthService>;
  readonly listeners: Map<string, (payload: Record<string, unknown>) => unknown>;
  readonly dispose: () => void;
}

function makePlugin(context: Record<string, unknown>): PluginHarness {
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const provided = new Map<string, HealthService>();
  const listeners = new Map<string, (payload: Record<string, unknown>) => unknown>();
  const ctx: HealthPluginContext = {
    ...context,
    emit(event, payload) {
      events.push({ event, payload });
    },
    on(event, handler) {
      listeners.set(event, handler);
      return () => {
        listeners.delete(event);
      };
    },
  };
  const dispose = apply(ctx, {
    provide(name, value) {
      provided.set(name, value);
      return {
        dispose: () => {
          provided.delete(name);
        },
      };
    },
  });
  return { events, provided, listeners, dispose };
}

describe('M13 体检插件', () => {
  it('装了、版本命令正常返回：记「正常」并带版本号', async () => {
    const bin = makeBinDir(['qoder.EXE']);
    const harness = makeExecutor((argv) => (argv[0] === 'qoder' ? ok('qoder 0.3.1\n') : failed(1)));
    const report = await runHealthCheck(
      makeDependencies({
        members: [{ id: 'qoder', label: 'Qoder CLI' }],
        executor: harness.executor,
        dirs: [bin],
      }),
    );

    const row = rowOf(report, 'qoder');
    expect(itemOf(row, 'installed').status).toBe(STATUS_OK);
    expect(itemOf(row, 'installed').executablePath).toBe(join(bin, 'qoder.EXE'));
    expect(itemOf(row, 'version').status).toBe(STATUS_OK);
    expect(itemOf(row, 'version').version).toBe('0.3.1');
    expect(itemOf(row, 'version').detail).toContain('0.3.1');
    expect(itemOf(row, 'login').status).toBe(STATUS_UNKNOWN);
    expect(itemOf(row, 'quota').status).toBe(STATUS_UNKNOWN);
    // 登录查不了不拉低这一行；额度一律查不了，不参与状态
    expect(row.status).toBe(STATUS_OK);
  });

  it('PATH 里没有：记「有问题」，句子只说后果，修法和安装页链接留在 fix', async () => {
    const empty = makeBinDir([]);
    const harness = makeExecutor(() => failed(1));
    const report = await runHealthCheck(
      makeDependencies({
        members: [{ id: 'qoder', label: 'Qoder CLI' }],
        executor: harness.executor,
        dirs: [empty],
      }),
    );

    const row = rowOf(report, 'qoder');
    const installed = itemOf(row, 'installed');
    expect(installed.status).toBe(STATUS_PROBLEM);
    expect(installed.fix).toContain('https://qoder.com/install');
    expect(row.status).toBe(STATUS_PROBLEM);
    // 规格「句子写法」：一行只写后果，不写路径、命令、网址
    expect(row.line).toBe('这台电脑上还没装 Qoder CLI，装完就能一起干活');
    expect(row.fix).toContain('https://qoder.com/install');
    // 没装就不跑版本命令
    expect(harness.calls.some((call) => call.argv[0] === 'qoder')).toBe(false);
  });

  it('版本命令超时或退出码非 0：claude、codex 记「查不了」，其余记「有问题」', async () => {
    const bin = makeBinDir(['claude.EXE', 'codex.EXE', 'qoder.EXE']);
    const harness = makeExecutor((argv) => {
      if (argv[1] === '--version') {
        return argv[0] === 'codex' ? failed(2) : timedOut();
      }
      return failed(1);
    });
    const report = await runHealthCheck(
      makeDependencies({
        members: [
          { id: 'claude', label: 'Claude Code' },
          { id: 'codex', label: 'Codex' },
          { id: 'qoder', label: 'Qoder CLI' },
        ],
        executor: harness.executor,
        dirs: [bin],
      }),
    );

    const claudeVersion = itemOf(rowOf(report, 'claude'), 'version');
    expect(claudeVersion.status).toBe(STATUS_UNKNOWN);
    expect(claudeVersion.detail).toContain('未核实');
    expect(claudeVersion.fix).toBeNull();
    expect(rowOf(report, 'claude').status).toBe(STATUS_UNKNOWN);

    const codexVersion = itemOf(rowOf(report, 'codex'), 'version');
    expect(codexVersion.status).toBe(STATUS_UNKNOWN);
    expect(codexVersion.detail).toContain('未核实');

    const qoderVersion = itemOf(rowOf(report, 'qoder'), 'version');
    expect(qoderVersion.status).toBe(STATUS_PROBLEM);
    expect(qoderVersion.detail).toContain('超时');
    expect(qoderVersion.fix).not.toBeNull();
    expect(rowOf(report, 'qoder').status).toBe(STATUS_PROBLEM);
  });

  it('codex login status：已登录记「正常」，没登录记「有问题」并给修法', async () => {
    const bin = makeBinDir(['codex.EXE']);
    const members = [{ id: 'codex', label: 'Codex' }];

    const loggedIn = makeExecutor((argv) =>
      argv[1] === '--version' ? ok('codex 0.2.0\n') : ok('Logged in as demo@example.com\n'),
    );
    const reportA = await runHealthCheck(
      makeDependencies({ members, executor: loggedIn.executor, dirs: [bin] }),
    );
    const loginA = itemOf(rowOf(reportA, 'codex'), 'login');
    expect(loginA.status).toBe(STATUS_OK);
    expect(loginA.detail).toContain('demo@example.com');

    const loggedOut = makeExecutor((argv) =>
      argv[1] === '--version' ? ok('codex 0.2.0\n') : ok('Not logged in\n'),
    );
    const reportB = await runHealthCheck(
      makeDependencies({ members, executor: loggedOut.executor, dirs: [bin] }),
    );
    const rowB = rowOf(reportB, 'codex');
    const loginB = itemOf(rowB, 'login');
    expect(loginB.status).toBe(STATUS_PROBLEM);
    expect(loginB.fix).toContain('codex login');
    expect(rowB.label).toBe('Codex 命令行（codex）');
    expect(rowB.status).toBe(STATUS_PROBLEM);
    expect(rowB.line).toBe('Codex 命令行（codex）装了，但还没登录，现在用不了它');
    expect(rowB.fix).toContain('codex login');
    expect(rowOf(reportA, 'codex').line).toBe('Codex 命令行（codex）装了，也登录了，能接活');
    // 额度查不了是常态，写着「能接活」的行要是正常，不能拖成查不了
    expect(rowOf(reportA, 'codex').status).toBe(STATUS_OK);
  });

  it('Git 在 PATH 里、git version 跑得通：这一行正常，登录和额度不算', async () => {
    const bin = makeBinDir(['git.EXE']);
    const harness = makeExecutor((argv) =>
      argv[0] === 'git' && argv[1] === 'version' ? ok('git version 2.45.1.windows.1\n') : failed(1),
    );
    const report = await runHealthCheck(
      makeDependencies({ executor: harness.executor, dirs: [bin] }),
    );

    const git = rowOf(report, 'git');
    expect(itemOf(git, 'version').status).toBe(STATUS_OK);
    expect(itemOf(git, 'login').status).toBe(STATUS_UNKNOWN);
    expect(git.line).toBe('Git 装了，工作副本能用');
    expect(git.status).toBe(STATUS_OK);
  });

  it('Git 在 PATH 里、git version 超时：记「查不了」并带 timedOut，句子说没查完不叫重装', async () => {
    const bin = makeBinDir(['git.EXE']);
    const harness = makeExecutor((argv) =>
      argv[0] === 'git' && argv[1] === 'version' ? timedOut() : failed(1),
    );
    const report = await runHealthCheck(
      makeDependencies({ executor: harness.executor, dirs: [bin] }),
    );

    const git = rowOf(report, 'git');
    const version = itemOf(git, 'version');
    expect(version.timedOut).toBe(true);
    expect(version.status).toBe(STATUS_UNKNOWN);
    expect(git.status).not.toBe(STATUS_PROBLEM);
    expect(git.line).toContain('没查完');
    expect(version.fix ?? '').not.toContain('重装');
    expect(git.fix ?? '').not.toContain('重装');
  });

  it('Git 注册表有、PATH 没有：判成装了但不在 PATH，修法写对', async () => {
    const empty = makeBinDir([]);
    const harness = makeExecutor((argv) => {
      if (argv[0] !== 'reg') {
        return failed(1);
      }
      if (argv[2] === 'HKLM\\Software\\GitForWindows') {
        return ok(
          '\r\nHKEY_LOCAL_MACHINE\\Software\\GitForWindows\r\n' +
            '    InstallPath    REG_SZ    C:\\Program Files\\Git\r\n\r\n',
        );
      }
      return failed(1);
    });
    const report = await runHealthCheck(
      makeDependencies({ executor: harness.executor, dirs: [empty] }),
    );

    const git = rowOf(report, 'git');
    const installed = itemOf(git, 'installed');
    expect(installed.status).toBe(STATUS_PROBLEM);
    expect(installed.detail).toContain('装了但不在 PATH');
    expect(installed.detail).toContain('C:\\Program Files\\Git');
    expect(installed.fix).toBe('把 C:\\Program Files\\Git\\cmd 加进 PATH 后重开风');
    expect(itemOf(git, 'version').status).toBe(STATUS_UNKNOWN);
    expect(git.status).toBe(STATUS_PROBLEM);
  });

  it('Git 注册表和 PATH 都没有：说明写没装 Git，工作副本功能用不了', async () => {
    const empty = makeBinDir([]);
    const harness = makeExecutor(() => failed(1));
    const report = await runHealthCheck(
      makeDependencies({ executor: harness.executor, dirs: [empty] }),
    );

    const installed = itemOf(rowOf(report, 'git'), 'installed');
    expect(installed.status).toBe(STATUS_PROBLEM);
    expect(installed.detail).toBe('没装 Git，工作副本功能用不了');
    expect(installed.fix).toContain('https://git-for-windows.github.io/');
  });

  it('PATH 预热只为还在用的命令找文件：Qoder、CodeBuddy、DSH 已停用，不再找', async () => {
    const bin = makeBinDir([]);
    const probed: string[] = [];
    const plugin = makePlugin({
      fs: () => ({
        list: () => Promise.resolve([]),
        exists: (path: string) => {
          probed.push(path);
          return Promise.resolve(false);
        },
      }),
    });
    // 这次体检要查的成员名册：只报还在用的成员，停用的 Qoder、CodeBuddy、DSH 不在名册里。
    plugin.listeners.get('member-registry/state')?.({
      type: 'member-registry/state',
      pluginId: 'member-registry',
      members: [
        { id: 'claude', label: 'Claude Code' },
        { id: 'codex', label: 'Codex' },
      ],
    });
    const service = plugin.provided.get(HEALTH_SERVICE_NAME);
    if (service === undefined) {
      throw new Error(`没登记 ${HEALTH_SERVICE_NAME} 服务`);
    }
    await service.runHealthCheck({
      executor: makeExecutor(() => failed(1)).executor,
      readEnvironment: () => makeEnv([bin]),
      findMarvis: () => marvisMissing,
    });

    expect(probed).toContain(join(bin, 'claude.EXE'));
    expect(probed).toContain(join(bin, 'codex.EXE'));
    expect(probed).toContain(join(bin, 'git.EXE'));
    expect(probed.some((path) => /qoder|codebuddy|dsh/iu.test(path))).toBe(false);
  });

  it('整个体检不跑真实命令：假执行器记下的调用就是全部调用', async () => {
    const bin = makeBinDir(['qoder.EXE', 'codex.EXE']);
    const harness = makeExecutor((argv) => {
      if (argv[0] === 'qoder') {
        return ok('qoder 0.3.1\n');
      }
      if (argv[1] === 'version') {
        return ok('codex 0.2.0\n');
      }
      if (argv[1] === '--version') {
        return ok('codex 0.2.0\n');
      }
      if (argv[0] === 'codex') {
        return ok('Logged in as demo@example.com\n');
      }
      return failed(1);
    });
    const plugin = makePlugin({});

    // 装载插件时一条命令都不跑，只经消息向成员注册表要名单
    expect(harness.calls).toHaveLength(0);
    expect(plugin.events).toEqual([{ event: 'member-registry/command', payload: { op: 'list' } }]);
    expect(plugin.listeners.has(HEALTH_COMMAND_EVENT)).toBe(true);
    plugin.listeners.get('member-registry/state')?.({
      type: 'member-registry/state',
      pluginId: 'member-registry',
      members: [
        { id: 'qoder', label: 'Qoder CLI' },
        { id: 'codex', label: 'Codex' },
        { id: 'fake', label: '假成员（M5）' },
      ],
    });
    const service = plugin.provided.get(HEALTH_SERVICE_NAME);
    if (service === undefined) {
      throw new Error(`没登记 ${HEALTH_SERVICE_NAME} 服务`);
    }

    const handler = plugin.listeners.get(HEALTH_COMMAND_EVENT);
    const report = (await Promise.resolve(
      handler?.({
        op: RUN_HEALTH_CHECK_OP,
        options: {
          executor: harness.executor,
          readEnvironment: () => makeEnv([bin]),
          isFile: realIsFile,
          findMarvis: () => marvisMissing,
        },
      }),
    )) as HealthReport;

    expect(report.rows.map((row) => row.id)).toEqual([
      'app',
      'data-dir',
      'qoder',
      'codex',
      'git',
      'model',
    ]);
    expect(report.skipped.map((entry) => entry.id)).toEqual(['fake']);
    expect(plugin.events.map((entry) => entry.event)).toEqual([
      'member-registry/command',
      ...Array.from({ length: 6 }, () => HEALTH_PROGRESS_EVENT),
      HEALTH_REPORT_EVENT,
    ]);
    const progress = plugin.events
      .filter((entry) => entry.event === HEALTH_PROGRESS_EVENT)
      .map((entry) => entry.payload);
    expect(progress.map((payload) => payload['done'])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(progress.every((payload) => payload['total'] === 6)).toBe(true);
    expect(progress.map((payload) => (payload['row'] as HealthRow).id)).toEqual([
      'app',
      'data-dir',
      'qoder',
      'codex',
      'git',
      'model',
    ]);
    expect(
      progress.every(
        (payload) =>
          payload['type'] === HEALTH_PROGRESS_EVENT &&
          payload['pluginId'] === 'health' &&
          typeof payload['at'] === 'number' &&
          payload['row'] !== undefined,
      ),
    ).toBe(true);
    const lastProgress = progress[progress.length - 1];
    expect(lastProgress?.['done']).toBe(lastProgress?.['total']);
    expect(harness.calls.map((call) => call.argv.join(' '))).toEqual([
      'qoder --version',
      'codex --version',
      'codex login status',
      'reg query HKLM\\Software\\GitForWindows /v InstallPath',
      'reg query HKCU\\Software\\GitForWindows /v InstallPath',
    ]);
    expect(harness.calls.every((call) => call.timeoutMs === 10000)).toBe(true);

    // 检查逻辑本身不许 import 子进程与文件系统
    const source = readFileSync(new URL('../../plugins/health/check.mjs', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from\s+'node:(fs|child_process)'/);
    expect(source).not.toMatch(/require\(/);
  });
});

function codedError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

describe('S36 后端补齐', () => {
  const five = [
    { id: 'claude', label: 'Claude Code' },
    { id: 'codex', label: 'Codex' },
    { id: 'antigravity', label: 'Antigravity' },
    { id: 'feng', label: '风' },
    { id: 'marvis', label: 'Marvis' },
  ];

  it('每行都带级别：应用本体和数据目录必需，成员（含 Marvis）和 Git 建议，模型可选', async () => {
    const report = await runHealthCheck(
      makeDependencies({
        members: five,
        executor: makeExecutor(() => failed(1)).executor,
        dirs: [],
      }),
    );
    expect(rowOf(report, 'app').level).toBe(LEVEL_REQUIRED);
    expect(rowOf(report, 'app').line).toBe('应用本体这次没查：没拿到界面连通的检查口子');
    expect(rowOf(report, 'data-dir').level).toBe(LEVEL_REQUIRED);
    expect(rowOf(report, 'marvis').level).toBe(LEVEL_SUGGESTED);
    expect(rowOf(report, 'claude').level).toBe(LEVEL_SUGGESTED);
    expect(rowOf(report, 'git').level).toBe(LEVEL_SUGGESTED);
    expect(rowOf(report, 'model').level).toBe(LEVEL_OPTIONAL);
    expect(report.rows.every((row) => row.level !== undefined)).toBe(true);
  });

  it('注册表五个成员都有装没装那行，风内置能接活', async () => {
    const report = await runHealthCheck(
      makeDependencies({
        members: five,
        executor: makeExecutor(() => failed(1)).executor,
        dirs: [],
      }),
    );
    for (const member of five) {
      expect(itemOf(rowOf(report, member.id), 'installed')).toBeDefined();
    }
    const feng = rowOf(report, 'feng');
    expect(itemOf(feng, 'installed').status).toBe(STATUS_OK);
    expect(itemOf(feng, 'installed').detail).toContain('风能接活');
    // 风随应用一起跑，没有版本和登录可查：只按装没装定状态
    expect(feng.status).toBe(STATUS_OK);
  });

  it('Antigravity 装了：PATH 里有 agy 只判文件存在，不执行 CLI', async () => {
    const bin = makeBinDir(['agy.EXE']);
    const harness = makeExecutor(() => failed(1));
    const report = await runHealthCheck(
      makeDependencies({
        members: [{ id: 'antigravity', label: 'Antigravity' }],
        executor: harness.executor,
        dirs: [bin],
      }),
    );
    const row = rowOf(report, 'antigravity');
    expect(itemOf(row, 'installed').status).toBe(STATUS_OK);
    expect(itemOf(row, 'installed').executablePath).toBe(join(bin, 'agy.EXE'));
    expect(itemOf(row, 'version').status).toBe(STATUS_UNKNOWN);
    expect(itemOf(row, 'version').detail).toContain('自己的窗口');
    expect(itemOf(row, 'login').status).toBe(STATUS_UNKNOWN);
    expect(itemOf(row, 'login').detail).toContain('在 Antigravity 自己的窗口里看');
    expect(itemOf(row, 'quota').detail).toContain('在 Antigravity 自己的窗口里看');
    expect(row.label).toBe('Antigravity 命令行（agy）');
    expect(row.line).toBe('Antigravity 命令行（agy）装了；登录和额度在 Antigravity 桌面版窗口里看');
    expect(harness.calls.some((call) => call.argv[0] === 'agy')).toBe(false);
  });

  it('Antigravity 没装：判有问题并给官方安装页，也不执行 CLI', async () => {
    const empty = makeBinDir([]);
    const harness = makeExecutor(() => failed(1));
    const report = await runHealthCheck(
      makeDependencies({
        members: [{ id: 'antigravity', label: 'Antigravity' }],
        executor: harness.executor,
        dirs: [empty],
      }),
    );
    const row = rowOf(report, 'antigravity');
    expect(itemOf(row, 'installed').status).toBe(STATUS_PROBLEM);
    expect(row.fix).toContain('https://antigravity.google/docs/cli/acp');
    expect(row.label).toBe('Antigravity 命令行（agy）');
    expect(row.line).toBe(
      '这台电脑上还没装 Antigravity 命令行（agy），装好命令行就能一起干活；桌面版另算',
    );
    expect(harness.calls.some((call) => call.argv[0] === 'agy')).toBe(false);
  });

  it('数据目录能读写和错误码后果话各出一行，原始消息只进 checks', async () => {
    const executor = makeExecutor(() => failed(1)).executor;
    const good = await runHealthCheck(
      makeDependencies({
        executor,
        dirs: [],
        probeDataDir: () => ({ ok: true, detail: '写读都通', path: 'D:/data' }),
      }),
    );
    const goodRow = rowOf(good, 'data-dir');
    expect(goodRow.status).toBe(STATUS_OK);
    expect(goodRow.line).toContain('数据目录能读能写');
    expect(itemOf(goodRow, 'installed').executablePath).toBe('D:/data');
    const raw = "EACCES: permission denied, open 'C:\\secret\\probe.tmp'";
    const broken = await runHealthCheck(
      makeDependencies({
        executor,
        dirs: [],
        probeDataDir: () => ({ ok: false, detail: raw, summary: '没有写入权限' }),
      }),
    );
    const badRow = rowOf(broken, 'data-dir');
    expect(badRow.status).toBe(STATUS_PROBLEM);
    expect(badRow.line).toContain('没有写入权限');
    expect(badRow.line).not.toContain('C:\\secret');
    expect(itemOf(badRow, 'installed').detail).toContain(raw);
    expect(badRow.fix).toContain('换个能写的数据目录');
  });

  it('数据目录探针抛错按错误码写后果，缺失探针报查不了', async () => {
    const dependencies = makeDependencies({
      executor: makeExecutor(() => failed(1)).executor,
      dirs: [],
    });
    const thrown = await runHealthCheck({
      ...dependencies,
      probeDataDir: () => Promise.reject(codedError('ENOSPC', 'ENOSPC: no space left on device')),
    });
    const thrownRow = rowOf(thrown, 'data-dir');
    expect(thrownRow.status).toBe(STATUS_PROBLEM);
    expect(thrownRow.line).toContain('磁盘满了');
    expect(thrownRow.line).not.toContain('ENOSPC');
    const withoutProbe: HealthDependency = {
      members: [],
      executor: makeExecutor(() => failed(1)).executor,
      readEnvironment: () => makeEnv([]),
      isFile: realIsFile,
      findMarvis: () => marvisMissing,
      now: () => 0,
    };
    const missing = await runHealthCheck(withoutProbe);
    const missingRow = rowOf(missing, 'data-dir');
    expect(missingRow.status).toBe(STATUS_UNKNOWN);
    expect(missingRow.line).toContain('这次没查');
    expect(missingRow.fix).toBeNull();
  });

  it('管家的模型拿不到探活服务时写后果话，原因留在原始输出', async () => {
    const report = await runHealthCheck({
      ...makeDependencies({ executor: makeExecutor(() => failed(1)).executor, dirs: [] }),
      probeButlerModel: () => ({
        ok: false,
        unavailable: true,
        detail: '派活和模型服务都没给检查口子',
      }),
    });
    const model = rowOf(report, 'model');
    expect(model.level).toBe(LEVEL_OPTIONAL);
    expect(model.status).toBe(STATUS_UNKNOWN);
    expect(model.line).toContain('管家的模型这次没查');
    expect(itemOf(model, 'installed').detail).toContain('派活和模型服务都没给检查口子');
  });

  it('报告带用时毫秒数', async () => {
    let tick = 0;
    const dependencies = {
      ...makeDependencies({ executor: makeExecutor(() => failed(1)).executor, dirs: [] }),
      now: () => {
        tick += 1;
        return tick === 1 ? 1000 : 1800;
      },
    };
    expect((await runHealthCheck(dependencies)).durationMs).toBe(800);
  });

  it('逐行回调的 done 从 1 到 total，末次等于总行数', async () => {
    const calls: { row: HealthRow; done: number; total: number }[] = [];
    const report = await runHealthCheck({
      ...makeDependencies({ executor: makeExecutor(() => failed(1)).executor, dirs: [] }),
      onRow: (row, done, total) => calls.push({ row, done, total }),
    });
    expect(calls.map((call) => call.done)).toEqual([1, 2, 3, 4]);
    expect(calls.every((call) => call.total === report.rows.length)).toBe(true);
    expect(calls[calls.length - 1]?.done).toBe(report.rows.length);
  });
});

describe('数据目录探针', () => {
  it('正常时写、读、删都走一遍', async () => {
    const steps: string[] = [];
    const fs = {
      writeText: (path: string) => {
        steps.push('write:' + path);
        return Promise.resolve();
      },
      readText: () => {
        steps.push('read');
        return Promise.resolve('ok');
      },
      remove: () => {
        steps.push('remove');
        return Promise.resolve();
      },
    };
    const result = await createDataDirProbe({ fs: () => fs }, { dataDir: 'D:/data' })();
    expect(result.ok).toBe(true);
    expect(result.path).toBe('D:/data');
    expect(steps[0]).toContain('write:');
    expect(steps.slice(1)).toEqual(['read', 'remove']);
  });

  it('写入失败按错误码换后果话，并且照样清理探针文件', async () => {
    const cases = [
      ['EACCES', '没有写入权限'],
      ['EPERM', '没有写入权限'],
      ['ENOSPC', '磁盘满了'],
      ['ENOENT', '数据目录还没建出来'],
      ['EBUSY', '被别的程序占着'],
      ['EIO', '写不进数据目录（错误码 EIO）'],
    ] as const;
    for (const [code, summary] of cases) {
      let removed = 0;
      const error = codedError(code, code + ': raw message with C:\\secret');
      const fs = {
        writeText: () => Promise.reject(error),
        readText: () => Promise.resolve(''),
        remove: () => {
          removed += 1;
          return Promise.resolve();
        },
      };
      const result = await createDataDirProbe({ fs: () => fs }, { dataDir: 'D:/data' })();
      expect(result.ok).toBe(false);
      expect(result.summary).toBe(summary);
      expect(result.detail).toContain('C:\\secret');
      expect(removed).toBe(1);
    }
  });

  it('读回不一致也照样清理探针文件', async () => {
    let removed = 0;
    const fs = {
      writeText: () => Promise.resolve(),
      readText: () => Promise.resolve('不相等'),
      remove: () => {
        removed += 1;
        return Promise.resolve();
      },
    };
    const result = await createDataDirProbe({ fs: () => fs }, { dataDir: 'D:/data' })();
    expect(result.ok).toBe(false);
    expect(result.summary).toBe('写入后读回的内容不一致');
    expect(removed).toBe(1);
  });

  it('探针文件删不掉不影响结论', async () => {
    let removed = 0;
    const fs = {
      writeText: () => Promise.resolve(),
      readText: () => Promise.resolve('ok'),
      remove: () => {
        removed += 1;
        return Promise.reject(new Error('remove failed'));
      },
    };
    const result = await createDataDirProbe({ fs: () => fs }, { dataDir: 'D:/data' })();
    expect(result.ok).toBe(true);
    expect(removed).toBe(1);
  });
});

describe('Marvis 本体没有版本命令', () => {
  it('缺 versionArgv 的成员不让整个体检崩：版本从安装目录名取，取不到只把那一行标成查不了', async () => {
    const harness = makeExecutor((argv) => (argv[0] === 'reg' ? failed(1) : ok('')));
    const installed: MarvisLookup = {
      found: true,
      where: 'C:\\Program Files\\Tencent\\Marvis\\Application\\1.60.3500.48\\Marvis.exe',
      how: 'path',
    };

    const report = await runHealthCheck({
      ...makeDependencies({ executor: harness.executor, dirs: [], marvis: installed }),
      members: [{ id: 'marvis', label: 'Marvis' }],
    });
    const row = rowOf(report, 'marvis');
    expect(itemOf(row, 'installed').status).toBe(STATUS_OK);
    const version = itemOf(row, 'version');
    expect(version.status).toBe(STATUS_OK);
    expect(version.version).toBe('1.60.3500.48');
    expect(row.status).toBe(STATUS_OK);
    // 没有命令行版本参数，就不该去跑 marvis 命令
    expect(harness.calls.some((call) => call.argv[0] === 'marvis')).toBe(false);

    // 安装路径里没有版本号文件夹：这一行记「查不了」，整体照样出报告
    const noVersion = await runHealthCheck({
      ...makeDependencies({
        executor: harness.executor,
        dirs: [],
        marvis: { found: true, where: 'D:\\Marvis\\Marvis.exe', how: 'path' },
      }),
      members: [{ id: 'marvis', label: 'Marvis' }],
    });
    const noVersionItem = itemOf(rowOf(noVersion, 'marvis'), 'version');
    expect(noVersionItem.status).toBe(STATUS_UNKNOWN);
    expect(noVersionItem.version).toBeNull();
  });
});

describe('命令行执行器在 Windows 上处理 .cmd', () => {
  it('裸名先按 PATH+PATHEXT 找到 .cmd，再经 cmd.exe /d /s /c 跑，参数照样加引号', async () => {
    const binDir = 'C:\\Program Files\\DeepSeek Harness\\bin';
    const scriptPath = join(binDir, 'dsh.cmd');
    const calls: { argv: readonly string[]; verbatim: boolean }[] = [];
    const spawn = ((
      command: string,
      args: readonly string[],
      options: { windowsVerbatimArguments?: boolean },
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      calls.push({
        argv: [command, ...args],
        verbatim: options.windowsVerbatimArguments === true,
      });
      callback(null, '0.2.2-rc.3\n', '');
    }) as unknown as typeof execFile;

    const executor = createProcessExecutor({
      platform: 'win32',
      spawn,
      env: { PATH: binDir, PATHEXT: '.COM;.EXE;.BAT;.CMD' },
      isFile: (path) => path === scriptPath,
    });
    const result = await executor(['dsh', '--version'], { timeoutMs: 1000 });

    expect(calls).toHaveLength(1);
    const first = calls[0];
    if (first === undefined) {
      throw new Error('执行器没调用 spawn');
    }
    expect(first.argv[0]).toBe('cmd.exe');
    expect(first.argv.slice(1, 4)).toEqual(['/d', '/s', '/c']);
    // 外层那对引号是 /s 的硬要求：cmd 去掉首尾引号后才是真命令行。
    expect(first.argv[4]).toBe(`""${scriptPath}" --version"`);
    expect(first.verbatim).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('0.2.2-rc.3\n');
  });
});

describe('取版本号取完整', () => {
  it('git version 2.56.0.windows.4 取全，2.1.328 (Claude Code) 仍取 2.1.328', async () => {
    const bin = makeBinDir(['git.EXE', 'claude.EXE']);
    const harness = makeExecutor((argv) => {
      if (argv[0] === 'git') {
        return ok('git version 2.56.0.windows.4\n');
      }
      if (argv[0] === 'claude') {
        return ok('2.1.328 (Claude Code)\n');
      }
      return failed(1);
    });
    const report = await runHealthCheck(
      makeDependencies({
        members: [{ id: 'claude', label: 'Claude Code' }],
        executor: harness.executor,
        dirs: [bin],
      }),
    );

    expect(itemOf(rowOf(report, 'git'), 'version').version).toBe('2.56.0.windows.4');
    expect(itemOf(rowOf(report, 'claude'), 'version').version).toBe('2.1.328');
  });
});

describe('找 Marvis 安装位置', () => {
  it('按 Application 下的版本号文件夹找，取最大的版本（1.10.0 比 1.2.0 新）', async () => {
    const programFiles = mkdtempSync(join(tmpdir(), 'm13-marvis-'));
    tempDirs.push(programFiles);
    const application = join(programFiles, 'Tencent', 'Marvis', 'Application');
    for (const version of ['1.2.0', '1.10.0']) {
      mkdirSync(join(application, version), { recursive: true });
      writeFileSync(join(application, version, 'Marvis.exe'), '');
    }

    expect(
      marvisInstallCandidates({ PROGRAMFILES: programFiles }, { readDirectory: realReadDirectory }),
    ).toEqual([
      join(application, '1.10.0', 'Marvis.exe'),
      join(application, '1.2.0', 'Marvis.exe'),
    ]);

    const findMarvis = createMarvisFinder({
      readEnvironment: () => ({ PROGRAMFILES: programFiles }),
      isFile: realIsFile,
      readDirectory: realReadDirectory,
    });
    const found = await findMarvis();
    expect(found.found).toBe(true);
    expect(found.where).toBe(join(application, '1.10.0', 'Marvis.exe'));
  });

  it('没有版本号文件夹就算没找到，不再靠进程表兜底', async () => {
    const findMarvis = createMarvisFinder({
      readEnvironment: () => ({ PROGRAMFILES: 'C:\\没有这个目录' }),
      isFile: realIsFile,
      readDirectory: realReadDirectory,
    });
    const found = await findMarvis();
    expect(found.found).toBe(false);
    expect(found.where).toBeNull();
  });
});
