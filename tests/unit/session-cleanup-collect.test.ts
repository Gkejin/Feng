import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const requireCjs = createRequire(import.meta.url);

interface CleanupSession {
  id: string;
  cli: string;
  paths: string[];
  bytes: number;
  lastMs: number;
  status: string;
  task?: string;
  queued?: boolean;
  marvis?: boolean;
}

interface CleanupPlanItem {
  id: string;
  action: 'delete' | 'skip';
  reason: string;
  paths: string[];
}

interface CleanupCfg {
  home: string;
  fengDir: string;
  ledgerRoot: string;
  registry: string;
  trash: string;
  lockFile: string;
  tempDir: string;
  queueFile: string;
  receiptRoot: string;
  marvisUserRoot: string;
  handoffRoots: string[];
}

interface PlanOptions {
  ids: string[];
  clean: boolean;
  force: boolean;
  dryRun: boolean;
  json: boolean;
}

interface RunResult {
  ok?: boolean;
  busy?: boolean;
  message?: string;
  deletedIds: string[];
  failedPaths?: string[];
  partial?: boolean;
}

interface CleanupModule {
  collect(cfg: CleanupCfg, deps?: Record<string, unknown>): CleanupSession[];
  plan(
    sessions: CleanupSession[],
    options: PlanOptions,
    allHandbacks?: Map<string, unknown>,
    now?: number,
  ): CleanupPlanItem[];
  run(
    cfg: CleanupCfg,
    options: Record<string, unknown>,
    out: (line: string) => void,
    deps?: Record<string, unknown>,
  ): RunResult;
}

const cleanup = requireCjs(
  '../../plugins/session-cleanup/scripts/清理辅助蜂群会话.cjs',
) as CleanupModule;

const cleanOptions = (): PlanOptions => ({
  ids: [],
  clean: true,
  force: true,
  dryRun: true,
  json: true,
});

const roots: string[] = [];

function fixture(): { cfg: CleanupCfg; register: (id: string, cli: string) => void } {
  const root = mkdtempSync(join(tmpdir(), 'session-cleanup-collect-'));
  roots.push(root);
  const cfg: CleanupCfg = {
    home: join(root, 'home'),
    fengDir: join(root, 'feng', 'sessions'),
    ledgerRoot: join(root, '项目'),
    registry: join(root, '登记表.json'),
    trash: join(root, '回收站'),
    lockFile: join(root, '清理锁.lock'),
    tempDir: join(root, '临时目录'),
    queueFile: join(root, '待派.json'),
    receiptRoot: join(root, '回执'),
    marvisUserRoot: join(root, 'MarvisUser'),
    handoffRoots: [],
  };
  for (const dir of [
    cfg.fengDir,
    join(cfg.home, '.codebuddy', 'tasks'),
    join(cfg.home, '.codebuddy', 'file-history'),
    join(cfg.ledgerRoot),
    cfg.receiptRoot,
  ])
    mkdirSync(dir, { recursive: true });
  writeFileSync(cfg.registry, '{}');
  writeFileSync(cfg.queueFile, '[]');
  const registry = JSON.parse(fs.readFileSync(cfg.registry, 'utf8')) as Record<string, unknown>;
  return {
    cfg,
    register(id, cli) {
      registry[id] = { cli, cwd: '', at: '2026-01-01 00:00' };
      writeFileSync(cfg.registry, JSON.stringify(registry));
    },
  };
}

function old(path: string, days = 8): void {
  const at = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  utimesSync(path, at, at);
}

function collectAndPlan(cfg: CleanupCfg, options = cleanOptions()) {
  const sessions = cleanup.collect(cfg, { readMarvis: () => ({ ok: true, convs: [] }) });
  return { sessions, items: cleanup.plan(sessions, options, new Map(), Date.now()) };
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('清理辅助蜂群会话：只收登过记的派活会话', () => {
  it('没登记的风群聊会话和 h- 编号都不进清理集合，也不出现在删除计划里', () => {
    const { cfg, register } = fixture();
    const chat = join(cfg.fengDir, 'chat-unregistered.jsonl');
    const hashed = join(cfg.fengDir, 'h-' + 'a'.repeat(40) + '.jsonl');
    const dispatched = join(cfg.fengDir, 'dispatch-registered.jsonl');
    for (const p of [chat, hashed, dispatched]) {
      writeFileSync(p, '{}\n');
      old(p);
    }
    register('dispatch-registered', '风');
    // 没登记但回执里对得上编号的，还是派活起的，照旧收进来按规则清
    const receipt = join(cfg.receiptRoot, '回执-派活');
    mkdirSync(receipt);
    const referenced = join(cfg.fengDir, 'dispatch-receipt.jsonl');
    writeFileSync(referenced, '{}\n');
    old(referenced);
    writeFileSync(join(receipt, '简报.txt'), '状态：做完\nsession_id：dispatch-receipt\n');
    old(join(receipt, '简报.txt'));

    const { sessions, items } = collectAndPlan(cfg);
    const ids = sessions.map((s) => s.id);
    expect(ids).toContain('dispatch-registered');
    expect(ids).toContain('dispatch-receipt');
    expect(ids).not.toContain('chat-unregistered');
    expect(ids).not.toContain('h-' + 'a'.repeat(40));
    expect(items.find((i) => i.id === 'chat-unregistered')).toBeUndefined();
    const deletes = items.filter((i) => i.action === 'delete').map((i) => i.id);
    expect(deletes).toContain('dispatch-registered');
    expect(deletes).toContain('dispatch-receipt');
    expect(deletes).not.toContain('chat-unregistered');
    expect(existsSync(chat)).toBe(true);
  });

  it('清单条目带绝对路径和 task：带进条目，不再按名字找', () => {
    const { cfg } = fixture();
    const outside = join(cfg.home, '..', '外面', '会话乙');
    mkdirSync(outside, { recursive: true });
    fs.writeFileSync(
      cfg.registry,
      JSON.stringify({
        declared: {
          cli: 'codebuddy',
          cwd: '',
          at: '2026-01-01 00:00',
          paths: [outside],
          task: '返工继续用',
        },
      }),
    );

    const sessions = cleanup.collect(cfg, { readMarvis: () => ({ ok: true, convs: [] }) });
    const found = sessions.find((s) => s.id === 'declared');
    expect(found?.paths).toEqual([resolve(outside)]);
    expect(found?.task).toBe('返工继续用');
  });

  it('清单里的相对路径当没带：照旧按名字找', () => {
    const { cfg } = fixture();
    const named = join(cfg.home, '.codebuddy', 'tasks', 'sess-rel-1.json');
    writeFileSync(named, '{}\n');
    old(named);
    fs.writeFileSync(
      cfg.registry,
      JSON.stringify({
        'sess-rel': {
          cli: 'codebuddy',
          cwd: '',
          at: '2026-01-01 00:00',
          paths: ['相对/目录'],
        },
      }),
    );

    const sessions = cleanup.collect(cfg, { readMarvis: () => ({ ok: true, convs: [] }) });
    expect(sessions.find((s) => s.id === 'sess-rel')?.paths).toEqual([named]);
  });

  it('目录按里面最新文件算时间：目录旧、里面文件刚写就算在跑，留着', () => {
    const { cfg, register } = fixture();
    const dir = join(cfg.home, '.codebuddy', 'tasks', 'dir-live');
    mkdirSync(dir);
    writeFileSync(join(dir, 'piece.json'), '{}\n');
    old(dir);
    register('dir-live', 'codebuddy');

    const { sessions, items } = collectAndPlan(cfg);
    const found = sessions.find((s) => s.id === 'dir-live');
    expect(found?.status).toBe('在跑');
    expect(items.find((i) => i.id === 'dir-live')?.action).toBe('skip');
    expect(existsSync(dir)).toBe(true);
  });

  it('读不到会话时间的留着，标出时间读不到', () => {
    const { cfg, register } = fixture();
    const path = join(cfg.home, '.codebuddy', 'file-history', 'no-time.json');
    writeFileSync(path, '{}\n');
    old(path);
    register('no-time', 'codebuddy');

    // @types/node 把 statSync 标成只读，运行时 CJS 的 fs 对象可换；只对这一条路径抛错
    const mutableFs = fs as unknown as { statSync: typeof fs.statSync };
    const original = mutableFs.statSync;
    mutableFs.statSync = ((p: Parameters<typeof fs.statSync>[0], ...rest: unknown[]) => {
      if (String(p) === path) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      return (original as (...args: unknown[]) => ReturnType<typeof fs.statSync>)(p, ...rest);
    }) as typeof fs.statSync;
    try {
      const { sessions, items } = collectAndPlan(cfg);
      expect(sessions.find((s) => s.id === 'no-time')?.status).toBe('时间读不到');
      const picked = items.find((i) => i.id === 'no-time');
      expect(picked?.action).toBe('skip');
      expect(picked?.reason).toContain('时间读不到，留着');
      expect(existsSync(path)).toBe(true);
    } finally {
      mutableFs.statSync = original;
    }
  });
});

describe('清理辅助蜂群会话：一次清掉所有不在用的会话', () => {
  const now = Date.now();
  const base = (
    id: string,
    lastMs: number,
    extra: Record<string, unknown> = {},
  ): CleanupSession => ({
    id,
    cli: '风',
    paths: ['C:/临时/会话.jsonl'],
    bytes: 1,
    lastMs,
    status: '可清理',
    ...extra,
  });

  it('7 天内和交回不到 6 小时的风会话都照删，点名删和全部清一个口径', () => {
    const sessions = [base('sess-7d', now - 3 * 86400000), base('sess-6h', now - 2 * 3600000)];
    const all = new Map<string, unknown>([
      ['sess-6h', { atMs: now - 2 * 3600000, 等回答: false, 来源: '风' }],
    ]);

    const items = cleanup.plan(sessions, cleanOptions(), all, now);
    const byId = cleanup.plan(
      sessions,
      { ...cleanOptions(), ids: ['sess-7d', 'sess-6h'] },
      all,
      now,
    );

    expect(items.map((i) => [i.id, i.action])).toEqual([
      ['sess-7d', 'delete'],
      ['sess-6h', 'delete'],
    ]);
    expect(byId.every((i) => i.action === 'delete')).toBe(true);
  });

  it('15 分钟内动过的、待派接着用的、等回答不满 24 小时的留着并写明原因', () => {
    const sessions = [
      base('sess-run', now - 5 * 60000, { status: '在跑' }),
      base('sess-queue', now - 10 * 86400000, { queued: true, status: '在用' }),
      base('sess-ask', now - 10 * 86400000),
      base('sess-ask-old', now - 25 * 3600000),
    ];
    const all = new Map<string, unknown>([
      ['sess-ask', { atMs: now - 2 * 3600000, 等回答: true, 来源: '风' }],
      ['sess-ask-old', { atMs: now - 25 * 3600000, 等回答: true, 来源: '风' }],
    ]);

    const items = cleanup.plan(sessions, cleanOptions(), all, now);
    const byId = new Map(items.map((i) => [i.id, i]));

    expect(byId.get('sess-run')?.action).toBe('skip');
    expect(byId.get('sess-run')?.reason).toContain('最近 15 分钟有改动');
    expect(byId.get('sess-queue')?.action).toBe('skip');
    expect(byId.get('sess-queue')?.reason).toContain('接着用');
    expect(byId.get('sess-ask')?.action).toBe('skip');
    expect(byId.get('sess-ask')?.reason).toContain('等回答');
    expect(byId.get('sess-ask-old')?.action).toBe('delete');
    expect(byId.get('sess-ask-old')?.reason).toContain('24 小时');
  });

  it('Claude 会话由用户自己删，Marvis 在跑和读不到界面的不删', () => {
    const sessions = [
      { ...base('sess-claude', now - 10 * 86400000), cli: 'claude', status: '用户自己删' },
      { ...base('marvis-run', now - 10 * 86400000), cli: 'Marvis', marvis: true, status: '在跑' },
      {
        ...base('marvis-blind', now - 10 * 86400000),
        cli: 'Marvis',
        marvis: true,
        status: '读不到界面',
      },
    ];

    const items = cleanup.plan(sessions, cleanOptions(), new Map(), now);
    const byId = new Map(items.map((i) => [i.id, i]));

    expect(byId.get('sess-claude')?.action).toBe('skip');
    expect(byId.get('sess-claude')?.reason).toContain('用户自己删');
    expect(byId.get('marvis-run')?.action).toBe('skip');
    expect(byId.get('marvis-run')?.reason).toContain('还在跑');
    expect(byId.get('marvis-blind')?.action).toBe('skip');
    expect(byId.get('marvis-blind')?.reason).toContain('读不到');
  });
});

describe('清理辅助蜂群会话：Marvis 对话不再按最后时间留', () => {
  function marvisPlan(time?: number, withWorkspace = false) {
    const id = 'marvis-清理测试';
    const { cfg, register } = fixture();
    register(id, 'Marvis');
    if (withWorkspace) {
      const dir = join(cfg.marvisUserRoot, 'u1', 'workspace', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, '产物.txt'), '{}');
    }
    const conv: Record<string, unknown> = { key: id, status: 'completed' };
    if (time !== undefined) conv['time'] = time;
    const sessions = cleanup.collect(cfg, { readMarvis: () => ({ ok: true, convs: [conv] }) });
    const items = cleanup.plan(sessions, cleanOptions(), new Map(), Date.now());
    return { sessions, items, id };
  }

  it('假界面里刚做完的 Marvis 对话：不在用就照删', () => {
    const { sessions, items, id } = marvisPlan(Date.now());
    expect(sessions.find((s) => s.id === id)?.lastMs).toBeGreaterThan(0);
    const picked = items.find((i) => i.id === id);
    expect(picked?.action).toBe('delete');
    expect(picked?.reason).toBe('');
  });

  it('8 天前的 Marvis 对话照删', () => {
    const { sessions, items, id } = marvisPlan(Date.now() - 8 * 24 * 60 * 60 * 1000);
    expect(sessions.find((s) => s.id === id)?.status).toBe('可清理');
    expect(items.find((i) => i.id === id)?.action).toBe('delete');
  });

  it('侧栏和目录都拿不到时间的 Marvis 对话：留着并写原因', () => {
    const { sessions, items, id } = marvisPlan();
    const session = sessions.find((s) => s.id === id);
    expect(session?.lastMs).toBe(0);
    expect(session?.status).toBe('时间读不到');
    const picked = items.find((i) => i.id === id);
    expect(picked?.action).toBe('skip');
    expect(picked?.reason).toContain('拿不到');
  });

  it('侧栏没给时间时用工作目录文件时间判断，刚做完的也照删', () => {
    const id = 'marvis-按目录时间';
    const { cfg, register } = fixture();
    register(id, 'Marvis');
    const dir = join(cfg.marvisUserRoot, 'u1', 'workspace', id);
    mkdirSync(dir, { recursive: true });
    const work = join(dir, '产物.txt');
    writeFileSync(work, '{}\n');
    const conv = { key: id, status: 'completed' };
    const runPlan = () => {
      const sessions = cleanup.collect(cfg, { readMarvis: () => ({ ok: true, convs: [conv] }) });
      return {
        sessions,
        items: cleanup.plan(sessions, cleanOptions(), new Map(), Date.now()),
      };
    };

    const fresh = runPlan();
    expect(fresh.sessions.find((s) => s.id === id)?.lastMs).toBeGreaterThan(0);
    expect(fresh.items.find((i) => i.id === id)?.action).toBe('delete');

    old(work, 8);
    const aged = runPlan();
    expect(aged.items.find((i) => i.id === id)?.action).toBe('delete');
  });
});

describe('清理辅助蜂群会话：部分失败与同时只跑一份', () => {
  function batchFixture() {
    const { cfg, register } = fixture();
    const history = join(cfg.home, '.codebuddy', 'file-history');
    writeFileSync(join(history, 'aaa-first.json'), '{}\n');
    old(join(history, 'aaa-first.json'));
    const second: string[] = [];
    for (let i = 0; i < 250; i += 1) {
      const p = join(history, 'bbb-second-' + i + '.json');
      writeFileSync(p, '{}\n');
      old(p);
      second.push(p);
    }
    register('aaa-first', 'codebuddy');
    register('bbb-second', 'codebuddy');
    return { cfg, second };
  }

  const runOptions = () => ({
    ids: [] as string[],
    list: false,
    clean: true,
    dryRun: false,
    json: false,
    force: false,
  });

  it('第 2 批失败：第 1 批从登记表移除、没删的留着，输出列出失败路径并说明只做完一部分', () => {
    const { cfg, second } = batchFixture();
    const outLines: string[] = [];
    let batch = 0;
    const deps = {
      recycleBatch: (paths: string[]) => {
        batch += 1;
        return paths.map((p) => ({
          path: p,
          outcome: batch === 1 ? 'deleted' : 'failed',
          reason: batch === 1 ? '' : '假回收站拒绝删除',
        }));
      },
    };
    const res = cleanup.run(cfg, runOptions(), (line) => outLines.push(line), deps);

    expect(batch).toBeGreaterThan(1);
    expect(res.deletedIds).toContain('aaa-first');
    expect(res.deletedIds).not.toContain('bbb-second');
    expect(res.partial).toBe(true);
    expect((res.failedPaths ?? []).every((p) => String(p).includes('bbb-second-'))).toBe(true);
    expect((res.failedPaths ?? []).length).toBeGreaterThan(0);
    const registry = JSON.parse(fs.readFileSync(cfg.registry, 'utf8')) as Record<string, unknown>;
    expect(registry['aaa-first']).toBeUndefined();
    expect(registry['bbb-second']).toBeDefined();
    const output = outLines.join('\n');
    expect(output).toContain(second[249]);
    expect(output).toContain('只做完一部分');
  });

  it('两次 run() 同时发：占着锁的那份在跑，另一份直接回「正在清理」', () => {
    const { cfg } = batchFixture();
    const holder: { inner: RunResult | null } = { inner: null };
    const deps = {
      recycle: () => {
        holder.inner ??= cleanup.run(cfg, runOptions(), () => undefined, {});
        return [];
      },
    };
    const outer = cleanup.run(cfg, runOptions(), () => undefined, deps);

    expect(holder.inner).not.toBeNull();
    expect(holder.inner?.busy).toBe(true);
    expect(String(holder.inner?.message ?? '')).toContain('正在清理');
    expect(outer.busy).toBeFalsy();
    expect(existsSync(cfg.lockFile)).toBe(false);
  });
});
