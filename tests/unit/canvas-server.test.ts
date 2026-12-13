import { join, resolve, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

interface ScopedFsLike {
  readText(path: string): Promise<string>;
  readBytes?(path: string, options?: { maxBytes?: number }): Promise<Uint8Array>;
  size(path: string): Promise<number>;
  writeText(path: string, text: string): Promise<void>;
  writeTextAtomic?(path: string, text: string): Promise<void>;
  writeBytes?(path: string, bytes: Uint8Array): Promise<void>;
  setSize?(path: string, size: number): void;
  list(path: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  rename?(from: string, to: string): Promise<void>;
  modifiedAt?(path: string): Promise<number>;
  trash?(path: string): Promise<void>;
  setMtime?(path: string, ms: number): void;
  trashed?: string[];
}

interface Reply {
  requestId: string;
  op: string;
  ok: boolean;
  error?: string;
  conflict?: boolean;
  canceled?: boolean;
  files?: { relative: string; width?: number; height?: number }[];
  skipped?: { name: string; reason: string }[];
  folder?: string;
  written?: string[];
  failed?: { fileName: string; reason: string }[];
  dataUrl?: string;
  canvases?: { name: string; updatedAt: number }[];
  canvas?: { nodes: unknown[]; edges: unknown[] };
}

interface AppCtx {
  on: ReturnType<typeof vi.fn>;
  emit: ReturnType<typeof vi.fn>;
  fs: ReturnType<typeof vi.fn>;
  effect: (fn: () => (() => void) | void, label?: string) => void;
}

interface Resources {
  dataDir: string;
  askHost?: (op: string, args: Record<string, unknown>) => Promise<unknown>;
}

const serverUrl = new URL('../../plugins/canvas/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: AppCtx, resources: Resources) => () => void;
};
const storeUrl = new URL('../../plugins/canvas/server/store.mjs', import.meta.url).href;
const { canvasPaths, saveCanvas } = (await import(storeUrl)) as {
  canvasPaths: (root: string, name: string) => { dir: string; file: string; assets: string };
  saveCanvas: (
    fs: ScopedFsLike,
    root: string,
    name: string,
    canvas: { nodes: unknown[]; edges: unknown[] },
  ) => Promise<{ ok: boolean; error?: string }>;
};

const DATA_DIR = resolve('C:/fake-data');
const ROOT = resolve(DATA_DIR, '画布');
const key = (p: string): string => resolve(p);

/** 内存假 fs：按 ctx.fs(scope) 的 ScopedFs 口径实现读写、列目录、建目录、改名。 */
function makeFs(): ScopedFsLike {
  const files = new Map<string, string>();
  const blobs = new Map<string, Uint8Array>();
  const sizeOverrides = new Map<string, number>();
  const mtimes = new Map<string, number>();
  const trashed: string[] = [];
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
  const dirs = new Set<string>();
  addDirs(ROOT);
  const children = (dir: string): string[] => {
    const base = key(dir);
    const prefix = base.endsWith(sep) ? base : base + sep;
    const names = new Set<string>();
    for (const entry of [...dirs, ...files.keys(), ...blobs.keys()]) {
      if (!entry.startsWith(prefix)) continue;
      const first = entry.slice(prefix.length).split(/[\\/]/)[0];
      if (first) names.add(first);
    }
    return [...names];
  };
  return {
    readText(p) {
      const text = files.get(key(p));
      return text === undefined ? Promise.reject(new Error('ENOENT: ' + p)) : Promise.resolve(text);
    },
    readBytes(p) {
      const bytes = blobs.get(key(p));
      return bytes === undefined
        ? Promise.reject(new Error('ENOENT: ' + p))
        : Promise.resolve(bytes);
    },
    size(p) {
      const k = key(p);
      const override = sizeOverrides.get(k);
      if (override !== undefined) return Promise.resolve(override);
      const bytes = blobs.get(k);
      if (bytes !== undefined) return Promise.resolve(bytes.length);
      const text = files.get(k);
      return text === undefined
        ? Promise.reject(new Error('ENOENT: ' + p))
        : Promise.resolve(text.length);
    },
    modifiedAt(p) {
      const k = key(p);
      if (!files.has(k) && !blobs.has(k)) return Promise.reject(new Error('ENOENT: ' + p));
      return Promise.resolve(mtimes.get(k) ?? Date.now());
    },
    setMtime(p, ms) {
      mtimes.set(key(p), ms);
    },
    trash(p) {
      const k = key(p);
      if (!files.has(k) && !blobs.has(k)) return Promise.reject(new Error('ENOENT: ' + p));
      files.delete(k);
      blobs.delete(k);
      trashed.push(p);
      return Promise.resolve();
    },
    setSize(p, size) {
      sizeOverrides.set(key(p), size);
    },
    writeText(p, text) {
      files.set(key(p), text);
      addDirs(resolve(key(p), '..'));
      return Promise.resolve();
    },
    writeBytes(p, bytes) {
      blobs.set(key(p), bytes);
      addDirs(resolve(key(p), '..'));
      return Promise.resolve();
    },
    list(p) {
      return Promise.resolve(children(p));
    },
    exists(p) {
      const k = key(p);
      return Promise.resolve(files.has(k) || blobs.has(k) || dirs.has(k));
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
    trashed,
  };
}

interface Harness {
  ctx: AppCtx;
  fs: ScopedFsLike;
  askHost: ReturnType<typeof vi.fn>;
  handler: (payload: unknown) => void;
  send: (requestId: string, op: string, extra?: Record<string, unknown>) => Promise<Reply>;
  dispose: () => void;
}

function setup(
  askHostImpl?: (op: string, args: Record<string, unknown>) => Promise<unknown>,
): Harness {
  const fs = makeFs();
  const on = vi.fn();
  const askHost = vi.fn(askHostImpl ?? (() => Promise.resolve({})));
  const ctx: AppCtx = {
    on,
    emit: vi.fn(),
    fs: vi.fn(() => fs),
    effect(fn) {
      const stop = fn();
      // 关停回调挂在自己身上：AppCtx 接口里没这项，和下面 dispose 的读法一样就地收窄。
      if (typeof stop === 'function') {
        (this as AppCtx & { disposeEffect?: () => void }).disposeEffect = stop;
      }
    },
  };
  const dispose = apply(ctx, { dataDir: DATA_DIR, askHost });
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
    askHost,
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
      requestId: 'c1',
      op: 'canvas.create',
      ok: true,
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
      ok: true,
      op: 'canvas.save',
      requestId: 'sv1',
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
      nodes: canvas.nodes,
      edges: canvas.edges,
    });
  });

  it('load 顺手清理无人引用又超过一小时的素材，save 不清理', async () => {
    const h = setup();
    await h.send('gc0', 'canvas.create', { name: '清理' });
    const paths = canvasPaths(ROOT, '清理');
    const unused = join(paths.assets, 'unused.png');
    const kept = join(paths.assets, 'kept.png');
    const fresh = join(paths.assets, 'fresh.png');
    await h.fs.writeBytes!(unused, new Uint8Array([1]));
    await h.fs.writeBytes!(kept, new Uint8Array([2]));
    await h.fs.writeBytes!(fresh, new Uint8Array([3]));
    const now = Date.now();
    h.fs.setMtime!(unused, now - 2 * 60 * 60 * 1000);
    h.fs.setMtime!(kept, now - 2 * 60 * 60 * 1000);
    h.fs.setMtime!(fresh, now - 10 * 60 * 1000);
    const canvas = {
      nodes: [
        { id: 'im', type: 'image', position: { x: 0, y: 0 }, data: { src: '素材/kept.png' } },
      ],
      edges: [],
    };
    expect((await h.send('gc1', 'canvas.save', { name: '清理', canvas })).ok).toBe(true);
    expect(h.fs.trashed).toEqual([]);
    expect((await h.send('gc2', 'canvas.load', { name: '清理' })).ok).toBe(true);
    for (let i = 0; i < 50 && (h.fs.trashed?.length ?? 0) < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(h.fs.trashed?.map((p) => resolve(p))).toEqual([resolve(unused)]);
    expect(await h.fs.exists(unused)).toBe(false);
    expect(await h.fs.exists(kept)).toBe(true);
    expect(await h.fs.exists(fresh)).toBe(true);
    h.fs.trashed!.length = 0;
    await h.send('gc3', 'canvas.save', { name: '清理', canvas: { nodes: [], edges: [] } });
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
    expect(h.fs.trashed).toEqual([]);
    expect(await h.fs.exists(kept)).toBe(true);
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

  it('save 带过期的 baseUpdatedAt 回冲突，不盖掉磁盘上刚存的内容', async () => {
    const h = setup();
    await h.send('cf0', 'canvas.create', { name: '丁' });
    const file = canvasPaths(ROOT, '丁').file;
    const readDisk = async () =>
      JSON.parse(await h.fs.readText(file)) as {
        updatedAt: string;
        nodes: { id: string }[];
      };
    const baseline = (await readDisk()).updatedAt;
    const first = {
      nodes: [{ id: 'n1', type: 'text', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    };
    // 第一次：基线对得上磁盘当前版本，正常存。
    expect(
      await h.send('cf1', 'canvas.save', { name: '丁', canvas: first, baseUpdatedAt: baseline }),
    ).toMatchObject({ ok: true, op: 'canvas.save', requestId: 'cf1' });
    // 模拟别处在两次保存之间又存过一次：磁盘版本已推进。
    const disk = await readDisk();
    disk.updatedAt = '2099-01-01T00:00:00.000Z';
    await h.fs.writeText(file, JSON.stringify(disk, null, 2));
    const second = {
      nodes: [{ id: 'n2', type: 'text', position: { x: 5, y: 5 }, data: {} }],
      edges: [],
    };
    const reply = await h.send('cf2', 'canvas.save', {
      name: '丁',
      canvas: second,
      baseUpdatedAt: baseline,
    });
    expect(reply).toMatchObject({
      ok: false,
      conflict: true,
      op: 'canvas.save',
      requestId: 'cf2',
    });
    // 冲突回执带磁盘上的最新内容（第一次存的 nodes），第二次没写进去。
    expect(reply.canvas).toEqual({ nodes: first.nodes, edges: first.edges });
    expect((await readDisk()).nodes.map((node) => node.id)).toEqual(['n1']);
  });

  it('save 不带 baseUpdatedAt 照旧整份覆盖', async () => {
    const h = setup();
    await h.send('ov0', 'canvas.create', { name: '戊' });
    const file = canvasPaths(ROOT, '戊').file;
    const first = {
      nodes: [{ id: 'n1', type: 'text', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    };
    await h.send('ov1', 'canvas.save', { name: '戊', canvas: first });
    const second = {
      nodes: [{ id: 'n2', type: 'text', position: { x: 1, y: 1 }, data: {} }],
      edges: [],
    };
    expect(await h.send('ov2', 'canvas.save', { name: '戊', canvas: second })).toMatchObject({
      ok: true,
    });
    const saved = JSON.parse(await h.fs.readText(file)) as { nodes: { id: string }[] };
    expect(saved.nodes.map((node) => node.id)).toEqual(['n2']);
  });

  it('save 带对得上的 baseUpdatedAt 正常存', async () => {
    const h = setup();
    await h.send('ok0', 'canvas.create', { name: '己' });
    const file = canvasPaths(ROOT, '己').file;
    const baseline = (JSON.parse(await h.fs.readText(file)) as { updatedAt: string }).updatedAt;
    const canvas = {
      nodes: [{ id: 'n1', type: 'text', position: { x: 2, y: 2 }, data: {} }],
      edges: [],
    };
    const reply = await h.send('ok1', 'canvas.save', {
      name: '己',
      canvas,
      baseUpdatedAt: baseline,
    });
    expect(reply).toMatchObject({ ok: true, op: 'canvas.save', requestId: 'ok1' });
    expect(reply.conflict).toBeUndefined();
    const saved = JSON.parse(await h.fs.readText(file)) as { nodes: { id: string }[] };
    expect(saved.nodes.map((node) => node.id)).toEqual(['n1']);
  });

  it('未知 op 回日常中文，不露英文错误码', async () => {
    const h = setup();
    expect(await h.send('u1', 'canvas.delete')).toMatchObject({
      requestId: 'u1',
      op: 'canvas.delete',
      ok: false,
      error: '这个操作风暂时认不出来；关掉画布再打开，或点重试',
    });
  });

  it('坏参数返回「参数不对」，不抛', async () => {
    const h = setup();
    expect(await h.send('b1', 'canvas.create', { name: 42 })).toMatchObject({
      ok: false,
      error: '参数不对',
    });
    expect(await h.send('b2', 'canvas.load', { name: null })).toMatchObject({
      ok: false,
      error: '参数不对',
    });
    expect(await h.send('b3', 'canvas.save', { name: '甲', canvas: [] })).toMatchObject({
      ok: false,
      error: '参数不对',
    });
    expect(await h.send('b4', 'canvas.save', { name: 42, canvas: {} })).toMatchObject({
      ok: false,
      error: '参数不对',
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
    let cleanup: unknown = undefined;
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
    if (typeof cleanup === 'function') (cleanup as () => void)();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe('canvas.import / canvas.asset', () => {
  it('import 成功：请外壳代办，回 files 和 skipped', async () => {
    const files = [{ relative: '素材/a.png', width: 10, height: 20 }];
    const skipped = [{ name: 'b.gif', reason: '太大' }];
    const h = setup(() => Promise.resolve({ files, skipped }));
    const reply = await h.send('imp1', 'canvas.import', { name: '甲' });
    expect(reply).toMatchObject({
      requestId: 'imp1',
      op: 'canvas.import',
      ok: true,
      files,
      skipped,
    });
    expect(h.askHost).toHaveBeenCalledWith('canvasImport', { canvas: '甲' });
  });

  it('import 取消回 canceled:true', async () => {
    const h = setup(() => Promise.resolve({ canceled: true }));
    expect(await h.send('imp2', 'canvas.import', { name: '甲' })).toMatchObject({
      requestId: 'imp2',
      op: 'canvas.import',
      ok: true,
      canceled: true,
    });
  });

  it('import 代办报错回 ok:false 带 error', async () => {
    const h = setup(() => Promise.reject(new Error('用户没给权限')));
    const reply = await h.send('imp3', 'canvas.import', { name: '甲' });
    expect(reply).toMatchObject({ requestId: 'imp3', op: 'canvas.import', ok: false });
    expect(reply.error).toBe('用户没给权限');
  });

  it('asset 正常读 png 回 dataUrl', async () => {
    const h = setup();
    const abs = join(canvasPaths(ROOT, '甲').dir, '素材', 'a.png');
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await h.fs.writeBytes!(abs, bytes);
    const reply = await h.send('as1', 'canvas.asset', { name: '甲', path: '素材/a.png' });
    expect(reply).toMatchObject({ requestId: 'as1', op: 'canvas.asset', ok: true });
    expect(reply.dataUrl).toBe('data:image/png;base64,' + Buffer.from(bytes).toString('base64'));
  });

  it('asset 拒 .. 路径', async () => {
    const h = setup();
    const reply = await h.send('as2', 'canvas.asset', { name: '甲', path: '素材/../画布.json' });
    expect(reply.ok).toBe(false);
    expect(reply.error).toBeTypeOf('string');
  });

  it('asset 拒绝对路径', async () => {
    const h = setup();
    const reply = await h.send('as3', 'canvas.asset', {
      name: '甲',
      path: 'D:/数据/画布/甲/素材/a.png',
    });
    expect(reply.ok).toBe(false);
    expect(reply.error).toBeTypeOf('string');
  });

  it('asset 拒不认的扩展名', async () => {
    const h = setup();
    const abs = join(canvasPaths(ROOT, '甲').dir, '素材', 'a.txt');
    await h.fs.writeBytes!(abs, new Uint8Array([1, 2, 3]));
    const reply = await h.send('as4', 'canvas.asset', { name: '甲', path: '素材/a.txt' });
    expect(reply.ok).toBe(false);
    expect(reply.error).toBeTypeOf('string');
  });

  it('asset 拒超过 30 MB 的文件', async () => {
    const h = setup();
    const abs = join(canvasPaths(ROOT, '甲').dir, '素材', 'big.png');
    await h.fs.writeBytes!(abs, new Uint8Array([1, 2, 3]));
    h.fs.setSize!(abs, 30 * 1024 * 1024 + 1);
    const reply = await h.send('as5', 'canvas.asset', { name: '甲', path: '素材/big.png' });
    expect(reply.ok).toBe(false);
    expect(reply.error).toContain('30 MB');
  });
});

describe('canvas.export', () => {
  const files = [{ fileName: 'a.png', base64: 'YWJj' }];

  it('export 成功：请外壳代办，回 folder/written/failed', async () => {
    const h = setup(() =>
      Promise.resolve({ folder: 'D:/导出', written: ['a.png', 'a (2).png'], failed: [] }),
    );
    const reply = await h.send('ex1', 'canvas.export', { name: '甲', files });
    expect(reply).toMatchObject({
      requestId: 'ex1',
      op: 'canvas.export',
      ok: true,
      folder: 'D:/导出',
      written: ['a.png', 'a (2).png'],
      failed: [],
    });
    expect(h.askHost).toHaveBeenCalledWith('canvasExportFolder', { files });
  });

  it('export 取消回 canceled:true', async () => {
    const h = setup(() => Promise.resolve({ canceled: true }));
    expect(await h.send('ex2', 'canvas.export', { name: '甲', files })).toMatchObject({
      requestId: 'ex2',
      op: 'canvas.export',
      ok: true,
      canceled: true,
    });
  });

  it('export 代办报错回 ok:false 带 error', async () => {
    const h = setup(() => Promise.reject(new Error('用户没给权限')));
    const reply = await h.send('ex3', 'canvas.export', { name: '甲', files });
    expect(reply).toMatchObject({ requestId: 'ex3', op: 'canvas.export', ok: false });
    expect(reply.error).toBe('用户没给权限');
  });

  it('export 坏参数回「参数不对」', async () => {
    const h = setup();
    expect(await h.send('ex4', 'canvas.export', { name: '甲', files: 'x' })).toMatchObject({
      ok: false,
      error: '参数不对',
    });
    expect(
      await h.send('ex5', 'canvas.export', { name: '甲', files: [{ fileName: 'a.png' }] }),
    ).toMatchObject({ ok: false, error: '参数不对' });
    expect(
      await h.send('ex6', 'canvas.export', { name: '甲', files: [{ base64: 'YWJj' }] }),
    ).toMatchObject({ ok: false, error: '参数不对' });
    expect(h.askHost).not.toHaveBeenCalled();
  });
});

describe('画布存盘原子写 / 素材读字节上限', () => {
  it('saveCanvas：有 writeTextAtomic 时走它，不留 .tmp 残留', async () => {
    const fs = makeFs();
    const originalWriteText = fs.writeText.bind(fs);
    fs.writeTextAtomic = (p, text) => originalWriteText(p, text);
    fs.writeText = () => Promise.reject(new Error('不该走普通写'));
    const paths = canvasPaths(ROOT, '原子画布');
    const canvas = {
      nodes: [{ id: 'n1', type: 'text', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    };
    const result = await saveCanvas(fs, ROOT, '原子画布', canvas);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const saved = JSON.parse(await fs.readText(paths.file)) as { nodes: unknown[] };
    expect(saved.nodes).toEqual(canvas.nodes);
    expect(await fs.exists(paths.file + '.tmp')).toBe(false);
  });

  it('saveCanvas：writeTextAtomic 抛错时画布.json 仍是旧内容、没有 .tmp 残留', async () => {
    const fs = makeFs();
    const paths = canvasPaths(ROOT, '旧画布');
    const oldText = '{"version":1,"name":"旧画布","old":true}';
    await fs.writeText(paths.file, oldText);
    fs.writeTextAtomic = () => Promise.reject(new Error('原子写失败'));
    const result = await saveCanvas(fs, ROOT, '旧画布', { nodes: [], edges: [] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('原子写失败');
    expect(await fs.readText(paths.file)).toBe(oldText);
    expect(await fs.exists(paths.file + '.tmp')).toBe(false);
  });

  it('canvas.asset：readBytes 带 maxBytes，读的瞬间被换大也按上限拒绝', async () => {
    const h = setup();
    const abs = join(canvasPaths(ROOT, '甲').dir, '素材', 'growing.png');
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await h.fs.writeBytes!(abs, bytes);
    h.fs.setSize!(abs, bytes.length);
    h.fs.readBytes = (_p, options) => {
      // 模拟 size() 查过之后文件被换成超过上限的大图：
      // 只有带了 maxBytes，底层才会按上限拒绝；没带就整个读进来。
      const swappedSize = 30 * 1024 * 1024 + 1;
      if (options && typeof options.maxBytes === 'number' && swappedSize > options.maxBytes) {
        return Promise.reject(new Error('图片超过 30 MB'));
      }
      return Promise.resolve(bytes);
    };
    const reply = await h.send('as-grow', 'canvas.asset', {
      name: '甲',
      path: '素材/growing.png',
    });
    expect(reply.ok).toBe(false);
    expect(reply.error).toContain('30 MB');
    expect(reply.dataUrl).toBeUndefined();
  });
});
