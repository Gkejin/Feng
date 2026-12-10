/**
 * 体检误报三处的回归用例：未登录被说成查不了、没有命令行登录查法的成员算查不了、
 * 应用本体的界面连通恒报正常。全程假执行器、假探针，一条真实命令都不跑。
 */
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  STATUS_OK,
  STATUS_PROBLEM,
  STATUS_UNKNOWN,
  runHealthCheck,
} from '../../plugins/health/check.mjs';
import type {
  CommandExecutor,
  ExecResult,
  HealthDependency,
  HealthItem,
  HealthItemName,
  HealthMemberInput,
  HealthReport,
  HealthRow,
  MarvisLookup,
} from '../../plugins/health/check.mjs';

const BIN_DIR = 'C:\\体检\\bin';
const marvisMissing: MarvisLookup = { found: false, where: null, how: null };

function ok(stdout: string): ExecResult {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

function exited(exitCode: number, stdout = '', stderr = ''): ExecResult {
  return { stdout, stderr, exitCode, timedOut: false };
}

interface DepsOptions {
  readonly commands: readonly string[];
  readonly handle: (argv: readonly string[]) => ExecResult;
  readonly members?: readonly HealthMemberInput[];
  /** 界面连通探针；不传时按体检没拿到检查口子算。 */
  readonly probeApp?: NonNullable<HealthDependency['probeApp']>;
}

function makeDependencies(options: DepsOptions): HealthDependency {
  const files = new Set(options.commands.map((command) => join(BIN_DIR, `${command}.EXE`)));
  const executor: CommandExecutor = (argv) => Promise.resolve(options.handle(argv));
  const dependencies: HealthDependency = {
    members: options.members ?? [],
    executor,
    readEnvironment: () => ({ PATH: BIN_DIR, PATHEXT: '.EXE' }),
    isFile: (path: string) => files.has(path),
    findMarvis: () => marvisMissing,
    now: () => 0,
    probeDataDir: () => ({ ok: true, detail: '测试数据目录' }),
    ...(options.probeApp === undefined ? {} : { probeApp: options.probeApp }),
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

/** codex：版本正常，登录查询按 given 返回。 */
function codexDependencies(
  login: ExecResult,
  probeApp?: NonNullable<HealthDependency['probeApp']>,
): HealthDependency {
  return makeDependencies({
    commands: ['codex'],
    members: [{ id: 'codex', label: 'Codex' }],
    handle: (argv) => {
      if (argv[0] === 'codex' && argv[1] === '--version') return ok('codex-cli 0.21.0\n');
      if (argv[0] === 'codex' && argv[1] === 'login' && argv[2] === 'status') return login;
      return exited(1);
    },
    ...(probeApp === undefined ? {} : { probeApp }),
  });
}

describe('登录检查：先认未登录文案，再按退出码分类', () => {
  it('codex 未登录：非 0 退出加 Not logged in，记「没登录」而不是「查不了」', async () => {
    const report = await runHealthCheck(codexDependencies(exited(1, '', 'Not logged in\n')));

    const row = rowOf(report, 'codex');
    const login = itemOf(row, 'login');
    expect(login.status).toBe(STATUS_PROBLEM);
    expect(login.detail).toBe('还没登录');
    expect(login.fix).toContain('codex login');
    expect(row.label).toBe('Codex 命令行（codex）');
    expect(row.status).toBe(STATUS_PROBLEM);
    expect(row.line).toBe('Codex 命令行（codex）装了，但还没登录，现在用不了它');
  });

  it('未登录文案写在标准输出、退出码为 0 时同样记「没登录」', async () => {
    const report = await runHealthCheck(codexDependencies(ok('Not logged in\n')));

    const login = itemOf(rowOf(report, 'codex'), 'login');
    expect(login.status).toBe(STATUS_PROBLEM);
    expect(login.detail).toBe('还没登录');
  });

  it('已登录：退出码 0，记「已登录」并带账号行', async () => {
    const report = await runHealthCheck(codexDependencies(ok('Logged in as bee@example.com\n')));

    const login = itemOf(rowOf(report, 'codex'), 'login');
    expect(login.status).toBe(STATUS_OK);
    expect(login.detail).toBe('已登录：Logged in as bee@example.com');
  });

  it('查询命令没跑通又没认出文案：仍记「查不了」，不编成没登录', async () => {
    const report = await runHealthCheck(codexDependencies(exited(1, '', 'boom\n')));

    const login = itemOf(rowOf(report, 'codex'), 'login');
    expect(login.status).toBe(STATUS_UNKNOWN);
    expect(login.detail).toContain('退出码 1');
  });
});

describe('成员行状态：登录查不了不计入', () => {
  it('Qoder、CodeBuddy 没有命令行登录查法：装好且版本正常时不显示「查不了」', async () => {
    const report = await runHealthCheck(
      makeDependencies({
        commands: ['qoder', 'codebuddy'],
        members: [
          { id: 'qoder', label: 'Qoder CLI' },
          { id: 'codebuddy', label: 'CodeBuddy' },
        ],
        handle: (argv) => ok(`${argv[0]} 1.2.3\n`),
      }),
    );

    const expectations: readonly (readonly [string, string])[] = [
      ['qoder', 'Qoder CLI'],
      ['codebuddy', 'CodeBuddy'],
    ];
    for (const [id, label] of expectations) {
      const row = rowOf(report, id);
      // 原始输出里仍旧如实写登录查不了，只是不拿它定这一行的状态
      expect(itemOf(row, 'login').status).toBe(STATUS_UNKNOWN);
      expect(itemOf(row, 'version').status).toBe(STATUS_OK);
      expect(row.status).toBe(STATUS_OK);
      expect(row.status).not.toBe(STATUS_UNKNOWN);
      expect(row.line).toBe(`${label} 装了；登没登录要在它自己的窗口里看`);
    }
  });

  it('登录查得到「没登录」时照样按它把成员行判成有问题', async () => {
    const report = await runHealthCheck(codexDependencies(exited(1, '', 'Not logged in\n')));

    expect(rowOf(report, 'codex').status).toBe(STATUS_PROBLEM);
  });
});

describe('应用本体：界面和数据连通按实测报', () => {
  it('探针说连得上：记「正常」，句子照旧', async () => {
    const report = await runHealthCheck(
      makeDependencies({
        commands: [],
        members: [],
        handle: () => exited(1),
        probeApp: () => ({ ok: true, detail: '快照请求 200' }),
      }),
    );

    const row = rowOf(report, 'app');
    expect(row.status).toBe(STATUS_OK);
    expect(row.line).toBe('应用本体已经起来了，界面和数据都连得上');
  });

  it('探针说连不上：记「有问题」，句子和修法写清原因', async () => {
    const report = await runHealthCheck(
      makeDependencies({
        commands: [],
        members: [],
        handle: () => exited(1),
        probeApp: () => ({ ok: false, detail: '快照请求 5 秒没回，界面没应答' }),
      }),
    );

    const row = rowOf(report, 'app');
    expect(row.status).toBe(STATUS_PROBLEM);
    expect(row.line).toContain('快照请求 5 秒没回');
    expect(row.line.startsWith('应用本体连不上：')).toBe(true);
    expect(itemOf(row, 'installed').detail).toContain('界面没应答');
    expect(row.fix).not.toBeNull();
  });

  it('探针自己抛错：记「有问题」并带上错误话', async () => {
    const report = await runHealthCheck(
      makeDependencies({
        commands: [],
        members: [],
        handle: () => exited(1),
        probeApp: () => {
          throw new Error('连接已断开');
        },
      }),
    );

    const row = rowOf(report, 'app');
    expect(row.status).toBe(STATUS_PROBLEM);
    expect(row.line).toContain('连接已断开');
  });

  it('探针本身用不了：记「查不了」，不当成连上了', async () => {
    const report = await runHealthCheck(
      makeDependencies({
        commands: [],
        members: [],
        handle: () => exited(1),
        probeApp: () => ({ ok: false, unavailable: true, detail: '窗口还没建好，没法发快照请求' }),
      }),
    );

    const row = rowOf(report, 'app');
    expect(row.status).toBe(STATUS_UNKNOWN);
    expect(row.line).toContain('窗口还没建好');
  });

  it('没拿到探针：如实写「这次没查」，不再恒报正常', async () => {
    const report = await runHealthCheck(
      makeDependencies({ commands: [], members: [], handle: () => exited(1) }),
    );

    const row = rowOf(report, 'app');
    expect(row.status).toBe(STATUS_UNKNOWN);
    expect(row.status).not.toBe(STATUS_OK);
    expect(row.line).toBe('应用本体这次没查：没拿到界面连通的检查口子');
  });
});
