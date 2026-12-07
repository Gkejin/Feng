import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KNOWLEDGE_EMBEDDING_SETTING_KEY, MODEL_SERVICES_SETTING_KEY } from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const { default: applyKnowledge } = (await import(pluginUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

interface Passage {
  readonly path: string;
  readonly text: string;
}
interface StatusResult {
  readonly passages: readonly Passage[];
  readonly semantic: {
    readonly state: string;
    readonly done?: number;
    readonly total?: number;
    readonly reason?: string;
  };
}
interface KnowledgeService {
  passages(
    directory: string,
    question: string,
    limit?: number,
    options?: { statusOnly?: boolean },
  ): Promise<StatusResult>;
}

type ModelChoice = 'none' | 'incompatible' | 'compatible';
const originalFetch = globalThis.fetch;
const roots: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(modelChoice: ModelChoice) {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-status-only-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const data = join(root, 'data');
  const pluginData = join(data, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  writeFileSync(join(notes, '甲.md'), '# 甲\n\n猫在窗边看着小鸟。\n');

  let embeddingCalls = 0;
  let mdReads = 0;
  const caps = createPluginCapabilities('knowledge', { pluginDir: data, dataDir: pluginData });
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

  const values: Record<string, unknown> = { 'knowledge.directory': notes };
  if (modelChoice !== 'none') {
    values[MODEL_SERVICES_SETTING_KEY] = JSON.stringify([
      {
        id: 'embed',
        type: modelChoice === 'compatible' ? 'openai-compatible' : 'anthropic',
        name: '测试服务',
        baseUrl: 'https://embed.example.com/v1',
        secretRef: 1,
        enabled: true,
        models: ['bge-m3'],
      },
    ]);
    values[KNOWLEDGE_EMBEDDING_SETTING_KEY] = 'embed/bge-m3';
  }
  if (modelChoice === 'compatible') {
    globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
      embeddingCalls += 1;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toBe('https://embed.example.com/v1/embeddings');
      const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        input: string[] | string;
      };
      const texts = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
      return Promise.resolve(
        new Response(
          JSON.stringify({ data: texts.map((_, index) => ({ index, embedding: [1, 0] })) }),
          { status: 200 },
        ),
      );
    };
  }

  const ctx = {
    fs,
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': { all: () => Promise.resolve({ values }) },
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
  };
  let service: KnowledgeService | undefined;
  const dispose = applyKnowledge(ctx, {
    dataDir: pluginData,
    pluginDir: data,
    knowledgeIndexFile: join(data, 'knowledge.sqlite'),
    indexRefreshIntervalMs: 600_000,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as KnowledgeService;
      return { dispose: () => undefined };
    },
  });
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return { service, notes, embeddingCalls: () => embeddingCalls, mdReads: () => mdReads, dispose };
}

describe('passages 的 statusOnly 只查检索方式', () => {
  it('没选模型：回空 passages 和 off，不读资料不调模型', async () => {
    const plugin = setup('none');
    try {
      const result = await plugin.service.passages(plugin.notes, '', 5, { statusOnly: true });
      expect(result.passages).toEqual([]);
      expect(result.semantic).toEqual({ state: 'off' });
      expect(plugin.mdReads()).toBe(0);
      expect(plugin.embeddingCalls()).toBe(0);
    } finally {
      plugin.dispose();
    }
  });

  it('选了不兼容服务的模型：回空 passages 和 off', async () => {
    const plugin = setup('incompatible');
    try {
      const result = await plugin.service.passages(plugin.notes, '', 5, { statusOnly: true });
      expect(result.passages).toEqual([]);
      expect(result.semantic).toEqual({ state: 'off' });
      expect(plugin.mdReads()).toBe(0);
      expect(plugin.embeddingCalls()).toBe(0);
    } finally {
      plugin.dispose();
    }
  });

  it('选了兼容模型：回 ready 或 indexing，不读资料不调模型', async () => {
    const plugin = setup('compatible');
    try {
      const result = await plugin.service.passages(plugin.notes, '', 5, { statusOnly: true });
      expect(result.passages).toEqual([]);
      expect(['ready', 'indexing']).toContain(result.semantic.state);
      expect(plugin.mdReads()).toBe(0);
      expect(plugin.embeddingCalls()).toBe(0);
    } finally {
      plugin.dispose();
    }
  });

  it('不带 statusOnly 的老问法照旧真搜，semantic 仍是 off', async () => {
    const plugin = setup('none');
    try {
      const result = await plugin.service.passages(plugin.notes, '猫在窗边', 5);
      expect(result.passages.length).toBeGreaterThan(0);
      expect(result.semantic).toEqual({ state: 'off' });
    } finally {
      plugin.dispose();
    }
  });
});
