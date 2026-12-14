import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

interface Expiry {
  kind: string;
  daysLeft: number | null;
}

interface Resource {
  id: string;
  name: string;
  plan: string;
  price: string;
  cycle: string;
  date: string;
  dateKind: string;
  status: string;
  benefits: { what: string; quota: string; howTo: string; aiUsers: string[] }[];
  promos: { what: string; start: string; end: string; untilStopped: boolean }[];
  source: string;
  checkedOn: string;
  createdAt: number;
  updatedAt: number;
  expiry?: Expiry;
}

interface Reminder {
  key: string;
  title: string;
  body: string;
}

const model = (await import(
  new URL('../../plugins/my-resources/server/model.mjs', import.meta.url).href
)) as {
  REMIND_DAYS: number;
  dateOf(value: unknown): string;
  todayKey(now?: number): string;
  daysBetween(from: string, to: string): number | null;
  fieldsOf(value: unknown): Omit<Resource, 'id' | 'createdAt' | 'updatedAt'>;
  resourceOf(value: unknown): Resource | null;
  checkInput(
    value: unknown,
  ): { ok: true; fields: Omit<Resource, 'id'> } | { ok: false; error: string };
  expiryOf(resource: unknown, today: string): Expiry;
  promoStateOf(promo: unknown, today: string): Expiry;
  sortResources(resources: Resource[], today: string): (Resource & { expiry: Expiry })[];
  dueReminders(resources: unknown[], today: string, sent?: Set<string>): Reminder[];
  queryResources(resources: Resource[], filter?: Record<string, unknown>): Resource[];
};

const storeModule = (await import(
  new URL('../../plugins/my-resources/server/store.mjs', import.meta.url).href
)) as {
  RESOURCES_FILE: string;
  REMINDERS_FILE: string;
  parseResources(text: string): { resources: Resource[]; missingIds: number };
};

const serverModule = (await import(
  new URL('../../plugins/my-resources/server/index.mjs', import.meta.url).href
)) as {
  default: (ctx: unknown, resources: Record<string, unknown>) => () => void;
  FIRST_CHECK_DELAY_MS: number;
  CHECK_EVERY_MS: number;
  RESOURCES_FILE_ENV: string;
};

const mcpCore = (await import(
  new URL('../../plugins/my-resources/mcp/core.mjs', import.meta.url).href
)) as {
  TOOL_NAME: string;
  createResourcesMcp(options: { readText: () => Promise<string | null>; today: () => string }): {
    handleMessage(message: unknown): Promise<Record<string, unknown> | null>;
  };
};

// 用 fileURLToPath 而不是 URL.pathname：Windows 上 pathname 是 /D:/… 这种起不了进程的路径。
const MCP_ENTRY = fileURLToPath(
  new URL('../../plugins/my-resources/mcp/server.mjs', import.meta.url),
);
const PLUGIN_DIR = join(MCP_ENTRY, '..', '..');

/** 测试里的「现在」固定注入，日子都按它往前往后推，不看真实时钟。 */
const NOW = new Date(2031, 4, 10, 12, 0, 0).getTime();
const TODAY = model.todayKey(NOW);

function shift(days: number, from = TODAY): string {
  const [year, month, day] = from.split('-').map(Number) as [number, number, number];
  const at = new Date(Date.UTC(year, month - 1, day + days));
  return at.toISOString().slice(0, 10);
}

const temps: string[] = [];
function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `feng-my-resources-${label}-`));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function resource(fields: Partial<Resource>): Resource {
  const base = model.resourceOf({ id: 'r1', name: '默认', ...fields });
  if (base === null) throw new Error('测试数据没名字');
  return base;
}

describe('我的资源：日子和到期判断', () => {
  it('只认真实存在的 YYYY-MM-DD', () => {
    expect(model.dateOf('2031-02-28')).toBe('2031-02-28');
    expect(model.dateOf('2031-02-30')).toBe('');
    expect(model.dateOf('2031-2-3')).toBe('');
    expect(model.dateOf(20310203)).toBe('');
    expect(model.daysBetween('2031-12-31', '2032-01-01')).toBe(1);
    expect(model.daysBetween('2031-03-01', '2031-02-28')).toBe(-1);
    expect(model.daysBetween('', '2031-01-01')).toBeNull();
  });

  it('离日子 0 到 3 天算快到期，4 天算还早，过了算日子已过', () => {
    const at = (days: number) => model.expiryOf({ status: 'active', date: shift(days) }, TODAY);
    expect(at(0)).toEqual({ kind: 'soon', daysLeft: 0 });
    expect(at(model.REMIND_DAYS)).toEqual({ kind: 'soon', daysLeft: 3 });
    expect(at(4)).toEqual({ kind: 'later', daysLeft: 4 });
    expect(at(-1)).toEqual({ kind: 'overdue', daysLeft: -1 });
    expect(model.expiryOf({ status: 'active', date: '' }, TODAY)).toEqual({
      kind: 'none',
      daysLeft: null,
    });
  });

  it('暂停、已过期的不看远近，单独成档', () => {
    expect(model.expiryOf({ status: 'paused', date: shift(1) }, TODAY).kind).toBe('paused');
    expect(model.expiryOf({ status: 'expired', date: shift(1) }, TODAY).kind).toBe('expired');
  });

  it('活动：没开始、进行中、快结束、已结束，到你说停为止的一直算进行中', () => {
    expect(model.promoStateOf({ start: shift(2), end: shift(9) }, TODAY).kind).toBe('upcoming');
    expect(model.promoStateOf({ start: shift(-2), end: shift(9) }, TODAY).kind).toBe('ongoing');
    expect(model.promoStateOf({ start: shift(-2), end: shift(2) }, TODAY)).toEqual({
      kind: 'ending',
      daysLeft: 2,
    });
    expect(model.promoStateOf({ end: shift(-1) }, TODAY).kind).toBe('ended');
    expect(
      model.promoStateOf({ start: shift(-30), end: shift(-1), untilStopped: true }, TODAY).kind,
    ).toBe('ongoing');
  });
});

describe('我的资源：排序', () => {
  it('日子已过的最前，再按快到期、还早（越近越前）、没日子、暂停、已过期', () => {
    const list = [
      resource({ id: 'expired', name: '甲', status: 'expired', date: shift(1) }),
      resource({ id: 'later-far', name: '乙', date: shift(40) }),
      resource({ id: 'none', name: '丙' }),
      resource({ id: 'paused', name: '丁', status: 'paused', date: shift(1) }),
      resource({ id: 'soon', name: '戊', date: shift(2) }),
      resource({ id: 'overdue', name: '己', date: shift(-3) }),
      resource({ id: 'later-near', name: '庚', date: shift(5) }),
      resource({ id: 'soon-today', name: '辛', date: TODAY }),
    ];
    const sorted = model.sortResources(list, TODAY);
    expect(sorted.map((item) => item.id)).toEqual([
      'overdue',
      'soon-today',
      'soon',
      'later-near',
      'later-far',
      'none',
      'paused',
      'expired',
    ]);
    expect(sorted[0]?.expiry).toEqual({ kind: 'overdue', daysLeft: -3 });
  });

  it('同一档同一天按名字排，原数组不动', () => {
    const list = [
      resource({ id: 'b', name: '乙', date: shift(10) }),
      resource({ id: 'a', name: '甲', date: shift(10) }),
    ];
    const sorted = model.sortResources(list, TODAY);
    expect(sorted.map((item) => item.name)).toEqual(['甲', '乙']);
    expect(list.map((item) => item.id)).toEqual(['b', 'a']);
  });
});

describe('我的资源：新增编辑的检查', () => {
  it('名称必填，日子写错、活动结束早于开始都回中文', () => {
    expect(model.checkInput({ name: '  ' })).toEqual({ ok: false, error: '先写上名称' });
    expect(model.checkInput({ name: '甲', date: '明天' })).toMatchObject({ ok: false });
    expect(model.checkInput({ name: '甲', checkedOn: '2031-13-01' })).toMatchObject({ ok: false });
    expect(
      model.checkInput({ name: '甲', promos: [{ what: '活动', start: shift(5), end: shift(1) }] }),
    ).toEqual({ ok: false, error: '「活动」的结束日早于开始日' });
    expect(model.checkInput({ name: '甲', promos: [{ start: shift(1) }] })).toEqual({
      ok: false,
      error: '临时活动要写上是什么活动',
    });
  });

  it('全部字段都能存，权益的 AI 去重，到你说停为止的活动不留结束日', () => {
    const checked = model.checkInput({
      name: '甲会员',
      plan: '专业版',
      price: '20 美元',
      cycle: 'month',
      date: shift(10),
      dateKind: 'expire',
      status: 'paused',
      benefits: [
        {
          what: '额度',
          quota: '每月 10',
          howTo: '在设置里领',
          aiUsers: ['Claude', 'Claude', 'Gemini'],
        },
        { what: '', quota: '', howTo: '', aiUsers: [] },
      ],
      promos: [{ what: '加量', start: shift(-1), end: shift(20), untilStopped: true }],
      source: '官网',
      checkedOn: TODAY,
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.fields).toMatchObject({
      cycle: 'month',
      dateKind: 'expire',
      status: 'paused',
      benefits: [{ what: '额度', aiUsers: ['Claude', 'Gemini'] }],
      promos: [{ what: '加量', end: '', untilStopped: true }],
      source: '官网',
      checkedOn: TODAY,
    });
  });

  it('不认得的周期、状态按默认，不让一个坏字段拖垮一条', () => {
    const fields = model.fieldsOf({ name: '甲', cycle: 'daily', status: 'gone', benefits: 'x' });
    expect(fields).toMatchObject({ cycle: '', status: 'active', dateKind: 'renew', benefits: [] });
  });
});

describe('我的资源：该发的提醒', () => {
  const list = [
    resource({ id: 'r-soon', name: '甲', plan: '年付版', date: shift(3), dateKind: 'expire' }),
    resource({ id: 'r-today', name: '乙', date: TODAY }),
    resource({ id: 'r-later', name: '丙', date: shift(4) }),
    resource({ id: 'r-overdue', name: '丁', date: shift(-1) }),
    resource({ id: 'r-paused', name: '戊', status: 'paused', date: shift(1) }),
    resource({
      id: 'r-promo',
      name: '己',
      promos: [
        { what: '双倍额度', start: shift(-5), end: shift(1), untilStopped: false },
        { what: '长期', start: shift(-5), end: '', untilStopped: true },
      ],
    }),
  ];

  it('有效的、0 到 3 天内的续费或到期日和快结束的活动才提醒', () => {
    const due = model.dueReminders(list, TODAY);
    expect(due.map((item) => item.title)).toEqual([
      '「甲」3 天后到期',
      '「乙」今天续费',
      '「己」的活动「双倍额度」1 天后结束',
    ]);
    expect(due[0]?.body).toBe(`到期日 ${shift(3)}，年付版`);
    expect(due[0]?.key).toBe(`r-soon|expire|${shift(3)}`);
  });

  it('发过的 key 不再发；日子改了 key 跟着变，会再提醒', () => {
    const sent = new Set(model.dueReminders(list, TODAY).map((item) => item.key));
    expect(model.dueReminders(list, TODAY, sent)).toEqual([]);
    const moved = list.map((item) => (item.id === 'r-soon' ? { ...item, date: shift(2) } : item));
    expect(model.dueReminders(moved, TODAY, sent).map((item) => item.key)).toEqual([
      `r-soon|expire|${shift(2)}`,
    ]);
  });
});

describe('我的资源：给 AI 的筛选', () => {
  const list = [
    resource({
      id: 'a',
      name: '甲会员',
      benefits: [{ what: '云端额度', quota: '10', howTo: '', aiUsers: ['Claude'] }],
    }),
    resource({
      id: 'b',
      name: '乙订阅',
      benefits: [{ what: '高级模型', quota: '', howTo: '', aiUsers: ['Gemini'] }],
    }),
    resource({ id: 'c', name: '丙旧卡', status: 'expired' }),
  ];

  it('默认不带已过期，关键词搜权益，按 AI 筛不分大小写', () => {
    expect(model.queryResources(list).map((item) => item.id)).toEqual(['a', 'b']);
    expect(model.queryResources(list, { includeExpired: true })).toHaveLength(3);
    expect(model.queryResources(list, { keyword: '云端' }).map((item) => item.id)).toEqual(['a']);
    expect(model.queryResources(list, { ai: 'gemini' }).map((item) => item.id)).toEqual(['b']);
  });
});

type Listener = (payload: unknown) => void;

interface TimerCall {
  kind: 'timeout' | 'interval';
  ms: number;
  run: () => void;
  disposed: boolean;
}

interface Service {
  readonly mcpLaunch: { command: string; args: string[]; env: Record<string, string> } | null;
  list(): Promise<(Resource & { expiry: Expiry })[]>;
  query(filter?: Record<string, unknown>): Promise<Resource[]>;
  checkReminders(): Promise<number>;
}

/** 搭一个插件运行环境：事件总线、真实的作用域文件能力、记账的定时器和服务登记。 */
function boot(options: { dataDir?: string; now?: () => number } = {}) {
  const dataDir = options.dataDir ?? join(tempDir('data'), '插件数据', 'my-resources');
  mkdirSync(dataDir, { recursive: true });
  const capabilities = createPluginCapabilities('my-resources', {
    pluginDir: PLUGIN_DIR,
    dataDir,
  });
  const listeners = new Map<string, Set<Listener>>();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const cleanups: (() => void)[] = [];
  const timers: TimerCall[] = [];
  const provided: { name: string; service: Service; disposed: boolean }[] = [];
  let clock = options.now ?? (() => NOW);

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
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    fs: (scope?: { allow?: string[]; readonlyAllow?: string[] }) => capabilities.fs(scope),
  };
  const timerOf = (kind: TimerCall['kind']) => (run: () => void, ms: number) => {
    const call: TimerCall = { kind, ms, run, disposed: false };
    timers.push(call);
    return {
      dispose: () => {
        call.disposed = true;
      },
    };
  };
  const dispose = serverModule.default(ctx, {
    dataDir,
    pluginDir: PLUGIN_DIR,
    now: () => clock(),
    timer: { setTimeout: timerOf('timeout'), setInterval: timerOf('interval') },
    provide: (name: string, service: Service) => {
      const entry = { name, service, disposed: false };
      provided.push(entry);
      return {
        dispose: () => {
          entry.disposed = true;
        },
      };
    },
  });

  let sequence = 0;
  async function command(
    op: string,
    fields: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    sequence += 1;
    const requestId = `t-${String(sequence)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等 ${op} 回执超时`)), 5000);
      const stop = ctx.on('my-resources/state', (payload) => {
        const state = (payload as { state?: Record<string, unknown> }).state;
        if (state?.['requestId'] !== requestId) return;
        clearTimeout(timer);
        stop();
        resolve(state);
      });
      ctx.emit('my-resources/command', { ...fields, op, requestId });
    });
  }

  return {
    dataDir,
    file: join(dataDir, storeModule.RESOURCES_FILE),
    command,
    emitted,
    timers,
    provided,
    listeners,
    setClock(next: () => number) {
      clock = next;
    },
    service(): Service {
      const entry = provided.find((item) => item.name === 'service');
      if (entry === undefined) throw new Error('没登记服务');
      return entry.service;
    },
    notifications() {
      return emitted.filter((item) => item.type === 'notify/test').map((item) => item.payload);
    },
    stop() {
      dispose();
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

describe('我的资源插件：读写用户数据文件夹里的 JSON', () => {
  it('没有文件时是空清单；新增后写成带版本号的 JSON，列出来按到期排好', async () => {
    const app = boot();
    const empty = await app.command('resources.list');
    expect(empty).toMatchObject({ ok: true, resources: [], today: TODAY, notice: '' });
    expect(existsSync(app.file)).toBe(false);

    const later = await app.command('resources.add', {
      fields: { name: '远的', date: shift(30) },
    });
    const soon = await app.command('resources.add', {
      fields: {
        name: '近的',
        date: shift(1),
        benefits: [{ what: '额度', aiUsers: 'Claude、Gemini' }],
      },
    });
    expect(later).toMatchObject({ ok: true, resource: { name: '远的' } });
    expect(soon).toMatchObject({ ok: true, resource: { name: '近的' } });

    const saved = JSON.parse(readFileSync(app.file, 'utf8')) as {
      version: number;
      resources: Resource[];
    };
    expect(saved.version).toBe(1);
    expect(saved.resources.map((item) => item.name)).toEqual(['远的', '近的']);
    expect(saved.resources[1]?.benefits[0]?.aiUsers).toEqual(['Claude', 'Gemini']);

    const listed = await app.command('resources.list');
    const names = (listed['resources'] as Resource[]).map((item) => item.name);
    expect(names).toEqual(['近的', '远的']);
    expect((listed['resources'] as Resource[])[0]?.expiry).toEqual({ kind: 'soon', daysLeft: 1 });
    app.stop();
  });

  it('新增、编辑、删除后都广播一次清单变了；编辑整条换掉，删除后文件里也没了', async () => {
    const app = boot();
    const added = await app.command('resources.add', { fields: { name: '甲', plan: '基础' } });
    const id = (added['resource'] as Resource).id;
    const updatedAt = (added['resource'] as Resource).updatedAt;
    const changed = () =>
      app.emitted.filter(
        (item) =>
          item.type === 'my-resources/state' &&
          (item.payload['state'] as Record<string, unknown>)['changed'] === true,
      ).length;
    expect(changed()).toBe(1);

    app.setClock(() => NOW + 1000);
    const edited = await app.command('resources.update', {
      id,
      baseUpdatedAt: updatedAt,
      fields: { name: '甲', plan: '专业', status: 'paused' },
    });
    expect(edited).toMatchObject({ ok: true, resource: { plan: '专业', status: 'paused' } });
    expect(changed()).toBe(2);

    const stale = await app.command('resources.update', {
      id,
      baseUpdatedAt: updatedAt,
      fields: { name: '甲', plan: '旧表单' },
    });
    expect(stale).toMatchObject({ ok: false, stale: true });
    expect(readFileSync(app.file, 'utf8')).toContain('专业');

    const removed = await app.command('resources.remove', { id });
    expect(removed).toMatchObject({ ok: true, id, name: '甲' });
    expect(changed()).toBe(3);
    expect(JSON.parse(readFileSync(app.file, 'utf8'))).toEqual({ version: 1, resources: [] });

    const missing = await app.command('resources.remove', { id });
    expect(missing).toMatchObject({ ok: false });
    expect(String(missing['error'])).toMatch(/不在了/u);
    app.stop();
  });

  it('名称没写、日子写错时回中文错误，不写盘', async () => {
    const app = boot();
    const noName = await app.command('resources.add', { fields: { name: '' } });
    expect(noName).toEqual(expect.objectContaining({ ok: false, error: '先写上名称' }));
    const badDate = await app.command('resources.add', { fields: { name: '甲', date: '下周' } });
    expect(badDate['ok']).toBe(false);
    expect(existsSync(app.file)).toBe(false);
    const unknown = await app.command('resources.drop');
    expect(String(unknown['error'])).toMatch(/还不认得/u);
    app.stop();
  });

  it('用户手改的文件：缺编号的补上写回，没名字的、坏掉的那条跳过', async () => {
    const app = boot();
    writeFileSync(
      app.file,
      JSON.stringify({
        version: 1,
        resources: [
          { name: '手写的', date: shift(2) },
          { id: 'dup', name: '一号' },
          { id: 'dup', name: '重号' },
          { id: 'x', name: '' },
          'not-an-object',
        ],
      }),
    );
    const listed = await app.command('resources.list');
    const resources = listed['resources'] as Resource[];
    expect(resources.map((item) => item.name)).toEqual(['手写的', '一号', '重号']);
    expect(new Set(resources.map((item) => item.id)).size).toBe(3);
    const again = await app.command('resources.list');
    expect((again['resources'] as Resource[]).map((item) => item.id)).toEqual(
      resources.map((item) => item.id),
    );
    app.stop();
  });

  it('文件读不懂：另存一份、从空清单开始，并带一句话告诉用户', async () => {
    const app = boot();
    writeFileSync(app.file, '{ 坏掉了');
    const listed = await app.command('resources.list');
    expect(listed).toMatchObject({ ok: true, resources: [] });
    expect(String(listed['notice'])).toMatch(/读不懂/u);
    const backups = readdirSync(app.dataDir).filter((name) => name.includes('读不懂'));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(app.dataDir, backups[0] ?? ''), 'utf8')).toBe('{ 坏掉了');
    const after = await app.command('resources.list');
    expect(after['notice']).toBe('');
    app.stop();
  });
});

describe('我的资源插件：到期前 3 天发系统通知', () => {
  it('起来后排一次延时检查和每半小时一次的检查；快到期的发 notify/test，同一件只发一次', async () => {
    const app = boot();
    expect(app.timers.map((item) => [item.kind, item.ms])).toEqual([
      ['timeout', serverModule.FIRST_CHECK_DELAY_MS],
      ['interval', serverModule.CHECK_EVERY_MS],
    ]);
    await app.command('resources.add', { fields: { name: '还早', date: shift(10) } });
    await app.service().checkReminders();
    expect(app.notifications()).toEqual([]);

    await app.command('resources.add', {
      fields: { name: '快了', date: shift(2), dateKind: 'expire' },
    });
    // 新增后会顺手查一次，这里再查一次确认不重复。
    await app.service().checkReminders();
    await app.service().checkReminders();
    expect(app.notifications()).toEqual([
      {
        type: 'notify/test',
        pluginId: 'my-resources',
        title: '「快了」2 天后到期',
        body: `到期日 ${shift(2)}`,
        taskComplete: false,
      },
    ]);
    expect(existsSync(join(app.dataDir, storeModule.REMINDERS_FILE))).toBe(true);
    app.stop();

    // 重启风以后读回提醒记录，不会再提醒同一件。
    const restarted = boot({ dataDir: app.dataDir });
    await restarted.service().checkReminders();
    expect(restarted.notifications()).toEqual([]);
    restarted.stop();
  });

  it('过了零点由定时器补上：第二天日子进了 3 天以内才提醒', async () => {
    const app = boot();
    await app.command('resources.add', { fields: { name: '月卡', date: shift(4) } });
    await app.service().checkReminders();
    expect(app.notifications()).toHaveLength(0);
    app.setClock(() => NOW + 24 * 60 * 60 * 1000);
    const interval = app.timers.find((item) => item.kind === 'interval');
    interval?.run();
    await app.service().checkReminders();
    expect(app.notifications().map((item) => item['title'])).toEqual(['「月卡」3 天后续费']);
    app.stop();
  });
});

describe('我的资源插件：关掉时释放占用的东西', () => {
  it('定时器、服务、命令监听都收回；mcpLaunch 回 null，之后的命令不再回执', async () => {
    const app = boot();
    const launch = app.service().mcpLaunch;
    expect(launch).toEqual({
      command: process.execPath,
      args: [join(PLUGIN_DIR, 'mcp', 'server.mjs')],
      env: { ELECTRON_RUN_AS_NODE: '1', [serverModule.RESOURCES_FILE_ENV]: app.file },
    });
    app.stop();
    expect(app.timers.every((item) => item.disposed)).toBe(true);
    expect(app.provided.every((item) => item.disposed)).toBe(true);
    expect(app.listeners.get('my-resources/command')?.size ?? 0).toBe(0);
    expect(app.service().mcpLaunch).toBeNull();
    expect(await app.service().list()).toEqual([]);
    expect(await app.service().checkReminders()).toBe(0);
  });
});

describe('「查资源」MCP 工具', () => {
  async function handshake(server: ReturnType<typeof mcpCore.createResourcesMcp>) {
    const init = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    expect(init).toMatchObject({ result: { protocolVersion: '2025-06-18' } });
    await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  function textOf(response: Record<string, unknown> | null): Record<string, unknown> {
    const result = response?.['result'] as { content: { text: string }[]; isError: boolean };
    return JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
  }

  it('只有一个只读工具；没记过时回空清单，不报错', async () => {
    const server = mcpCore.createResourcesMcp({
      readText: () => Promise.resolve(null),
      today: () => TODAY,
    });
    const early = await server.handleMessage({ jsonrpc: '2.0', id: 0, method: 'tools/list' });
    expect(early).toMatchObject({ error: { code: -32600 } });
    await handshake(server);
    const tools = await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(tools).toMatchObject({
      result: {
        tools: [{ name: mcpCore.TOOL_NAME, title: '查资源', annotations: { readOnlyHint: true } }],
      },
    });
    const called = await server.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: mcpCore.TOOL_NAME, arguments: {} },
    });
    expect(textOf(called)).toMatchObject({ 条数: 0, 资源: [] });
  });

  it('参数写错当场回绝；文件读不懂回中文错误', async () => {
    const server = mcpCore.createResourcesMcp({
      readText: () => Promise.resolve('不是 JSON'),
      today: () => TODAY,
    });
    await handshake(server);
    const bad = await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: mcpCore.TOOL_NAME, arguments: { keyword: 1 } },
    });
    expect(bad).toMatchObject({ result: { isError: true } });
    const broken = await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: mcpCore.TOOL_NAME, arguments: {} },
    });
    expect(broken).toMatchObject({ result: { isError: true } });
    expect(String(textOf(broken)['error'])).toMatch(/读不懂/u);
  });

  it('真起一个工具进程，读插件写下的那份文件，按 AI 筛、快到期的在前', async () => {
    // 工具进程按真实时钟算「今天」，这条用例的日子都从真实的今天往后推。
    const today = model.todayKey(Date.now());
    const app = boot();
    await app.command('resources.add', {
      fields: {
        name: '远的',
        date: shift(40, today),
        benefits: [{ what: '额度', aiUsers: ['Claude'] }],
      },
    });
    await app.command('resources.add', {
      fields: {
        name: '近的',
        date: shift(1, today),
        benefits: [{ what: '模型', aiUsers: ['Claude', 'Gemini'] }],
        promos: [{ what: '加量', start: shift(-1, today), untilStopped: true }],
      },
    });
    await app.command('resources.add', { fields: { name: '别的', status: 'expired' } });
    const launch = app.service().mcpLaunch;
    app.stop();
    expect(launch).not.toBeNull();
    if (launch === null) return;

    const child = spawn(process.execPath, launch.args, {
      env: { ...process.env, ...launch.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines: string[] = [];
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      const parts = buffer.split('\n');
      buffer = parts.pop() ?? '';
      lines.push(...parts.filter((line) => line.trim() !== ''));
    });
    const send = (message: Record<string, unknown>) =>
      child.stdin.write(`${JSON.stringify(message)}\n`);
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: mcpCore.TOOL_NAME, arguments: { ai: 'claude' } },
    });
    child.stdin.end();
    await new Promise<void>((resolve) => child.once('close', () => resolve()));
    const reply = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((message) => message['id'] === 2);
    const value = textOf(reply ?? null);
    expect(value['条数']).toBe(2);
    const found = value['资源'] as Record<string, unknown>[];
    expect(found.map((item) => item['名称'])).toEqual(['近的', '远的']);
    expect(found[0]).toMatchObject({
      续费日: shift(1, today),
      离今天几天: 1,
      状态: '有效',
      临时活动: [{ 是什么: '加量', 结束: '到用户说停为止', 眼下: '进行中' }],
    });
  });
});
