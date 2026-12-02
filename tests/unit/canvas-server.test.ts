import { resolve, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

interface ScopedFsLike {
  readText(path: string): Promise<string>;
  size(path: string): Promise<number>;
  writeText(path: string, text: string): Promise<void>;
  list(path: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  rename?(from: string, to: string): Promise<void>;
}

interface Reply {
  requestId: string;
  op: string;
  ok: boolean;
  error?: string;
  canvases?: { name: string; updatedAt: number }[];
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
const { canvasPaths } = (await import(storeUrl)) as {
  canvasPaths: (root: string, name: string) => { dir: string; file: string; assets: string };
};

const DATA_DIR = resolve('C:/fake-data');
const ROOT = resolve(DATA_DIR, '我的', '画布');
const key = (p: string): string => resolve(p);

/** 内存假 fs：按 ctx.fs(scope) 的 ScopedFs 口径实现读写、列目录、建目录、改名。 */
function makeFs(): ScopedFsLike {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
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
    const base = key(dir);
    const prefix = base.endsWith(sep) ? base : base + sep;
    const names = new Set<string>();
    for (const entry of [...dirs, ...files.keys()]) {
      if (!entry.startsWith(prefix)) continue;
      const first = entry.slice(prefix.length).split(/[\\/]/)[0];
      if (first) names.add(first);
    }
    return [...names];
  };
  return {
    readText(p) {
      const text = files.get(key(p));
      return text === undefined
        ? Promise.reject(new Error('ENOENT: ' + p))
        : Promise.resolve(text);
    },
    size(p) {
      const text = files.get(key(p));
      return text === undefined
        ? Promise.reject(new Error('ENOENT: ' + p))
        : Promise.resolve(text.length);
    },
    writeText(p, text) {
      files.set(key(p), text);
      addDirs(resolve(key(p), '..'));
      return Promise.resolve();
    },
    list(p) {
      return Promise.resolve(children(p));
    },
    exists(p) {
      const k = key(p);
      return Promise.resolve(files.has(k) || dirs.has(k));
    },
    mkdir(p) {
      addDirs(p);
      return Promise.resolve();
    },
    rename(from, to) {
      const text = files.get(key(from));
      if (text === undefined) return Promise.reject(new Error('ENOENT'));
      files.set(key(to), text);
      files.delete(key(from));
      addDirs(resolve(key(to), '..'));
      return Promise.resolve();
    },
  };
}

interface Harness {
  ctx: AppCtx;
  fs: ScopedFsLike;
  handler: (payload: unknown) => void;
  send: (requestId: string, op: string, extra?: Record<string, unknown>) => Promise<Reply>;
  dispose: () => void;
}

function setup(): Harness {
  const fs = makeFs();
  const on = vi.fn();
  const ctx: AppCtx = {
    on,
    emit: vi.fn(),
    fs: vi.fn(() => fs),
    effect(fn) {
      const stop = fn();
      if (typeof stop === 'function') this.disposeEffect = stop;
    },
  };
  const dispose = apply(ctx, { dataDir: DATA_DIR });
  expect(on).toHaveBeenCalledWith('canvas/command', expect.any(Function));
  const handler = on.mock.calls[0]![1] as (payload: unknown) => void;
  const replies = new Map<string, Reply>();
  ctx.emit.mockImplementation((event: string, payload: { state: Reply }) => {
    if (event === 'canvas/state' && payload?.state?.requestId) {
      replies.set(payload.state.requestId, payload.state);
    }
  });
  return {
    ctx,
    fs,
    handler,
    send: async (requestId, op, extra = {}) => {
      handler({ requestId, op, ...extra });
      for (let i = 0; i < 50 && !replies.has(requestId); i += 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
      const reply = replies.get(requestId);
      if (!reply) throw new Error('没收到回执：' + requestId);
      return reply;
    },
    dispose: () => {
      dispose();
      const stop = (ctx as AppCtx & { disposeEffect?: () => void }).disposeEffect;
      if (typeof stop === 'function') stop();
      on.mockClear();
    },
  };
}

describe('canvas server 命令路由', () => {
  it('create → load → list 逐个回执', async () => {
    const h = setup();
    expect(await h.send('c1', 'canvas.create', { name: '甲' })).toMatchObject({
      requestId: 'c1', op: 'canvas.create', ok: true,
    });
    const loaded = await h.send('l1', 'canvas.load', { name: '甲' });
    expect(loaded).toMatchObject({ requestId: 'l1', op: 'canvas.load', ok: true });
    expect(loaded.canvas).toEqual({ nodes: [], edges: [] });
    const listed = await h.send('s1', 'canvas.list');
    expect(listed).toMatchObject({ requestId: 's1', op: 'canvas.list', ok: true });
    expect(listed.canvases).toHaveLength(1);
    expect(listed.canvases![0]!.name).toBe('甲');
    expect(listed.canvases![0]!.updatedAt).toBeTypeOf('number');
  });

  it('save 保留 createdAt，随后的 load 返回新内容', async () => {
    const h = setup();
    await h.send('c2', 'canvas.create', { name: '乙' });
    const before = JSON.parse(await h.fs.readText(canvasPaths(ROOT, '乙').file)) as {
      createdAt: string;
    };
    const canvas = {
      nodes: [{ id: 'n1', type: 'text', position: { x: 1, y: 2 }, data: { text: 'hi' } }],
      edges: [{ id: 'e1', source: 'n1', target: 'n1' }],
    };
    expect(await h.send('sv1', 'canvas.save', { name: '乙', canvas })).toMatchObject({
      ok: true, op: 'canvas.save', requestId: 'sv1',
    });
    const after = JSON.parse(await h.fs.readText(canvasPaths(ROOT, '乙').file)) as {
      createdAt: string;
      nodes: unknown[];
      edges: unknown[];
    };
    expect(after.createdAt).toBe(before.createdAt);
    expect(after.nodes).toEqual(canvas.nodes);
    expect(after.edges).toEqual(canvas.edges);
    expect((await h.send('l2', 'canvas.load', { name: '乙' })).canvas).toEqual({
      nodes: canvas.nodes, edges: canvas.edges,
    });
  });

  it('save 串行：连发两次，文件里是后一次内容', async () => {
    const h = setup();
    const first = {
      nodes: [{ id: 'a', type: 'text', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    };
    const second = {
      nodes: [{ id: 'b', type: 'text', position: { x: 9, y: 9 }, data: {} }],
      edges: [],
    };
    h.handler({ requestId: 'sv2', op: 'canvas.save', name: '丙', canvas: first });
    h.handler({ requestId: 'sv3', op: 'canvas.save', name: '丙', canvas: second });
    await h.send('noop', 'canvas.list');
    const replies = h.ctx.emit.mock.calls
      .filter((call) => call[0] === 'canvas/state')
      .map((call) => (call[1] as { state: Reply }).state);
    expect(replies.find((r) => r.requestId === 'sv2')?.ok).toBe(true);
    expect(replies.find((r) => r.requestId === 'sv3')?.ok).toBe(true);
    const saved = JSON.parse(await h.fs.readText(canvasPaths(ROOT, '丙').file)) as {
      nodes: { id: string }[];
    };
    expect(saved.nodes[0]!.id).toBe('b');
  });

  it('未知 op 返回 unknown-op', async () => {
    const h = setup();
    expect(await h.send('u1', 'canvas.delete')).toMatchObject({
      requestId: 'u1', op: 'canvas.delete', ok: false, error: 'unknown-op',
    });
  });

  it('坏参数返回「参数不对」，不抛', async () => {
    const h = setup();
    expect(await h.send('b1', 'canvas.create', { name: 42 })).toMatchObject({
      ok: false, error: '参数不对',
    });
    expect(await h.send('b2', 'canvas.load', { name: null })).toMatchObject({
      ok: false, error: '参数不对',
    });
    expect(await h.send('b3', 'canvas.save', { name: '甲', canvas: [] })).toMatchObject({
      ok: false, error: '参数不对',
    });
    expect(await h.send('b4', 'canvas.save', { name: 42, canvas: {} })).toMatchObject({
      ok: false, error: '参数不对',
    });
  });

  it('load 不到的画布返回 ok:false 带 error', async () => {
    const h = setup();
    const reply = await h.send('m1', 'canvas.load', { name: '不存在' });
    expect(reply.ok).toBe(false);
    expect(reply.error).toBeTypeOf('string');
  });

  it('卸载后 on 注册的处理器被注销', () => {
    const stop = vi.fn();
    const on = vi.fn(() => stop);
    let cleanup: (() => void) | void = undefined;
    const ctx: AppCtx = {
      on,
      emit: vi.fn(),
      fs: vi.fn(() => makeFs()),
      effect(fn) {
        cleanup = fn();
      },
    };
    const dispose = apply(ctx, { dataDir: DATA_DIR });
    expect(on).toHaveBeenCalledTimes(1);
    dispose();
    if (typeof cleanup === 'function') cleanup();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
