import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

interface DeleteItem {
  id?: string;
  sessionDir?: string;
}

interface DeleteResult {
  id: string;
  ok: boolean;
  error: string;
}

interface ScopedFs {
  readText(path: string): Promise<string>;
  exists(path: string): Promise<boolean>;
  remove(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  trash(path: string): Promise<void>;
}

interface AgyCall {
  program: string;
  args: string[];
}

const deleteModule = (await import(
  new URL('../../plugins/member-antigravity/history.mjs', import.meta.url).href
)) as unknown as {
  deleteAntigravitySessions: (options: {
    items: DeleteItem[];
    home: string;
    fs: ScopedFs;
    env: Record<string, string>;
    runAgy: (program: string, args: string[], options?: unknown) => Promise<unknown>;
  }) => Promise<DeleteResult[]>;
};

const TARGET = 'conv-target-01';
const OTHER = 'conv-other-02';
const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  }
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'feng-antigravity-delete-'));
  tempRoots.push(root);
  const home = join(root, 'home');
  const cli = join(home, '.gemini', 'antigravity-cli');
  const conversations = join(cli, 'conversations');
  const brain = join(cli, 'brain');
  const sessionDir = join(root, 'data', '会话', 'abc');
  const otherDir = join(root, 'data', '会话', 'other');
  const agyDir = join(root, 'agy', 'bin');
  const agy = join(agyDir, 'agy.exe');

  mkdirSync(conversations, { recursive: true });
  mkdirSync(brain, { recursive: true });
  mkdirSync(agyDir, { recursive: true });
  writeFileSync(agy, '', 'utf8');
  writeFileSync(
    join(cli, 'history.jsonl'),
    [
      JSON.stringify({ workspace: sessionDir, conversationId: TARGET }),
      JSON.stringify({ workspace: otherDir, conversationId: OTHER }),
    ].join('\r\n'),
    'utf8',
  );
  for (const id of [TARGET, OTHER]) {
    writeFileSync(join(conversations, id + '.db'), id, 'utf8');
    mkdirSync(join(brain, id), { recursive: true });
    writeFileSync(join(brain, id, '思考.md'), id, 'utf8');
  }

  const calls: AgyCall[] = [];
  const trashed: string[] = [];
  const removed: string[] = [];
  const fs: ScopedFs = {
    readText(path: string) {
      return Promise.resolve(readFileSync(path, 'utf8'));
    },
    exists(path: string) {
      return Promise.resolve(existsSync(path));
    },
    remove(path: string) {
      removed.push(path);
      rmSync(path, { recursive: true, force: true });
      return Promise.resolve();
    },
    trash(path: string) {
      trashed.push(path);
      rmSync(path, { recursive: true, force: true });
      return Promise.resolve();
    },
  };
  const runAgy = (program: string, args: string[]) => {
    calls.push({ program, args: [...args] });
    return Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false });
  };

  return {
    root,
    home,
    cli,
    conversations,
    brain,
    sessionDir,
    otherDir,
    agy,
    calls,
    trashed,
    removed,
    fs,
    runAgy,
    env: { PAI_CLEAN_AGY: agy, LOCALAPPDATA: agyDir } as Record<string, string>,
  };
}

describe('Antigravity 会话删除服务', () => {
  it('按对话号删：一批 agy clean --yes，剩下的思考目录进回收站', async () => {
    const h = setup();
    const results = await deleteModule.deleteAntigravitySessions({
      items: [{ id: TARGET }],
      home: h.home,
      fs: h.fs,
      env: h.env,
      runAgy: h.runAgy,
    });

    expect(results).toEqual([{ id: TARGET, ok: true, error: '' }]);
    expect(h.calls).toEqual([
      { program: h.agy, args: ['conversations', 'clean', '--yes', TARGET] },
    ]);
    expect(h.trashed).toEqual([join(h.brain, TARGET)]);
    expect(existsSync(join(h.brain, TARGET))).toBe(false);
  });

  it('按会话文件夹删：从 history.jsonl 找出这个文件夹下的对话号', async () => {
    const h = setup();
    const results = await deleteModule.deleteAntigravitySessions({
      items: [{ sessionDir: h.sessionDir }],
      home: h.home,
      fs: h.fs,
      env: h.env,
      runAgy: h.runAgy,
    });

    expect(results).toEqual([{ id: TARGET, ok: true, error: '' }]);
    expect(h.calls).toEqual([
      { program: h.agy, args: ['conversations', 'clean', '--yes', TARGET] },
    ]);
    expect(h.trashed).toEqual([join(h.brain, TARGET)]);
  });

  it('没有 agy 时退回送回收站，不永久删', async () => {
    const h = setup();
    rmSync(h.agy, { force: true });
    const env = { PAI_CLEAN_AGY: '', LOCALAPPDATA: join(h.root, 'no-agy') };
    const results = await deleteModule.deleteAntigravitySessions({
      items: [{ id: TARGET }],
      home: h.home,
      fs: h.fs,
      env,
      runAgy: h.runAgy,
    });

    expect(h.calls).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe(TARGET);
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.error).toContain('退回送回收站');
    expect(h.removed).toEqual([]);
    expect(h.trashed).toEqual([join(h.conversations, TARGET + '.db'), join(h.brain, TARGET)]);
  });

  it('送回收站失败时记进 error、文件留着，不永久删', async () => {
    const h = setup();
    const failingFs: ScopedFs = {
      readText: (path) => h.fs.readText(path),
      exists: (path) => h.fs.exists(path),
      remove: (path, options) => h.fs.remove(path, options),
      trash: () => Promise.reject(new Error('回收站被占')),
    };
    const results = await deleteModule.deleteAntigravitySessions({
      items: [{ id: TARGET }],
      home: h.home,
      fs: failingFs,
      env: h.env,
      runAgy: h.runAgy,
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe(TARGET);
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.error).toContain('送回收站失败');
    expect(results[0]?.error).toContain('回收站被占');
    expect(h.removed).toEqual([]);
    expect(existsSync(join(h.brain, TARGET))).toBe(true);
    expect(existsSync(join(h.brain, TARGET, '思考.md'))).toBe(true);
  });

  it('别的文件夹的对话不碰', async () => {
    const h = setup();
    await deleteModule.deleteAntigravitySessions({
      items: [{ sessionDir: h.sessionDir }],
      home: h.home,
      fs: h.fs,
      env: h.env,
      runAgy: h.runAgy,
    });

    expect(existsSync(join(h.conversations, OTHER + '.db'))).toBe(true);
    expect(existsSync(join(h.brain, OTHER, '思考.md'))).toBe(true);
    expect(h.trashed).not.toContain(join(h.brain, OTHER));
  });
});
