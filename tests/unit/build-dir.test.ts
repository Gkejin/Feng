import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

interface BuildReleaseModule {
  releaseDirArgOf: (root: string, publishDir?: string) => string[];
  releaseCommitOf: (git: (args: string[], cwd: string) => string, dir?: string) => string;
  buildStateOf: (
    git: (args: string[], cwd: string) => string,
    root: string,
    dir?: string,
  ) => { commit: string; status: string; dirty: boolean; mainHead: string };
  buildHeadNoteOf: (state: { commit: string; mainHead: string }) => string;
  electronBuildOptionsOf: (dir: string) => {
    dir: boolean;
    x64: boolean;
    projectDir: string;
    config: { directories: { output: string } };
  };
}

interface BuildDirModule {
  buildDirOf: (root: string) => string;
  versionInfoOf: (head: string, status: string) => { commit: string; dirty: boolean };
  ensureBuildDir: (options: {
    root: string;
    commit?: string;
    dir?: string;
    deps: {
      git(args: string[], cwd: string): string;
      install(dir: string): void;
      log?(m: string): void;
    };
  }) => Promise<{
    dir: string;
    commit: string;
    created: boolean;
    switched: boolean;
    reinstalled: boolean;
    elapsedMs: number;
  }>;
}

const scriptUrl = new URL('../../scripts/build-dir.mjs', import.meta.url).href;
const { buildDirOf, ensureBuildDir, versionInfoOf } = (await import(scriptUrl)) as BuildDirModule;
const releaseScriptUrl = new URL('../../scripts/build-release.mjs', import.meta.url).href;
const { releaseDirArgOf, releaseCommitOf, buildStateOf, buildHeadNoteOf, electronBuildOptionsOf } =
  (await import(releaseScriptUrl)) as BuildReleaseModule;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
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

function makeRepo(): { root: string; dir: string; installCalls: string[]; first: string } {
  const tmp = mkdtempSync(join(tmpdir(), 'feng-build-dir-test-'));
  temps.push(tmp);
  const root = join(tmp, 'main');
  mkdirSync(root);
  git(['init', '-q'], root);
  git(['config', 'user.email', 'test@example.com'], root);
  git(['config', 'user.name', '某人'], root);
  writeFileSync(join(root, 'code.txt'), 'HEAD 版');
  git(['add', '.'], root);
  git(['commit', '-qm', '第一版'], root);
  const first = git(['rev-parse', 'HEAD'], root);
  writeFileSync(join(root, 'code.txt'), '第二版');
  git(['commit', '-qam', '第二版'], root);
  const installCalls: string[] = [];
  return { root, dir: join(tmp, 'copy'), installCalls, first };
}

function depsOf(installCalls: string[]) {
  return {
    git,
    install: (dir: string) => {
      installCalls.push(dir);
      mkdirSync(join(dir, 'node_modules'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', 'dep.txt'), '独立装依赖');
    },
  };
}

describe('出包目录按提交建工作树、独立装依赖', () => {
  it('固定目录名是仓库根的同级', () => {
    expect(buildDirOf('D:/x/Feng')).toBe(join('D:/x', 'Feng-build'));
  });

  it('主仓有未提交改动时，出包目录拿到的是指定提交里已提交的内容', async () => {
    const { root, dir, installCalls, first } = makeRepo();
    writeFileSync(join(root, 'code.txt'), '主仓改到一半的内容');
    writeFileSync(join(root, '未提交.txt'), '不属于包');
    const result = await ensureBuildDir({ root, commit: first, dir, deps: depsOf(installCalls) });
    expect(result.created).toBe(true);
    expect(result.commit).toBe(first);
    expect(readFileSync(join(dir, 'code.txt'), 'utf8')).toBe('HEAD 版');
    expect(existsSync(join(dir, '未提交.txt'))).toBe(false);
    expect(readFileSync(join(root, 'code.txt'), 'utf8')).toBe('主仓改到一半的内容');
    expect(installCalls).toEqual([dir]);
  });

  it('第二次切到别的提交只切不重建，装依赖仍在做包目录里', async () => {
    const { root, dir, installCalls, first } = makeRepo();
    await ensureBuildDir({ root, commit: first, dir, deps: depsOf(installCalls) });
    const second = git(['rev-parse', 'HEAD'], root);
    const result = await ensureBuildDir({ root, dir, deps: depsOf(installCalls) });
    expect(result.created).toBe(false);
    expect(result.switched).toBe(true);
    expect(result.commit).toBe(second);
    expect(readFileSync(join(dir, 'code.txt'), 'utf8')).toBe('第二版');
    expect(lstatSync(join(dir, 'node_modules')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dir, 'node_modules', 'dep.txt'), 'utf8')).toBe('独立装依赖');
  });

  it('工作树登记丢了会删掉重建，装依赖失败也重建一次', async () => {
    const { root, dir, installCalls, first } = makeRepo();
    await ensureBuildDir({ root, commit: first, dir, deps: depsOf(installCalls) });
    rmSync(join(dir, '.git'), { force: true });
    const result = await ensureBuildDir({ root, commit: first, dir, deps: depsOf(installCalls) });
    expect(result.created).toBe(true);
    expect(existsSync(join(dir, '.git'))).toBe(true);
    expect(readFileSync(join(dir, 'code.txt'), 'utf8')).toBe('HEAD 版');
    let attempts = 0;
    const flaky = {
      git,
      install: (target: string) => {
        attempts += 1;
        if (attempts === 1) throw new Error('装依赖失败');
        depsOf(installCalls).install(target);
      },
    };
    const retried = await ensureBuildDir({ root, commit: first, dir, deps: flaky });
    expect(retried.reinstalled).toBe(true);
    expect(attempts).toBe(2);
  });

  it('出包目录里调受影响检查时把主仓「发布」传过去；主仓里跑照旧不传', () => {
    const root = join(tmpdir(), 'feng-main-test');
    const publishDir = join(root, '发布');
    expect(releaseDirArgOf(root, publishDir)).toEqual(['--清单位置', publishDir]);
    expect(releaseDirArgOf(root)).toEqual([]);
  });

  it('electron-builder 的 projectDir 指向出包目录，输出也落在出包目录的 dist', () => {
    const buildDir = join(tmpdir(), 'Feng-build');
    const options = electronBuildOptionsOf(buildDir);
    expect(options.projectDir).toBe(buildDir);
    expect(options.config.directories.output).toBe(join(buildDir, 'dist'));
    expect(options.dir).toBe(true);
    expect(options.x64).toBe(true);
  });

  it('提交号按传进去的目录取 HEAD，不写死主仓', () => {
    const calls: string[][] = [];
    const commit = releaseCommitOf((args, cwd) => {
      calls.push([cwd, ...args]);
      return 'a1ceb7f0d9c8\n';
    }, 'D:/repo/Feng-build');
    expect(commit).toBe('a1ceb7f0d9c8');
    expect(calls).toEqual([['D:/repo/Feng-build', 'rev-parse', 'HEAD']]);
  });

  it('出包目录和主仓 HEAD 不同时，清单和版本文件都写出包目录的提交和状态', () => {
    const main = 'D:/repo/Feng';
    const dir = 'D:/repo/Feng-build';
    const calls: string[][] = [];
    const gitFn = (args: string[], cwd: string) => {
      calls.push([cwd, ...args]);
      if (args[0] === 'rev-parse') return cwd === dir ? 'b2b2b2b2b2b2c3c3\n' : 'd4d4d4d4d4d4e5e5\n';
      return cwd === dir ? ' M docs/测试状态/账本.json\n' : '';
    };
    const state = buildStateOf(gitFn, main, dir);
    // 清单写完整提交和脏状态：都是出包目录开工时的，不是主仓已经走到的那个
    expect(state.commit).toBe('b2b2b2b2b2b2c3c3');
    expect(state.dirty).toBe(true);
    expect(state.mainHead).toBe('d4d4d4d4d4d4e5e5');
    // 版本文件按同一份写 12 位和 dirty
    expect(versionInfoOf(state.commit, state.status)).toEqual({
      commit: 'b2b2b2b2b2b2',
      dirty: true,
    });
    // 主仓只问 HEAD，不看它的工作区状态
    expect(calls.filter(([cwd]) => cwd === main)).toEqual([[main, 'rev-parse', 'HEAD']]);
  });

  it('出包目录和主仓 HEAD 不同时日志写清两边各是哪个，一样时不多说', () => {
    const note = buildHeadNoteOf({ commit: 'b2b2b2b2b2b2c3c3', mainHead: 'd4d4d4d4d4d4e5e5' });
    expect(note).toContain('b2b2b2b2b2b');
    expect(note).toContain('d4d4d4d4d4d4');
    expect(note).toContain('没进包');
    expect(buildHeadNoteOf({ commit: 'b2b2b2b2b2b2c3c3', mainHead: 'b2b2b2b2b2b2c3c3' })).toBe('');
  });

  it('版本文件按实际提交写 12 位，dirty 只看出包目录', () => {
    expect(versionInfoOf('a1ceb7f0123456789abcdef', '')).toEqual({
      commit: 'a1ceb7f01234',
      dirty: false,
    });
    expect(versionInfoOf('a1ceb7f0123456789abcdef', ' M code.txt')).toEqual({
      commit: 'a1ceb7f01234',
      dirty: true,
    });
  });
});
