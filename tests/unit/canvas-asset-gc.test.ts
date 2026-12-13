import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

interface FakeFs {
  list(path: string): Promise<string[]>;
  size(path: string): Promise<number>;
  modifiedAt(path: string): Promise<number>;
  trash(path: string): Promise<void>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  exists(path: string): Promise<boolean>;
  setMtime(path: string, ms: number): void;
  trashed: string[];
  failTrash: boolean;
}

interface Reply {
  requestId: string;
  op: string;
  ok: boolean;
  error?: string;
  canvas?: { nodes: unknown[]; edges: unknown[] };
}

interface AppCtx {
  on: ReturnType<typeof vi.fn>;
  emit: ReturnType<typeof vi.fn>;
  fs: ReturnType<typeof vi.fn>;
  effect: (fn: () => (() => void) | void, label?: string) => void;
}

const serverUrl = new URL('../../plugins/canvas/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: AppCtx, resources: { dataDir: string }) => () => void;
};
const storeUrl = new URL('../../plugins/canvas/server/store.mjs', import.meta.url).href;
const { canvasPaths, gcAssets, saveCanvas } = (await import(storeUrl)) as {
  canvasPaths: (root: string, name: string) => { dir: string; file: string; assets: string };
  gcAssets: (
    fs: FakeFs,
    paths: { assets: string },
    keep: Set<string>,
    options: { olderThanMs: number; log?: (level: string, message: string) => void },
  ) => Promise<string[]>;
  saveCanvas: (
    fs: FakeFs,
    root: string,
    name: string,
    canvas: { nodes: unknown[]; edges: unknown[] },
  ) => Promise<{ ok: boolean; error?: string }>;
};

const DATA_DIR = resolve('C:/fake-gc-data');
const ROOT = resolve(DATA_DIR, '画布');
const key = (p: string): string => resolve(p);

/** 内存假 fs：ScopedFs 口径的 list/size/modifiedAt/trash，trash 调用留痕。 */
function makeFs(): FakeFs {
  const files = new Map<string, string>();
  const blobs = new Map<string, Uint8Array>();
  const mtimes = new Map<string, number>();
  const dirs = new Set<string>();
  const trashed: string[] = [];
  let failTrash = false;
  const addDirs = (p: string): void => {
    let current = key(p);
    dirs.add(current);
    for (let i = 0; i < 32; i += 1) {
      const parent = resolve(current, '..');
      if (parent === current) break;
      dirs.add(parent);
      current = parent;
    }
  };
  addDirs(ROOT);
  const children = (dir: string): string[] => {
    const prefix = key(dir).replace(/[\\/]$/u, '') + '\\';
    const names = new Set<string>();
    for (const entry of [...dirs, ...files.keys(), ...blobs.keys()]) {
      if (!entry.startsWith(prefix)) continue;
      const first = entry.slice(prefix.length).split(/[\\/]/u)[0];
      if (first) names.add(first);
    }
    return [...names];
  };
  return {
    list(path) {
      return Promise.resolve(children(path));
    },
    size(path) {
      const k = key(path);
      const bytes = blobs.get(k);
      if (bytes !== undefined) return Promise.resolve(bytes.length);
      const text = files.get(k);
      return text === undefined
        ? Promise.reject(new Error('ENOENT'))
        : Promise.resolve(text.length);
    },
    modifiedAt(path) {
      const k = key(path);
      if (!files.has(k) && !blobs.has(k)) return Promise.reject(new Error('ENOENT'));
      return Promise.resolve(mtimes.get(k) ?? Date.now());
    },
    trash(path) {
      if (failTrash) return Promise.reject(new Error('回收站暂时用不了'));
      const k = key(path);
      if (!files.has(k) && !blobs.has(k)) return Promise.reject(new Error('ENOENT'));
      files.delete(k);
      blobs.delete(k);
      trashed.push(path);
      return Promise.resolve();
    },
    readText(path) {
      const text = files.get(key(path));
      return text === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(text);
    },
    writeText(path, text) {
      files.set(key(path), text);
      addDirs(resolve(key(path), '..'));
      return Promise.resolve();
    },
    writeBytes(path, bytes) {
      blobs.set(key(path), bytes);
      addDirs(resolve(key(path), '..'));
      return Promise.resolve();
    },
    mkdir(path) {
      addDirs(path);
      return Promise.resolve();
    },
    exists(path) {
      const k = key(path);
      return Promise.resolve(files.has(k) || blobs.has(k) || dirs.has(k));
    },
    setMtime(path, ms) {
      mtimes.set(key(path), ms);
    },
    get trashed() {
      return trashed;
    },
    get failTrash() {
      return failTrash;
    },
    set failTrash(value) {
      failTrash = value;
    },
  };
}

interface Harness {
  ctx: AppCtx;
  fs: FakeFs;
  handler: (payload: unknown) => void;
  send: (requestId: string, op: string, extra?: Record<string, unknown>) => Promise<Reply>;
  logs: string[];
}

function setup(fs: FakeFs): Harness {
  const on = vi.fn();
  const ctx: AppCtx = {
    on,
    emit: vi.fn(),
    fs: vi.fn(() => fs),
    effect(fn) {
      fn();
    },
  };
  apply(ctx, { dataDir: DATA_DIR });
  const handler = on.mock.calls[0]![1] as (payload: unknown) => void;
  const replies = new Map<string, Reply>();
  const logs: string[] = [];
  ctx.emit.mockImplementation((event: string, payload: { state?: Reply; message?: string }) => {
    if (event === 'canvas/state' && payload?.state?.requestId) {
      replies.set(payload.state.requestId, payload.state);
    }
    if (event === 'plugin/log') logs.push(payload?.message ?? '');
  });
  return {
    ctx,
    fs,
    handler,
    logs,
    send: async (requestId, op, extra = {}) => {
      handler({ requestId, op, ...extra });
      for (let i = 0; i < 50 && !replies.has(requestId); i += 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
      const reply = replies.get(requestId);
      if (!reply) throw new Error('没收到回执：' + requestId);
      return reply;
    },
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !predicate(); i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
  expect(predicate()).toBe(true);
}

describe('画布素材回收：gcAssets', () => {
  it('没引用的旧图送走，还在用的和刚导入的原件留着', async () => {
    const fs = makeFs();
    const paths = canvasPaths(ROOT, '甲');
    const unused = join(paths.assets, 'unused.png');
    const kept = join(paths.assets, 'kept.png');
    const fresh = join(paths.assets, 'fresh.png');
    const nested = join(paths.assets, '子目录', 'deep.jpg');
    for (const file of [unused, kept, fresh, nested]) {
      await fs.writeBytes(file, new Uint8Array([1, 2, 3]));
    }
    const now = Date.now();
    fs.setMtime(unused, now - 2 * 60 * 60 * 1000);
    fs.setMtime(kept, now - 2 * 60 * 60 * 1000);
    fs.setMtime(fresh, now - 10 * 60 * 1000);
    fs.setMtime(nested, now - 2 * 60 * 60 * 1000);

    const trashed = await gcAssets(fs, paths, new Set(['素材/kept.png']), {
      olderThanMs: 60 * 60 * 1000,
    });

    expect(trashed.sort()).toEqual(['素材/unused.png', '素材/子目录/deep.jpg']);
    expect(fs.trashed.map((p) => resolve(p)).sort()).toEqual(
      [resolve(unused), resolve(nested)].sort(),
    );
    expect(await fs.exists(unused)).toBe(false);
    expect(await fs.exists(nested)).toBe(false);
    expect(await fs.exists(kept)).toBe(true);
    expect(await fs.exists(fresh)).toBe(true);
  });

  it('打开画布时清理旧素材：节点引用的一小时前的图不动', async () => {
    const fs = makeFs();
    const h = setup(fs);
    await h.send('c1', 'canvas.create', { name: '乙' });
    const paths = canvasPaths(ROOT, '乙');
    const kept = join(paths.assets, 'kept.png');
    const unused = join(paths.assets, 'unused.png');
    await fs.writeBytes(kept, new Uint8Array([1]));
    await fs.writeBytes(unused, new Uint8Array([2]));
    fs.setMtime(kept, Date.now() - 3 * 60 * 60 * 1000);
    fs.setMtime(unused, Date.now() - 3 * 60 * 60 * 1000);
    await saveCanvas(fs, ROOT, '乙', {
      nodes: [
        { id: 'n1', type: 'image', position: { x: 0, y: 0 }, data: { src: '素材/kept.png' } },
      ],
      edges: [],
    });

    const reply = await h.send('l1', 'canvas.load', { name: '乙' });
    expect(reply.ok).toBe(true);
    await waitFor(() => fs.trashed.length > 0);
    expect(fs.trashed.map((p) => resolve(p))).toEqual([resolve(unused)]);
    expect(await fs.exists(kept)).toBe(true);
    expect(await fs.exists(unused)).toBe(false);
  });

  it('trash 抛错只留日志，画布照常打开、原件保留', async () => {
    const fs = makeFs();
    fs.failTrash = true;
    const h = setup(fs);
    await h.send('c2', 'canvas.create', { name: '丙' });
    const oldFile = join(canvasPaths(ROOT, '丙').assets, 'bad.png');
    await fs.writeBytes(oldFile, new Uint8Array([1]));
    fs.setMtime(oldFile, Date.now() - 3 * 60 * 60 * 1000);

    const reply = await h.send('l2', 'canvas.load', { name: '丙' });
    expect(reply.ok).toBe(true);
    expect(reply.canvas).toEqual({ nodes: [], edges: [] });
    await waitFor(() => h.logs.some((line) => line.includes('送回收站没成')));
    expect(h.logs.some((line) => line.includes('bad.png'))).toBe(true);
    expect(await fs.exists(oldFile)).toBe(true);
    expect(fs.trashed).toEqual([]);
  });
});
