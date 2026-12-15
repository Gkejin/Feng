import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

interface Entry {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  status: string;
  project: string;
  source: { title: string; app: string } | null;
  attachments: string[];
  via: string;
  dispatchedAt: number;
  archivedAt: number;
  trashedAt: number;
}

interface FakeFs {
  files: Map<string, string>;
  blobs: Map<string, Uint8Array>;
  trashed: string[];
  failWrites: boolean;
  readText(path: string): Promise<string>;
  readBytes(path: string, options?: { maxBytes?: number }): Promise<Uint8Array>;
  writeText(path: string, text: string): Promise<void>;
  writeTextAtomic(path: string, text: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  trash(path: string): Promise<void>;
  remove(path: string): Promise<void>;
}

interface Store {
  dir: string;
  file: string;
  list(filter?: Record<string, unknown>): Promise<{
    ok: boolean;
    entries: Entry[];
    counts: Record<string, number>;
  }>;
  get(id: string): Promise<Entry | null>;
  history(): Promise<string[]>;
  add(input: Record<string, unknown>): Promise<{ ok: boolean; entry?: Entry; error?: string }>;
  update(input: Record<string, unknown>): Promise<{ ok: boolean; entry?: Entry; error?: string }>;
  setStatus(
    input: Record<string, unknown>,
  ): Promise<{ ok: boolean; ids: string[]; error?: string }>;
  purge(
    input: Record<string, unknown>,
  ): Promise<{ ok: boolean; removed?: Entry[]; error?: string }>;
  pick(ids: unknown): Promise<Entry[]>;
}

interface Removed {
  images: number;
  paths: number;
  titles: number;
  emails: number;
  secrets: number;
}

const storeModule = (await import(
  new URL('../../plugins/quick-memo/server/store.mjs', import.meta.url).href
)) as {
  createMemoStore(options: {
    fs: FakeFs;
    root: string;
    now?: () => number;
    randomId?: () => string;
    log?: (level: string, message: string) => void;
  }): Store;
  parseEntries(text: string): Entry[];
  attachmentPathOf(value: unknown): string | null;
  filterEntries(entries: Entry[], filter?: Record<string, unknown>): Entry[];
  historyProjects(entries: Entry[]): string[];
};
const summaryModule = (await import(
  new URL('../../plugins/quick-memo/server/summary.mjs', import.meta.url).href
)) as {
  redactText(text: string, titles?: string[]): { text: string; removed: Removed };
  buildSummary(entries: Partial<Entry>[]): { text: string; count: number; removed: Removed };
  buildTaskDraft(entries: Partial<Entry>[]): { title: string; goal: string; text: string };
  TASK_TITLE_MAX: number;
};
const serverModule = (await import(
  new URL('../../plugins/quick-memo/server/index.mjs', import.meta.url).href
)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
  registryProjectNames(service: unknown): Promise<{ available: boolean; names: string[] }>;
  errorTextOf(error: unknown): string;
};

const ROOT = resolve('fake-data', '插件数据', 'quick-memo');

function makeFs(): FakeFs {
  const fs: FakeFs = {
    files: new Map(),
    blobs: new Map(),
    trashed: [],
    failWrites: false,
    readText(path) {
      const text = fs.files.get(path);
      return text === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(text);
    },
    readBytes(path) {
      const bytes = fs.blobs.get(path);
      return bytes === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(bytes);
    },
    writeText(path, text) {
      if (fs.failWrites) return Promise.reject(new Error('EACCES'));
      fs.files.set(path, text);
      return Promise.resolve();
    },
    writeTextAtomic(path, text) {
      return fs.writeText(path, text);
    },
    copyFile(from, to) {
      const text = fs.files.get(from);
      if (text !== undefined) fs.files.set(to, text);
      return Promise.resolve();
    },
    exists(path) {
      return Promise.resolve(fs.files.has(path) || fs.blobs.has(path));
    },
    mkdir() {
      return Promise.resolve();
    },
    trash(path) {
      fs.trashed.push(path);
      fs.blobs.delete(path);
      return Promise.resolve();
    },
    remove(path) {
      fs.blobs.delete(path);
      return Promise.resolve();
    },
  };
  return fs;
}

function makeStore(fs = makeFs(), start = 1_000) {
  let clock = start;
  const logs: string[] = [];
  const store = storeModule.createMemoStore({
    fs,
    root: ROOT,
    now: () => clock,
    randomId: () => 'abc',
    log: (_level, message) => logs.push(message),
  });
  return {
    fs,
    store,
    logs,
    tick: (ms = 1_000): void => {
      clock += ms;
    },
  };
}

describe('随手记存储', () => {
  it('记一条写进「随手记/条目.json」，带来源和附件相对路径', async () => {
    const { fs, store } = makeStore();
    const added = await store.add({
      text: '  看一下登录页的报错  ',
      project: '风',
      source: { title: '某个网页 - 浏览器', app: '浏览器' },
      attachments: ['附件/20261213-101500-a1.png'],
      via: 'capture',
    });
    expect(added.ok).toBe(true);
    expect(added.entry?.text).toBe('看一下登录页的报错');
    expect(added.entry?.status).toBe('pending');
    const file = join(ROOT, '随手记', '条目.json');
    expect(store.file).toBe(file);
    const saved = JSON.parse(fs.files.get(file) ?? '{}') as { version: number; entries: Entry[] };
    expect(saved.version).toBe(1);
    expect(saved.entries[0]?.attachments).toEqual(['附件/20261213-101500-a1.png']);
    expect(saved.entries[0]?.source).toEqual({ title: '某个网页 - 浏览器', app: '浏览器' });
  });

  it('空正文、超长正文、越界附件、太多附件都不收', async () => {
    const { store } = makeStore();
    expect((await store.add({ text: '   ' })).ok).toBe(false);
    expect((await store.add({ text: '字'.repeat(20_001) })).ok).toBe(false);
    expect((await store.add({ text: '甲', attachments: ['../别处/x.png'] })).ok).toBe(false);
    expect((await store.add({ text: '甲', attachments: ['附件/a.exe'] })).ok).toBe(false);
    const many = Array.from({ length: 7 }, (_, i) => `附件/p${String(i)}.png`);
    expect((await store.add({ text: '甲', attachments: many })).error).toContain('6 张');
  });

  it('附件路径只认「附件/」下一层的图片，反斜杠当斜杠', () => {
    expect(storeModule.attachmentPathOf('附件\\x-1.png')).toBe('附件/x-1.png');
    expect(storeModule.attachmentPathOf('附件/子/x.png')).toBeNull();
    expect(storeModule.attachmentPathOf('/abs/附件/x.png')).toBeNull();
    expect(storeModule.attachmentPathOf(42)).toBeNull();
  });

  it('列表按时间倒序，能按状态、项目、关键词筛，带各状态条数', async () => {
    const { store, tick } = makeStore();
    await store.add({ text: '甲：写周报', project: '工作' });
    tick();
    await store.add({ text: '乙：买菜', project: '生活', source: { title: '菜谱', app: '' } });
    tick();
    const third = await store.add({ text: '丙：改登录页', project: '工作' });
    await store.setStatus({ ids: [third.entry?.id], status: 'archived' });

    const pending = await store.list({ status: 'pending' });
    expect(pending.entries.map((entry) => entry.text)).toEqual(['乙：买菜', '甲：写周报']);
    expect(pending.counts).toEqual({ pending: 2, dispatched: 0, archived: 1, trashed: 0 });
    expect((await store.list({ project: '工作' })).entries).toHaveLength(2);
    expect((await store.list({ query: '菜谱' })).entries.map((e) => e.text)).toEqual(['乙：买菜']);
    expect((await store.list({ status: 'archived', query: '登录' })).entries).toHaveLength(1);
  });

  it('编辑改正文和项目；正文改空不收', async () => {
    const { store, tick } = makeStore();
    const added = await store.add({ text: '原文' });
    tick();
    const id = added.entry?.id ?? '';
    const updated = await store.update({ id, text: '新文', project: '风' });
    expect(updated.entry).toMatchObject({ text: '新文', project: '风', updatedAt: 2_000 });
    expect((await store.update({ id, text: ' ' })).ok).toBe(false);
    expect((await store.update({ id: 'nope', text: '甲' })).ok).toBe(false);
  });

  it('改状态记下时间；没变的不重写文件', async () => {
    const { fs, store } = makeStore();
    const added = await store.add({ text: '甲' });
    const id = added.entry?.id ?? '';
    const changed = await store.setStatus({ ids: [id], status: 'dispatched' });
    expect(changed.ids).toEqual([id]);
    expect((await store.get(id))?.dispatchedAt).toBe(1_000);
    const before = fs.files.get(store.file);
    fs.failWrites = true;
    const again = await store.setStatus({ ids: [id], status: 'dispatched' });
    expect(again).toMatchObject({ ok: true, ids: [] });
    expect(fs.files.get(store.file)).toBe(before);
    expect((await store.setStatus({ ids: [id], status: 'gone' })).ok).toBe(false);
    expect((await store.setStatus({ ids: [], status: 'archived' })).ok).toBe(false);
  });

  it('写盘失败时内存退回改之前，报错往上抛', async () => {
    const { fs, store } = makeStore();
    await store.add({ text: '甲' });
    fs.failWrites = true;
    await expect(store.add({ text: '乙' })).rejects.toThrow();
    expect((await store.list()).entries.map((e) => e.text)).toEqual(['甲']);
  });

  it('彻底删除只删回收站里的', async () => {
    const { store } = makeStore();
    const a = await store.add({ text: '甲', attachments: ['附件/a.png'] });
    const b = await store.add({ text: '乙' });
    const ids = [a.entry?.id, b.entry?.id];
    expect((await store.purge({ ids })).ok).toBe(false);
    await store.setStatus({ ids: [a.entry?.id], status: 'trashed' });
    const purged = await store.purge({ ids });
    expect(purged.removed?.map((entry) => entry.text)).toEqual(['甲']);
    expect((await store.list()).entries.map((e) => e.text)).toEqual(['乙']);
  });

  it('坏文件先另存一份再从空开始，不直接盖掉', async () => {
    const fs = makeFs();
    const file = join(ROOT, '随手记', '条目.json');
    fs.files.set(file, '{ 不是 json');
    const { store, logs } = makeStore(fs);
    expect((await store.list()).entries).toEqual([]);
    const backups = [...fs.files.keys()].filter((path) => path.includes('条目.损坏-'));
    expect(backups).toHaveLength(1);
    expect(fs.files.get(backups[0] ?? '')).toBe('{ 不是 json');
    expect(logs[0]).toContain('读不懂');
  });

  it('读回时丢掉缺 id、重复 id 的条目，未知状态当待处理', () => {
    const parsed = storeModule.parseEntries(
      JSON.stringify({
        version: 1,
        entries: [
          { id: 'a', text: '甲', status: 'weird', attachments: ['附件/x.png', '../y.png'] },
          { id: 'a', text: '重复' },
          { text: '没 id' },
          { id: 'b', text: 3 },
        ],
      }),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: 'a', status: 'pending', attachments: ['附件/x.png'] });
    expect(() => storeModule.parseEntries('[]')).toThrow();
  });

  it('历史项目标签按最近用过排，回收站里的不算', () => {
    const base = { text: '甲', source: null, attachments: [], via: 'page' } as const;
    const entries = [
      { ...base, id: '1', project: '旧', status: 'pending', createdAt: 1, updatedAt: 1 },
      { ...base, id: '2', project: '新', status: 'pending', createdAt: 5, updatedAt: 5 },
      { ...base, id: '3', project: '扔', status: 'trashed', createdAt: 9, updatedAt: 9 },
      { ...base, id: '4', project: '', status: 'pending', createdAt: 9, updatedAt: 9 },
    ] as unknown as Entry[];
    expect(storeModule.historyProjects(entries)).toEqual(['新', '旧']);
  });
});

describe('随手记脱敏', () => {
  it('去掉截图引用、本机路径、邮箱和来源窗口标题', () => {
    const { text, removed } = summaryModule.redactText(
      [
        '看 ![图](附件/a.png) 和 附件/b.png',
        '日志在 D:\\工作\\风\\日志.txt 里',
        '共享盘 \\\\server\\share\\x.docx',
        '家目录 /home/someone/notes.md 和 ~/x.md',
        '链接 file:///C:/x.html',
        '找 someone@example.com 问',
        '刚才在「某机密项目 - 编辑器」里看到',
      ].join('\n'),
      ['某机密项目 - 编辑器', '编辑器'],
    );
    expect(text).not.toMatch(/附件|D:\\|\\\\server|\/home|~\/|file:|@example\.com|某机密项目/u);
    expect(text).toContain('（本机路径已略去）');
    expect(text).toContain('（邮箱已略去）');
    expect(text).toContain('（窗口标题已略去）');
    expect(removed.images).toBe(2);
    expect(removed.paths).toBe(5);
    expect(removed.emails).toBe(1);
    expect(removed.titles).toBe(1);
  });

  it('密钥换成占位', () => {
    const secret = `ghp_${'A1b2C3d4E5'.repeat(4).slice(0, 36)}`;
    const { text, removed } = summaryModule.redactText(`令牌是 ${secret} 别外传`);
    expect(text).not.toContain(secret);
    expect(text).toContain('（密钥已略去）');
    expect(removed.secrets).toBe(1);
  });

  it('普通正文不动，网址照留', () => {
    const input = '明天 10 点开会，议程见 https://example.com/agenda';
    expect(summaryModule.redactText(input).text).toBe(input);
  });

  it('汇总是编号清单：不带时间、来源、截图，多行续行缩进，只有截图的写占位', () => {
    const summary = summaryModule.buildSummary([
      {
        text: '第一条\n第二行',
        project: '风',
        source: { title: '私密标题窗口', app: '某程序' },
        attachments: ['附件/a.png'],
        createdAt: 1,
      },
      { text: '附件/b.png', project: '', source: null, attachments: ['附件/b.png'] },
    ]);
    expect(summary.text).toBe(
      ['1. 【风】第一条', '   第二行', '2. （这条只有截图，已略去）'].join('\n'),
    );
    expect(summary.text).not.toContain('私密标题窗口');
    expect(summary.count).toBe(2);
    expect(summary.removed.images).toBe(3);
  });

  it('任务草稿：单条取第一行当标题，多条按条数，同一项目带项目名；标题不超 120 字', () => {
    const one = summaryModule.buildTaskDraft([{ text: '修好登录页\n细节若干', project: '风' }]);
    expect(one.title).toBe('修好登录页');
    expect(one.goal).toContain('1. 【风】修好登录页');
    const many = summaryModule.buildTaskDraft([
      { text: '甲', project: '风' },
      { text: '乙', project: '风' },
    ]);
    expect(many.title).toBe('【风】处理 2 条随手记');
    const mixed = summaryModule.buildTaskDraft([
      { text: '甲', project: '风' },
      { text: '乙', project: '' },
    ]);
    expect(mixed.title).toBe('处理 2 条随手记');
    const long = summaryModule.buildTaskDraft([{ text: '长'.repeat(500), project: '' }]);
    expect([...long.title].length).toBeLessThanOrEqual(summaryModule.TASK_TITLE_MAX);
  });
});

interface StateEvent {
  type: string;
  state: Record<string, unknown> & { requestId: string; ok: boolean };
}

function makeCtx(services: Record<string, unknown> = {}) {
  const fs = makeFs();
  const listeners = new Map<string, (payload: unknown) => void>();
  const emitted: { type: string; payload: unknown }[] = [];
  const cleanups: (() => void)[] = [];
  const ctx = {
    fs: () => fs,
    on: vi.fn((type: string, listener: (payload: unknown) => void) => {
      listeners.set(type, listener);
      return () => listeners.delete(type);
    }),
    emit: vi.fn((type: string, payload: unknown) => emitted.push({ type, payload })),
    effect: (fn: () => (() => void) | void) => {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    reflect: { get: (name: string) => services[name] },
  };
  let provided: unknown = null;
  const disposeProvide = vi.fn();
  const resources = {
    dataDir: ROOT,
    now: () => 5_000,
    provide: (name: string, value: unknown) => {
      if (name === 'service') provided = value;
      return { dispose: disposeProvide };
    },
  };
  const stop = serverModule.default(ctx, resources);
  let sequence = 0;
  async function send(op: string, fields: Record<string, unknown> = {}) {
    sequence += 1;
    const requestId = `r${String(sequence)}`;
    listeners.get('quick-memo/command')?.({ ...fields, op, requestId });
    await vi.waitFor(() => {
      expect(
        emitted.some((item) => (item.payload as StateEvent).state?.requestId === requestId),
      ).toBe(true);
    });
    const found = emitted.find(
      (item) => (item.payload as StateEvent).state?.requestId === requestId,
    );
    return (found?.payload as StateEvent).state;
  }
  return {
    fs,
    send,
    listeners,
    emitted,
    service: () => provided as Record<string, (...args: unknown[]) => Promise<unknown>>,
    dispose() {
      stop();
      for (const cleanup of cleanups) cleanup();
    },
    disposeProvide,
  };
}

describe('随手记后端命令', () => {
  it('记一条、列出来，回执带 requestId 和 op', async () => {
    const app = makeCtx();
    const added = await app.send('memo.add', {
      text: '甲',
      source: { title: '窗口', app: '程序' },
    });
    expect(added).toMatchObject({ ok: true, op: 'memo.add' });
    const listed = await app.send('memo.list', { status: 'pending' });
    expect((listed['entries'] as Entry[]).map((entry) => entry.text)).toEqual(['甲']);
    app.dispose();
  });

  it('不认得的操作回中文提示', async () => {
    const app = makeCtx();
    const reply = await app.send('memo.nope');
    expect(reply.ok).toBe(false);
    expect(String(reply['error'])).toMatch(/[\u4e00-\u9fff]/u);
    app.dispose();
  });

  it('缩略图读「附件/」下的图，越界路径不读', async () => {
    const app = makeCtx();
    app.fs.blobs.set(join(ROOT, '随手记', '附件', 'a-1.png'), new Uint8Array([1, 2, 3]));
    const ok = await app.send('memo.asset', { path: '附件/a-1.png' });
    expect(ok['dataUrl']).toBe('data:image/png;base64,AQID');
    const bad = await app.send('memo.asset', { path: '../../别处.png' });
    expect(bad.ok).toBe(false);
    app.dispose();
  });

  it('没装项目工作台：项目下拉退成历史标签，不报错', async () => {
    const app = makeCtx();
    await app.send('memo.add', { text: '甲', project: '自填' });
    const projects = await app.send('memo.projects');
    expect(projects).toMatchObject({
      ok: true,
      registryAvailable: false,
      registry: [],
      history: ['自填'],
      taskCenterAvailable: false,
    });
    app.dispose();
  });

  it('装了项目工作台：只取项目名，不带路径；和历史标签去重', async () => {
    const registry = {
      list: () => Promise.resolve([{ name: '风', root: 'D:/某处/风' }, { name: '笔记' }, {}]),
    };
    const app = makeCtx({ 'projects:registry': registry });
    await app.send('memo.add', { text: '甲', project: '风' });
    await app.send('memo.add', { text: '乙', project: '自填' });
    const projects = await app.send('memo.projects');
    expect(projects['registry']).toEqual(['风', '笔记']);
    expect(projects['history']).toEqual(['自填']);
    expect(JSON.stringify(projects)).not.toContain('某处');
    app.dispose();
  });

  it('项目工作台的清单读坏了也当没有', async () => {
    expect(
      await serverModule.registryProjectNames({ list: () => Promise.reject(new Error('x')) }),
    ).toEqual({
      available: false,
      names: [],
    });
    expect(
      await serverModule.registryProjectNames({ list: () => ({ projects: ['甲', '甲'] }) }),
    ).toEqual({
      available: true,
      names: ['甲'],
    });
    expect(await serverModule.registryProjectNames(null)).toEqual({ available: false, names: [] });
  });

  it('脱敏汇总只回干净文字', async () => {
    const app = makeCtx();
    const added = await app.send('memo.add', {
      text: '日志在 C:\\Users\\某人\\a.log',
      source: { title: '私密窗口', app: '程序' },
      attachments: ['附件/a.png'],
    });
    const id = (added['entry'] as Entry).id;
    const summary = await app.send('memo.summary', { ids: [id] });
    expect(summary['text']).toBe('1. 日志在 （本机路径已略去）');
    expect(summary['removed']).toMatchObject({ images: 1, paths: 1, titles: 1 });
    expect((await app.send('memo.summary', { ids: [] })).ok).toBe(false);
    app.dispose();
  });

  it('任务中心没开：只给草稿；要发也回提示，不改状态', async () => {
    const app = makeCtx();
    const added = await app.send('memo.add', { text: '修登录页' });
    const id = (added['entry'] as Entry).id;
    const draft = await app.send('memo.taskDraft', { ids: [id] });
    expect(draft).toMatchObject({ ok: true, title: '修登录页', taskCenterAvailable: false });
    const publish = await app.send('memo.taskDraft', { ids: [id], publish: true });
    expect(publish.ok).toBe(false);
    const listed = await app.send('memo.list', { status: 'pending' });
    expect(listed['entries']).toHaveLength(1);
    app.dispose();
  });

  it('任务中心开着：随手记照原话（带「我」「你」「他」）按用户身份发进真任务中心，条目标为已派活', async () => {
    // 走真的任务中心服务（内存版，和插件 provide 出去的同一个对象），不拿假 publish 冒充。
    const center = createCenterService({ now: () => 5_000, backgroundTasks: false });
    const app = makeCtx({ 'task-board:center': center });
    const added = await app.send('memo.add', {
      text: '我觉得登录页太慢了，你看看他那边接口是不是卡住',
      project: '风',
    });
    const id = (added['entry'] as Entry).id;
    const reply = await app.send('memo.taskDraft', { ids: [id], publish: true });
    expect(reply).toMatchObject({ ok: true, published: true });
    const taskId = String(reply['taskId']);
    expect(taskId).not.toBe('');
    const task = center.view().tasks.find((item: { id: string }) => item.id === taskId);
    expect(task).toMatchObject({ title: '我觉得登录页太慢了，你看看他那边接口是不是卡住' });
    expect(String(task?.goal)).toContain('以下来自随手记');
    const dispatched = await app.send('memo.list', { status: 'dispatched' });
    expect(dispatched['entries']).toHaveLength(1);
    // 界面上改过的标题照用。
    const second = await app.send('memo.add', { text: '我要把设置页的字调大' });
    const edited = await app.send('memo.taskDraft', {
      ids: [(second['entry'] as Entry).id],
      publish: true,
      title: '我想改的标题',
    });
    expect(edited).toMatchObject({ ok: true, published: true });
    expect(
      center.view().tasks.some((item: { title: string }) => item.title === '我想改的标题'),
    ).toBe(true);
    app.dispose();
  });

  it('真任务中心不收的照样退回并说清原因，条目留在待处理', async () => {
    const center = createCenterService({ now: () => 5_000, backgroundTasks: false });
    const app = makeCtx({ 'task-board:center': center });
    const added = await app.send('memo.add', { text: '甲' });
    const id = (added['entry'] as Entry).id;
    // 标题超长：随手记自己先拦，说清多的写哪。
    const tooLong = await app.send('memo.taskDraft', {
      ids: [id],
      publish: true,
      title: '长'.repeat(121),
    });
    expect(tooLong).toMatchObject({ ok: false });
    expect(String(tooLong['error'])).toContain('补充说明');
    // 写范围写成整个共享目录：任务中心拒，原因带回来。
    const shared = center.publish({ role: 'user' }, { title: '甲', writeScope: ['docs'] });
    expect(shared.ok).toBe(false);
    expect(center.view().tasks).toHaveLength(0);
    const listed = await app.send('memo.list', { status: 'pending' });
    expect(listed['entries']).toHaveLength(1);
    app.dispose();
  });

  it('任务中心不收：把原因带回', async () => {
    // 任务中心拒收的原因原样带回；用真服务时要它拒收得先把它的存档弄坏，这里用照真对象形状造的替身。
    const publish = vi.fn(() => ({ ok: false, error: '标题重复', events: [], changed: [] }));
    const app = makeCtx({ 'task-board:center': { publish } });
    const added = await app.send('memo.add', { text: '甲' });
    const reply = await app.send('memo.taskDraft', {
      ids: [(added['entry'] as Entry).id],
      publish: true,
    });
    expect(reply).toMatchObject({ ok: false, error: '任务中心没收下：标题重复' });
    app.dispose();
  });

  it('彻底删除把没人用的附件送回收站', async () => {
    const app = makeCtx();
    const image = join(ROOT, '随手记', '附件', 'a.png');
    app.fs.blobs.set(image, new Uint8Array([1]));
    const added = await app.send('memo.add', { text: '甲', attachments: ['附件/a.png'] });
    const id = (added['entry'] as Entry).id;
    await app.send('memo.setStatus', { ids: [id], status: 'trashed' });
    const purged = await app.send('memo.purge', { ids: [id] });
    expect(purged).toMatchObject({ ok: true, ids: [id] });
    expect(app.fs.trashed).toEqual([image]);
    app.dispose();
  });

  it('只读服务给待处理清单和脱敏汇总；关插件后释放服务和监听', async () => {
    const app = makeCtx();
    await app.send('memo.add', { text: '甲 someone@example.com' });
    const archived = await app.send('memo.add', { text: '乙' });
    await app.send('memo.setStatus', {
      ids: [(archived['entry'] as Entry).id],
      status: 'archived',
    });
    const service = app.service();
    const pending = (await service['listPending']?.()) as Entry[];
    expect(pending.map((entry) => entry.text)).toEqual(['甲 someone@example.com']);
    const summary = (await service['pendingSummary']?.()) as { text: string; count: number };
    expect(summary).toEqual({ text: '1. 甲 （邮箱已略去）', count: 1 });
    expect(Object.isFrozen(service)).toBe(true);
    app.dispose();
    expect(app.disposeProvide).toHaveBeenCalled();
    expect(app.listeners.has('quick-memo/command')).toBe(false);
    expect(await service['listPending']?.()).toEqual([]);
  });

  it('英文异常换成中文提示', () => {
    expect(serverModule.errorTextOf(new Error('ENOENT: no such file'))).toMatch(/再试/u);
    expect(serverModule.errorTextOf(new Error('图片太大'))).toBe('图片太大');
  });

  it('没有数据文件夹时回中文提示，不抛', async () => {
    const emitted: StateEvent[] = [];
    let listener: ((payload: unknown) => void) | undefined;
    const stop = serverModule.default(
      {
        on: (_type: string, fn: (payload: unknown) => void) => {
          listener = fn;
          return () => undefined;
        },
        emit: (_type: string, payload: StateEvent) => emitted.push(payload),
        effect: (fn: () => void) => fn(),
      },
      {},
    );
    listener?.({ op: 'memo.list', requestId: 'x' });
    await vi.waitFor(() => expect(emitted).toHaveLength(1));
    expect(emitted[0]?.state.ok).toBe(false);
    stop();
  });
});

describe('正文和图至少有一样（复审 R14）', () => {
  it('只带图能存；带图的条目能把字删光，没图的不行；都没有说清该写点什么', async () => {
    const app = makeCtx();
    const imageOnly = await app.send('memo.add', { text: '', attachments: ['附件/a.png'] });
    expect(imageOnly).toMatchObject({ ok: true });
    const imageId = (imageOnly['entry'] as Entry).id;
    const textOnly = await app.send('memo.add', { text: '甲' });
    const textId = (textOnly['entry'] as Entry).id;
    expect(await app.send('memo.update', { id: textId, text: '' })).toMatchObject({ ok: false });
    expect(await app.send('memo.update', { id: imageId, text: '补一句' })).toMatchObject({
      ok: true,
    });
    expect(await app.send('memo.update', { id: imageId, text: '' })).toMatchObject({ ok: true });
    expect(await app.send('memo.add', { text: '  ' })).toMatchObject({
      ok: false,
      error: '先写点什么再保存',
    });
    // 只有截图的那条，汇总里写占位，不留空行。
    const summary = await app.send('memo.summary', { ids: [imageId] });
    expect(summary['text']).toBe('1. （这条只有截图，已略去）');
    app.dispose();
  });
});

describe('发到任务中心不重复（复审 R21）', () => {
  it('发出后没标上已派活：回成功带提示；同样内容再点一次，真任务中心里仍只有一件', async () => {
    const center = createCenterService({ now: () => 5_000, backgroundTasks: false });
    const app = makeCtx({ 'task-board:center': center });
    const added = await app.send('memo.add', { text: '修登录页' });
    const id = (added['entry'] as Entry).id;
    app.fs.failWrites = true;
    const first = await app.send('memo.taskDraft', { ids: [id], publish: true });
    expect(first).toMatchObject({ ok: true, published: true });
    expect(String(first['warning'])).toContain('没标上「已派活」');
    // 条目还在待处理（没标上），用户以为没发、又点一次：同样内容只算同一件。
    const again = await app.send('memo.taskDraft', { ids: [id], publish: true });
    expect(again).toMatchObject({ ok: true, published: true, taskId: first['taskId'] });
    expect(center.view().tasks).toHaveLength(1);
    // 改了标题就是新的一件。
    const edited = await app.send('memo.taskDraft', { ids: [id], publish: true, title: '另一件' });
    expect(edited).toMatchObject({ ok: true });
    expect(center.view().tasks).toHaveLength(2);
    app.fs.failWrites = false;
    app.dispose();
  });

  it('已派活的条目不再发，说清怎么重发', async () => {
    const center = createCenterService({ now: () => 5_000, backgroundTasks: false });
    const app = makeCtx({ 'task-board:center': center });
    const added = await app.send('memo.add', { text: '修登录页' });
    const id = (added['entry'] as Entry).id;
    expect(await app.send('memo.taskDraft', { ids: [id], publish: true })).toMatchObject({
      ok: true,
    });
    const twice = await app.send('memo.taskDraft', { ids: [id], publish: true, title: '换个标题' });
    expect(twice).toMatchObject({ ok: false });
    expect(String(twice['error'])).toContain('已经发过任务中心');
    expect(center.view().tasks).toHaveLength(1);
    app.dispose();
  });
});

describe('速记小框超时后重发不多存（复审 R22）', () => {
  it('同一个请求号连发两次只存一条，两次回执一样', async () => {
    const app = makeCtx();
    const command = app.listeners.get('quick-memo/command')!;
    const payload = {
      op: 'memo.add',
      requestId: 'quick-memo-same',
      text: '记一笔',
      via: 'capture',
    };
    command(payload);
    command(payload);
    await vi.waitFor(() => {
      const replies = app.emitted.filter(
        (item) => (item.payload as StateEvent).state?.requestId === 'quick-memo-same',
      );
      expect(replies).toHaveLength(2);
    });
    const replies = app.emitted
      .filter((item) => (item.payload as StateEvent).state?.requestId === 'quick-memo-same')
      .map((item) => (item.payload as StateEvent).state);
    expect(replies[0]).toMatchObject({ ok: true });
    expect(replies[1]).toEqual(replies[0]);
    const listed = await app.send('memo.list', { status: 'pending' });
    expect(listed['entries']).toHaveLength(1);
    app.dispose();
  });
});

describe('整页缩略图不读原图（复审 R23）', () => {
  it('有外壳另存的缩略图就回它，老条目没有才回原图；彻底删除连缩略图一起送回收站', async () => {
    const app = makeCtx();
    const dir = join(ROOT, '随手记', '附件');
    app.fs.blobs.set(join(dir, 'a-1.jpg'), new Uint8Array([9, 9, 9, 9]));
    app.fs.blobs.set(join(dir, 'a-1-thumb.png'), new Uint8Array([1, 2, 3]));
    app.fs.blobs.set(join(dir, 'old-1.png'), new Uint8Array([7]));
    const small = await app.send('memo.asset', { path: '附件/a-1.jpg' });
    expect(small).toMatchObject({
      ok: true,
      thumbnail: true,
      dataUrl: 'data:image/png;base64,AQID',
    });
    const old = await app.send('memo.asset', { path: '附件/old-1.png' });
    expect(old).toMatchObject({
      ok: true,
      thumbnail: false,
      dataUrl: 'data:image/png;base64,Bw==',
    });

    const added = await app.send('memo.add', { text: '甲', attachments: ['附件/a-1.jpg'] });
    const id = (added['entry'] as Entry).id;
    await app.send('memo.setStatus', { ids: [id], status: 'trashed' });
    await app.send('memo.purge', { ids: [id] });
    expect(app.fs.trashed).toEqual([join(dir, 'a-1.jpg'), join(dir, 'a-1-thumb.png')]);
    app.dispose();
  });
});
