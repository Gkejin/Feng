import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FENG_MODEL_SETTING_KEY,
  KNOWLEDGE_CHAT_SETTING_KEY,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
} from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

type ApplyFn = (ctx: unknown, resources: unknown) => () => void;
interface ChatTarget {
  api: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  secretRef: number;
}
interface ChatModule {
  expandQuery: (q: string, t: ChatTarget, o: Record<string, unknown>) => Promise<string[] | null>;
  rerankPassages: (
    p: { text: string }[],
    q: string,
    t: ChatTarget,
    o: Record<string, unknown>,
  ) => Promise<{ ok: boolean; passages: { text: string }[] }>;
  resolveChatTarget: (raw: string, deps: Record<string, unknown>) => ChatTarget | null;
}
interface Passage {
  file: string;
  text: string;
}
interface McpResult {
  mode: string;
  note?: string;
  timings?: { indexMs: number; literalMs: number; modelMs: number };
  passages: Passage[];
}
interface Service {
  mcp: (command: Record<string, unknown>) => Promise<McpResult>;
}
interface FetchCall {
  url: string;
  body: Record<string, unknown>;
}
type FetchImpl = (input: string | URL | Request, init?: RequestInit) => Promise<unknown>;

const chatUrl = new URL('../../plugins/knowledge/server/knowledge-chat.mjs', import.meta.url).href;
const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const chat = (await import(chatUrl)) as unknown as ChatModule;
const apply = ((await import(pluginUrl)) as { default: ApplyFn }).default;

const TARGET: ChatTarget = {
  api: 'openai-completions',
  baseUrl: 'http://127.0.0.1:19999/v1',
  model: 'chat-model',
  apiKey: '',
  secretRef: 0,
};
const MARKERS = ['甲一', '乙二', '丙三'];
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 记下每次请求的网址和 body，按 system 提示决定回扩词、挑段还是问答。 */
function makeFetch(reply: (body: Record<string, unknown>) => unknown) {
  const calls: FetchCall[] = [];
  const fetchImpl: FetchImpl = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
      string,
      unknown
    >;
    calls.push({ url, body });
    const answer = reply(body);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) });
  };
  return { fetchImpl, calls };
}

function contentOf(body: Record<string, unknown>): string {
  const messages = body['messages'];
  if (Array.isArray(messages) && messages.length > 1) {
    const item = messages[1] as { content?: unknown };
    return typeof item.content === 'string' ? item.content : '';
  }
  return typeof body['system'] === 'string' ? body['system'] : '';
}

/** 扩词给一个能命中的词；挑段把候选整段倒过来，顺序变化一眼看得见。 */
function smartReply(body: Record<string, unknown>) {
  const user = contentOf(body);
  if (user.includes('备选段落')) {
    const picked = user
      .split('\n')
      .filter((line) => /^\d+\. /u.test(line))
      .map((line) => Number(line.slice(0, line.indexOf('.'))))
      .reverse();
    return { choices: [{ message: { content: JSON.stringify(picked) } }] };
  }
  return { choices: [{ message: { content: JSON.stringify(['统一索引标记词']) } }] };
}

function markerOf(text: string): string | undefined {
  return MARKERS.find((marker) => text.includes(marker));
}

interface SetupOptions {
  chatModel?: string;
  fetchImpl?: FetchImpl;
  fengModel?: string;
  fengSettings?: Record<string, unknown>;
  timeoutMs?: number;
}

function setup(options: SetupOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pa-knowledge-chat-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const dataRoot = join(root, 'data');
  const pluginData = join(dataRoot, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  for (const [index, marker] of MARKERS.entries()) {
    writeFileSync(
      join(notes, index + '.md'),
      '# 笔记' + index + '\n\n统一索引标记词，' + marker + '。\n',
    );
  }
  writeFileSync(join(notes, '丁.md'), '# 丁\n\n独有的词丁，只有这里出现。\n');
  const indexFile = join(dataRoot, 'knowledge.sqlite');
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
  if (options.fengSettings !== undefined) {
    mkdirSync(join(dataRoot, '设置', '风'), { recursive: true });
    writeFileSync(
      join(dataRoot, '设置', '风', '设置.json'),
      JSON.stringify({ 模型: options.fengSettings }),
    );
  }
  const calls: FetchCall[] = [];
  const fetchImpl: FetchImpl = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
      string,
      unknown
    >;
    calls.push({ url, body });
    if (options.fetchImpl !== undefined) return options.fetchImpl(input, init);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(smartReply(body)) });
  };
  const values: Record<string, unknown> = {
    'knowledge.directory': notes,
    [KNOWLEDGE_EMBEDDING_SETTING_KEY]: '',
    [MODEL_SERVICES_SETTING_KEY]: JSON.stringify([
      {
        id: 'svc',
        type: 'openai-compatible',
        name: '测试对话',
        baseUrl: 'http://127.0.0.1:19999/v1',
        models: ['chat-model'],
        secretRef: 7,
        enabled: true,
      },
    ]),
  };
  if (options.chatModel !== undefined) values[KNOWLEDGE_CHAT_SETTING_KEY] = options.chatModel;
  if (options.fengModel !== undefined) values[FENG_MODEL_SETTING_KEY] = options.fengModel;
  const caps = createPluginCapabilities('knowledge', { pluginDir: dataRoot, dataDir: pluginData });
  const ctx: Record<string, unknown> = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope ?? {}),
    'settings:service': { all: () => Promise.resolve({ values }) },
    'butler:secret': { reveal: () => ({ ok: true, plaintext: 'test-key' }) },
    'model-services:service': { list: () => ({ services: [], problems: [] }) },
  };
  let service: Service | undefined;
  const resources: Record<string, unknown> = {
    dataDir: pluginData,
    pluginDir: dataRoot,
    knowledgeIndexFile: indexFile,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    indexRefreshIntervalMs: 600_000,
    chatFetch: fetchImpl,
    chatTimeoutMs: options.timeoutMs ?? 500,
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as Service;
      return { dispose: () => undefined };
    },
  };
  const dispose = apply(ctx, resources);
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return { service, dispose, calls, notes };
}

describe('知识库主力对话模型', () => {
  it('解析设置：空串不启用、feng 两种来路、服务编号按清单找', () => {
    expect(chat.resolveChatTarget('', {})).toBeNull();
    const fromLaunch = chat.resolveChatTarget('feng', {
      fengConfig: {
        api: 'openai-completions',
        baseUrl: 'http://192.0.2.10:9999/v1',
        model: '甲',
        apiKey: 'k',
      },
    });
    expect(fromLaunch).toMatchObject({
      api: 'openai-completions',
      baseUrl: 'http://192.0.2.10:9999/v1',
      model: '甲',
      secretRef: 0,
    });
    const fromFile = chat.resolveChatTarget('feng', {
      fengConfig: {
        模型: {
          接口: 'anthropic-messages',
          地址: 'http://192.0.2.11:8888',
          模型名: '乙',
          密钥: 'k',
        },
      },
    });
    expect(fromFile).toMatchObject({ api: 'anthropic-messages', model: '乙' });
    const services = [
      {
        id: 'svc',
        type: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:19999/v1',
        models: ['chat-model'],
        secretRef: 7,
        enabled: true,
      },
    ];
    expect(chat.resolveChatTarget('svc/chat-model', { services })).toMatchObject({
      model: 'chat-model',
      secretRef: 7,
    });
    expect(chat.resolveChatTarget('svc/没有的', { services })).toBeNull();
  });

  it('扩词拿数组回关键词；fetch 抛错或超时回 null，不抛', async () => {
    const ok = makeFetch(() => ({
      choices: [{ message: { content: JSON.stringify(['词一', '词二', '词三']) } }],
    }));
    expect(
      await chat.expandQuery('怎么整', TARGET, { fetch: ok.fetchImpl, timeoutMs: 500 }),
    ).toEqual(['词一', '词二', '词三']);
    const boom: FetchImpl = () => Promise.reject(new Error('服务挂了'));
    expect(await chat.expandQuery('怎么整', TARGET, { fetch: boom, timeoutMs: 500 })).toBeNull();
    const hang: FetchImpl = (_url, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('超时'))),
      );
    expect(await chat.expandQuery('怎么整', TARGET, { fetch: hang, timeoutMs: 15 })).toBeNull();
  });

  it('挑段按编号重排；失败回原序并标 ok:false', async () => {
    const passages = [{ text: '一' }, { text: '二' }, { text: '三' }];
    const ok = makeFetch(() => ({ choices: [{ message: { content: '[3,1]' } }] }));
    expect(
      await chat.rerankPassages(passages, '问题', TARGET, {
        fetch: ok.fetchImpl,
        topN: 2,
        timeoutMs: 500,
      }),
    ).toEqual({
      ok: true,
      passages: [{ text: '三' }, { text: '一' }],
    });
    const boom: FetchImpl = () => Promise.reject(new Error('挂了'));
    expect(
      await chat.rerankPassages(passages, '问题', TARGET, { fetch: boom, topN: 2, timeoutMs: 500 }),
    ).toEqual({
      ok: false,
      passages: [{ text: '一' }, { text: '二' }],
    });
  });

  it('默认字面快搜不调模型：命中够多就只回字面结果', async () => {
    const h = setup({ chatModel: 'svc/chat-model' });
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '统一索引标记词',
        limit: 5,
      });
      expect(h.calls).toHaveLength(0);
      expect(result.mode).toBe('字面与标题索引');
      expect(result.passages.length).toBeGreaterThanOrEqual(3);
    } finally {
      h.dispose();
    }
  });

  it('命中不足自动扩词补搜并按模型编号重排，回包写明这次怎么找的', async () => {
    const h = setup({ chatModel: 'svc/chat-model' });
    try {
      const literal = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '统一索引标记词',
        limit: 3,
      });
      const literalOrder = literal.passages
        .map((passage) => markerOf(passage.text))
        .filter(Boolean);
      expect(literalOrder).toHaveLength(3);
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '口语里的说法怎么整',
        limit: 2,
      });
      expect(h.calls).toHaveLength(2);
      expect(h.calls[0]?.url).toContain('/chat/completions');
      expect(result.mode).toBe('索引加对话模型扩词重排');
      expect(result.passages.map((passage) => markerOf(passage.text))).toEqual(
        literalOrder.reverse().slice(0, 2),
      );
    } finally {
      h.dispose();
    }
  });

  it('smart 请求即使字面命中够多也走扩词重排', async () => {
    const h = setup({ chatModel: 'svc/chat-model' });
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '统一索引标记词',
        smart: true,
        limit: 2,
      });
      expect(h.calls).toHaveLength(2);
      expect(result.mode).toBe('索引加对话模型扩词重排');
    } finally {
      h.dispose();
    }
  });

  it('填 feng 复用风当前模型：先照 feng.model 找服务，没选再读设置.json', async () => {
    const h = setup({ chatModel: 'feng', fengModel: 'svc/chat-model' });
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '口语里的说法怎么整',
        limit: 2,
      });
      expect(h.calls[0]?.url).toBe('http://127.0.0.1:19999/v1/chat/completions');
      expect(h.calls[0]?.body['model']).toBe('chat-model');
      expect(JSON.stringify(result)).not.toContain('test-key');
    } finally {
      h.dispose();
    }
    const f = setup({
      chatModel: 'feng',
      fengSettings: {
        接口: 'anthropic-messages',
        地址: 'http://192.0.2.11:8888',
        模型名: 'json-chat',
        密钥: 'json-secret',
      },
    });
    try {
      await f.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '口语里的说法怎么整',
        limit: 2,
      });
      expect(f.calls[0]?.url).toBe('http://192.0.2.11:8888/v1/messages');
      expect(f.calls[0]?.body['model']).toBe('json-chat');
    } finally {
      f.dispose();
    }
  });

  it('模型报错或超时自动降级为字面结果，不抛错，回包写明说明', async () => {
    const boom: FetchImpl = () => Promise.reject(new Error('服务挂了'));
    const h = setup({ chatModel: 'svc/chat-model', fetchImpl: boom });
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      expect(result.mode).toBe('字面与标题索引');
      expect(result.note).toBe('模型出错，按字面结果');
      expect(result.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
    } finally {
      h.dispose();
    }
    const hang: FetchImpl = (_url, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('超时'))),
      );
    const t = setup({ chatModel: 'svc/chat-model', fetchImpl: hang, timeoutMs: 15 });
    try {
      const result = await t.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      expect(result.mode).toBe('字面与标题索引');
      expect(result.note).toBe('模型超时，按字面结果');
      expect(result.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
    } finally {
      t.dispose();
    }
  });

  it('慢模型在预算内退回字面结果，回包带各步耗时', async () => {
    const hang: FetchImpl = (_url, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('超时'))),
      );
    const h = setup({ chatModel: 'svc/chat-model', fetchImpl: hang, timeoutMs: 20 });
    try {
      const started = Date.now();
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      const elapsed = Date.now() - started;
      expect(result.mode).toBe('字面与标题索引');
      expect(result.note).toBe('模型超时，按字面结果');
      // 慢模型在预算内退回，不会一直等满管道超时。
      expect(elapsed).toBeLessThan(5000);
      expect(result.timings?.indexMs).toBeTypeOf('number');
      expect(result.timings?.literalMs).toBeTypeOf('number');
      expect(result.timings?.modelMs).toBeTypeOf('number');
      expect(result.timings?.modelMs).toBeLessThan(5000);
      expect(result.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('可选嵌入模型留空照常按字面工作，不发向量请求', async () => {
    const h = setup({ chatModel: 'svc/chat-model' });
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '统一索引标记词',
        limit: 5,
      });
      expect(result.passages.length).toBeGreaterThan(0);
      expect(h.calls.some((call) => call.url.includes('embeddings'))).toBe(false);
    } finally {
      h.dispose();
    }
  });
});
