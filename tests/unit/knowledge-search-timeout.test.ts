import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_CHAT_SETTING_KEY,
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
} from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

type ApplyFn = (ctx: unknown, resources: unknown) => () => void;

interface TimedOut {
  step: string;
  waitedMs: number;
}

interface Passage {
  file: string;
  text: string;
}

interface McpResult {
  mode: string;
  note?: string;
  modelError?: string;
  timings?: { indexMs: number; literalMs: number; modelMs: number; timedOut: TimedOut[] };
  passages: Passage[];
}

interface SearchResult {
  passages: { path: string; text: string }[];
  mode: string;
  note?: string;
  timings?: { timedOut: TimedOut[] };
}

interface Service {
  mcp: (command: Record<string, unknown>) => Promise<McpResult>;
  search: (directory: string, question: string, limit?: number) => Promise<SearchResult>;
}

interface LogRow {
  time: string;
  caller: string;
  question: string;
  hits: number;
  mode: string;
  timings?: { timedOut?: TimedOut[] };
  note?: string;
  modelError?: string;
  error?: string;
}

const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const apply = ((await import(pluginUrl)) as { default: ApplyFn }).default;

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface SetupOptions {
  chatModel?: string;
  hangBuild?: boolean;
  brokenSettings?: boolean;
  chatFetchThrows?: boolean;
  noSecret?: boolean;
  indexRefreshIntervalMs?: number;
  indexWaitMs?: number;
  chatTargetWaitMs?: number;
  chatTimeoutMs?: number;
}

/**
 * 照 knowledge-chat-assist 的搭法起在线插件：fs 走基座能力，设置给知识目录，
 * 索引库先用 建立索引 建好一份「老库」，再按选项注入永不落地的建库、解密钥或模型请求。
 */
function setup(options: SetupOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pa-knowledge-timeout-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const dataRoot = join(root, 'data');
  const pluginData = join(dataRoot, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  // 老库里只有这一篇：字面命中不足阈值，要模型时会走扩词重排，不要模型时只按字面回。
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
  const buildCalls = { count: 0 };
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
        // 免密服务（secretRef 为 0）不带服务编号：模型请求走插件自己的 fetch，不请外壳代发。
        secretRef: options.noSecret === true ? 0 : 7,
        enabled: true,
      },
    ]),
  };
  if (options.chatModel !== undefined) values[KNOWLEDGE_CHAT_SETTING_KEY] = options.chatModel;
  // 插件拿不到密钥明文，也不该再找管家解密钥：真调了就记下来，用例末尾断言是 0。
  const secretCalls = { count: 0 };
  const caps = createPluginCapabilities('knowledge', { pluginDir: dataRoot, dataDir: pluginData });
  const ctx: Record<string, unknown> = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope ?? {}),
    'settings:service': {
      all: () =>
        options.brokenSettings === true ? Promise.resolve({}) : Promise.resolve({ values }),
    },
    'butler:secret': {
      reveal: () => {
        secretCalls.count += 1;
        return Promise.resolve({ ok: true, plaintext: 'test-key' });
      },
    },
    'model-services:service': { list: () => ({ services: [], problems: [] }) },
  };
  let service: Service | undefined;
  const resources: Record<string, unknown> = {
    dataDir: pluginData,
    pluginDir: dataRoot,
    knowledgeIndexFile: indexFile,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes] }),
    indexRefreshIntervalMs: options.indexRefreshIntervalMs ?? 600_000,
    // 默认模型请求永不落地、不响应中断：只有带时限的小函数能截住它。
    chatFetch: () => new Promise(() => undefined),
    ...(options.chatFetchThrows === true
      ? {
          // 取模型请求函数这一步就抛：走 findPassages 里那道兜底，异常不外抛但要留下原因。
          chatFetch: () => {
            throw new Error('模型请求函数没接上');
          },
        }
      : {}),
    // 带密钥的服务一律请外壳代发；假代办也永不落地、不响应中断。
    askHost: () => new Promise(() => undefined),
    chatTimeoutMs: options.chatTimeoutMs ?? 500,
    indexWaitMs: options.indexWaitMs ?? 10_000,
    chatTargetWaitMs: options.chatTargetWaitMs ?? 5_000,
    literalWaitMs: 15_000,
    graphWaitMs: 10_000,
    searchBudgetMs: 60_000,
    ...(options.hangBuild === true
      ? {
          buildKnowledgeIndex: () => {
            buildCalls.count += 1;
            return new Promise(() => undefined);
          },
        }
      : {}),
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as Service;
      return { dispose: () => undefined };
    },
  };
  const dispose = apply(ctx, resources);
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  // 日志写在插件数据目录（resources.dataDir）下，测试照同一处读。
  return { service, dispose, notes, dataDir: pluginData, buildCalls, secretCalls };
}

/** 读插件数据目录里那份调用日志，解析成行。 */
function logLines(dataDir: string): LogRow[] {
  const text = readFileSync(join(dataDir, '知识日志', '调用.jsonl'), 'utf8').trim();
  return text.split('\n').map((line) => JSON.parse(line) as LogRow);
}

describe('资料库搜索每一步带时限', () => {
  it('在途建库永不落地：搜索在时限内回字面结果，回包和日志都记下超时步', async () => {
    // 间隔给 0：第一次搜索就触发建库；建库永不落地，搜索最多等 indexWaitMs 就跳过。
    const h = setup({ hangBuild: true, indexRefreshIntervalMs: 0, indexWaitMs: 50 });
    try {
      const started = Date.now();
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      const elapsed = Date.now() - started;
      // 在时限内回话，不跟着卡住的建库等满。
      expect(elapsed).toBeLessThan(5000);
      expect(result.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
      expect(result.note).toContain('刷新索引超时，按字面结果');
      // timings 记下超时的步骤名和等了多久（经 service.search 的原始回包看）。
      const direct = await h.service.search(h.notes, '独有的词丁', 5);
      expect(direct.timings?.timedOut.some((item) => item.step === '刷新索引')).toBe(true);
      expect(direct.timings?.timedOut.find((item) => item.step === '刷新索引')?.waitedMs).toBe(50);
      // 调用日志记下超时的步骤名和等了多久。
      const entries = logLines(h.dataDir);
      const last = entries.at(-1);
      expect(last).toBeDefined();
      expect(last?.question).toBe('独有的词丁');
      expect(last?.timings?.timedOut?.some((item) => item.step === '刷新索引')).toBe(true);
      expect(last?.note).toContain('刷新索引超时');
    } finally {
      h.dispose();
    }
  });

  it('外壳代发一直不回：搜索按时退回字面，不再找管家解密钥', async () => {
    const h = setup({ chatModel: 'svc/chat-model' });
    try {
      const started = Date.now();
      const result = await h.service.search(h.notes, '独有的词丁', 5);
      const elapsed = Date.now() - started;
      // 外壳代发永不落地也不拖住搜索：带时限的小函数到点就退回字面。
      expect(elapsed).toBeLessThan(5000);
      expect(result.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
      expect(result.note).toContain('模型超时，按字面结果');
      expect(result.timings?.timedOut.some((item) => item.step === '模型调用')).toBe(true);
      // 带密钥的服务不再找管家解密钥：这条走不通的路已经删掉。
      expect(h.secretCalls.count).toBe(0);
    } finally {
      h.dispose();
    }
  });

  it('外壳代发一直不回也不拖住搜索：小预算内退回字面并记下这一步', async () => {
    const h = setup({ chatModel: 'svc/chat-model', chatTimeoutMs: 50 });
    try {
      const started = Date.now();
      const result = await h.service.search(h.notes, '独有的词丁', 5);
      const elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(5000);
      expect(result.mode).toBe('literal');
      expect(result.note).toBe('模型超时，按字面结果');
      expect(result.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
      expect(result.timings?.timedOut.some((item) => item.step === '模型调用')).toBe(true);
      expect(h.secretCalls.count).toBe(0);
    } finally {
      h.dispose();
    }
  });

  it('在途建库卡住时，第二次搜索不再被它拖住', async () => {
    const h = setup({ hangBuild: true, indexRefreshIntervalMs: 0, indexWaitMs: 50 });
    try {
      const firstStart = Date.now();
      const first = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      const firstElapsed = Date.now() - firstStart;
      const secondStart = Date.now();
      const second = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      const secondElapsed = Date.now() - secondStart;
      // 两次都在各自时限内回话：在途那次继续在后台跑，不把后面的搜索一起拖住。
      expect(firstElapsed).toBeLessThan(5000);
      expect(secondElapsed).toBeLessThan(5000);
      expect(first.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
      expect(second.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
      expect(second.note).toContain('刷新索引超时，按字面结果');
      // 在途只有一次，第二次共用，不重复建。
      expect(h.buildCalls.count).toBe(1);
    } finally {
      h.dispose();
    }
  });

  it('模型那半出错：不外抛、照字面回，回包和日志都写清是哪一步、为什么', async () => {
    const h = setup({ chatModel: 'svc/chat-model', noSecret: true, chatFetchThrows: true });
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      expect(result.passages.some((passage) => passage.text.includes('独有的词丁'))).toBe(true);
      expect(result.note).toContain('模型出错');
      // 原因跟着回包走：只说「模型出错」调用方分不出是没配、没额度还是请求根本没发出去。
      expect(result.modelError).toContain('模型请求函数没接上');
      const last = logLines(h.dataDir).at(-1);
      expect(last?.modelError).toContain('模型请求函数没接上');
    } finally {
      h.dispose();
    }
  });

  it('搜索报错也写一行日志，不让失败的搜索凭空消失', async () => {
    const h = setup({ brokenSettings: true });
    try {
      await expect(
        h.service.mcp({ type: 'knowledge', op: 'search', question: '独有的词丁', limit: 5 }),
      ).rejects.toThrow();
      const entries = logLines(h.dataDir);
      const last = entries.at(-1);
      expect(last).toBeDefined();
      expect(last?.question).toBe('独有的词丁');
      expect(last?.hits).toBe(0);
      expect(typeof last?.error).toBe('string');
      expect(last?.error).not.toBe('');
    } finally {
      h.dispose();
    }
  });
});
