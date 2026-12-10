import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_CHAT_SETTING_KEY,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
} from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const { default: applyKnowledge } = (await import(pluginUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

interface SearchResult {
  readonly passages: readonly { readonly path: string; readonly text: string }[];
  readonly semantic: { readonly state: string; readonly reason?: string };
  readonly modelError?: string;
}
interface KnowledgeService {
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
  graph(directory: string): Promise<unknown>;
}

const originalFetch = globalThis.fetch;
const roots: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Options {
  /** 按意思找选的服务：要密钥的、免密的、没选。 */
  readonly embedding?: 'keyed' | 'free';
  /** 问答模型也选一个要密钥的服务。 */
  readonly chat?: boolean;
}

/**
 * 造一个已经建好字面索引的资料文件夹，密钥服务照基座给插件的样子只给 take、不给 reveal：
 * 非管家插件拿不到明文，带密钥的模型服务只能请外壳代发。这里的外壳一律拒（例如清单里没写
 * host:modelServicesCall），搜索本身不能跟着整次抛错，要照字面结果并说明原因。
 */
function setup(options: Options) {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-secret-fallback-'));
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
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const hostCalls: { op: string; args: Record<string, unknown> }[] = [];
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[name.toLowerCase()] = String(value);
    }
    requests.push({ url, headers });
    const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      input?: string[] | string;
    };
    if (url.endsWith('/embeddings')) {
      const texts = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input ?? '')];
      const body = {
        data: texts.map((text, index) => ({
          index,
          // 查询和乙同向，甲虽然字面命中但意思上离得远。
          embedding: text.includes('猫在窗边') || text.includes('小路和树荫') ? [1, 0] : [0, 1],
        })),
      };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }
    return Promise.resolve(
      new Response(JSON.stringify({ choices: [{ message: { content: '猫在窗边' } }] }), {
        status: 200,
      }),
    );
  };

  const values: Record<string, unknown> = { 'knowledge.directory': notes };
  const services: Record<string, unknown>[] = [];
  if (options.embedding !== undefined) {
    services.push({
      id: 'embed',
      type: 'openai-compatible',
      name: '测试嵌入',
      baseUrl: 'https://embed.example.com/v1',
      secretRef: options.embedding === 'keyed' ? 1 : 0,
      enabled: true,
      models: ['bge-m3'],
    });
    values[KNOWLEDGE_EMBEDDING_SETTING_KEY] = 'embed/bge-m3';
  }
  if (options.chat === true) {
    services.push({
      id: 'chat',
      type: 'openai-compatible',
      name: '测试对话',
      baseUrl: 'https://chat.example.com/v1',
      secretRef: 2,
      enabled: true,
      models: ['gpt-test'],
    });
    values[KNOWLEDGE_CHAT_SETTING_KEY] = 'chat/gpt-test';
  }
  if (services.length > 0) values[MODEL_SERVICES_SETTING_KEY] = JSON.stringify(services);

  const ctx = {
    fs: caps.fs,
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': { all: () => Promise.resolve({ values }) },
    // 基座给插件的就是这一份：只有 take，没有 reveal。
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
    // 外壳这一轮不替资料库代发：回一句人话原因，插件要照字面结果、不整次抛错。
    askHost: (op: string, args: Record<string, unknown>) => {
      hostCalls.push({ op, args });
      return Promise.reject(
        new Error('插件「knowledge」的清单里没写 host:modelServicesCall，风的本体不替它办'),
      );
    },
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
    requests: () => requests,
    hostCalls: () => hostCalls,
  };
}

describe('管家密钥服务只给 take 时搜索照字面结果', () => {
  it('选了要密钥的嵌入模型：搜索不抛，字面段照回，语义那一路记 failed 并说明只按字面找', async () => {
    const plugin = setup({ embedding: 'keyed' });
    try {
      // 先拿一次扫描图，语义那一路才会真去请外壳代发（否则只记「扫描图还在后台更新」）。
      await plugin.service.graph(plugin.notes);
      // 建库是后台跑的：等这一轮算完，才看得到失败原因。
      let result: SearchResult | undefined;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        result = await plugin.service.search(plugin.notes, '猫在窗边', 5);
        if (result.semantic.state !== 'indexing') break;
        await new Promise((done) => setTimeout(done, 10));
      }
      const paths = result?.passages.map((passage) => resolve(passage.path)) ?? [];
      expect(paths).toContain(resolve(plugin.甲));
      expect(result?.semantic).toEqual({
        state: 'failed',
        reason:
          '带密钥的服务要外壳代为请求，这次没成：插件「knowledge」的清单里没写 host:modelServicesCall，风的本体不替它办',
      });
      // 带密钥的服务只请外壳代发，插件自己一次都不直连。
      expect(plugin.requests()).toHaveLength(0);
      expect(plugin.hostCalls().some((call) => call.args['path'] === '/embeddings')).toBe(true);
    } finally {
      plugin.dispose();
    }
  });

  it('选了免密服务：嵌入请求不带鉴权头，语义结果并进搜索结果', async () => {
    const plugin = setup({ embedding: 'free' });
    try {
      await plugin.service.graph(plugin.notes);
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
      const embeddingRequests = plugin
        .requests()
        .filter((item) => item.url.endsWith('/embeddings'));
      expect(embeddingRequests.length).toBeGreaterThan(0);
      for (const request of embeddingRequests) {
        expect(Object.keys(request.headers)).not.toContain('authorization');
      }
    } finally {
      plugin.dispose();
    }
  });

  it('问答模型选了要密钥的服务：取不到密钥就当没配，搜索照回字面', async () => {
    const plugin = setup({ chat: true });
    try {
      const result = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      const paths = result.passages.map((passage) => resolve(passage.path));
      expect(paths).toContain(resolve(plugin.甲));
      expect(result.semantic).toEqual({ state: 'off' });
      // 主力对话模型改请外壳代发：代发不成也不直连，搜索照字面结果。
      expect(plugin.requests()).toHaveLength(0);
      expect(plugin.hostCalls().some((call) => call.args['path'] === '/chat/completions')).toBe(
        true,
      );
    } finally {
      plugin.dispose();
    }
  });
});
