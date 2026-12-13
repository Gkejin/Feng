/**
 * 体检预热命令清单的回归用例：预热只写死 claude/codex/git 时，agy 进不了文件缓存，
 * 而体检拿到 fileCache 后只查缓存，agy 就会一直被判成「还没装」。这里验成员命令清单
 * 从成员体检表导出，预热之后 agy 在 PATH 里判成已装。全程假 fs、假执行器，一条真实命令都不跑。
 */
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MEMBER_COMMANDS, STATUS_OK, runHealthCheck } from '../../plugins/health/check.mjs';
import type { HealthDependency, HealthReport, HealthRow } from '../../plugins/health/check.mjs';
import { prewarmCommands, prewarmInstallDirectories } from '../../plugins/health/server/index.mjs';

const BIN_DIR = 'C:\\体检\\预热\\bin';
const agyExecutable = join(BIN_DIR, 'agy.EXE');
const gitExecutable = join(BIN_DIR, 'git.EXE');

function makeEnv() {
  return {
    PATH: BIN_DIR,
    PATHEXT: '.EXE',
    LOCALAPPDATA: 'C:\\体检\\预热\\local',
    PROGRAMFILES: 'C:\\体检\\预热\\pf',
    'PROGRAMFILES(X86)': 'C:\\体检\\预热\\pf86',
  };
}

/** 预热用的假只读 fs：只认列出的可执行文件，目录一律空。 */
function makeFs(existing: readonly string[]) {
  const files = new Set(existing.map((path) => path.toLowerCase()));
  return {
    list: () => Promise.resolve([] as string[]),
    exists: (path: string) => Promise.resolve(files.has(path.toLowerCase())),
  };
}

function makeExecutor() {
  return () =>
    Promise.resolve({
      stdout: 'git version 2.56.0.windows.4',
      stderr: '',
      exitCode: 0,
      timedOut: false,
    });
}

function rowOf(report: HealthReport, id: string): HealthRow {
  const row = report.rows.find((item) => item.id === id);
  if (row === undefined) {
    throw new Error(`体检报告里没有 ${id} 那一行`);
  }
  return row;
}

function installedStatus(row: HealthRow) {
  return row.checks.find((item) => item.name === 'installed')?.status;
}

describe('体检预热的成员命令清单', () => {
  it('成员命令清单从成员体检表来，含 claude 和 agy，且不重复', () => {
    expect(MEMBER_COMMANDS).toContain('claude');
    expect(MEMBER_COMMANDS).toContain('agy');
    expect(MEMBER_COMMANDS.every((command) => command !== '')).toBe(true);
    expect(new Set(MEMBER_COMMANDS).size).toBe(MEMBER_COMMANDS.length);
  });

  it('预热命令按这次体检的成员名册取，含 agy、不含名册外的成员，另加 Git', () => {
    const roster = [
      { id: 'antigravity', label: 'Antigravity' },
      { id: 'claude', label: 'Claude Code' },
    ];
    const commands = prewarmCommands(roster);
    for (const expected of ['agy', 'claude', 'git']) {
      expect(commands).toContain(expected);
    }
    // 名册里没有的成员（Qoder、CodeBuddy、DSH 已从名册拿掉）照旧不找。
    expect(commands).not.toContain('qoder');
    expect(commands).not.toContain('codebuddy');
    expect(commands).not.toContain('marvis');
  });

  it('预热之后 agy 在 PATH 里判成已装，不再落「还没装」', async () => {
    const env = makeEnv();
    const roster = [{ id: 'antigravity', label: 'Antigravity' }];
    const { fileCache } = await prewarmInstallDirectories(
      makeFs([agyExecutable, gitExecutable]),
      env,
      roster,
    );
    // agy.exe 确实进了预热的文件缓存，这是体检能判出来的前提。
    expect(fileCache.get(agyExecutable)).toBe(true);

    const dependencies: HealthDependency = {
      members: roster,
      executor: makeExecutor(),
      readEnvironment: () => env,
      // 体检拿到 fileCache 后只查缓存，判文件存在就是查这个缓存。
      isFile: (path: string) => fileCache.get(path) === true,
      findMarvis: () => Promise.resolve({ found: false, where: null, how: null }),
      now: () => 0,
    };
    const report = await runHealthCheck(dependencies);

    const antigravity = rowOf(report, 'antigravity');
    expect(antigravity.label).toBe('Antigravity 命令行（agy）');
    expect(installedStatus(antigravity)).toBe(STATUS_OK);
    expect(antigravity.line).toBe(
      'Antigravity 命令行（agy）装了；登录和额度在 Antigravity 桌面版窗口里看',
    );

    // Git 是预热清单里额外补的，同样要在缓存里，这一行也判成已装。
    expect(installedStatus(rowOf(report, 'git'))).toBe(STATUS_OK);
  });
});
