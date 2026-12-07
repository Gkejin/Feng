import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const requireCjs = createRequire(import.meta.url);
const SCRIPT_PATH = '../../plugins/session-cleanup/scripts/清理辅助蜂群会话.cjs';
const SERVER_PATH = '../../plugins/session-cleanup/server/index.mjs';

interface CleanupCfg {
  home: string;
  fengDir: string;
  registry: string;
  lockFile: string;
  queueFile: string;
  receiptRoot: string;
  ledgerRoot: string;
  tempDir: string;
  marvisUserRoot: string;
  trash: string;
}

interface RecordPayload {
  sessionId: string;
  cli: string;
  cwd: string;
  at: number;
  task: string;
  groupSessionId: string;
  paths?: string[];
}

interface CleanupModule {
  register(cfg: CleanupCfg, payload: RecordPayload): Record<string, unknown>;
}

const cleanup = requireCjs(SCRIPT_PATH) as CleanupModule;

const { DISPATCH_SESSION_RECORD_EVENT, default: applySessionCleanup } = (await import(
  SERVER_PATH
)) as unknown as {
  DISPATCH_SESSION_RECORD_EVENT: string;
  default: (ctx: unknown, resources: unknown, dependencies: { executor: unknown }) => void;
};

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'session-cleanup-register-'));
  roots.push(root);
  const cfg: CleanupCfg = {
    home: join(root, 'home'),
    fengDir: join(root, '风', 'sessions'),
    registry: join(root, 'registry.json'),
    lockFile: join(root, 'clean.lock'),
    queueFile: join(root, 'queue.json'),
    receiptRoot: join(root, 'receipts'),
    ledgerRoot: join(root, 'ledger'),
    tempDir: join(root, 'temp'),
    marvisUserRoot: join(root, 'marvis'),
    trash: join(root, 'trash'),
  };
  mkdirSync(cfg.fengDir, { recursive: true });
  writeFileSync(cfg.registry, '{}');
  writeFileSync(cfg.queueFile, '[]');
  return { root, cfg };
}

function registryOf(cfg: CleanupCfg): Record<string, Record<string, unknown>> {
  return JSON.parse(readFileSync(cfg.registry, 'utf8')) as Record<string, Record<string, unknown>>;
}

function hashed(id: string): string {
  return 'h-' + createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 40);
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('清理辅助蜂群会话：--register 登记派活会话', () => {
  it('风的条目记进清单，paths 指风会话目录下的会话号.jsonl', () => {
    const { cfg } = fixture();
    cleanup.register(cfg, {
      sessionId: 'sess-feng-1',
      cli: 'feng',
      cwd: 'D:/work',
      at: 1_700_000_000_000,
      task: 't-1',
      groupSessionId: 'group-1',
    });

    expect(registryOf(cfg)['sess-feng-1']).toEqual({
      cli: 'feng',
      cwd: 'D:/work',
      at: 1_700_000_000_000,
      task: 't-1',
      groupSessionId: 'group-1',
      paths: [join(cfg.fengDir, 'sess-feng-1.jsonl')],
    });
  });

  it('不安全的会话号按 fengSessionFile 口径换成 h-<sha 前 40 位>', () => {
    const { cfg } = fixture();
    const unsafe = '群会话/一：危险*号';
    cleanup.register(cfg, {
      sessionId: unsafe,
      cli: 'feng',
      cwd: '',
      at: 1,
      task: '',
      groupSessionId: 'group-1',
    });

    expect(registryOf(cfg)[unsafe]?.['paths']).toEqual([
      join(cfg.fengDir, hashed(unsafe) + '.jsonl'),
    ]);
  });

  it('Antigravity 和 Marvis 的条目不写 paths', () => {
    const { cfg } = fixture();
    for (const cli of ['antigravity', 'marvis']) {
      cleanup.register(cfg, {
        sessionId: 'sess-' + cli,
        cli,
        cwd: '/work',
        at: 2,
        task: 't-2',
        groupSessionId: 'group-2',
      });
    }

    expect(registryOf(cfg)['sess-antigravity']).toEqual({
      cli: 'antigravity',
      cwd: '/work',
      at: 2,
      task: 't-2',
      groupSessionId: 'group-2',
    });
    expect(Object.keys(registryOf(cfg)['sess-marvis'] ?? {})).not.toContain('paths');
  });

  it('同号再记只补没有的字段，已有值不被覆盖', () => {
    const { cfg } = fixture();
    cleanup.register(cfg, {
      sessionId: 'same-1',
      cli: 'feng',
      cwd: 'D:/old',
      at: 1,
      task: '',
      groupSessionId: 'group-old',
    });
    cleanup.register(cfg, {
      sessionId: 'same-1',
      cli: 'feng',
      cwd: 'D:/new',
      at: 2,
      task: 't-new',
      groupSessionId: 'group-new',
    });

    expect(registryOf(cfg)['same-1']).toEqual({
      cli: 'feng',
      cwd: 'D:/old',
      at: 1,
      task: 't-new',
      groupSessionId: 'group-old',
      paths: [join(cfg.fengDir, 'same-1.jsonl')],
    });
    expect(Object.keys(registryOf(cfg))).toEqual(['same-1']);
  });
});

describe('辅助蜂群会话清理插件：订阅派活开会话事件', () => {
  it('两条会话同时开：都排进同一条队列写进清单，卸下插件后不再订阅', async () => {
    const { root, cfg } = fixture();
    const listeners = new Map<string, Set<(payload: Record<string, unknown>) => unknown>>();
    const cleanups: (() => void)[] = [];
    const calls: string[][] = [];
    const ctx = {
      fs() {
        return {
          exists: () => Promise.resolve(false),
          readText: () => Promise.resolve(JSON.stringify({ script: SCRIPT_PATH })),
        };
      },
      on(event: string, listener: (payload: Record<string, unknown>) => unknown) {
        const set = listeners.get(event) ?? new Set();
        set.add(listener);
        listeners.set(event, set);
        return () => {
          set.delete(listener);
        };
      },
      emit() {
        // 登记会话只写清单，不发状态事件；这里不收。
      },
      effect(run: () => (() => void) | void) {
        const stop = run();
        if (typeof stop === 'function') cleanups.push(stop);
        return () => undefined;
      },
    };
    const executor = (_program: string, args: string[]) => {
      calls.push([...args]);
      const raw = args[args.indexOf('--register') + 1];
      if (typeof raw !== 'string') throw new Error('没带 --register 参数');
      const payload = JSON.parse(raw) as RecordPayload;
      // 假执行器用脚本的真实登记逻辑写清单；慢一拍，专门撞并发。
      return new Promise((resolve) =>
        setTimeout(() => {
          cleanup.register(cfg, payload);
          resolve({ stdout: '', stderr: '', exitCode: 0, timedOut: false });
        }, 5),
      );
    };
    applySessionCleanup(
      ctx,
      { dataDir: join(root, 'data'), pluginDir: join(root, 'plugin') },
      { executor },
    );
    const handlers = listeners.get(DISPATCH_SESSION_RECORD_EVENT);
    expect(handlers?.size).toBe(1);

    const event = (sessionId: string, cli: string) => ({
      type: DISPATCH_SESSION_RECORD_EVENT,
      pluginId: 'dispatch',
      memberId: cli,
      sessionId,
      groupSessionId: 'group-x',
      taskId: 'task-x',
      cwd: '/work',
      at: 1_700_000_000_000,
    });
    const pending = [...handlers!].map((handler) =>
      Promise.all([handler(event('sess-a', 'feng')), handler(event('sess-b', 'antigravity'))]),
    );
    await Promise.all(pending);

    expect(calls).toHaveLength(2);
    expect(Object.keys(registryOf(cfg)).sort()).toEqual(['sess-a', 'sess-b']);
    expect(registryOf(cfg)['sess-a']?.['paths']).toEqual([join(cfg.fengDir, 'sess-a.jsonl')]);
    expect(Object.keys(registryOf(cfg)['sess-b'] ?? {})).not.toContain('paths');

    for (const stop of cleanups.splice(0).reverse()) stop();
    expect(listeners.get(DISPATCH_SESSION_RECORD_EVENT)?.size ?? 0).toBe(0);
  });
});
