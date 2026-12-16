import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { ensureMemoryHome } from '../../apps/shell/src/memory-template';
import { DATA_REPO_GITIGNORE, mergeDataRepoGitignore } from '../../packages/contracts/src/index';
import {
  createMemoryStore,
  createSettingsService,
  openStore,
  type Store,
} from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

/**
 * G9 走查 104：用户数据仓库的根在「数据」这一层，一个私有仓库同时装「我的」和「设置」；
 * 缓存、运行、密钥、数据库临时文件、旧备份不进历史，提交前把 settings.db 的日志并回库文件。
 * 全在临时目录里用真 git 跑，远程是本机的裸仓库，不联网。
 */

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const pluginDir = fileURLToPath(new URL('../../plugins/memory/', import.meta.url));
const { syncMemoryToRemote } = await import('../../plugins/memory/remote-sync.mjs');

const execFileAsync = promisify(execFile);
const temps: string[] = [];
const stores: Store[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // 已经关过。
    }
  }
  for (const dir of temps.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上 git 或 sqlite 句柄可能还没释放；系统临时目录会兜底清理。
    }
  }
});

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** 真 git 适配器：不经 shell、带 cwd 与超时，和基座下发接口同形。 */
const realExec = {
  async run(
    command: string,
    args: readonly string[],
    options: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {},
  ) {
    try {
      const result = await execFileAsync(command, [...args], {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env ?? {}) },
        timeout: options.timeoutMs,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      });
      return {
        code: 0,
        stdout: String(result.stdout),
        stderr: String(result.stderr),
        timedOut: false,
      };
    } catch (error) {
      const failed = error as NodeJS.ErrnoException & {
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        killed?: boolean;
      };
      return {
        code: typeof failed.code === 'number' ? failed.code : null,
        stdout: String(failed.stdout ?? ''),
        stderr: String(failed.stderr ?? failed.message ?? ''),
        timedOut: failed.killed === true,
      };
    }
  },
};

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'tester',
  GIT_AUTHOR_EMAIL: 'tester@example.com',
  GIT_COMMITTER_NAME: 'tester',
  GIT_COMMITTER_EMAIL: 'tester@example.com',
};

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
  });
}

function write(root: string, relative: string, text: string): void {
  const target = join(root, ...relative.split('/'));
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, text);
}

/** 一台装着风的电脑：数据文件夹四块齐全，设置里有开着的数据库、密钥、旧备份，还嵌着一个工作副本仓库。 */
function machine() {
  const parent = mkdtempSync(join(tmpdir(), 'feng-data-repo-'));
  temps.push(parent);
  const dataRoot = join(parent, '数据');
  write(dataRoot, '我的/记忆/通用记忆.md', '# 通用记忆\n\n回复用中文\n');
  write(dataRoot, '设置/风/设置.json', '{"模型":{"密钥":"local"}}\n');
  write(dataRoot, '设置/密钥/api.txt', '不能进仓库\n');
  write(dataRoot, '设置/备份/settings-old.db', '旧备份\n');
  write(dataRoot, '缓存/日志/今天.log', '日志\n');
  write(dataRoot, '运行/基座地址.json', '{}\n');
  const copy = join(dataRoot, '设置', '插件数据', 'worktrees', '工作副本', 'pa-1');
  mkdirSync(copy, { recursive: true });
  git(copy, ['init', '-q', '-b', 'main']);
  write(copy, 'a.txt', '工作副本\n');
  const store = openStore(join(dataRoot, '设置', 'settings.db'), migrationsDir);
  stores.push(store);
  const memory = createMemoryStore(store, { redact, findSecrets, now: () => Date.now() });
  const bare = join(parent, 'remote.git');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', bare], { stdio: 'ignore' });
  return { parent, dataRoot, memory, store, bare, url: pathToFileURL(bare).href };
}

function syncDeps(box: ReturnType<typeof machine>, withCheckpoint = true) {
  const dataDir = join(box.dataRoot, '设置', '插件数据', 'memory');
  mkdirSync(dataDir, { recursive: true });
  const fs = createPluginCapabilities('memory', { pluginDir, dataDir }).fs({
    allow: [box.dataRoot],
  });
  return {
    exec: realExec,
    fs,
    redact,
    findSecrets,
    ...(withCheckpoint ? { checkpoint: () => box.memory.checkpoint?.() } : {}),
  };
}

function remoteFiles(bare: string): string[] {
  return git(bare, ['ls-tree', '-r', '--name-only', 'main']).split('\n').filter(Boolean);
}

/** 从远程取出提交里的 settings.db，读里面的记忆块。 */
function memoryLabelsInRemote(box: ReturnType<typeof machine>): string[] {
  const out = join(box.parent, 'from-remote.db');
  const bytes = execFileSync('git', ['--git-dir', box.bare, 'show', 'main:设置/settings.db'], {
    maxBuffer: 64 * 1024 * 1024,
  });
  writeFileSync(out, bytes);
  const db = new DatabaseSync(out, { readOnly: true });
  try {
    return (
      db.prepare('SELECT label FROM memory_blocks WHERE deleted_at IS NULL').all() as {
        label: string;
      }[]
    ).map((row) => row.label);
  } finally {
    db.close();
  }
}

describe('数据仓库的 .gitignore 规矩', () => {
  it('新建写整份；已有的只补缺的行，原来的不动，补齐后不再改', () => {
    expect(DATA_REPO_GITIGNORE).toContain('/设置/密钥/');
    expect(DATA_REPO_GITIGNORE).toContain('/设置/备份/');
    expect(DATA_REPO_GITIGNORE).toContain('*.db-wal');
    const own = '# 我自己的\n/缓存/\n/运行/';
    const merged = mergeDataRepoGitignore(own);
    expect(merged?.startsWith(`${own}\n`)).toBe(true);
    expect(merged?.match(/^\/缓存\/$/gm)).toHaveLength(1);
    expect(mergeDataRepoGitignore(merged ?? '')).toBeNull();
    expect(mergeDataRepoGitignore(DATA_REPO_GITIGNORE)).toBeNull();
  });
});

describe.skipIf(!hasGit())('数据仓库的根在「数据」这一层（真 git，不联网）', () => {
  it('第一次上传：我的和设置进仓库，缓存、运行、密钥、旧备份、数据库日志、嵌着的仓库都不进；库里是最新的记忆', async () => {
    const box = machine();
    const written = box.memory.write({
      scope: 'group',
      groupId: 'g-1',
      memberId: '',
      label: '刚记的偏好',
      content: '先说结论',
      actor: 'tester',
      expectedVersion: 0,
    } as never);
    expect(written).toMatchObject({ ok: true });
    // WAL 模式下新写的还在日志里：不并回，提交的库文件里就没有这一条。
    expect(existsSync(join(box.dataRoot, '设置', 'settings.db-wal'))).toBe(true);

    const first = await syncMemoryToRemote(syncDeps(box), {
      url: box.url,
      dataRoot: box.dataRoot,
      message: '风数据同步',
    });
    expect(first.status, JSON.stringify(first)).toBe('synced');
    expect(existsSync(join(box.dataRoot, '.git'))).toBe(true);
    expect(readFileSync(join(box.dataRoot, '.gitignore'), 'utf8')).toBe(DATA_REPO_GITIGNORE);

    const files = remoteFiles(box.bare);
    expect(files).toEqual(
      expect.arrayContaining([
        '.gitignore',
        '我的/记忆/通用记忆.md',
        '设置/风/设置.json',
        '设置/settings.db',
      ]),
    );
    for (const path of files) {
      expect(path.startsWith('缓存/')).toBe(false);
      expect(path.startsWith('运行/')).toBe(false);
      expect(path.startsWith('设置/密钥/')).toBe(false);
      expect(path.startsWith('设置/备份/')).toBe(false);
      expect(path.startsWith('设置/插件数据/worktrees/')).toBe(false);
      expect(/\.db-(wal|shm)$/u.test(path)).toBe(false);
    }
    expect(memoryLabelsInRemote(box)).toContain('刚记的偏好');

    const second = await syncMemoryToRemote(syncDeps(box), {
      url: box.url,
      dataRoot: box.dataRoot,
    });
    expect(second.status).toBe('up-to-date');
  });

  it('点上传前原样存一遍远程设置：库文件不变，第二次是「已是最新」；设置真改了才有新提交', async () => {
    const box = machine();
    const settings = createSettingsService(box.store);
    // 记忆页的「立即上传」先把地址和自动推开关存一遍再推（session.ts pushRemoteNow）。
    const saveBeforePush = (auto: boolean) =>
      settings.setMany({ 'memory.gitRemoteUrl': box.url, 'memory.gitAutoPush': auto });
    expect(saveBeforePush(false).rejected).toEqual([]);
    const first = await syncMemoryToRemote(syncDeps(box), { url: box.url, dataRoot: box.dataRoot });
    expect(first.status, JSON.stringify(first)).toBe('synced');
    const pushed = git(box.bare, ['rev-parse', 'main']).trim();

    expect(saveBeforePush(false).applied).toHaveLength(2);
    const again = await syncMemoryToRemote(syncDeps(box), { url: box.url, dataRoot: box.dataRoot });
    expect(again.status, JSON.stringify(again)).toBe('up-to-date');
    expect(git(box.bare, ['rev-parse', 'main']).trim()).toBe(pushed);

    expect(saveBeforePush(true).applied).toHaveLength(2);
    const changed = await syncMemoryToRemote(syncDeps(box), {
      url: box.url,
      dataRoot: box.dataRoot,
    });
    expect(changed.status, JSON.stringify(changed)).toBe('synced');
    expect(git(box.bare, ['rev-list', '--count', 'main']).trim()).toBe('2');
  });

  it('旧版建在「我的」里的仓库挪到数据这一层：老提交都在，路径换成「我的/…」，根上不留旧路径', async () => {
    const box = machine();
    const home = join(box.dataRoot, '我的');
    git(home, ['init', '-q', '-b', 'main']);
    git(home, ['add', '-A']);
    git(home, ['commit', '-q', '-m', '开始记']);
    const oldCommit = git(home, ['rev-parse', 'HEAD']).trim();

    const result = await syncMemoryToRemote(syncDeps(box), {
      url: box.url,
      dataRoot: box.dataRoot,
    });
    expect(result.status, JSON.stringify(result)).toBe('synced');
    expect(existsSync(join(home, '.git'))).toBe(false);
    expect(existsSync(join(box.dataRoot, '.git'))).toBe(true);
    const history = git(box.dataRoot, ['log', '--format=%H']).split('\n').filter(Boolean);
    expect(history).toContain(oldCommit);
    const files = remoteFiles(box.bare);
    expect(files).toContain('我的/记忆/通用记忆.md');
    expect(files).not.toContain('记忆/通用记忆.md');
    expect(files).toContain('设置/settings.db');
  });

  it('远程是旧版推的记忆同步文件（历史不相干）：停在核对远程，不合并、不推送', async () => {
    const box = machine();
    const old = join(box.parent, 'old-clone');
    mkdirSync(old);
    git(old, ['init', '-q', '-b', 'main']);
    write(old, '风-记忆同步.md', '# 风记忆同步\n');
    git(old, ['add', '-A']);
    git(old, ['commit', '-q', '-m', '记忆同步']);
    git(old, ['push', '-q', box.url, 'HEAD:refs/heads/main']);
    const before = git(box.bare, ['rev-parse', 'main']).trim();

    const result = await syncMemoryToRemote(syncDeps(box), {
      url: box.url,
      dataRoot: box.dataRoot,
    });
    expect(result.status).toBe('error');
    expect(result.error).toContain('卡在第 5 步');
    expect(result.hint).toContain('新建的空私有仓库');
    expect(git(box.bare, ['rev-parse', 'main']).trim()).toBe(before);
    // 本地数据原样：没有把远程的文件并进来。
    expect(existsSync(join(box.dataRoot, '风-记忆同步.md'))).toBe(false);
  });

  it('带密钥的文件拦下：这次不提交、不推送，说清是哪份文件', async () => {
    const box = machine();
    const secret = `${['gh', 'p_'].join('')}${'Q1w2E3r4'.repeat(5)}`;
    write(box.dataRoot, '设置/风/设置.json', `{"模型":{"密钥":"${secret}"}}\n`);
    const result = await syncMemoryToRemote(syncDeps(box), {
      url: box.url,
      dataRoot: box.dataRoot,
    });
    expect(result.status).toBe('error');
    expect(result.error).toContain('设置/风/设置.json');
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(git(box.bare, ['for-each-ref']).trim()).toBe('');
  });

  it('外壳生成空白记忆：第一次提交在数据这一层，之后上传把「设置」也带上', async () => {
    const box = machine();
    rmSync(join(box.dataRoot, '我的'), { recursive: true, force: true });
    const created = await ensureMemoryHome(join(box.dataRoot, '我的'), {
      readdir: async (path) => {
        const { readdir } = await import('node:fs/promises');
        return readdir(path);
      },
      mkdir: (path) => {
        mkdirSync(path, { recursive: true });
        return Promise.resolve();
      },
      writeFile: (path, text) => {
        writeFileSync(path, text, 'utf8');
        return Promise.resolve();
      },
      git: async (cwd, args) => (await realExec.run('git', args, { cwd })).code,
    });
    expect(created).toEqual({ created: true, history: 'started' });
    const firstFiles = git(box.dataRoot, ['ls-files']).split('\n').filter(Boolean);
    expect(firstFiles.every((path) => path === '.gitignore' || path.startsWith('我的/'))).toBe(
      true,
    );

    const result = await syncMemoryToRemote(syncDeps(box), {
      url: box.url,
      dataRoot: box.dataRoot,
    });
    expect(result.status, JSON.stringify(result)).toBe('synced');
    expect(remoteFiles(box.bare)).toEqual(
      expect.arrayContaining(['我的/记忆/通用记忆.md', '设置/settings.db']),
    );
  });
});
