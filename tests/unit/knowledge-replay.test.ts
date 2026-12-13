import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

interface ReplayEntry {
  time: string;
  question: string;
  filters: Record<string, unknown>;
  limit: number;
}
interface ReplayResult {
  question: string;
  filters: Record<string, unknown>;
  hits: number;
  sources: string[];
  literalMs: number;
  literalTimedOut: boolean;
  graphMs: number;
  graphTimedOut: boolean;
  timedOut: boolean;
}
interface Summary {
  total: number;
  zero: number;
  zeroRatio: number;
  withDir: number;
  dirZero: number;
  dirZeroRatio: number;
  literalMedian: number;
  literalMax: number;
  graphMedian: number;
  graphMax: number;
  timedOut: number;
}
interface ReplayModule {
  collectReplayEntries(dataDir: string, options?: { since?: string }): ReplayEntry[];
  summarize(results: ReplayResult[]): Summary;
  replayOne(
    entry: ReplayEntry,
    deps: {
      literalSearch: (q: string, f: unknown, limit: number) => Promise<{ passages: unknown[] }>;
      filterPassages?: (passages: unknown[], filters: unknown) => unknown[];
      graphSearch?: (q: string, f: unknown, limit: number) => Promise<{ passages: unknown[] }>;
    },
    options?: { literalTimeoutMs?: number; graphTimeoutMs?: number; useModel?: boolean },
  ): Promise<ReplayResult>;
  hasDirFilter(filters: unknown): boolean;
}

const url = new URL('../../scripts/knowledge-replay.mjs', import.meta.url).href;
const mod = (await import(url)) as ReplayModule;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dataDirOf(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-knowledge-replay-'));
  made.push(dir);
  return dir;
}

function writeLog(root: string, parts: string[], rows: unknown[]): void {
  const file = join(root, ...parts);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8');
}

function passage(path: string): Record<string, unknown> {
  return { path, startLine: 1, endLine: 4, text: '命中段落' };
}

describe('回放评测读日志', () => {
  it('两份日志一起读，按日期过滤，同一问句加同一筛选只留最早一条', () => {
    const root = dataDirOf();
    writeLog(
      root,
      ['设置', '插件数据', 'knowledge', '知识日志', '调用.jsonl'],
      [
        { time: '2026-12-07T10:00:00Z', question: '旧问题', filters: {}, limit: 5 },
        {
          time: '2026-12-08T16:00:00Z',
          question: '同一句',
          filters: { dir: 'docs/机制' },
          limit: 3,
        },
        {
          time: '2026-12-09T10:00:00Z',
          question: '同一句',
          filters: { dir: 'docs/机制' },
          limit: 5,
        },
        { time: '2026-12-10T10:00:00Z', question: '另一句', filters: {}, limit: 3 },
      ],
    );
    writeLog(
      root,
      ['知识日志', '调用.jsonl'],
      [
        { time: '2026-12-10T01:00:00Z', question: '离线句', filters: {}, limit: 5 },
        {
          time: '2026-12-10T02:00:00Z',
          question: '同一句',
          filters: { dir: 'docs/机制' },
          limit: 3,
        },
        { time: '坏行', question: '', filters: {} },
      ],
    );
    const entries = mod.collectReplayEntries(root);
    expect(entries.map((e) => e.question)).toEqual(['同一句', '另一句', '离线句']);
    expect(entries[0]?.limit).toBe(3);
    expect(entries[0]?.filters).toEqual({ dir: 'docs/机制' });
  });

  it('同一问句不同筛选算两句，筛选斜杠和末尾斜杠归一化后仍算同一句', () => {
    const root = dataDirOf();
    writeLog(
      root,
      ['设置', '插件数据', 'knowledge', '知识日志', '调用.jsonl'],
      [
        {
          time: '2026-12-08T10:00:00Z',
          question: '派活卡',
          filters: { dir: 'docs/机制' },
          limit: 3,
        },
        { time: '2026-12-08T11:00:00Z', question: '派活卡', filters: { dir: '项目/风' }, limit: 3 },
        {
          time: '2026-12-08T12:00:00Z',
          question: '派活卡',
          filters: { dir: 'docs\\机制\\' },
          limit: 3,
        },
      ],
    );
    const entries = mod.collectReplayEntries(root);
    expect(entries).toHaveLength(2);
    expect(entries[1]?.filters).toEqual({ dir: '项目/风' });
  });
});

describe('回放评测重放一句', () => {
  it('带目录/标题/标签筛选时只按索引结果筛，不扫图，命中数和出处看得见', async () => {
    const graphCalls: string[] = [];
    const filtered: { path: string; filters: unknown }[] = [];
    const result = await mod.replayOne(
      {
        time: '',
        question: '派活卡怎么写',
        filters: { dir: 'docs/机制', heading: '派活', tags: ['机制'] },
        limit: 5,
      },
      {
        literalSearch: () =>
          Promise.resolve({
            passages: [
              { ...passage('docs/机制/甲.md'), titlePath: ['派活', '机制'], tags: ['机制'] },
              { ...passage('别的/乙.md'), titlePath: ['派活'], tags: ['机制'] },
              { ...passage('docs/机制/丙.md'), titlePath: ['机制'], tags: ['机制'] },
            ],
          }),
        filterPassages: (passages, filters) => {
          filtered.push({ path: String((passages as { path: string }[])[0]?.path), filters });
          return (passages as Record<string, unknown>[]).filter(
            (item) =>
              String(item['path']).startsWith('docs/机制/') &&
              Array.isArray(item['titlePath']) &&
              (item['titlePath'] as string[]).includes('派活'),
          );
        },
        graphSearch: () => {
          graphCalls.push('called');
          return Promise.resolve({ passages: [passage('docs/机制/丁.md')] });
        },
      },
      { literalTimeoutMs: 1000, graphTimeoutMs: 1000 },
    );
    expect(result.hits).toBe(1);
    expect(result.sources).toEqual(['docs/机制/甲.md:1-4']);
    expect(result.graphMs).toBe(0);
    expect(graphCalls).toEqual([]);
    expect(filtered).toEqual([
      { path: 'docs/机制/甲.md', filters: { dir: 'docs/机制', heading: '派活', tags: ['机制'] } },
    ]);
    expect(mod.hasDirFilter(result.filters)).toBe(true);
  });

  it('字面有命中且无筛选时不扫图；字面一步卡住会记超时并按 0 命中算', async () => {
    const noGraph: string[] = [];
    const noFilter = await mod.replayOne(
      { time: '', question: '风怎么更新', filters: {}, limit: 3 },
      {
        literalSearch: () => Promise.resolve({ passages: [passage('记忆/更新.md')] }),
        graphSearch: () => {
          noGraph.push('called');
          return Promise.resolve({ passages: [] });
        },
      },
      { literalTimeoutMs: 1000, graphTimeoutMs: 1000 },
    );
    expect(noFilter.hits).toBe(1);
    expect(noGraph).toEqual([]);

    const hung = await mod.replayOne(
      { time: '', question: '卡住的问题', filters: {}, limit: 3 },
      {
        literalSearch: () => new Promise<{ passages: unknown[] }>(() => undefined),
        graphSearch: () => Promise.resolve({ passages: [] }),
      },
      { literalTimeoutMs: 20, graphTimeoutMs: 20 },
    );
    expect(hung.literalTimedOut).toBe(true);
    expect(hung.timedOut).toBe(true);
    expect(hung.hits).toBe(0);
  });
});

describe('回放评测汇总', () => {
  it('0 命中比例、带目录 0 命中比例、用时中位数和最长据此算得出来', () => {
    const rows = [
      { hits: 0, filters: {}, literalMs: 100, graphMs: 0, timedOut: false },
      { hits: 2, filters: {}, literalMs: 300, graphMs: 0, timedOut: false },
      { hits: 0, filters: { dir: 'docs/机制' }, literalMs: 500, graphMs: 1000, timedOut: true },
      { hits: 1, filters: { dir: 'docs/机制' }, literalMs: 700, graphMs: 2000, timedOut: false },
    ] as ReplayResult[];
    const summary = mod.summarize(rows);
    expect(summary.total).toBe(4);
    expect(summary.zero).toBe(2);
    expect(summary.zeroRatio).toBe(0.5);
    expect(summary.withDir).toBe(2);
    expect(summary.dirZero).toBe(1);
    expect(summary.dirZeroRatio).toBe(0.5);
    expect(summary.literalMedian).toBe(400);
    expect(summary.literalMax).toBe(700);
    expect(summary.graphMedian).toBe(1500);
    expect(summary.graphMax).toBe(2000);
    expect(summary.timedOut).toBe(1);
  });
});
