import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

type ApplyFn = (ctx: unknown, resources: unknown) => () => void;
interface Passage {
  text: string;
}
interface McpResult {
  mode: string;
  note?: string;
  modelError?: string;
  passages: Passage[];
  timings?: { modelMs: number };
}
interface Service {
  mcp: (command: Record<string, unknown>) => Promise<McpResult>;
}
type FetchImpl = (input: string | URL | Request, init?: RequestInit) => Promise<unknown>;

const chatUrl = new URL('../../plugins/knowledge/server/knowledge-chat.mjs', import.meta.url).href;
const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const chat = (await import(chatUrl)) as unknown as {
  chatTextFrom: (body: unknown) => string | null;
  chatBlockTypes: (body: unknown) => string;
  expandQuery: (
    q: string,
    t: Record<string, unknown>,
    o: Record<string, unknown>,
  ) => Promise<string[] | null>;
};
const apply = ((await import(pluginUrl)) as { default: ApplyFn }).default;

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(fetchImpl: FetchImpl, values: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-chat-model-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const dataRoot = join(root, 'data');
  const pluginData = join(dataRoot, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  writeFileSync(join(notes, '甲.md'), '# 甲\n\n独有的词甲，模型回包解析测试。\n');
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
  const caps = createPluginCapabilities('knowledge', { pluginDir: dataRoot, dataDir: pluginData });
  const ctx: Record<string, unknown> = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope ?? {}),
    'settings:service': {
      all: () =>
        Promise.resolve({
          values: {
            'knowledge.chatModel': 'feng',
            'knowledge.embeddingModel': '',
            'knowledge.directory': notes,
            ...values,
          },
        }),
    },
    'butler:secret': { reveal: () => ({ ok: true, plaintext: 'test-key' }) },
    'model-services:service': { list: () => ({ services: [], problems: [] }) },
  };
  mkdirSync(join(dataRoot, '设置', '风'), { recursive: true });
  writeFileSync(
    join(dataRoot, '设置', '风', '设置.json'),
    JSON.stringify({
      模型: {
        接口: 'anthropic-messages',
        地址: 'http://127.0.0.1:19999',
        模型名: 'chat-model',
        密钥: 'test-key',
      },
    }),
  );
  const calls: string[] = [];
  const wrapped: FetchImpl = (input, init) => {
    calls.push(typeof init?.body === 'string' ? init.body : JSON.stringify(init?.body ?? {}));
    return fetchImpl(input, init);
  };
  let service: Service | undefined;
  const resources: Record<string, unknown> = {
    dataDir: pluginData,
    pluginDir: dataRoot,
    knowledgeIndexFile: indexFile,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    indexRefreshIntervalMs: 600_000,
    chatFetch: wrapped,
    chatTimeoutMs: 500,
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as Service;
      return { dispose: () => undefined };
    },
  };
  const dispose = apply(ctx, resources);
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  const logFile = join(pluginData, '知识日志', '调用.jsonl');
  return { service, dispose, calls, logFile };
}

/** 按 system 提示区分扩词和挑段：扩词给一个字面命中的词，挑段把候选倒过来。 */
function fetchThinkingThenText(body: Record<string, unknown>) {
  const text = typeof body['system'] === 'string' ? body['system'] : '';
  if (text.includes('挑出最相关的前几段')) {
    return {
      content: [
        { type: 'thinking', thinking: '先想一下' },
        { type: 'text', text: '[1]' },
      ],
    };
  }
  return {
    content: [
      { type: 'thinking', thinking: '先想一下' },
      { type: 'text', text: '["独有的词甲"]' },
    ],
  };
}

function mcpFetch(body: string) {
  const payload = JSON.parse(body) as Record<string, unknown>;
  return Promise.resolve({
    ok: true,
    json: () => Promise.resolve(fetchThinkingThenText(payload)),
  });
}

describe('资料库主力模型的思考块与错因', () => {
  it('回复先思考后正文能取到正文', async () => {
    expect(
      chat.chatTextFrom({
        content: [
          { type: 'thinking', thinking: '想' },
          { type: 'text', text: '["甲"]' },
          { type: 'text', text: '["乙"]' },
        ],
      }),
    ).toBe('["甲"]');
    const fetchImpl: FetchImpl = (_input, init) =>
      mcpFetch(typeof init?.body === 'string' ? init.body : '{}');
    const h = setup(fetchImpl);
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '口语说法怎么整',
        limit: 1,
      });
      expect(chat.chatBlockTypes(fetchThinkingThenText({ system: '' }))).toBe('thinking,text');
      expect(result.mode).toBe('索引加对话模型扩词重排');
      expect(result.passages.some((passage) => passage.text.includes('独有的词甲'))).toBe(true);
      expect(result.note).toBeUndefined();
      expect(h.calls.length).toBeGreaterThan(0);
      for (const requestBody of h.calls) {
        const parsed = JSON.parse(requestBody) as { max_tokens: number };
        expect(parsed.max_tokens).toBe(4096);
      }
    } finally {
      h.dispose();
    }
  });

  it('只有思考块按没回处理，note 写明、日志 modelError 带块类型与原文', async () => {
    const onlyThinking = {
      content: [{ type: 'thinking', thinking: '想了半天没说', signature: '' }],
    };
    expect(chat.chatTextFrom(onlyThinking)).toBeNull();
    expect(chat.chatBlockTypes(onlyThinking)).toBe('thinking');
    const fetchImpl: FetchImpl = () =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(onlyThinking) });
    const h = setup(fetchImpl);
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词甲',
        limit: 1,
      });
      expect(result.mode).toBe('字面与标题索引');
      expect(result.note).toBe('上游模型只回了思考或空内容，按字面结果');
      expect(result.passages.some((passage) => passage.text.includes('独有的词甲'))).toBe(true);
      const lines = (await import('node:fs')).readFileSync(h.logFile, 'utf8').trim().split('\n');
      const last = JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>;
      expect(last['modelError']).toContain('回话里没有文字');
      expect(String(last['modelError'])).toContain('thinking');
      expect(String(last['modelError'])).toContain('想了半天没说');
    } finally {
      h.dispose();
    }
  });

  it('只有思考且 stop_reason=max_tokens 时错因写明令牌用完', async () => {
    const exhausted = {
      content: [{ type: 'thinking', thinking: '想了半天还没写出正文' }],
      stop_reason: 'max_tokens',
    };
    const fetchImpl: FetchImpl = () =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(exhausted) });
    const h = setup(fetchImpl);
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词甲',
        limit: 1,
      });
      expect(result.mode).toBe('字面与标题索引');
      const lines = (await import('node:fs')).readFileSync(h.logFile, 'utf8').trim().split('\n');
      const last = JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>;
      expect(String(last['modelError'])).toContain('思考用完了令牌上限');
    } finally {
      h.dispose();
    }
  });

  it('OpenAI 兼容回包 choices[0].finish_reason=length 也认作令牌用完', async () => {
    const exhausted = {
      choices: [
        {
          message: { content: null, reasoning_content: '想了半天还没写出正文' },
          finish_reason: 'length',
        },
      ],
    };
    expect(chat.chatTextFrom(exhausted)).toBeNull();
    const fetchImpl: FetchImpl = () =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(exhausted) });
    const h = setup(fetchImpl);
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词甲',
        limit: 1,
      });
      expect(result.mode).toBe('字面与标题索引');
      expect(result.passages.some((passage) => passage.text.includes('独有的词甲'))).toBe(true);
      const lines = (await import('node:fs')).readFileSync(h.logFile, 'utf8').trim().split('\n');
      const last = JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>;
      expect(String(last['modelError'])).toContain('思考用完了令牌上限');
      expect(String(last['modelError'])).toContain('length');
    } finally {
      h.dispose();
    }
  });

  it('HTTP 出错时 modelError 记状态码与错误原文前 300 字', async () => {
    let seq = 0;
    const fetchImpl: FetchImpl = () => {
      seq += 1;
      if (seq === 1) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ content: [{ type: 'text', text: '["独有的词甲"]' }] }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 503,
        text: () => Promise.resolve('模型服务暂不可用：上游限流 '.repeat(50)),
      });
    };
    const h = setup(fetchImpl);
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '口语说法怎么整',
        limit: 1,
      });
      expect(result.mode).toBe('字面与标题索引');
      const lines = (await import('node:fs')).readFileSync(h.logFile, 'utf8').trim().split('\n');
      const last = JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>;
      const reason = typeof last['modelError'] === 'string' ? last['modelError'] : '';
      expect(reason).toContain('HTTP 503');
      expect(reason).toContain('上游限流');
      expect(reason.length).toBeLessThan(400);
    } finally {
      h.dispose();
    }
  });
});
