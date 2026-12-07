import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
  readonly passages: Passage[];
  readonly semantic: { readonly state: string; readonly reason?: string };
}
interface KnowledgeService {
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
}

const originalFetch = globalThis.fetch;
const roots: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 造一个已经建好字面索引的资料文件夹：甲靠字面命中，乙只靠按意思找命中。 */
function setup(withModel: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-semantic-merge-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const data = join(root, 'data');
  const pluginData = join(data, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  const 甲 = join(notes, '甲.md');
  const 乙 = join(notes, '乙.md');
  writeFileSync(甲, '# 甲\n\n猫在窗边看着小鸟。\n');
  writeFileSync(乙, '# 乙\n\n小路和树荫很安静。\n');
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

  const caps = createPluginCapabilities('knowledge', { pluginDir: data, dataDir: pluginData });
  let mdReads = 0;
  let embeddingCalls = 0;
  type FsScope = Parameters<typeof caps.fs>[0];
  const fs = (scope?: FsScope) => {
    const scoped = caps.fs(scope);
    return {
      ...scoped,
      readText: (...args: Parameters<typeof scoped.readText>) => {
        if (String(args[0]).endsWith('.md')) mdReads += 1;
        return scoped.readText(...args);
      },
      readBytes: (...args: Parameters<typeof scoped.readBytes>) => {
        if (String(args[0]).endsWith('.md')) mdReads += 1;
        return scoped.readBytes(...args);
      },
    };
  };
  if (withModel) {
    const body = (texts: string[]) => ({
      data: texts.map((text, index) => ({
        index,
        // 查询和乙同向，甲虽然字面命中但意思上离得远。
        embedding: text === '猫在窗边' || text.includes('小路和树荫') ? [1, 0] : [0, 1],
      })),
    });
    globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
      embeddingCalls += 1;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toBe('https://embed.example.com/v1/embeddings');
      const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        input: string[] | string;
      };
      const texts = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
      return Promise.resolve(new Response(JSON.stringify(body(texts)), { status: 200 }));
    };
  }

  const values: Record<string, unknown> = { 'knowledge.directory': notes };
  if (withModel) {
    values[MODEL_SERVICES_SETTING_KEY] = JSON.stringify([
      {
        id: 'embed',
        type: 'openai-compatible',
        name: '测试嵌入',
        baseUrl: 'https://embed.example.com/v1',
        secretRef: 1,
        enabled: true,
        models: ['bge-m3'],
      },
    ]);
    values[KNOWLEDGE_EMBEDDING_SETTING_KEY] = 'embed/bge-m3';
  }
  const ctx = {
    fs,
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': { all: () => Promise.resolve({ values }) },
    ...(withModel
      ? {
          'butler:secret': { reveal: () => ({ ok: true, plaintext: 'test-key' }) },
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
        }
      : {}),
  };
  let service: KnowledgeService | undefined;
  const dispose = applyKnowledge(ctx, {
    dataDir: pluginData,
    pluginDir: data,
    knowledgeIndexFile: indexFile,
    // 索引已经建好，搜索时别再刷库，免得被算进「有没有扫资料文件夹」。
    indexRefreshIntervalMs: 600_000,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as KnowledgeService;
      return { dispose: () => undefined };
    },
  });
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return {
    service,
    dispose,
    notes,
    甲,
    乙,
    mdReads: () => mdReads,
    embeddingCalls: () => embeddingCalls,
  };
}

describe('选了按意思找的模型时字面和语义命中合并', () => {
  it('索引命中甲、按意思命中乙时两篇一起返回，语义状态来自语义那一路', async () => {
    const plugin = setup(true);
    try {
      let result: SearchResult | undefined;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        result = await plugin.service.search(plugin.notes, '猫在窗边', 5);
        if (result.semantic.state === 'ready') break;
        await new Promise((done) => setTimeout(done, 10));
      }
      expect(result?.semantic.state).toBe('ready');
      const paths = result?.passages.map((passage) => resolve(passage.path)) ?? [];
      expect(paths).toContain(resolve(plugin.甲));
      expect(paths).toContain(resolve(plugin.乙));
      expect(plugin.embeddingCalls()).toBeGreaterThan(0);
    } finally {
      plugin.dispose();
    }
  });

  it('没选模型时只回索引命中、状态是 off，不为语义扫资料文件夹', async () => {
    const plugin = setup(false);
    try {
      const result = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      const paths = result.passages.map((passage) => resolve(passage.path));
      expect(paths).toContain(resolve(plugin.甲));
      expect(paths).not.toContain(resolve(plugin.乙));
      expect(result.semantic).toEqual({ state: 'off' });
      expect(plugin.mdReads()).toBe(0);
      expect(plugin.embeddingCalls()).toBe(0);
    } finally {
      plugin.dispose();
    }
  });
});
