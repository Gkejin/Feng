import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const { parseRemoteUrl, syncMemoryToRemote, hintForGitFailure } =
  await import('../../plugins/memory/remote-sync.mjs');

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

/** 假文件接口：只记下哪几个路径在、写过什么、挪过什么，不碰真盘。 */
function fakeFs(options: { existing?: readonly string[]; texts?: Record<string, string> }) {
  const written = new Map<string, string>();
  const renamed: [string, string][] = [];
  const existing = new Set(options.existing ?? []);
  const texts = options.texts ?? {};
  const has = (path: string) =>
    existing.has(path.replace(/\\/g, '/').split('/').slice(-2).join('/')) ||
    existing.has(path.replace(/\\/g, '/').split('/').at(-1) ?? '');
  return {
    written,
    renamed,
    mkdir: () => Promise.resolve(),
    exists: (path: string) => Promise.resolve(has(path) || written.has(path)),
    readText: (path: string) => {
      const name = path.replace(/\\/g, '/').split('/').at(-1) ?? '';
      return name in texts ? Promise.resolve(texts[name]!) : Promise.reject(new Error('没有'));
    },
    size: (path: string) => {
      const name = path.replace(/\\/g, '/').split('/').at(-1) ?? '';
      return Promise.resolve((texts[name] ?? '').length);
    },
    rename: (from: string, to: string) => {
      renamed.push([from, to]);
      return Promise.resolve();
    },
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

/** 够走完「建仓库 → 收拢 → 提交 → 核对远程 → 推送」的默认应答，单个步骤可由 overrides 改坏。 */
function happyGit(overrides?: (args: readonly string[]) => Partial<ExecResult> | undefined) {
  return fakeGit((args) => {
    const override = overrides?.(args);
    if (override !== undefined) return override;
    if (args.includes('symbolic-ref')) return { stdout: 'main\n' };
    if (args.includes('diff') && args.includes('--quiet')) return { code: 1 };
    if (args.includes('fetch')) {
      return { code: 128, stderr: "fatal: couldn't find remote ref refs/heads/main" };
    }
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

describe('数据仓库远程同步六步', () => {
  const dataRoot = join(tmpdir(), 'm11-remote-work', '数据');

  it('没填地址时回 disabled，一条 git 命令都不跑', async () => {
    const git = happyGit();
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs: fakeFs({}) },
      { url: '', dataRoot, now: 1 },
    );
    expect(result.status).toBe('disabled');
    expect(result.steps.every((step) => step.status === 'skipped')).toBe(true);
    expect(git.calls).toHaveLength(0);
  });

  it('第一次上传：在数据这一层建仓库、写 .gitignore、并回数据库日志、提交并推到远程，全程不碰凭据', async () => {
    const git = happyGit();
    const fs = fakeFs({ existing: ['我的', '设置'] });
    let checkpoints = 0;
    const result = await syncMemoryToRemote(
      {
        exec: git.exec,
        fs,
        redact,
        findSecrets,
        checkpoint: () => {
          checkpoints += 1;
          return { ok: true, busy: false, logFrames: 0, checkpointedFrames: 0 };
        },
      },
      {
        url: 'https://example.com/me/data.git',
        dataRoot,
        message: '风数据同步',
        now: 1,
      },
    );
    expect(result.status).toBe('synced');
    expect(result.directory).toBe(dataRoot);
    expect(result.commit).toBe('abcdef1');
    expect(result.steps.map((step) => step.id)).toEqual([
      'url',
      'workspace',
      'write',
      'commit',
      'fetch',
      'push',
    ]);
    expect(result.steps.map((step) => step.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    expect(checkpoints).toBe(1);
    expect(git.calls.every((call) => call.cwd === dataRoot)).toBe(true);
    expect(git.calls.find((call) => call.args.includes('init'))?.args).toEqual(
      expect.arrayContaining(['init', '-q', '-b', 'main']),
    );
    const ignore = [...fs.written.entries()].find(([path]) => path.endsWith('.gitignore'));
    expect(ignore?.[1]).toContain('/设置/密钥/');
    expect(ignore?.[1]).toContain('*.db-wal');
    const add = git.calls.find((call) => call.args.includes('add') && call.args.includes('-A'));
    expect(add?.args.slice(add.args.indexOf('--') + 1)).toEqual(['.gitignore', '我的', '设置']);
    const commit = git.calls.find((call) => call.args.includes('commit'));
    expect(commit?.args).toEqual(
      expect.arrayContaining(['user.name=风', 'user.email=feng@localhost', 'commit.gpgsign=false']),
    );
    // 推到填的地址上，不改用户仓库里的 origin。
    const push = git.calls.find((call) => call.args.includes('push'));
    expect(push?.args).toEqual(
      expect.arrayContaining(['push', 'https://example.com/me/data.git', 'HEAD:refs/heads/main']),
    );
    expect(git.calls.some((call) => call.args.includes('remote'))).toBe(false);
    // 每条命令都关掉终端提问，免得桌面应用等凭据卡住；但绝不下发任何凭据。
    expect(git.calls.every((call) => call.env?.['GIT_TERMINAL_PROMPT'] === '0')).toBe(true);
    expect(
      git.calls.every((call) => Object.keys(call.env ?? {}).join(',') === 'GIT_TERMINAL_PROMPT'),
    ).toBe(true);
  });

  it('旧版建在「我的」里的仓库挪到数据这一层；两处都有仓库就停下不动', async () => {
    const git = happyGit();
    const fs = fakeFs({ existing: ['我的/.git', '我的'] });
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs },
      { url: 'https://example.com/me/data.git', dataRoot, now: 1 },
    );
    expect(result.status).toBe('synced');
    expect(fs.renamed).toEqual([[join(dataRoot, '我的', '.git'), join(dataRoot, '.git')]]);
    expect(git.calls.some((call) => call.args.includes('init'))).toBe(false);
    expect(result.steps.find((step) => step.id === 'workspace')?.message).toContain(
      '挪到数据这一层',
    );

    const both = happyGit();
    const stuck = await syncMemoryToRemote(
      { exec: both.exec, fs: fakeFs({ existing: ['我的/.git', '数据/.git', '我的'] }) },
      { url: 'https://example.com/me/data.git', dataRoot, now: 1 },
    );
    expect(stuck.status).toBe('error');
    expect(stuck.error).toContain('卡在第 2 步');
    expect(stuck.error).toContain('单独的 Git 仓库');
    expect(both.calls).toHaveLength(0);
  });

  it('用户已有的 .gitignore 只补缺的行，原来的不动', async () => {
    const git = happyGit();
    const fs = fakeFs({
      existing: ['数据/.git', '.gitignore', '我的'],
      texts: { '.gitignore': '# 我自己的\n/缓存/\n/运行/\n' },
    });
    await syncMemoryToRemote(
      { exec: git.exec, fs },
      { url: 'https://example.com/me/data.git', dataRoot, now: 1 },
    );
    const ignore = [...fs.written.entries()].find(([path]) => path.endsWith('.gitignore'))?.[1];
    expect(ignore?.startsWith('# 我自己的\n/缓存/\n/运行/\n')).toBe(true);
    expect(ignore?.match(/^\/缓存\/$/gm)).toHaveLength(1);
    expect(ignore).toContain('/设置/密钥/');
  });

  it('嵌在里面的仓库不进提交；带密钥的文件拦下、不提交不推送', async () => {
    const secret = `${['gh', 'p_'].join('')}${'Q1w2E3r4'.repeat(5)}`;
    const embedded = happyGit((args) =>
      args.includes('ls-files')
        ? { stdout: '100644 aaa 0\t我的/a.md\n160000 bbb 0\t设置/插件数据/别的仓库\n' }
        : undefined,
    );
    const ok = await syncMemoryToRemote(
      { exec: embedded.exec, fs: fakeFs({ existing: ['数据/.git', '我的'] }) },
      { url: 'https://example.com/me/data.git', dataRoot, now: 1 },
    );
    expect(ok.status).toBe('synced');
    const removed = embedded.calls.find((call) => call.args.includes('rm'));
    expect(removed?.args).toEqual(
      expect.arrayContaining(['--cached', '--', '设置/插件数据/别的仓库']),
    );
    expect(ok.steps.find((step) => step.id === 'write')?.message).toContain('1 个嵌在里面的仓库');

    const leaky = happyGit((args) =>
      args.includes('--name-only')
        ? { stdout: '设置/风/设置.json\0我的/记忆/通用记忆.md\0' }
        : undefined,
    );
    const blocked = await syncMemoryToRemote(
      {
        exec: leaky.exec,
        fs: fakeFs({
          existing: ['数据/.git', '我的'],
          texts: { '设置.json': `{"密钥":"${secret}"}`, '通用记忆.md': '# 通用记忆\n' },
        }),
        findSecrets,
      },
      { url: 'https://example.com/me/data.git', dataRoot, now: 1 },
    );
    expect(blocked.status).toBe('error');
    expect(blocked.error).toContain('卡在第 3 步');
    expect(blocked.error).toContain('设置/风/设置.json');
    expect(blocked.error).not.toContain('通用记忆.md');
    expect(JSON.stringify(blocked)).not.toContain(secret);
    const reset = leaky.calls.find((call) => call.args.includes('reset'));
    expect(reset?.args).toEqual(expect.arrayContaining(['--', '设置/风/设置.json']));
    expect(leaky.calls.some((call) => call.args.includes('commit'))).toBe(false);
    expect(leaky.calls.some((call) => call.args.includes('push'))).toBe(false);
  });

  it('远程有这台电脑没有的提交：停在第 5 步，不合并、不推送', async () => {
    const git = happyGit((args) => {
      if (args.includes('fetch')) return { code: 0 };
      if (args.includes('FETCH_HEAD')) return { stdout: '1111111222222\n' };
      if (args.includes('merge-base')) return { code: 1 };
      return undefined;
    });
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs: fakeFs({ existing: ['数据/.git', '我的'] }) },
      { url: 'https://example.com/me/data.git', dataRoot, now: 1 },
    );
    expect(result.status).toBe('error');
    expect(result.error).toContain('卡在第 5 步');
    expect(result.hint).toContain('新建的空私有仓库');
    expect(git.calls.some((call) => call.args.includes('merge'))).toBe(false);
    expect(git.calls.some((call) => call.args.includes('push'))).toBe(false);
  });

  it('推送失败报第 6 步和凭据改法，数据本身不受影响', async () => {
    const git = happyGit((args) =>
      args.includes('push')
        ? { code: 128, stderr: 'fatal: Authentication failed for repository' }
        : undefined,
    );
    const result = await syncMemoryToRemote(
      { exec: git.exec, fs: fakeFs({ existing: ['数据/.git', '我的'] }) },
      { url: 'https://example.com/me/data.git', dataRoot, now: 1 },
    );
    expect(result.status).toBe('error');
    expect(result.error).toContain('卡在第 6 步');
    expect(result.error).toContain('推送');
    expect(result.hint).toContain('凭据');
    const push = result.steps.find((step) => step.id === 'push');
    expect(push).toMatchObject({ status: 'failed' });
    expect(push?.message).toContain('Authentication failed');
  });

  it('插件没拿到受控执行接口或数据文件夹时说清是环境问题', async () => {
    for (const [deps, root] of [
      [{ fs: fakeFs({}) }, dataRoot],
      [{ exec: happyGit().exec, fs: fakeFs({}) }, ''],
    ] as const) {
      const result = await syncMemoryToRemote(deps, {
        url: 'https://example.com/me/data.git',
        dataRoot: root,
        now: 1,
      });
      expect(result.status).toBe('error');
      expect(result.error).toContain('卡在第 2 步');
      expect(result.hint).toContain('记忆本身');
    }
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

  it('自动推送开着时，保存后顺带推送数据仓库，回包带六步结果', async () => {
    const root = tempDir('m11-remote-plugin-');
    const dataRoot = join(root, '数据');
    const dataDir = join(dataRoot, '设置', '插件数据', 'memory');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(dataRoot, '我的'), { recursive: true });
    const git = happyGit();
    const values: Record<string, unknown> = {
      'memory.gitRemoteUrl': 'https://example.com/me/data.git',
      'memory.gitAutoPush': true,
    };
    const { memory, ctx, states, listener } = makeCtx(values, dataDir);
    // 不注入 dataRoot：插件自己从「数据/设置/插件数据/memory」往上认出数据这一层。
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
    const remote = states.at(-1)!['remoteSync'] as {
      steps: readonly { id: string }[];
      directory: string;
    };
    expect(remote.steps.map((step) => step.id)).toEqual([
      'url',
      'workspace',
      'write',
      'commit',
      'fetch',
      'push',
    ]);
    expect(remote.directory).toBe(dataRoot);
    expect(git.calls.every((call) => call.cwd === dataRoot)).toBe(true);
    expect(readFileSync(join(dataRoot, '.gitignore'), 'utf8')).toContain('/设置/备份/');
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

  it('插件数据目录不在「数据/设置/插件数据」下时说清找不到数据文件夹，一条 git 都不跑', async () => {
    const dataDir = tempDir('m11-remote-plugin-');
    const git = happyGit();
    const values: Record<string, unknown> = {
      'memory.gitRemoteUrl': 'https://example.com/me/data.git',
    };
    const { ctx, states, listener } = makeCtx(values, dataDir);
    await applyMemoryPlugin(ctx, { dataDir, exec: git.exec });
    listener()!({ op: 'remoteSync' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('remoteSync');
    expect(states.at(-1)?.['remoteSync']).toMatchObject({ status: 'error' });
    expect(String((states.at(-1)?.['remoteSync'] as { error?: string }).error)).toContain(
      '数据文件夹',
    );
    expect(git.calls).toHaveLength(0);
  });

  it('测试布局把各层压在一个文件夹里：根是那个文件夹，只收 settings.db 和「我的」', async () => {
    const flat = tempDir('m11-remote-flat-');
    writeFileSync(join(flat, 'settings.db'), '');
    const dataDir = join(flat, 'memory');
    mkdirSync(dataDir, { recursive: true });
    const git = happyGit();
    const values: Record<string, unknown> = {
      'memory.gitRemoteUrl': 'https://example.com/me/data.git',
    };
    const { ctx, states, listener } = makeCtx(values, dataDir);
    await applyMemoryPlugin(ctx, { dataDir, exec: git.exec });
    listener()!({ op: 'remoteSync' });
    await expect.poll(() => states.at(-1)?.['remoteSync']).toMatchObject({ status: 'synced' });
    expect((states.at(-1)?.['remoteSync'] as { directory: string }).directory).toBe(flat);
    const add = git.calls.find((call) => call.args.includes('add') && call.args.includes('-A'));
    expect(add?.args.slice(add.args.indexOf('--') + 1)).toEqual(['.gitignore', 'settings.db']);
    expect(git.calls.every((call) => call.cwd === flat)).toBe(true);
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
