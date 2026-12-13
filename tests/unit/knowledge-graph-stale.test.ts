import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KNOWLEDGE_EMBEDDING_SETTING_KEY, MODEL_SERVICES_SETTING_KEY } from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const { default: applyKnowledge } = (await import(pluginUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

interface Passage {
  readonly path: string;
  readonly text: string;
}
interface SearchResult {
  readonly passages: readonly Passage[];
  readonly semantic: { readonly state: string; readonly reason?: string };
}
interface KnowledgeService {
  graph(directory: string): Promise<unknown>;
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
}

const originalFetch = globalThis.fetch;
const roots: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * 起一份选了免密嵌入模型的资料库：字面索引只包含建索引时已有的笔记，
 * semanticOnly 时「小路和树荫」那段只靠按意思找才找得到（索引刷新间隔很长，不会补进去）。
 * 记下资料目录被列举的次数：扫图/增量刷新才列目录，字面索引只读 sqlite。
 */
function setup(options: { readonly semanticOnly: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-graph-stale-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const data = join(root, 'data');
  const pluginData = join(data, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  const 甲 = join(notes, '甲.md');
  const 乙 = join(notes, '乙.md');
  writeFileSync(甲, '# 甲\n\n猫在窗边看着小鸟。\n');
  if (!options.semanticOnly) writeFileSync(乙, '# 乙\n\n小路和树荫很安静。\n');
  const indexFile = join(data, 'knowledge.sqlite');
  建立索引({
    数据库路径: indexFile,
    配置: {
      索引范围: [{ 名称: '资料文件夹', 根目录: notes, 遍历: '递归' as const }],
      排除目录名: [],
      文件扩展名: ['.md'],
      单块最多字数: 800,
      嵌入模型: '',
    },
  });
  if (options.semanticOnly) writeFileSync(乙, '# 乙\n\n小路和树荫很安静。\n');

  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith('/embeddings')) return Promise.resolve(new Response('{}', { status: 500 }));
    const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      input?: string[] | string;
    };
    const texts = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input ?? '')];
    const body = {
      data: texts.map((text, index) => ({
        index,
        embedding: text.includes('猫在窗边') || text.includes('小路和树荫') ? [1, 0] : [0, 1],
      })),
    };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  };

  const values: Record<string, unknown> = {
    'knowledge.directory': notes,
    [MODEL_SERVICES_SETTING_KEY]: JSON.stringify([
      {
        id: 'embed',
        type: 'openai-compatible',
        name: '测试嵌入',
        baseUrl: 'https://embed.example.com/v1',
        secretRef: 0,
        enabled: true,
        models: ['bge-m3'],
      },
    ]),
    [KNOWLEDGE_EMBEDDING_SETTING_KEY]: 'embed/bge-m3',
  };
  let listCalls = 0;
  const caps = createPluginCapabilities('knowledge', { pluginDir: data, dataDir: pluginData });
  const ctx = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => {
      const scoped = caps.fs(scope);
      return {
        ...scoped,
        list: (path: string) => {
          if (resolve(path) === resolve(notes)) listCalls += 1;
          return scoped.list(path);
        },
      };
    },
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': { all: () => Promise.resolve({ values }) },
    'butler:secret': { take: () => ({ ok: false, reason: '非管家插件取不到明文' }) },
    'model-services:service': {
      list: () => ({
        services: [],
        problems: [],
        keys: {},
        butlerModel: '',
        fengModel: '',
        knowledgeModel: '',
      }),
    },
  };
  let service: KnowledgeService | undefined;
  const dispose = applyKnowledge(ctx, {
    dataDir: pluginData,
    pluginDir: data,
    knowledgeIndexFile: indexFile,
    // 字面索引别在测试中重建，保证「小路和树荫」只能由按意思找那路命中。
    indexRefreshIntervalMs: 600_000,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as KnowledgeService;
      return { dispose: () => undefined };
    },
  });
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return { service, dispose, notes, 甲, 乙, listCalls: () => listCalls };
}

/** 向量索引是后台补算的：等它不再 indexing 才看语义状态和命中。 */
async function searchSettled(service: KnowledgeService, notes: string) {
  let result: SearchResult | undefined;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    result = await service.search(notes, '猫在窗边', 5);
    if (result.semantic.state !== 'indexing') break;
    await sleep(10);
  }
  if (result === undefined) throw new Error('搜索没有回包');
  return result;
}

describe('扫描图缓存过期后的按意思找', () => {
  it('扫过的目录过了 30 秒仍用旧图走按意思找，同时只后台刷新一次', async () => {
    let now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const plugin = setup({ semanticOnly: false });
    try {
      // 先扫一次图并建好向量索引；这时缓存是新鲜的。
      await plugin.service.graph(plugin.notes);
      const fresh = await searchSettled(plugin.service, plugin.notes);
      expect(fresh.semantic.state).toBe('ready');
      expect(fresh.passages.map((passage) => resolve(passage.path))).toContain(resolve(plugin.乙));

      const before = plugin.listCalls();
      now += 31_000; // 推过 KNOWLEDGE_GRAPH_TTL_MS
      const stale = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      // 旧图照用：语义这路不能退化成「资料还在后台整理，这次先按字面找了，等几秒再问就能按意思找」。
      expect(stale.semantic.state).toBe('ready');
      expect(stale.passages.map((passage) => resolve(passage.path))).toContain(resolve(plugin.乙));
      // 等后台那次刷新落定：graph(wait) 等的是同一个在途承诺，不靠固定时间。
      await plugin.service.graph(plugin.notes);
      expect(plugin.listCalls() - before).toBe(1);

      // 刷新落地后缓存变新；同样的搜索不该再扫第二遍。
      const after = plugin.listCalls();
      const next = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      expect(next.semantic.state).toBe('ready');
      await sleep(10);
      expect(plugin.listCalls() - after).toBe(0);
    } finally {
      plugin.dispose();
    }
  });

  it('从没扫过的目录照旧回落：只回字面结果并说明资料还在后台整理', async () => {
    const plugin = setup({ semanticOnly: true });
    try {
      const result = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      expect(result.semantic).toEqual({
        state: 'failed',
        reason: '资料还在后台整理，这次先按字面找了，等几秒再问就能按意思找',
      });
      const paths = result.passages.map((passage) => resolve(passage.path));
      expect(paths).toContain(resolve(plugin.甲));
      expect(paths).not.toContain(resolve(plugin.乙));
      // 只预热，不当次等待：等后台扫描那个承诺落定，下一次搜索才用上新图。
      await plugin.service.graph(plugin.notes);
      const warmed = await searchSettled(plugin.service, plugin.notes);
      expect(warmed.semantic.state).toBe('ready');
      expect(warmed.passages.map((passage) => resolve(passage.path))).toContain(resolve(plugin.乙));
    } finally {
      plugin.dispose();
    }
  });
});
