import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  PROJECTS_FILES_EVENT,
  WORKSPACE_FILES_OP,
  WORKSPACE_IMAGE_PREVIEW_BYTES,
  WORKSPACE_TEXT_PREVIEW_BYTES,
} from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

/**
 * 右栏「文件」「审阅」后端（plugins/projects/server/workspace-files.mjs）：
 * 用临时目录真建文件、真跑 git，走真实的作用域文件能力（createPluginCapabilities），只把起进程换成同形状的 execFile。
 */

type Listener = (payload: unknown) => void;

const serverUrl = new URL('../../plugins/projects/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: Record<string, unknown>) => () => void;
};

const temps: string[] = [];
function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `feng-wsfiles-${label}-`));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, relative: string, content: string | Buffer): void {
  const target = join(root, ...relative.split('/'));
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, content);
}

/** 基座 resources.exec 的同形状实现：不经 shell，回退出码和输出。 */
const exec = {
  run(
    command: string,
    args: readonly string[],
    options: { cwd?: string; timeoutMs?: number; env?: Record<string, string> } = {},
  ): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
    return new Promise((resolve) => {
      execFile(
        command,
        [...args],
        {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          timeout: options.timeoutMs,
          maxBuffer: 8 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : null;
          resolve({ code, stdout: String(stdout), stderr: String(stderr), timedOut: false });
        },
      );
    });
  },
};

function git(cwd: string, ...args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd },
      (error) => {
        if (error === null) resolve();
        else reject(new Error(error.message));
      },
    );
  });
}

function boot(sessions: { id: string; workspaces?: string[] }[], options: { exec?: boolean } = {}) {
  const dataDir = tempDir('data');
  const pluginDir = tempDir('plugin');
  const capabilities = createPluginCapabilities('projects', { pluginDir, dataDir });
  const listeners = new Map<string, Set<Listener>>();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const ctx = {
    on(type: string, listener: Listener) {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },
    emit(type: string, payload: Record<string, unknown>) {
      emitted.push({ type, payload });
      for (const listener of listeners.get(type) ?? []) listener(payload);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: (scope?: { allow?: string[]; readonlyAllow?: string[] }) => capabilities.fs(scope),
  };
  const dispose = apply(ctx, {
    dataDir,
    askHost: () => Promise.resolve({ canceled: true }),
    ...(options.exec === false ? {} : { exec }),
    provide: () => ({ dispose: () => undefined }),
  });
  const pushSessions = (list: { id: string; workspaces?: string[] }[]) =>
    ctx.emit('groups/state', {
      type: 'groups/state',
      pluginId: 'groups',
      state: { sessions: list },
    });
  pushSessions(sessions);

  let sequence = 0;
  function command(op: string, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
    sequence += 1;
    const requestId = `w-${String(sequence)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等 ${op} 回执超时`)), 10_000);
      const stop = ctx.on(PROJECTS_FILES_EVENT, (payload) => {
        const state = (payload as { state?: Record<string, unknown> }).state;
        if (state?.['requestId'] !== requestId) return;
        clearTimeout(timer);
        stop();
        resolve(state);
      });
      ctx.emit('projects/command', { ...fields, op, requestId });
    });
  }
  return { command, emitted, pushSessions, close: dispose };
}

interface Entry {
  name: string;
  path: string;
  kind: string;
  size?: number;
  ignored: boolean;
  heavy: boolean;
}

describe('右栏文件后端：列目录', () => {
  it('一层一层列：.git 不出，文件夹在前，node_modules 灰着收着，.gitignore 忽略的标出来', async () => {
    const root = tempDir('ws');
    await git(root, 'init', '-q');
    write(root, '.gitignore', 'node_modules/\n*.log\n');
    write(root, 'b.txt', 'b\n');
    write(root, 'a.log', 'log\n');
    write(root, 'src/main.ts', 'export {};\n');
    write(root, 'node_modules/x/index.js', '');
    const env = boot([{ id: 's1', workspaces: [root] }]);
    const top = await env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1', root: 0, path: '' });
    expect(top['ok']).toBe(true);
    const entries = top['entries'] as Entry[];
    expect(entries.map((entry) => entry.name)).toEqual([
      'node_modules',
      'src',
      '.gitignore',
      'a.log',
      'b.txt',
    ]);
    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    expect(byName.get('node_modules')).toMatchObject({ kind: 'dir', heavy: true, ignored: true });
    expect(byName.get('src')).toMatchObject({ kind: 'dir', heavy: false, ignored: false });
    expect(byName.get('a.log')).toMatchObject({ kind: 'file', ignored: true });
    expect(byName.get('b.txt')).toMatchObject({ kind: 'file', size: 2, ignored: false });
    expect(top['total']).toBe(5);
    expect(top['more']).toBe(0);
    // 懒加载：点开一层才读那一层。
    const src = await env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1', path: 'src' });
    expect((src['entries'] as Entry[]).map((entry) => entry.path)).toEqual(['src/main.ts']);
    env.close();
  });

  it('越界一律拒：.. 、绝对路径、进 .git、链接跳出工作区；链接在树里只标成链接、不跟进去', async () => {
    const root = tempDir('ws');
    const outside = tempDir('outside');
    write(outside, 'secret.txt', '工作区外的字\n');
    write(root, 'in.txt', 'in\n');
    mkdirSync(join(root, '.git'));
    symlinkSync(outside, join(root, 'out-dir'), 'dir');
    symlinkSync(join(outside, 'secret.txt'), join(root, 'out-file.txt'));
    const env = boot([{ id: 's1', workspaces: [root] }]);
    const top = await env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1', path: '' });
    const entries = top['entries'] as Entry[];
    expect(entries.find((entry) => entry.name === 'out-dir')?.kind).toBe('link');
    expect(entries.find((entry) => entry.name === 'out-file.txt')?.kind).toBe('link');
    expect(entries.some((entry) => entry.name === '.git')).toBe(false);

    for (const path of [
      '../',
      '..\\x',
      'a/../../x',
      outside,
      'C:\\Windows',
      '.git',
      'src/.git/config',
    ]) {
      const reply = await env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1', path });
      expect(reply['ok'], path).toBe(false);
      expect(reply['code'], path).toBe('bad-path');
    }
    const viaLink = await env.command(WORKSPACE_FILES_OP.list, {
      sessionId: 's1',
      path: 'out-dir',
    });
    expect(viaLink).toMatchObject({ ok: false, code: 'outside' });
    const readLink = await env.command(WORKSPACE_FILES_OP.read, {
      sessionId: 's1',
      path: 'out-file.txt',
    });
    expect(readLink).toMatchObject({ ok: false, code: 'outside' });
    expect(JSON.stringify(readLink)).not.toContain('工作区外的字');
    // 第几个工作区也只认会话上登记的：下标越界、给路径当下标都拒。
    expect(await env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1', root: 3 })).toMatchObject({
      ok: false,
      code: 'bad-path',
    });
    expect(
      await env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1', root: outside }),
    ).toMatchObject({ ok: false, code: 'bad-path' });
    env.close();
  });

  it('会话不认识、没绑工作区、文件夹不见了：回编号和人话，不回本机路径', async () => {
    const root = tempDir('ws');
    const env = boot([
      { id: 's1', workspaces: [root] },
      { id: 'bare', workspaces: [] },
      { id: 'gone', workspaces: [join(root, '不存在')] },
    ]);
    const unknown = await env.command(WORKSPACE_FILES_OP.list, { sessionId: 'nope' });
    expect(unknown).toMatchObject({ ok: false, code: 'no-session', error: '找不到这段对话' });
    // 没收到过的会话先请群插件重发一次状态。
    expect(
      env.emitted.some(
        (item) => item.type === 'groups/command' && item.payload['sessionId'] === 'nope',
      ),
    ).toBe(true);
    expect(await env.command(WORKSPACE_FILES_OP.list, { sessionId: 'bare' })).toMatchObject({
      ok: false,
      code: 'no-workspace',
    });
    const gone = await env.command(WORKSPACE_FILES_OP.list, { sessionId: 'gone' });
    expect(gone).toMatchObject({ ok: false, code: 'missing' });
    expect(JSON.stringify(gone)).not.toContain(root);
    env.close();
  }, 15_000);

  it('群状态后到也认：请重发后等到了就照常回', async () => {
    const root = tempDir('ws');
    write(root, 'a.txt', 'a\n');
    const env = boot([]);
    const pending = env.command(WORKSPACE_FILES_OP.list, { sessionId: 'late' });
    setTimeout(() => env.pushSessions([{ id: 'late', workspaces: [root] }]), 50);
    const reply = await pending;
    expect(reply['ok']).toBe(true);
    expect((reply['entries'] as Entry[]).map((entry) => entry.name)).toEqual(['a.txt']);
    env.close();
  });

  it('大目录只回上限内的项，其余说还有几项', async () => {
    const root = tempDir('ws');
    for (let index = 0; index < 520; index += 1) write(root, `f${String(index)}.txt`, '');
    const env = boot([{ id: 's1', workspaces: [root] }], { exec: false });
    const reply = await env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1' });
    expect((reply['entries'] as Entry[]).length).toBe(500);
    expect(reply['total']).toBe(520);
    expect(reply['more']).toBe(20);
    env.close();
  }, 20_000);
});

describe('右栏文件后端：读文件', () => {
  it('长文本截在 256 KB 内的整行上，并说明截断了', async () => {
    const root = tempDir('ws');
    const line = `${'字'.repeat(40)}\n`;
    write(root, 'long.md', line.repeat(4000));
    write(root, 'short.ts', '\uFEFFconst a = 1;\n');
    const env = boot([{ id: 's1', workspaces: [root] }]);
    const long = await env.command(WORKSPACE_FILES_OP.read, { sessionId: 's1', path: 'long.md' });
    const preview = long['preview'] as {
      kind: string;
      text: string;
      truncated: boolean;
      limit: number;
    };
    expect(preview.kind).toBe('text');
    expect(preview.truncated).toBe(true);
    expect(preview.limit).toBe(WORKSPACE_TEXT_PREVIEW_BYTES);
    expect(Buffer.byteLength(preview.text)).toBeLessThanOrEqual(WORKSPACE_TEXT_PREVIEW_BYTES);
    expect(preview.text.endsWith('\n')).toBe(true);
    expect(preview.text).not.toContain('\uFFFD');
    expect(long['size']).toBe(Buffer.byteLength(line) * 4000);
    const short = await env.command(WORKSPACE_FILES_OP.read, { sessionId: 's1', path: 'short.ts' });
    expect(short['preview']).toEqual({
      kind: 'text',
      text: 'const a = 1;\n',
      truncated: false,
      limit: WORKSPACE_TEXT_PREVIEW_BYTES,
    });
    env.close();
  });

  it('二进制只回类型和大小；图片回数据地址，太大的图片当二进制', async () => {
    const root = tempDir('ws');
    write(root, 'data.bin', Buffer.from([1, 2, 0, 3, 4]));
    write(root, 'tool.exe', 'MZ');
    write(root, 'pic.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    write(root, 'huge.png', Buffer.alloc(WORKSPACE_IMAGE_PREVIEW_BYTES + 1));
    const env = boot([{ id: 's1', workspaces: [root] }]);
    const bin = await env.command(WORKSPACE_FILES_OP.read, { sessionId: 's1', path: 'data.bin' });
    expect(bin).toMatchObject({ ok: true, size: 5, preview: { kind: 'binary' } });
    const exe = await env.command(WORKSPACE_FILES_OP.read, { sessionId: 's1', path: 'tool.exe' });
    expect(exe['preview']).toMatchObject({ kind: 'binary' });
    const pic = await env.command(WORKSPACE_FILES_OP.read, { sessionId: 's1', path: 'pic.png' });
    expect(pic['preview']).toEqual({
      kind: 'image',
      mime: 'image/png',
      dataUrl: 'data:image/png;base64,iVBORw==',
    });
    const huge = await env.command(WORKSPACE_FILES_OP.read, { sessionId: 's1', path: 'huge.png' });
    expect(huge['preview']).toEqual({ kind: 'binary', mime: 'image/png' });
    const dir = await env.command(WORKSPACE_FILES_OP.read, { sessionId: 's1', path: '' });
    expect(dir).toMatchObject({ ok: false, code: 'not-file' });
    env.close();
  });
});

describe('右栏文件后端：审阅改动', () => {
  it('不是 git 仓库：列改动回 git:false，看差异回 not-git；列目录按根上的 .gitignore 灰显', async () => {
    const root = tempDir('plain');
    write(root, '.gitignore', 'out/\n');
    write(root, 'out/a.txt', '');
    write(root, 'keep.txt', '');
    const env = boot([{ id: 's1', workspaces: [root] }]);
    const changes = await env.command(WORKSPACE_FILES_OP.changes, {
      sessionId: 's1',
      scope: 'uncommitted',
    });
    expect(changes).toMatchObject({ ok: true, git: false, changes: [], branches: [] });
    const diff = await env.command(WORKSPACE_FILES_OP.diff, { sessionId: 's1', path: 'keep.txt' });
    expect(diff).toMatchObject({ ok: false, code: 'not-git' });
    const list = await env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1' });
    const entries = list['entries'] as Entry[];
    expect(entries.find((entry) => entry.name === 'out')?.ignored).toBe(true);
    expect(entries.find((entry) => entry.name === 'keep.txt')?.ignored).toBe(false);
    env.close();
  });

  it('未提交：改过、新文件、删了都列出来带行数；看差异只给 @@ 起的部分', async () => {
    const root = tempDir('repo');
    await git(root, 'init', '-q', '-b', 'main');
    write(root, 'a.txt', 'one\ntwo\nthree\n');
    write(root, 'gone.txt', 'x\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'init');
    write(root, 'a.txt', 'one\n2\nthree\nfour\n');
    write(root, 'new.md', '# 新\n第二行\n');
    rmSync(join(root, 'gone.txt'));
    const env = boot([{ id: 's1', workspaces: [root] }]);
    const reply = await env.command(WORKSPACE_FILES_OP.changes, {
      sessionId: 's1',
      scope: 'uncommitted',
    });
    expect(reply).toMatchObject({ ok: true, git: true, branch: 'main', branches: ['main'] });
    expect(reply['changes']).toEqual([
      { path: 'a.txt', status: 'modified', added: 2, removed: 1, binary: false },
      { path: 'gone.txt', status: 'deleted', added: 0, removed: 1, binary: false },
      { path: 'new.md', status: 'untracked', added: 2, removed: 0, binary: false },
    ]);
    const diff = await env.command(WORKSPACE_FILES_OP.diff, {
      sessionId: 's1',
      scope: 'uncommitted',
      path: 'a.txt',
    });
    expect(diff['ok']).toBe(true);
    expect(String(diff['diff']).startsWith('@@ ')).toBe(true);
    expect(String(diff['diff'])).toContain('-two\n+2\n');
    expect(diff['binary']).toBe(false);
    const added = await env.command(WORKSPACE_FILES_OP.diff, {
      sessionId: 's1',
      scope: 'uncommitted',
      path: 'new.md',
    });
    expect(added['diff']).toBe('@@ -0,0 +1,2 @@\n+# 新\n+第二行');
    env.close();
  });

  it('相对分支：只认本地分支名，拿参数当选项的拒；工作区是仓库里的子文件夹时只看它里面', async () => {
    const repo = tempDir('repo');
    await git(repo, 'init', '-q', '-b', 'main');
    write(repo, 'app/a.ts', 'a\n');
    write(repo, 'other/b.ts', 'b\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'init');
    await git(repo, 'checkout', '-q', '-b', 'feature');
    write(repo, 'app/a.ts', 'a\nmore\n');
    write(repo, 'other/b.ts', 'b\nmore\n');
    await git(repo, 'commit', '-q', '-am', 'feature');
    const workspace = join(repo, 'app');
    const env = boot([{ id: 's1', workspaces: [workspace] }]);
    const reply = await env.command(WORKSPACE_FILES_OP.changes, {
      sessionId: 's1',
      scope: 'branch',
    });
    expect(reply).toMatchObject({ ok: true, git: true, branch: 'feature', base: 'main' });
    expect(reply['branches']).toEqual(['feature', 'main']);
    expect(reply['changes']).toEqual([
      { path: 'a.ts', status: 'modified', added: 1, removed: 0, binary: false },
    ]);
    const diff = await env.command(WORKSPACE_FILES_OP.diff, {
      sessionId: 's1',
      scope: 'branch',
      base: 'main',
      path: 'a.ts',
    });
    expect(diff).toMatchObject({ ok: true, base: 'main' });
    expect(String(diff['diff'])).toContain('+more');
    for (const base of ['nope', '--output=x', '-p']) {
      const bad = await env.command(WORKSPACE_FILES_OP.changes, {
        sessionId: 's1',
        scope: 'branch',
        base,
      });
      expect(bad, base).toMatchObject({ ok: false, code: 'bad-branch' });
    }
    // 子文件夹外的文件不进列表，也不给看差异。
    const outside = await env.command(WORKSPACE_FILES_OP.diff, {
      sessionId: 's1',
      scope: 'branch',
      path: '../other/b.ts',
    });
    expect(outside).toMatchObject({ ok: false, code: 'bad-path' });
    env.close();
  });

  it('插件关掉后不再回执', async () => {
    const root = tempDir('ws');
    const env = boot([{ id: 's1', workspaces: [root] }]);
    env.close();
    const before = env.emitted.filter((item) => item.type === PROJECTS_FILES_EVENT).length;
    await expect(
      Promise.race([
        env.command(WORKSPACE_FILES_OP.list, { sessionId: 's1' }),
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 300)),
      ]),
    ).resolves.toBe('timeout');
    expect(env.emitted.filter((item) => item.type === PROJECTS_FILES_EVENT).length).toBe(before);
  });
});
