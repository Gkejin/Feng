import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { openStore } from '../../packages/store/src/index';
import {
  formatDayStat,
  parseKnowledgeLogLine,
  readKnowledgeLog,
  summarizeKnowledgeLog,
} from '../../scripts/knowledge-stats.mjs';
import type { KnowledgeLogEntry } from '../../scripts/knowledge-stats.d.mts';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDataDir(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  made.push(root);
  return root;
}

/** 造一份真设置库，写入 knowledge.directory。 */
function settingsWithDirectory(root: string, directory: string): void {
  const settings = join(root, '设置');
  mkdirSync(settings, { recursive: true });
  const store = openStore(join(settings, 'settings.db'), migrationsDir);
  try {
    store.db
      .prepare(
        'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
      )
      .run('knowledge.directory', JSON.stringify(directory), 'test', Date.now());
  } finally {
    store.close();
  }
}

/** 一份带「对齐」的笔记，供离线直查搜。 */
function notes(root: string): string {
  const dir = join(root, '资料');
  mkdirSync(join(dir, '记忆'), { recursive: true });
  writeFileSync(
    join(dir, '记忆', '界面.md'),
    '# 界面对齐\n\n中文双字「对齐」要照规矩来。\n',
    'utf8',
  );
  return dir;
}

const directUrl = new URL('../../plugins/dispatch/mcp/knowledge-direct.mjs', import.meta.url).href;
const { createKnowledgeDirectBridge } = (await import(directUrl)) as unknown as {
  createKnowledgeDirectBridge: (options: { dataDir: string; indexFile?: string }) => {
    sendCommand: (command: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
};

const indexUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const { default: applyKnowledgePlugin } = (await import(indexUrl)) as unknown as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

interface KnowledgeService {
  mcp: (command: Record<string, unknown>) => Promise<unknown>;
}

interface AppliedPlugin extends KnowledgeService {
  dispose: () => void;
}

/** 用假 ctx / resources 起在线插件：fs 走基座能力，设置给知识目录。 */
function applyPlugin(
  knowledgeDir: string,
  dataDir: string,
  ctxOverrides: Record<string, unknown> = {},
): AppliedPlugin {
  const caps = createPluginCapabilities('knowledge', { pluginDir: dataDir, dataDir });
  const provided = new Map<string, unknown>();
  const ctx = {
    fs: (scope?: { readonlyAllow?: string[] }) => caps.fs(scope ?? {}),
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': {
      all: () => Promise.resolve({ values: { 'knowledge.directory': knowledgeDir } }),
    },
    'butler:secret': {
      reveal: () => Promise.resolve({ ok: true, plaintext: 'fake-key' }),
    },
    'model-services:service': {
      list: () =>
        Promise.resolve({
          services: [],
          problems: [],
          keys: {},
          butlerModel: '',
          fengModel: '',
          knowledgeModel: '',
        }),
    },
    ...ctxOverrides,
  };
  // 预建真索引：搜索走 SQLite 索引，不等扫描图；笔记在临时目录，默认范围收不到。
  const indexFile = join(dataDir, '缓存', '知识库', 'knowledge.sqlite');
  建立索引({
    数据库路径: indexFile,
    配置: {
      索引范围: [{ 名称: '资料', 根目录: knowledgeDir, 遍历: '递归' }],
      排除目录名: [],
      文件扩展名: ['.md'],
      单块最多字数: 800,
      嵌入模型: '',
    },
  });
  const resources = {
    dataDir,
    knowledgeIndexFile: indexFile,
    provide(name: string, value: unknown) {
      provided.set(name, value);
      return {
        dispose: () => {
          provided.delete(name);
        },
      };
    },
  };
  const dispose = applyKnowledgePlugin(ctx, resources);
  const service = provided.get('service') as KnowledgeService;
  return {
    mcp: service.mcp,
    dispose: () => dispose(),
  };
}

/** 直查按数据文件夹算插件数据目录：设置/插件数据/knowledge。 */
function pluginDataOf(root: string): string {
  return join(root, '设置', '插件数据', 'knowledge');
}

/** 读插件数据目录里那份调用日志，解析成行。 */
function logLines(root: string): KnowledgeLogEntry[] {
  const text = readFileSync(join(root, '知识日志', '调用.jsonl'), 'utf8').trim();
  return text.split('\n').map((line) => JSON.parse(line) as KnowledgeLogEntry);
}

const SECRET = ['sk', 'ant', 'api03', 'w'.repeat(40)].join('-');

describe('离线直查写搜索日志', () => {
  it('每次搜索写一行，记全时间、谁、问题、limit、命中数、模式、命中文件', async () => {
    const root = tempDataDir('feng-knowledge-log-');
    const directory = notes(root);
    settingsWithDirectory(root, directory);
    const bridge = createKnowledgeDirectBridge({
      dataDir: root,
      indexFile: join(root, '索引', 'knowledge.sqlite'),
    });
    await bridge.sendCommand({ type: 'knowledge', op: 'search', question: '对齐', limit: 3 });

    const entries = logLines(pluginDataOf(root));
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.caller).toBe('离线');
    expect(entry.question).toBe('对齐');
    expect(entry.limit).toBe(3);
    expect(entry.hits).toBeGreaterThan(0);
    expect(entry.mode).toBe('只按字面找');
    expect(entry.files).toContain('记忆/界面.md');
    expect(Number.isFinite(Date.parse(entry.time))).toBe(true);
  });

  it('没搜到也记一行，命中 0 段、文件为空', async () => {
    const root = tempDataDir('feng-knowledge-log-');
    const directory = notes(root);
    settingsWithDirectory(root, directory);
    const bridge = createKnowledgeDirectBridge({
      dataDir: root,
      indexFile: join(root, '索引', 'knowledge.sqlite'),
    });
    await bridge.sendCommand({ type: 'knowledge', op: 'search', question: '查无此词xyz' });

    const entries = logLines(pluginDataOf(root));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.hits).toBe(0);
    expect(entries[0]!.files).toEqual([]);
    expect(entries[0]!.limit).toBe(5);
  });

  it('问题写日志前打码，密钥不落日志', async () => {
    const root = tempDataDir('feng-knowledge-log-');
    const directory = notes(root);
    settingsWithDirectory(root, directory);
    const bridge = createKnowledgeDirectBridge({
      dataDir: root,
      indexFile: join(root, '索引', 'knowledge.sqlite'),
    });
    await bridge.sendCommand({
      type: 'knowledge',
      op: 'search',
      question: `对齐的钥匙 ${SECRET}`,
    });

    const raw = readFileSync(join(pluginDataOf(root), '知识日志', '调用.jsonl'), 'utf8');
    expect(raw).not.toContain(SECRET);
    const entry = logLines(pluginDataOf(root))[0]!;
    expect(entry.question).toContain('对齐');
    expect(entry.question).not.toContain(SECRET);
  });
});

describe('在线插件写搜索日志', () => {
  it('经 mcp 的每次搜索写一行，记全字段', async () => {
    const knowledgeDir = tempDataDir('feng-knowledge-log-dir-');
    const dataDir = tempDataDir('feng-knowledge-log-data-');
    writeFileSync(join(knowledgeDir, '界面.md'), '# 界面\n\n按钮怎么对齐\n', 'utf8');
    const { mcp, dispose } = applyPlugin(knowledgeDir, dataDir);
    await mcp({ type: 'knowledge', op: 'search', question: '按钮对齐' });
    dispose();

    const entries = logLines(dataDir);
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.caller).toBe('在线');
    expect(entry.question).toBe('按钮对齐');
    expect(entry.limit).toBe(5);
    expect(entry.hits).toBeGreaterThan(0);
    expect(entry.mode).not.toBe('');
    expect(entry.files.length).toBeGreaterThan(0);
    expect(Number.isFinite(Date.parse(entry.time))).toBe(true);
  });

  it('在线日志的问题同样打码', async () => {
    const knowledgeDir = tempDataDir('feng-knowledge-log-dir-');
    const dataDir = tempDataDir('feng-knowledge-log-data-');
    writeFileSync(join(knowledgeDir, '界面.md'), '# 界面\n\n按钮怎么对齐\n', 'utf8');
    const { mcp, dispose } = applyPlugin(knowledgeDir, dataDir);
    await mcp({ type: 'knowledge', op: 'search', question: `按钮 ${SECRET}` });
    dispose();

    const raw = readFileSync(join(dataDir, '知识日志', '调用.jsonl'), 'utf8');
    expect(raw).not.toContain(SECRET);
    expect(logLines(dataDir)[0]!.question).toContain('按钮');
  });

  it('每次搜索只往末尾追加一行，不整份读回日志', async () => {
    const knowledgeDir = tempDataDir('feng-knowledge-log-dir-');
    const dataDir = tempDataDir('feng-knowledge-log-data-');
    writeFileSync(join(knowledgeDir, '界面.md'), '# 界面\n\n按钮怎么对齐\n', 'utf8');
    const logDir = join(dataDir, '知识日志');
    mkdirSync(logDir, { recursive: true });
    const oldLine = JSON.stringify({
      time: '2026-01-01T00:00:00.000Z',
      caller: '在线',
      question: '旧的',
      filters: {},
      limit: 5,
      hits: 0,
      mode: '',
      files: [],
    });
    const logFile = join(logDir, '调用.jsonl');
    writeFileSync(logFile, `${oldLine}\n`, 'utf8');

    const caps = createPluginCapabilities('knowledge', { pluginDir: dataDir, dataDir });
    let logReads = 0;
    const fs = (scope?: { readonlyAllow?: string[] }) => {
      const scoped = caps.fs(scope ?? {});
      return {
        ...scoped,
        readText: async (p: string) => {
          if (p === logFile) logReads += 1;
          return scoped.readText(p);
        },
        readBytes: async (p: string) => {
          if (p === logFile) logReads += 1;
          return scoped.readBytes(p);
        },
      };
    };
    const { mcp, dispose } = applyPlugin(knowledgeDir, dataDir, { fs });
    await mcp({ type: 'knowledge', op: 'search', question: '按钮对齐' });
    dispose();

    const lines = logLines(dataDir);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.question).toBe('旧的');
    expect(lines[1]!.question).toBe('按钮对齐');
    expect(logReads).toBe(0);
  });

  it('日志超过 5MB 先轮转成 调用.1.jsonl，只留一份旧的', async () => {
    const knowledgeDir = tempDataDir('feng-knowledge-log-dir-');
    const dataDir = tempDataDir('feng-knowledge-log-data-');
    writeFileSync(join(knowledgeDir, '界面.md'), '# 界面\n\n按钮怎么对齐\n', 'utf8');
    const logDir = join(dataDir, '知识日志');
    mkdirSync(logDir, { recursive: true });
    const big = 'x'.repeat(5 * 1024 * 1024 + 1);
    writeFileSync(join(logDir, '调用.jsonl'), `${big}\n`, 'utf8');
    writeFileSync(join(logDir, '调用.1.jsonl'), '更旧的\n', 'utf8');

    const { mcp, dispose } = applyPlugin(knowledgeDir, dataDir);
    await mcp({ type: 'knowledge', op: 'search', question: '按钮对齐' });
    dispose();

    expect(readFileSync(join(logDir, '调用.1.jsonl'), 'utf8')).toBe(`${big}\n`);
    const current = readFileSync(join(logDir, '调用.jsonl'), 'utf8').trim();
    const lines = current.split('\n').map((line) => JSON.parse(line) as { question: string });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.question).toBe('按钮对齐');
  });

  it('日志写失败发一条提醒，不拖累搜索结果', async () => {
    const knowledgeDir = tempDataDir('feng-knowledge-log-dir-');
    const dataDir = tempDataDir('feng-knowledge-log-data-');
    writeFileSync(join(knowledgeDir, '界面.md'), '# 界面\n\n按钮怎么对齐\n', 'utf8');
    // 把日志路径建成目录，逼写日志失败。
    mkdirSync(join(dataDir, '知识日志', '调用.jsonl'), { recursive: true });

    const notices: { type: string; payload: unknown }[] = [];
    const emit = (type: string, payload: unknown) => {
      notices.push({ type, payload });
    };
    const { mcp, dispose } = applyPlugin(knowledgeDir, dataDir, { emit });
    const result = (await mcp({
      type: 'knowledge',
      op: 'search',
      question: '按钮对齐',
    })) as { passages?: unknown[] } | undefined;
    dispose();

    expect(result?.passages?.length).toBeGreaterThan(0);
    expect(notices.some((n) => n.type === 'knowledge/log-error')).toBe(true);
  });
});

describe('按天汇总调用日志', () => {
  const entries: KnowledgeLogEntry[] = [
    {
      time: '2026-12-01T01:00:00.000Z',
      caller: '在线',
      question: '对齐',
      filters: {},
      limit: 5,
      hits: 2,
      mode: '按字面和按意思一起找',
      files: ['记忆/界面.md'],
    },
    {
      time: '2026-12-01T02:00:00.000Z',
      caller: '离线',
      question: '按钮',
      filters: { dir: '记忆' },
      limit: 5,
      hits: 0,
      mode: '只按字面找',
      files: [],
    },
    {
      time: '2026-12-01T03:00:00.000Z',
      caller: '在线',
      question: '按钮',
      filters: {},
      limit: 3,
      hits: 0,
      mode: '只按字面找',
      files: [],
    },
    {
      time: '2026-12-02T01:00:00.000Z',
      caller: '在线',
      question: '对齐',
      filters: {},
      limit: 5,
      hits: 1,
      mode: '按字面和按意思一起找',
      files: ['规则/规矩.md'],
    },
  ];

  it('按天列调用次数和空结果占比', () => {
    const stats = summarizeKnowledgeLog(entries);
    expect(stats).toHaveLength(2);
    expect(stats[0]!.day).toBe('2026-12-01');
    expect(stats[0]!.calls).toBe(3);
    expect(stats[0]!.empty).toBe(2);
    expect(stats[0]!.emptyRatio).toBeCloseTo(2 / 3);
    expect(stats[1]!.day).toBe('2026-12-02');
    expect(stats[1]!.calls).toBe(1);
    expect(stats[1]!.emptyRatio).toBe(0);
  });

  it('最常搜不到的问题按次数排序，取前三', () => {
    const stats = summarizeKnowledgeLog(entries);
    expect(stats[0]!.topMisses).toEqual([{ question: '按钮', count: 2 }]);
  });

  it('空行和坏行不算，好行原样解析', () => {
    expect(parseKnowledgeLogLine('')).toBeNull();
    expect(parseKnowledgeLogLine('{坏行')).toBeNull();
    expect(parseKnowledgeLogLine('[1,2]')).toBeNull();
    expect(parseKnowledgeLogLine(JSON.stringify(entries[0]!))).toEqual(entries[0]!);
  });

  it('读整份日志文件，坏行跳过', () => {
    const root = tempDataDir('feng-knowledge-log-');
    const logFile = join(root, '调用.jsonl');
    writeFileSync(
      logFile,
      `${JSON.stringify(entries[0]!)}\n坏行\n${JSON.stringify(entries[1]!)}\n`,
      'utf8',
    );
    expect(readKnowledgeLog(logFile)).toEqual([entries[0]!, entries[1]!]);
  });

  it('formatDayStat 排成人话', () => {
    const text = formatDayStat(summarizeKnowledgeLog(entries)[0]!);
    expect(text).toContain('2026-12-01：调用 3 次，空结果 2 次（66.7%）');
    expect(text).toContain('最常搜不到：按钮（2 次）');
  });
});
