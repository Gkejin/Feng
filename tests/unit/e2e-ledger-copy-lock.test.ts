import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCopy } from '../../scripts/e2e-ledger.mjs';

const realKill = process.kill.bind(process);
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 6 });
  vi.restoreAllMocks();
});

function git(args: string[], cwd: string): string {
  const result = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error('git ' + args.join(' ') + ' 失败');
  return String(result.stdout ?? '').trim();
}

function fakeRepo() {
  const tmp = mkdtempSync(join(tmpdir(), 'feng-copy-lock-'));
  temps.push(tmp);
  const root = join(tmp, 'main');
  const dir = join(tmp, 'copy');
  mkdirSync(join(root, '.cache'), { recursive: true });
  mkdirSync(join(root, 'tests', 'e2e'), { recursive: true });
  mkdirSync(join(root, 'docs', '测试状态'), { recursive: true });
  writeFileSync(join(root, 'tests/e2e/a.spec.ts'), '// 覆盖：全部\n');
  writeFileSync(join(root, 'docs/测试状态/账本.json'), JSON.stringify({ specs: {} }) + '\n');
  git(['init', '-q'], root);
  git(['config', 'user.email', 'test@example.com'], root);
  git(['config', 'user.name', '某人'], root);
  git(['add', '.'], root);
  git(['commit', '-qm', '第一版'], root);

  mkdirSync(join(dir, '.cache'), { recursive: true });
  // 让注入的假 git 认为这是棵工作树；currentPrints 自己调的真 git 也从这里读到提交。
  writeFileSync(join(dir, '.git'), `gitdir: ${join(root, '.git')}\n`);
  return { root, dir };
}

function spyDeps() {
  const calls = { git: 0, install: 0, build: 0, runTests: 0 };
  return {
    calls,
    deps: {
      git: () => {
        calls.git++;
        return 'x'.repeat(40);
      },
      install: () => {
        calls.install++;
      },
      build: () => {
        calls.build++;
      },
      runTests: () => {
        calls.runTests++;
        return 0;
      },
    },
  };
}

function gitStub(dir: string, onCheckout?: () => void) {
  return (args: string[]) => {
    if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return dir;
    if (args[0] === 'rev-parse') return 'x'.repeat(40);
    if (args[0] === 'checkout') onCheckout?.();
    return '';
  };
}

function prepareCopy(dir: string) {
  mkdirSync(join(dir, 'tests', 'e2e'), { recursive: true });
  mkdirSync(join(dir, 'docs', '测试状态'), { recursive: true });
  writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), '// 覆盖：全部\n');
  writeFileSync(join(dir, 'docs/测试状态/账本.json'), JSON.stringify({ specs: {} }) + '\n');
}

function writeLock(dir: string, holder: { pid: number; startedAt: string; specs: string[] }) {
  const path = join(dir, '.cache', '副本跑.lock');
  mkdirSync(join(dir, '.cache'), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...holder, specsText: holder.specs.join('、') }) + '\n');
}

describe('副本跑独占锁', () => {
  beforeEach(() => {
    // 让不存在的 pid 稳定判成死锁；其他 pid 照旧交给 Node。
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (pid === 99999999) {
        const error = new Error('ESRCH') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
      return realKill(pid, signal);
    });
  });
  it('锁被活进程占着：不打 git、不装依赖、不编译，报出 pid、时间和套件', async () => {
    const { root, dir } = fakeRepo();
    writeLock(dir, {
      pid: process.pid,
      startedAt: '2026-12-11T08:03:00.000Z',
      specs: ['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts'],
    });
    const { calls, deps } = spyDeps();
    const logs: string[] = [];
    await expect(
      runCopy({
        root,
        dir,
        names: ['tests/e2e/c.spec.ts'],
        deps: { ...deps, log: (m) => logs.push(m) },
      }),
    ).rejects.toThrow(
      /副本正被 pid \d+ 用着（.+，跑的哪几套：tests\/e2e\/a\.spec\.ts、tests\/e2e\/b\.spec\.ts），等它跑完再来/,
    );
    expect(calls).toEqual({ git: 0, install: 0, build: 0, runTests: 0 });
    // 别人的锁被原样留着，没被本轮覆盖或删掉。
    expect(readFileSync(join(dir, '.cache', '副本跑.lock'), 'utf8')).toContain('a.spec.ts');
  });

  it('持锁进程已不在：接管死锁，锁里换成自己的 pid', async () => {
    const { root, dir } = fakeRepo();
    writeLock(dir, {
      pid: 99999999,
      startedAt: '2026-12-11T08:03:00.000Z',
      specs: ['旧的.spec.ts'],
    });
    const { calls, deps } = spyDeps();
    prepareCopy(dir);
    const gitCalls: string[][] = [];
    await runCopy({
      root,
      dir,
      deps: {
        ...deps,
        git: (args: string[]) => {
          gitCalls.push(args);
          return gitStub(dir)(args);
        },
      },
    });
    // 没被 busy 挡住：真的走了 git、编译、跑测试这一整条路。
    expect(calls.runTests).toBeGreaterThanOrEqual(1);
    expect(gitCalls.some((args) => args[0] === 'rev-parse')).toBe(true);
    expect(calls.build).toBe(1);
    // 空报告会按既有逻辑重跑一次，所以至少跑过一轮就算接管成功。
    expect(existsSync(join(dir, '.cache', '副本跑.lock'))).toBe(false);
  });

  it('正常跑完两把锁都删掉；抛错时也删掉', async () => {
    const { root, dir } = fakeRepo();
    const { deps } = spyDeps();
    prepareCopy(dir);
    const git = gitStub(dir);
    const done = await runCopy({
      root,
      dir,
      deps: {
        ...deps,
        git,
        runTests: () => ({ status: 1, tail: '没结果' }),
      },
    });
    expect(done.exitCode).toBe(1);
    expect(existsSync(join(dir, '.cache', '副本跑.lock'))).toBe(false);
    expect(existsSync(join(root, '.cache', '副本跑-建副本.lock'))).toBe(false);

    writeLock(dir, { pid: 99999999, startedAt: '2026-12-11T08:03:00.000Z', specs: [] });
    await expect(
      runCopy({
        root,
        dir,
        deps: {
          ...deps,
          git: (args: string[]) => {
            if (args[0] === 'rev-parse') return 'x'.repeat(40);
            if (args[0] === 'show-toplevel') return dir;
            throw new Error('中途炸了');
          },
        },
      }),
    ).rejects.toThrow('中途炸了');
    expect(existsSync(join(dir, '.cache', '副本跑.lock'))).toBe(false);
    expect(existsSync(join(root, '.cache', '副本跑-建副本.lock'))).toBe(false);
  });
});
