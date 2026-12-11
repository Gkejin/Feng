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
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * 字面索引里先塞够一页「猫在窗边」，语义专属段「小路和树荫」等索引建好才写进去。
 * 第一次搜 5 段满页，「再多找」搜 10 段时那段只能靠按意思找带出来。
 */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-find-more-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const data = join(root, 'data');
  const pluginData = join(data, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  for (let index = 1; index <= 6; index += 1) {
    writeFileSync(
      join(notes, `猫-${index}.md`),
      `# 猫 ${index}\n\n猫在窗边看着小鸟，第 ${index} 次记下猫在窗边的样子。\n`,
    );
  }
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
  // 字面索引建好之后才放进来：这段只能靠按意思找命中。
  const semanticOnly = join(notes, '小路.md');
  writeFileSync(semanticOnly, '# 小路\n\n小路和树荫很安静。\n');

  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith('/embeddings')) return Promise.resolve(new Response('{}', { status: 500 }));
    const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      input?: string[] | string;
    };
    const texts = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input ?? '')];
    return Promise.resolve(
      new Response(
        JSON.stringify({
          data: texts.map((text, index) => ({
            index,
            embedding: text === '猫在窗边' || text.includes('小路和树荫') ? [1, 0] : [0, 1],
          })),
        }),
        { status: 200 },
      ),
    );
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
  const caps = createPluginCapabilities('knowledge', { pluginDir: data, dataDir: pluginData });
  const ctx = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope),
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
    indexRefreshIntervalMs: 600_000,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as KnowledgeService;
      return { dispose: () => undefined };
    },
  });
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return { service, dispose, notes, semanticOnly };
}

/** 反复搜到语义索引建好：图还没扫出来时先 failed，随后 indexing，最后 ready。 */
async function searchReady(service: KnowledgeService, notes: string, limit: number) {
  let result: SearchResult | undefined;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    result = await service.search(notes, '猫在窗边', limit);
    if (result.semantic.state === 'ready') break;
    await sleep(10);
  }
  return result;
}

describe('再多找仍走按意思找', () => {
  it('第一次搜索整理完、过 30 秒缓存清理跑过后，同一个目录的「再多找」照样按意思找', async () => {
    let now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    // 只把清理定时器交给假时钟，手动触发那次「过期就清」；搜索里的 setTimeout 保持真实。
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const plugin = setup();
    try {
      const first = await searchReady(plugin.service, plugin.notes, 5);
      expect(first?.semantic.state).toBe('ready');
      // 等后台扫图落地，确保这一刻图确实在 graphCache 里。
      await plugin.service.graph(plugin.notes);

      // 30 秒过去：修复前清理定时器把这份「过期」扫描图整份删掉，
      // 下一次搜索就当成从没扫过，按意思找整条路都没了。
      now += 31_000;
      vi.advanceTimersByTime(31_000);

      const more = await plugin.service.search(plugin.notes, '猫在窗边', 10);
      expect(more.semantic.state).toBe('ready');
      expect(more.semantic.reason).toBeUndefined();
      const paths = more.passages.map((passage) => resolve(passage.path));
      expect(paths).toContain(resolve(plugin.semanticOnly));
    } finally {
      plugin.dispose();
      vi.useRealTimers();
    }
  });
});
