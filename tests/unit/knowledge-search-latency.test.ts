import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const tempDirs: string[] = [];
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

interface Passage {
  path: string;
  title: string;
  heading: string;
  text: string;
  startLine: number;
  endLine: number;
  titlePath: string[];
  tags: string[];
  dir: string;
}

type McpDeps = Record<string, unknown>;
interface McpResult {
  passages: unknown[];
}
type HandleMcp = (command: Record<string, unknown>, deps: McpDeps) => Promise<McpResult>;

async function loadHandle(): Promise<HandleMcp> {
  const url = new URL('../../plugins/knowledge/server/knowledge-mcp.mjs', import.meta.url).href;
  const mod = (await import(url)) as { handleKnowledgeMcp: HandleMcp };
  return mod.handleKnowledgeMcp;
}

const note: Passage = {
  path: 'C:/notes/a.md',
  title: '验收',
  heading: '测试状态',
  text: '测过的套件',
  startLine: 1,
  endLine: 3,
  titlePath: ['验收'],
  tags: [],
  dir: '',
};

/** 直接测 MCP 组装：没有筛选时不能再为一句提示全量扫一遍跨范围图。 */
describe('knowledge_search 不扫用不上的图', () => {
  it('无筛选搜索只拿现成结果，不触发全量扫描', async () => {
    const handle = await loadHandle();
    const graph = vi.fn(() => Promise.reject(new Error('无筛选搜索不该全量扫图')));
    const result = await handle(
      { type: 'knowledge', op: 'search', question: '哪些功能测过了', limit: 3 },
      {
        directory: () => Promise.resolve('C:/notes'),
        search: () => Promise.resolve({ passages: [note], semantic: { state: 'off' } }),
        graph,
        graphIfCached: () => Promise.resolve(null),
        readFile: () => Promise.resolve(''),
        platform: 'win32',
      },
    );
    expect(result.passages).toHaveLength(1);
    expect(graph).not.toHaveBeenCalled();
  });

  it('带筛选时仍会用整图重找', async () => {
    const handle = await loadHandle();
    const graph = vi.fn(() => Promise.resolve({ nodes: [], links: [] }));
    await handle(
      { type: 'knowledge', op: 'search', question: '测过', limit: 3, dir: '项目' },
      {
        directory: () => Promise.resolve('C:/notes'),
        search: () => Promise.resolve({ passages: [note], semantic: { state: 'off' } }),
        graph,
        graphIfCached: () => Promise.resolve(null),
        readFile: () => Promise.resolve(''),
        platform: 'win32',
      },
    );
    expect(graph).toHaveBeenCalledTimes(1);
  });
});

/** 从插件入口跑一次在线搜索：调用日志里要有排队、扫图和整次时长。 */
describe('在线搜索调用日志记分段', () => {
  it('记下 queuedMs、graphMs、totalMs', async () => {
    const dataDir = temp('feng-knowledge-latency-');
    const notes = temp('feng-knowledge-notes-');
    writeFileSync(join(notes, '验收.md'), '# 验收\n\n## 测试状态\n\n哪些功能测过了。\n', 'utf8');
    const url = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
    const mod = (await import(url)) as {
      default: (ctx: unknown, resources: unknown) => () => void;
    };
    const caps = createPluginCapabilities('knowledge', { pluginDir: dataDir, dataDir });
    let service: {
      mcp: (command: Record<string, unknown>) => Promise<{ passages: unknown[] }>;
    } | null = null;
    const ctx = {
      fs: (scope?: Record<string, unknown>) => caps.fs(scope ?? {}),
      on: () => () => undefined,
      emit: () => undefined,
      'settings:service': {
        all: () => Promise.resolve({ values: { 'knowledge.directory': notes } }),
      },
      'butler:secret': { reveal: () => Promise.resolve({ ok: false }) },
      'model-services:service': {
        list: () => Promise.resolve({ services: [], problems: [], keys: {} }),
      },
    };
    const resources = {
      dataDir,
      buildKnowledgeIndex: () => Promise.resolve(undefined),
      knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
      indexWaitMs: 100,
      literalWaitMs: 1000,
      graphWaitMs: 1000,
      searchBudgetMs: 3000,
      provide: (_name: string, value: unknown) => {
        service = value as typeof service;
        return { dispose: () => undefined };
      },
    };
    const dispose = mod.default(ctx, resources);
    try {
      expect(service).not.toBeNull();
      const result = await service!.mcp({
        type: 'knowledge',
        op: 'search',
        question: '哪些功能测过了',
        limit: 3,
      });
      expect(Array.isArray(result.passages)).toBe(true);
      const lines = readFileSync(join(dataDir, '知识日志', '调用.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line !== '');
      const last = JSON.parse(lines[lines.length - 1] ?? '{}') as {
        caller: string;
        timings: { queuedMs: number; graphMs: number; totalMs: number };
      };
      expect(last.caller).toBe('在线');
      expect(typeof last.timings.queuedMs).toBe('number');
      expect(typeof last.timings.graphMs).toBe('number');
      expect(typeof last.timings.totalMs).toBe('number');
      expect(last.timings.totalMs).toBeGreaterThanOrEqual(last.timings.queuedMs);
    } finally {
      dispose();
    }
  });
});
