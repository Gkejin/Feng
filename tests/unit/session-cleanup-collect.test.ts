import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const requireCjs = createRequire(import.meta.url);

interface CleanupSession {
  id: string;
  cli: string;
  paths: string[];
  bytes: number;
  lastMs: number;
  status: string;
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
  交回后分钟: number;
}

interface CleanupModule {
  collect(cfg: CleanupCfg, deps?: Record<string, unknown>): CleanupSession[];
  plan(
    sessions: CleanupSession[],
    options: PlanOptions,
    handbacks?: Map<string, unknown>,
    allHandbacks?: Map<string, unknown>,
    now?: number,
  ): CleanupPlanItem[];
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
  交回后分钟: 0,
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
  return { sessions, items: cleanup.plan(sessions, options, new Map(), new Map(), Date.now()) };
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
