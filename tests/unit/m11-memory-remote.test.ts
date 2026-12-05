import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEMORY_STATE_EVENT,
  SETTING_DEFINITIONS,
  parseMemoryCommandPayload,
  parseMemoryStateEvent,
  validateSettingValue,
} from '../../packages/contracts/src/index';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { createMemoryStore, MEMORY_STORE_SERVICE, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const pluginDir = fileURLToPath(new URL('../../plugins/memory/', import.meta.url));
const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');
const { parseRemoteUrl, syncMemoryToRemote, hintForGitFailure, REMOTE_FILE_NAME } =
  await import('../../plugins/memory/remote-sync.mjs');

const execFileAsync = promisify(execFile);

interface ExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

interface ExecOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

interface GitCall {
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>> | undefined;
}

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeStore() {
  const dir = tempDir('m11-remote-unit-');
  const store = openStore(join(dir, 'memory.db'), migrationsDir);
  const memory = createMemoryStore(store, { redact, findSecrets, now: () => Date.now() });
  return { store, memory };
}

/** 假文件接口：只记下 .git 在不在、目录里有什么、写过什么，不碰真盘。 */
function fakeFs(options: { hasGit?: boolean; foreignFiles?: readonly string[] }) {
  const written = new Map<string, string>();
  return {
    written,
    mkdir: () => Promise.resolve(),
    exists: (path: string) =>
      Promise.resolve(path.endsWith('.git') ? options.hasGit === true : false),
    list: () => Promise.resolve([...(options.foreignFiles ?? [])]),
    writeTextAtomic: (path: string, text: string) => {
      written.set(path, text);
      return Promise.resolve();
    },
  };
}

/** 按参数分诊的假 git：默认成功，个别步骤可指定失败，用来验「哪一步、怎么修」。 */
function fakeGit(respond: (args: readonly string[]) => Partial<ExecResult> | undefined) {
  const calls: GitCall[] = [];
  const exec = {
    run: (command: string, args: readonly string[], options?: ExecOptions): Promise<ExecResult> => {
      expect(command).toBe('git');
      calls.push({ args: [...args], cwd: options?.cwd, env: options?.env });
      const result = respond(args) ?? {};
      return Promise.resolve({
        code: result.code ?? 0,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        timedOut: result.timedOut ?? false,
      });
    },
  };
  return { exec, calls };
}

/** 够走完「克隆 → 提交 → 推送」的默认应答，单个步骤可由 overrides 改坏。 */
function happyGit(overrides?: (args: readonly string[]) => Partial<ExecResult> | undefined) {
  return fakeGit((args) => {
    const override = overrides?.(args);
    if (override !== undefined) return override;
    if (args.includes('symbolic-ref')) return { stdout: 'main\n' };
    if (args.includes('rev-parse') && args.includes('--verify')) return { code: 1 };
    if (args.includes('status')) return { stdout: ' M 风-记忆同步.md\n' };
    if (args.includes('rev-parse')) return { stdout: 'abcdef1234567890\n' };
    return {};
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上 git 或 sqlite 句柄可能还没释放；系统临时目录会兜底清理。
    }
  }
});

describe('远程仓库地址校验', () => {
  it('空地址说明只做本机同步，带凭据的地址直接拒收', () => {
    expect(parseRemoteUrl('')).toMatchObject({ ok: false, code: 'empty' });
    const secret = parseRemoteUrl('https://me:token123@example.com/me/memory.git');
    expect(secret).toMatchObject({ ok: false, code: 'credentials', url: '' });
    expect(secret.hint).toContain('系统 Git 凭据');
    expect(parseRemoteUrl('https://example.com/me/memory.git')).toMatchObject({
      ok: true,
      url: 'https://example.com/me/memory.git',
    });
    expect(parseRemoteUrl('git@example.com:me/memory.git').ok).toBe(true);
    expect(parseRemoteUrl('file:///C:/memory/remote.git').ok).toBe(true);
    expect(parseRemoteUrl('ftp://example.com/memory.git')).toMatchObject({
      ok: false,
      code: 'scheme',
    });
    expect(parseRemoteUrl('D:\\记忆仓库')).toMatchObject({ ok: false, code: 'format' });
  });

  it('设置项默认留空，带凭据的写法过不了设置校验', () => {
    const definition = SETTING_DEFINITIONS.find((item) => item.key === 'memory.gitRemoteUrl');
    expect(definition).toMatchObject({ group: '远程同步', kind: 'string', defaultValue: '' });
    expect(validateSettingValue('memory.gitRemoteUrl', '').ok).toBe(true);
    expect(validateSettingValue('memory.gitRemoteUrl', 'git@example.com:me/memory.git').ok).toBe(
      true,
    );
    expect(
      validateSettingValue('memory.gitRemoteUrl', 'https://me:token@example.com/me/memory.git').ok,
    ).toBe(false);
    expect(SETTING_DEFINITIONS.some((item) => item.key === 'memory.gitAutoPush')).toBe(true);
  });

  it('按 git 报错分诊出改法', () => {
    expect(hintForGitFailure('fatal: Authentication failed for repo')).toContain('凭据');
    expect(hintForGitFailure('spawn git ENOENT')).toContain('Git for Windows');
    expect(hintForGitFailure('! [rejected] main -> main (non-fast-forward)')).toContain('拉取');
    expect(hintForGitFailure('fatal: unable to access ... Could not resolve host')).toContain(
      '网络',
    );
  });
});

describe('远程 Git 同步六步', () => {
  const directory = join(tmpdir(), 'm11-remote-work', '远程记忆仓库');

  it('没填地址时回 disabled，一条 git 命令都不跑', async () => {
    const git = happyGit();
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs: fakeFs({}) },
      { url: '', directory, content: '内容', now: 1 },
    );
    expect(result.status).toBe('disabled');
    expect(result.steps.every((step) => step.status === 'skipped')).toBe(true);
    expect(git.calls).toHaveLength(0);
  });

  it('首次同步克隆、写文件、提交并推送，全程不碰凭据', async () => {
    const git = happyGit();
    const fs = fakeFs({});
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs, redact },
      {
        url: 'https://example.com/me/memory.git',
        directory,
        content: '# 风记忆同步\n',
        message: '记忆同步：1 块记忆',
        now: 1,
      },
    );
    expect(result.status).toBe('synced');
    expect(result.commit).toBe('abcdef1');
    expect(result.steps.map((step) => step.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    expect(git.calls[0]?.args).toEqual(
      expect.arrayContaining(['clone', '--quiet', 'https://example.com/me/memory.git', '.']),
    );
    const commit = git.calls.find((call) => call.args.includes('commit'));
    expect(commit?.args).toEqual(
      expect.arrayContaining(['user.name=风', 'user.email=feng@localhost', 'commit.gpgsign=false']),
    );
    const push = git.calls.find((call) => call.args.includes('push'));
    expect(push?.args).toEqual(expect.arrayContaining(['push', '-u', 'origin', 'HEAD']));
    // 每条命令都关掉终端提问，免得桌面应用等凭据卡住；但绝不下发任何凭据。
    expect(git.calls.every((call) => call.env?.['GIT_TERMINAL_PROMPT'] === '0')).toBe(true);
    expect(
      git.calls.every((call) => Object.keys(call.env ?? {}).join(',') === 'GIT_TERMINAL_PROMPT'),
    ).toBe(true);
    expect([...fs.written.values()][0]).toBe('# 风记忆同步\n');
  });

  it('已有工作副本时复用仓库，只把 origin 地址改对', async () => {
    const git = happyGit((args) => {
      if (args.includes('config')) return { stdout: 'https://example.com/old.git\n' };
      if (args.includes('--verify')) return { code: 0, stdout: 'abc\n' };
      if (args.includes('status')) return { stdout: '' };
      return undefined;
    });
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs: fakeFs({ hasGit: true }) },
      { url: 'https://example.com/me/memory.git', directory, content: '内容', now: 1 },
    );
    expect(result.status).toBe('up-to-date');
    expect(git.calls.some((call) => call.args.includes('clone'))).toBe(false);
    expect(git.calls.some((call) => call.args.includes('set-url'))).toBe(true);
    expect(git.calls.some((call) => call.args.includes('commit'))).toBe(false);
    expect(git.calls.some((call) => call.args.includes('push'))).toBe(false);
  });

  it('推送失败报第 6 步和凭据改法，记忆本身不受影响', async () => {
    const git = happyGit((args) =>
      args.includes('push')
        ? { code: 128, stderr: 'fatal: Authentication failed for repository' }
        : undefined,
    );
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs: fakeFs({}) },
      { url: 'https://example.com/me/memory.git', directory, content: '内容', now: 1 },
    );
    expect(result.status).toBe('error');
    expect(result.error).toContain('卡在第 6 步');
    expect(result.error).toContain('推送');
    expect(result.hint).toContain('凭据');
    const push = result.steps.find((step) => step.id === 'push');
    expect(push).toMatchObject({ status: 'failed' });
    expect(push?.message).toContain('Authentication failed');
  });

  it('本地目录已有别人的文件时不往里克隆', async () => {
    const git = happyGit();
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs: fakeFs({ foreignFiles: ['别人的文件.txt'] }) },
      { url: 'https://example.com/me/memory.git', directory, content: '内容', now: 1 },
    );
    expect(result.status).toBe('error');
    expect(result.error).toContain('卡在第 2 步');
    expect(git.calls).toHaveLength(0);
  });

  it('插件没拿到受控执行接口时说清是环境问题', async () => {
    const result = await syncMemoryToRemote(
      { fs: fakeFs({}) },
      { url: 'https://example.com/me/memory.git', directory, content: '内容', now: 1 },
    );
    expect(result.status).toBe('error');
    expect(result.error).toContain('卡在第 2 步');
    expect(result.hint).toContain('记忆本身');
  });
});

describe('插件接线：自动推与手动上传', () => {
  function makeCtx(values: Record<string, unknown>, dataDir: string) {
    const { memory } = makeStore();
    let listener: ((payload: Record<string, unknown>) => void) | undefined;
    const states: Record<string, unknown>[] = [];
    const ctx = {
      [MEMORY_STORE_SERVICE]: memory,
      fs: createPluginCapabilities('memory', { pluginDir, dataDir }).fs,
      'settings:service': { all: () => ({ values }) },
      on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
        listener = handler;
        return () => undefined;
      },
      effect: (register: () => () => void) => register(),
      emit: (_type: string, payload: { state: Record<string, unknown> }) =>
        states.push(payload.state),
    };
    return { memory, ctx, states, listener: () => listener };
  }

  it('自动推送开着时，保存后顺带推送，回包带六步结果与同步文件', async () => {
    const dataDir = tempDir('m11-remote-plugin-');
    const git = happyGit();
    const values: Record<string, unknown> = {
      'memory.gitRemoteUrl': 'https://example.com/me/memory.git',
      'memory.gitAutoPush': true,
    };
    const { memory, ctx, states, listener } = makeCtx(values, dataDir);
    await applyMemoryPlugin(ctx, { dataDir, exec: git.exec });
    listener()!({
      op: 'write',
      scope: 'group',
      groupId: 'g-remote',
      label: '偏好',
      content: '回复用中文',
      expectedVersion: 0,
    });
    await expect.poll(() => states.at(-1)?.['remoteSync']).toMatchObject({ status: 'synced' });
    const remote = states.at(-1)!['remoteSync'] as { steps: readonly { id: string }[] };
    expect(remote.steps.map((step) => step.id)).toEqual([
      'url',
      'workspace',
      'fetch',
      'write',
      'commit',
      'push',
    ]);
    const written = readFileSync(join(dataDir, '远程记忆仓库', REMOTE_FILE_NAME), 'utf8');
    expect(written).toContain('回复用中文');
    expect(memory.list()).toHaveLength(1);
    // 状态事件能穿过契约校验，界面才收得到。
    expect(
      parseMemoryStateEvent({
        type: MEMORY_STATE_EVENT,
        pluginId: 'memory',
        state: states.at(-1),
      })?.state.remoteSync?.status,
    ).toBe('synced');
  });

  it('没填地址时手动上传回 disabled，只做本机同步', async () => {
    const dataDir = tempDir('m11-remote-plugin-');
    const git = happyGit();
    const values: Record<string, unknown> = { 'memory.gitRemoteUrl': '' };
    const { ctx, states, listener } = makeCtx(values, dataDir);
    await applyMemoryPlugin(ctx, { dataDir, exec: git.exec });
    listener()!({ op: 'remoteSync' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('remoteSync');
    expect(states.at(-1)?.['remoteSync']).toMatchObject({ status: 'disabled' });
    expect(git.calls).toHaveLength(0);
    expect(parseMemoryCommandPayload({ op: 'remoteSync' })).toEqual({ op: 'remoteSync' });
  });

  it('插件卸载后排队的上传不再起新的 git 进程', async () => {
    const dataDir = tempDir('m11-remote-plugin-');
    const git = happyGit();
    const values: Record<string, unknown> = {
      'memory.gitRemoteUrl': 'https://example.com/me/memory.git',
    };
    const { ctx, states, listener } = makeCtx(values, dataDir);
    const dispose = await applyMemoryPlugin(ctx, { dataDir, exec: git.exec });
    await dispose?.();
    listener()!({ op: 'remoteSync' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('remoteSync');
    expect(states.at(-1)?.['remoteSync']).toMatchObject({ status: 'error' });
    expect(git.calls).toHaveLength(0);
  });

  it('体检指出带凭据的地址和「开了自动推却没填地址」', async () => {
    const dataDir = tempDir('m11-remote-plugin-');
    const values: Record<string, unknown> = {
      'memory.gitRemoteUrl': 'https://me:token@example.com/me/memory.git',
    };
    const { ctx, states, listener } = makeCtx(values, dataDir);
    await applyMemoryPlugin(ctx, { dataDir });
    listener()!({ op: 'health' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('health');
    const health = states.at(-1)!['health'] as { issues: readonly { code: string }[] };
    expect(health.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'memory-git-remote-credentials' })]),
    );
    values['memory.gitRemoteUrl'] = '';
    values['memory.gitAutoPush'] = true;
    listener()!({ op: 'health' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('health');
    const second = states.at(-1)!['health'] as { issues: readonly { code: string }[] };
    expect(second.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'memory-git-remote-missing' })]),
    );
  });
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
    options: ExecOptions = {},
  ): Promise<ExecResult> {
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
        timedOut: failed.killed === true || failed.code === 'ETIMEDOUT',
      };
    }
  },
};

describe.skipIf(!hasGit())('本地临时仓库真 git 跑通（不联网）', () => {
  it('推到 file:// 裸仓库，第二次跑报已是最新', async () => {
    const root = tempDir('m11-remote-real-');
    const bare = join(root, 'remote.git');
    execFileSync('git', ['init', '--bare', '-q', bare], { stdio: 'ignore' });
    execFileSync('git', ['-C', bare, 'symbolic-ref', 'HEAD', 'refs/heads/main'], {
      stdio: 'ignore',
    });
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    const fs = createPluginCapabilities('memory', { pluginDir, dataDir }).fs({ allow: [dataDir] });
    const url = pathToFileURL(bare).href;
    const directory = join(dataDir, '远程记忆仓库');
    const first = await syncMemoryToRemote(
      { exec: realExec, fs },
      { url, directory, content: '# 风记忆同步\n\n回复用中文\n', message: '记忆同步：1 块记忆' },
    );
    expect(first.status).toBe('synced');
    const shown = execFileSync('git', ['--git-dir', bare, 'show', 'main:风-记忆同步.md'], {
      encoding: 'utf8',
    });
    expect(shown).toContain('回复用中文');
    const second = await syncMemoryToRemote(
      { exec: realExec, fs },
      { url, directory, content: '# 风记忆同步\n\n回复用中文\n', message: '记忆同步：1 块记忆' },
    );
    expect(second.status).toBe('up-to-date');
  });
});
