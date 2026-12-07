import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const requireCjs = createRequire(import.meta.url);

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

interface CleanupSession {
  id: string;
  cli: string;
  paths: string[];
  status: string;
  task?: string;
}

interface RunResult {
  deletedIds: string[];
  failedPaths?: string[];
  partial?: boolean;
}

interface CleanupModule {
  collect(cfg: CleanupCfg, deps?: Record<string, unknown>): CleanupSession[];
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

const runOptions = {
  ids: [] as string[],
  list: false,
  clean: true,
  force: false,
  dryRun: false,
  json: false,
  交回后分钟: 0,
};

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'session-cleanup-paths-'));
  roots.push(root);
  const cfg: CleanupCfg = {
    home: join(root, 'home'),
    fengDir: join(root, '风', 'sessions'),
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
    cfg.ledgerRoot,
    cfg.receiptRoot,
    cfg.tempDir,
    join(cfg.home, '.codebuddy', 'tasks'),
    join(cfg.home, '.codebuddy', 'file-history'),
    join(cfg.home, '.gemini', 'antigravity-cli', 'conversations'),
    join(cfg.home, '.gemini', 'antigravity-cli', 'brain'),
  ])
    mkdirSync(dir, { recursive: true });
  writeFileSync(cfg.registry, '{}');
  writeFileSync(cfg.queueFile, '[]');
  const registry = JSON.parse(readFileSync(cfg.registry, 'utf8')) as Record<string, unknown>;
  const register = (id: string, extra: Record<string, unknown>) => {
    registry[id] = { cli: 'codebuddy', cwd: '', at: '2026-01-01 00:00', ...extra };
    writeFileSync(cfg.registry, JSON.stringify(registry));
  };
  // 假回收站：真把路径挪进临时目录里的“回收站”，回执按 applyItem 的格式给。
  const fakeRecycle = () => ({
    recycleBatch: (paths: string[]) => {
      let n = 0;
      return paths.map((p) => {
        if (!existsSync(p)) return { path: p, outcome: 'absent', reason: '' };
        mkdirSync(cfg.trash, { recursive: true });
        const dest = join(cfg.trash, basename(p) + '-回收' + ++n);
        renameSync(p, dest);
        return { path: p, outcome: 'deleted', reason: '' };
      });
    },
  });
  return { root, cfg, register, fakeRecycle };
}

function old(path: string): void {
  const at = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  utimesSync(path, at, at);
}

function noMarvis(): Record<string, unknown> {
  return { readMarvis: () => ({ ok: true, convs: [] }) };
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('清理辅助蜂群会话：清单自带的绝对路径', () => {
  it('条目带 fengDir 外的 paths 和 task：列得出、照 paths 删得掉', () => {
    const { root, cfg, register, fakeRecycle } = fixture();
    const outside = join(root, '外面', '会话甲');
    mkdirSync(outside, { recursive: true });
    const file = join(outside, '产物.json');
    writeFileSync(file, '{}');
    old(file);
    register('会话-带路径', { paths: [outside], task: '清掉这个' });

    const deps = { ...noMarvis(), ...fakeRecycle() };
    const sessions = cleanup.collect(cfg, deps);
    const found = sessions.find((s) => s.id === '会话-带路径');
    expect(found?.paths).toEqual([outside]);
    expect(found?.task).toBe('清掉这个');
    expect(found?.status).toBe('可清理');

    const res = cleanup.run(cfg, runOptions, () => undefined, deps);
    expect(res.deletedIds).toContain('会话-带路径');
    expect(existsSync(outside)).toBe(false);
    expect(fs.readdirSync(cfg.trash).some((n) => n.startsWith('会话甲-回收'))).toBe(true);
    const registry = JSON.parse(readFileSync(cfg.registry, 'utf8')) as Record<string, unknown>;
    expect(registry['会话-带路径']).toBeUndefined();
  });

  it('Antigravity 条目：一批调 agy conversations clean --yes <号>，剩下的 brain 目录进回收站', () => {
    const { root, cfg, register, fakeRecycle } = fixture();
    const id = 'agy-旧会话';
    const db = join(cfg.home, '.gemini', 'antigravity-cli', 'conversations', id + '.db');
    const brain = join(cfg.home, '.gemini', 'antigravity-cli', 'brain', id);
    writeFileSync(db, '{}');
    old(db);
    mkdirSync(join(brain, '脑图'), { recursive: true });
    const note = join(brain, '脑图', '笔记.txt');
    writeFileSync(note, 'x');
    old(note);
    register(id, { cli: 'Antigravity' });

    const sessions = cleanup.collect(cfg, noMarvis());
    expect(sessions.find((s) => s.id === id)?.paths).toEqual([db, brain]);

    // 假的 agy：只把收到的参数写进临时文件，不碰真的家目录和回收站。
    const log = join(root, 'agy-args.jsonl');
    const agy = join(root, '假agy.cjs');
    writeFileSync(
      agy,
      [
        "'use strict';",
        "const fs = require('node:fs');",
        `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
      ].join('\n'),
    );
    const previous = process.env['PAI_CLEAN_AGY'];
    process.env['PAI_CLEAN_AGY'] = agy;
    try {
      const res = cleanup.run(cfg, runOptions, () => undefined, fakeRecycle());
      expect(res.deletedIds).toContain(id);
      const calls = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[]);
      expect(calls).toEqual([['conversations', 'clean', '--yes', id]]);
      expect(existsSync(db)).toBe(false);
      expect(existsSync(brain)).toBe(false);
      expect(fs.readdirSync(cfg.trash).some((n) => n.startsWith(id + '-回收'))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env['PAI_CLEAN_AGY'];
      else process.env['PAI_CLEAN_AGY'] = previous;
    }
  });

  it('没带 paths 的老条目照旧按名字找并删掉', () => {
    const { cfg, register, fakeRecycle } = fixture();
    const legacy = join(cfg.home, '.codebuddy', 'tasks', 'sess-legacy-1.json');
    writeFileSync(legacy, '{}');
    old(legacy);
    register('sess-legacy', {});

    const deps = { ...noMarvis(), ...fakeRecycle() };
    const sessions = cleanup.collect(cfg, deps);
    expect(sessions.find((s) => s.id === 'sess-legacy')?.paths).toEqual([legacy]);

    const res = cleanup.run(cfg, runOptions, () => undefined, deps);
    expect(res.deletedIds).toContain('sess-legacy');
    expect(existsSync(legacy)).toBe(false);
    expect(fs.readdirSync(cfg.trash).some((n) => n.startsWith('sess-legacy-1.json-回收'))).toBe(
      true,
    );
  });
});
