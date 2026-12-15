// 空闲工作副本用真 git 走一遍：做完的副本洗干净收进空闲目录，下一件同仓库的活挪过去接着用。
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IDLE_CAP,
  overCap,
  parkWorktree,
  sortIdleNames,
  takeIdleWorktree,
} from '../../plugins/worktrees/idle-pool.mjs';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) removeTempDirSync(dir);
});

function git(args: string[], cwd: string): string {
  return execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
}

function runGit(args: string[], options: { cwd?: string } = {}): Promise<string> {
  return Promise.resolve(git(args, options.cwd ?? process.cwd()));
}

/** 读副本根目录的 .git 文件，找它属于哪个源仓库（照插件 sourceRepoOfWorktree 的读法）。 */
function sourceRepoOf(dir: string): Promise<string | null> {
  const file = join(dir, '.git');
  if (!existsSync(file)) return Promise.resolve(null);
  const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(file, 'utf8'));
  if (match === null) return Promise.resolve(null);
  return Promise.resolve(dirname(dirname(dirname(match[1]?.trim() ?? ''))));
}

function list(dir: string): Promise<string[]> {
  return Promise.resolve(readdirSync(dir));
}

function makeRepo(): { root: string; repo: string; idleRoot: string; copies: string } {
  // 插件里的仓库路径都解成长路径（resolvePathForRepo）；系统临时目录可能是 8.3 短名，这里同样解开。
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pa-ut-idle-')));
  made.push(root);
  const repo = join(root, 'repo');
  mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 'test@example.invalid'], repo);
  git(['config', 'user.name', 'test'], repo);
  writeFileSync(join(repo, '.gitignore'), 'build/\nnode_modules/\n');
  writeFileSync(join(repo, 'a.txt'), '一\n');
  git(['add', '.'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  // 空闲目录由插件挪之前建好（server/index.mjs 的 parkExpiredWorktree）。
  const idleRoot = join(root, '空闲');
  mkdirSync(idleRoot);
  return { root, repo, idleRoot, copies: join(root, '工作副本') };
}

describe('空闲工作副本', () => {
  it('做完的副本洗干净收进空闲，下一件同仓库的活挪过去从新起点建自己的分支', async () => {
    const { repo, idleRoot, copies } = makeRepo();
    const first = join(copies, 'task-1');
    git(['worktree', 'add', '-q', '-b', 'pa/task-1', first, 'HEAD'], repo);
    writeFileSync(join(first, 'a.txt'), '改了没交\n');
    writeFileSync(join(first, '临时.txt'), '没跟踪\n');
    mkdirSync(join(first, 'build'));
    writeFileSync(join(first, 'build', '产物.txt'), '被忽略的构建产物\n');
    mkdirSync(join(first, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(first, 'node_modules', 'pkg', 'index.js'), '依赖\n');
    // 主线又往前走了一步：下一件要从新起点开工。
    writeFileSync(join(repo, 'b.txt'), '二\n');
    git(['add', '.'], repo);
    git(['commit', '-q', '-m', 'next'], repo);
    const head = git(['rev-parse', 'HEAD'], repo).trim();

    const parked = await parkWorktree({
      row: { repoPath: repo, worktreePath: first, branch: 'pa/task-1' },
      idleRoot,
      runGit,
      now: 1,
    });
    expect(existsSync(first)).toBe(false);
    expect(sortIdleNames(readdirSync(idleRoot))).toEqual([basename(parked)]);
    expect(readFileSync(join(parked, 'a.txt'), 'utf8')).toBe('一\n');
    expect(existsSync(join(parked, '临时.txt'))).toBe(false);
    // 只留依赖目录：上一件被忽略的构建产物清掉，不让下一件的验收拿旧产物虚过。
    expect(existsSync(join(parked, 'build', '产物.txt'))).toBe(false);
    expect(existsSync(join(parked, 'node_modules', 'pkg', 'index.js'))).toBe(true);
    // 收进来后原分支可以删（挪前已切到分离头指针）。
    git(['branch', '-D', 'pa/task-1'], repo);

    const second = join(copies, 'task-2');
    const taken = await takeIdleWorktree({
      repoPath: repo,
      worktreePath: second,
      branch: 'pa/task-2',
      baseRef: head,
      idleRoot,
      list,
      sourceRepoOf,
      runGit,
    });
    expect(taken).toEqual({ reusedFrom: parked });
    expect(readdirSync(idleRoot)).toEqual([]);
    expect(git(['rev-parse', '--abbrev-ref', 'HEAD'], second).trim()).toBe('pa/task-2');
    expect(git(['rev-parse', 'HEAD'], second).trim()).toBe(head);
    expect(readFileSync(join(second, 'b.txt'), 'utf8')).toBe('二\n');
    expect(existsSync(join(second, 'build', '产物.txt'))).toBe(false);
    expect(existsSync(join(second, 'node_modules', 'pkg', 'index.js'))).toBe(true);
    // git 自己的登记跟着挪了：列出来的是新位置。
    expect(git(['worktree', 'list', '--porcelain'], repo)).toContain('task-2');
  });

  it('别的仓库的空闲副本不拿；没有能用的回 null，照老办法新建', async () => {
    const one = makeRepo();
    const other = makeRepo();
    const copy = join(other.copies, 'x');
    git(['worktree', 'add', '-q', '-b', 'pa/x', copy, 'HEAD'], other.repo);
    await parkWorktree({
      row: { repoPath: other.repo, worktreePath: copy, branch: 'pa/x' },
      idleRoot: one.idleRoot,
      runGit,
    });
    const taken = await takeIdleWorktree({
      repoPath: one.repo,
      worktreePath: join(one.copies, 'y'),
      branch: 'pa/y',
      baseRef: 'HEAD',
      idleRoot: one.idleRoot,
      list,
      sourceRepoOf,
      runGit,
    });
    expect(taken).toBeNull();
    expect(readdirSync(one.idleRoot)).toHaveLength(1);
  });

  it('超了上限只挑最旧的收，名字不是这里起的不碰', () => {
    const names = ['000000000000003-001', '别的', '000000000000001-001', '000000000000002-001'];
    expect(overCap(names, 2)).toEqual(['000000000000001-001']);
    expect(overCap(names, IDLE_CAP)).toEqual([]);
  });
  it('空闲期间被人动过（改了跟踪的文件、多了文件）：拿去用前洗干净，新任务拿到的是干净起点', async () => {
    const { repo, idleRoot, copies } = makeRepo();
    const first = join(copies, 'task-1');
    git(['worktree', 'add', '-q', '-b', 'pa/task-1', first, 'HEAD'], repo);
    const parked = await parkWorktree({
      row: { repoPath: repo, worktreePath: first, branch: 'pa/task-1' },
      idleRoot,
      runGit,
    });
    git(['branch', '-D', 'pa/task-1'], repo);
    writeFileSync(join(parked, 'a.txt'), '上一位留的半成品\n');
    writeFileSync(join(parked, '多出来的.txt'), '没跟踪\n');
    const second = join(copies, 'task-2');
    const taken = await takeIdleWorktree({
      repoPath: repo,
      worktreePath: second,
      branch: 'pa/task-2',
      baseRef: 'HEAD',
      idleRoot,
      list,
      sourceRepoOf,
      runGit,
    });
    expect(taken).toEqual({ reusedFrom: parked });
    expect(readFileSync(join(second, 'a.txt'), 'utf8')).toBe('一\n');
    expect(existsSync(join(second, '多出来的.txt'))).toBe(false);
    expect(git(['status', '--porcelain'], second).trim()).toBe('');
  });
});
