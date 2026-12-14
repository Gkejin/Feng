import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTempDirSync } from './helpers/remove-temp-dir';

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
  skipTemp?: boolean;
}
interface CleanupModule {
  collect(
    cfg: CleanupCfg,
    deps?: Record<string, unknown>,
  ): {
    id: string;
    cli: string;
    paths: string[];
    bytes: number;
    status: string;
    task?: string;
  }[];
  run(
    cfg: CleanupCfg,
    options: Record<string, unknown>,
    out: (line: string) => void,
    deps?: Record<string, unknown>,
  ): {
    items: { id: string; action: string; paths: string[] }[];
    temp: { name: string }[];
  };
}
const cleanup = requireCjs(
  '../../plugins/session-cleanup/scripts/清理辅助蜂群会话.cjs',
) as CleanupModule;
const runOptions = {
  ids: [] as string[],
  list: false,
  json: true,
  force: false,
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
  return {
    root,
    cfg,
    register: (id: string, extra: Record<string, unknown>) => {
      registry[id] = {
        cli: 'codebuddy',
        cwd: '',
        at: '2026-01-01 00:00',
        ...extra,
      };
      writeFileSync(cfg.registry, JSON.stringify(registry));
    },
  };
}
function old(path: string): void {
  const at = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  utimesSync(path, at, at);
}
function deps(): Record<string, unknown> {
  return { readMarvis: () => ({ ok: true, convs: [] }) };
}
afterEach(() => {
  while (roots.length) removeTempDirSync(roots.pop()!);
});

describe('清理辅助蜂群会话：计划里带清单的绝对路径', () => {
  it('条目带 fengDir 外的 paths：列得出、计划带原路径、脚本不删', () => {
    const { root, cfg, register } = fixture();
    const outside = join(root, '外面', '会话甲');
    mkdirSync(outside, { recursive: true });
    const file = join(outside, '产物.json');
    writeFileSync(file, '{}');
    old(file);
    register('会话-带路径', { paths: [outside], task: '清掉这个' });
    const sessions = cleanup.collect(cfg, deps());
    expect(sessions.find((s) => s.id === '会话-带路径')?.paths).toEqual([outside]);
    const lines: string[] = [];
    const res = cleanup.run(cfg, runOptions, (line) => lines.push(line), deps());
    expect(res.items.find((i) => i.id === '会话-带路径')?.action).toBe('delete');
    expect(res.items.find((i) => i.id === '会话-带路径')?.paths).toEqual([outside]);
    expect(existsSync(file)).toBe(true);
  });

  it('Antigravity 条目：计划带 conversations 与 brain 两条路径，不调命令行', () => {
    const { cfg, register } = fixture();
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
    expect(cleanup.collect(cfg, deps()).find((s) => s.id === id)?.paths).toEqual([db, brain]);
    const res = cleanup.run(cfg, runOptions, () => undefined, deps());
    expect(res.items.find((i) => i.id === id)?.paths).toEqual([db, brain]);
    expect(fs.existsSync(db)).toBe(true);
    expect(fs.existsSync(brain)).toBe(true);
  });

  it('没带 paths 的老条目照旧按名字找，并进计划', () => {
    const { cfg, register } = fixture();
    const legacy = join(cfg.home, '.codebuddy', 'tasks', 'sess-legacy-1.json');
    writeFileSync(legacy, '{}');
    old(legacy);
    register('sess-legacy', {});
    const sessions = cleanup.collect(cfg, deps());
    expect(sessions.find((s) => s.id === 'sess-legacy')?.paths).toEqual([legacy]);
    const res = cleanup.run(cfg, runOptions, () => undefined, deps());
    expect(res.items.find((i) => i.id === 'sess-legacy')?.action).toBe('delete');
    expect(existsSync(legacy)).toBe(true);
  });

  it('目录联接/符号链接不跟进内部统计大小，skipTemp 时 --list 跳过扫描临时目录', () => {
    const { root, cfg, register } = fixture();
    const target = join(root, 'linked-big');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'big.bin'), Buffer.alloc(4096, 1));
    const outside = join(root, '外面', '带联接会话');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'small.txt'), 'ok');
    symlinkSync(target, join(outside, 'node_modules'), 'junction');
    old(outside);
    register('sess-link', { paths: [outside] });

    const entry = cleanup.collect(cfg, deps()).find((s) => s.id === 'sess-link');
    expect(entry?.bytes).toBe(2);

    const tempHitDir = join(cfg.tempDir, 'feng-linked-tmp');
    mkdirSync(tempHitDir, { recursive: true });
    symlinkSync(target, join(tempHitDir, 'node_modules'), 'junction');
    old(tempHitDir);

    const withTemp = cleanup.run(
      cfg,
      { ids: [], list: true, json: true, force: false },
      () => undefined,
      deps(),
    );
    expect(withTemp.temp.some((item) => item.name === 'feng-linked-tmp')).toBe(true);

    const withoutTemp = cleanup.run(
      { ...cfg, skipTemp: true },
      { ids: [], list: true, json: true, force: false },
      () => undefined,
      deps(),
    );
    expect(withoutTemp.temp).toEqual([]);
  });
});
