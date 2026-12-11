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

/** 测试里用的占位密钥：只证明它不出现在请求和回包里，不是真密钥。 */
const FAKE_KEY = 'test-key-not-real';

interface SearchResult {
  readonly passages: readonly { readonly path: string; readonly text: string }[];
  readonly semantic: { readonly state: string; readonly reason?: string };
  readonly mode: string;
}
interface KnowledgeService {
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
  ask(
    question: string,
    passages: readonly { readonly text: string }[],
  ): Promise<{ ok: boolean; answer: string; reason?: string }>;
  graph(directory: string): Promise<unknown>;
}

const originalFetch = globalThis.fetch;
const roots: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface HostCall {
  readonly op: string;
  readonly args: Record<string, unknown>;
}

/**
 * 造一个已建好字面索引的资料文件夹。带密钥的模型服务只给服务编号，插件拿不到明文：
 * 请求一律经注入的 askHost 走外壳代发，直连 fetch 一次都不该发生。
 */
function setup(options: {
  embedding?: boolean;
  chat?: boolean;
  chatType?: 'openai-compatible' | 'anthropic';
}) {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-host-call-'));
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

  // 直连请求一次都不该发：真发了就记下来，测试末尾断言它是空的。
  const directRequests: string[] = [];
  globalThis.fetch = (input: string | URL | Request) => {
    directRequests.push(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    return Promise.resolve(new Response('{}', { status: 500 }));
  };

  const values: Record<string, unknown> = { 'knowledge.directory': notes };
  const services: Record<string, unknown>[] = [];
  if (options.embedding === true) {
    services.push({
      id: 'embed',
      type: 'openai-compatible',
      name: '测试嵌入',
      baseUrl: 'https://embed.example.com/v1',
      secretRef: 1,
      enabled: true,
      models: ['bge-m3'],
    });
    values[KNOWLEDGE_EMBEDDING_SETTING_KEY] = 'embed/bge-m3';
  }
  if (options.chat === true) {
    const anthropic = options.chatType === 'anthropic';
    services.push({
      id: 'chat',
      type: anthropic ? 'anthropic' : 'openai-compatible',
      name: '测试对话',
      // Anthropic 的地址在设置里剥掉结尾 /v1，由外壳代发时按类型补回。
      baseUrl: anthropic ? 'https://chat.example.com' : 'https://chat.example.com/v1',
      secretRef: 2,
      enabled: true,
      models: ['gpt-test'],
    });
    values[KNOWLEDGE_CHAT_SETTING_KEY] = 'chat/gpt-test';
  }
  values[MODEL_SERVICES_SETTING_KEY] = JSON.stringify(services);

  const caps = createPluginCapabilities('knowledge', { pluginDir: data, dataDir: pluginData });
  const ctx = {
    fs: caps.fs,
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': { all: () => Promise.resolve({ values }) },
    // 基座给非管家插件的密钥服务只有 take：插件本来就取不到明文。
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
  const hostCalls: HostCall[] = [];
  const askHost = (op: string, args: Record<string, unknown>) => {
    hostCalls.push({ op, args });
    if (op !== 'modelServicesCall') {
      throw new Error('资料库不该要这项代办：' + op);
    }
    if (args['path'] === '/embeddings') {
      const body = args['body'] as { input?: string[] };
      const texts = Array.isArray(body.input) ? body.input : [];
      return Promise.resolve({
        ok: true,
        status: 200,
        body: {
          data: texts.map((text, index) => ({
            index,
            // 查询和乙同向：甲字面命中，乙只由按意思找补进来。
            embedding: text.includes('猫在窗边') || text.includes('小路和树荫') ? [1, 0] : [0, 1],
          })),
        },
      });
    }
    if (args['path'] === '/chat/completions') {
      return Promise.resolve({
        ok: true,
        status: 200,
        body: { choices: [{ message: { content: '猫在窗边' } }] },
      });
    }
    if (args['path'] === '/messages') {
      return Promise.resolve({
        ok: true,
        status: 200,
        body: { content: [{ type: 'text', text: '猫在窗边' }] },
      });
    }
    return Promise.resolve({ ok: false, reason: '外壳不认识这个接口' });
  };

  let service: KnowledgeService | undefined;
  const dispose = applyKnowledge(ctx, {
    dataDir: pluginData,
    pluginDir: data,
    knowledgeIndexFile: indexFile,
    indexRefreshIntervalMs: 600_000,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    askHost,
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
    hostCalls: () => hostCalls,
    directRequests: () => directRequests,
  };
}

describe('带密钥的模型服务由外壳代发', () => {
  it('按意思找经外壳代发嵌入请求，向量结果并进搜索，直连一次都没发', async () => {
    const plugin = setup({ embedding: true });
    try {
      // 先拿一次扫描图，语义那一路才会真去算向量。
      await plugin.service.graph(plugin.notes);
      let result: SearchResult | undefined;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        result = await plugin.service.search(plugin.notes, '猫在窗边', 5);
        if (result.semantic.state === 'ready') break;
        await new Promise((done) => setTimeout(done, 10));
      }
      expect(result?.semantic.state).toBe('ready');
      const paths = result?.passages.map((passage) => resolve(passage.path)) ?? [];
      // 甲是字面命中；乙只由按意思找补进来，说明向量结果真的并进了搜索。
      expect(paths).toContain(resolve(plugin.甲));
      expect(paths).toContain(resolve(plugin.乙));

      const calls = plugin.hostCalls();
      const embeddingCalls = calls.filter((call) => call.args['path'] === '/embeddings');
      expect(embeddingCalls.length).toBeGreaterThan(0);
      for (const call of embeddingCalls) {
        expect(call.op).toBe('modelServicesCall');
        expect(call.args['serviceId']).toBe('embed');
        const body = call.args['body'] as Record<string, unknown>;
        expect(body['model']).toBe('bge-m3');
        expect(Array.isArray(body['input'])).toBe(true);
      }
      // 插件只交服务编号和请求体：地址、密钥明文都不该出现在代发请求里。
      expect(JSON.stringify(calls)).not.toContain(FAKE_KEY);
      expect(JSON.stringify(calls)).not.toContain('embed.example.com');
      expect(plugin.directRequests()).toHaveLength(0);
    } finally {
      plugin.dispose();
    }
  });

  it('问答经外壳代发对话请求，回的是外壳代发的回话，直连一次都没发', async () => {
    const plugin = setup({ chat: true });
    try {
      const answer = await plugin.service.ask('猫在窗边吗', [{ text: '猫在窗边看着小鸟。' }]);
      expect(answer).toEqual({ ok: true, answer: '猫在窗边' });
      const calls = plugin.hostCalls();
      const chatCalls = calls.filter((call) => call.args['path'] === '/chat/completions');
      expect(chatCalls).toHaveLength(1);
      expect(chatCalls[0]?.op).toBe('modelServicesCall');
      expect(chatCalls[0]?.args['serviceId']).toBe('chat');
      const body = chatCalls[0]?.args['body'] as Record<string, unknown>;
      expect(body['model']).toBe('gpt-test');
      expect(JSON.stringify(calls)).not.toContain(FAKE_KEY);
      expect(JSON.stringify(calls)).not.toContain('chat.example.com');
      expect(plugin.directRequests()).toHaveLength(0);
    } finally {
      plugin.dispose();
    }
  });

  it('Anthropic 服务问答只交逻辑路径 /messages，由外壳按类型补 /v1，直连一次都没发', async () => {
    const plugin = setup({ chat: true, chatType: 'anthropic' });
    try {
      const answer = await plugin.service.ask('猫在窗边吗', [{ text: '猫在窗边看着小鸟。' }]);
      expect(answer).toEqual({ ok: true, answer: '猫在窗边' });
      const chatCalls = plugin.hostCalls().filter((call) => call.args['path'] === '/messages');
      expect(chatCalls).toHaveLength(1);
      expect(chatCalls[0]?.op).toBe('modelServicesCall');
      expect(chatCalls[0]?.args['serviceId']).toBe('chat');
      const body = chatCalls[0]?.args['body'] as Record<string, unknown>;
      expect(body['model']).toBe('gpt-test');
      // Anthropic 的 system 走顶层字段，OpenAI 兼容的 system 在 messages 里。
      expect(typeof body['system']).toBe('string');
      expect(JSON.stringify(plugin.hostCalls())).not.toContain(FAKE_KEY);
      expect(JSON.stringify(plugin.hostCalls())).not.toContain('chat.example.com');
      expect(plugin.directRequests()).toHaveLength(0);
    } finally {
      plugin.dispose();
    }
  });

  it('搜索里的扩词重排也经外壳代发，模型回话照旧参与挑段', async () => {
    const plugin = setup({ chat: true });
    try {
      const result = await plugin.service.search(plugin.notes, '猫在窗边', 5);
      const chatCalls = plugin
        .hostCalls()
        .filter((call) => call.args['path'] === '/chat/completions');
      // 字面命中不足 3 条，扩词和挑段各一次，都走外壳代发。
      expect(chatCalls.length).toBeGreaterThan(0);
      expect(result.passages.some((passage) => passage.text.includes('猫在窗边'))).toBe(true);
      expect(plugin.directRequests()).toHaveLength(0);
    } finally {
      plugin.dispose();
    }
  });
});
