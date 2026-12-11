import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_EMBEDDING_SETTING_KEY,
  MODEL_SERVICES_SETTING_KEY,
  SETTING_DEFINITIONS,
} from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

const commandsUrl = new URL('../../plugins/knowledge/server/commands.mjs', import.meta.url).href;
const indexUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const embeddingsUrl = new URL(
  '../../plugins/knowledge/server/knowledge-embeddings.mjs',
  import.meta.url,
).href;
const { handleKnowledgeCommand } = (await import(commandsUrl)) as {
  handleKnowledgeCommand: (
    ctx: unknown,
    service: Record<string, unknown>,
    payload: Record<string, unknown>,
    dependencies?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
};
const { default: applyKnowledge } = (await import(indexUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};
const { embedTexts } = (await import(embeddingsUrl)) as {
  embedTexts: (
    target: { baseUrl: string; model: string; serviceId?: string },
    texts: string[],
    fetchImpl: unknown,
    timeoutMs?: number,
    hostCall?: unknown,
  ) => Promise<{ ok: boolean; reason?: string }>;
};

interface Passage {
  readonly path: string;
  readonly title: string;
  readonly heading: string;
  readonly titlePath: readonly string[];
  readonly [key: string]: unknown;
}
interface SearchResult {
  readonly passages: Passage[];
  readonly semantic?: { readonly state: string; readonly reason?: string };
}
interface KnowledgeService {
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
  ask(question: string, passages: unknown[]): Promise<{ ok: boolean; answer?: string }>;
}

const roots: string[] = [];
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function settingsOf(key: string) {
  const found = SETTING_DEFINITIONS.find((definition) => definition.key === key);
  if (found === undefined) throw new Error('设置项不存在：' + key);
  return found;
}

function setup(options: { withNotes?: boolean } = {}) {
  const root = tempDir('feng-backend-copy-');
  const notes = join(root, 'notes');
  const data = join(root, 'data');
  const pluginData = join(data, '设置', '插件数据', 'knowledge');
  let indexFile = join(data, 'knowledge.sqlite');
  let noteFile = '';
  if (options.withNotes === true) {
    mkdirSync(notes, { recursive: true });
    mkdirSync(pluginData, { recursive: true });
    noteFile = join(notes, '番茄育苗.md');
    writeFileSync(noteFile, '# 番茄育苗\n\n## 浸种方法\n\n番茄先浸种再育苗。\n', 'utf8');
    indexFile = join(data, 'knowledge.sqlite');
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
  }
  const caps = createPluginCapabilities('knowledge', {
    pluginDir: data,
    dataDir: pluginData,
  });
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
  const ctx = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope),
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': { all: () => Promise.resolve({ values }) },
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
            embedding: text.includes('番茄') ? [1, 0] : [0, 1],
          })),
        }),
        { status: 200 },
      ),
    );
  };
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
  return { service, dispose, notes, noteFile, indexFile };
}

// 覆盖：plugins/knowledge/server/commands.mjs、plugins/knowledge/server/index.mjs、plugins/knowledge/server/knowledge-embeddings.mjs、packages/contracts/src/settings.ts
describe('资料库后端四处文案和入口', () => {
  it('ask 在命令白名单里，接到请求就走真服务的 ask 并把答案带回来', async () => {
    const h = setup();
    const calls: unknown[][] = [];
    h.service.ask = (question: string, passages: unknown[]) => {
      calls.push([question, passages]);
      return Promise.resolve({ ok: true, answer: '先浸种再育苗' });
    };
    try {
      const states: Record<string, unknown>[] = [];
      const ctx = {
        on: () => () => undefined,
        emit: (_event: string, payload: Record<string, unknown>) => states.push(payload),
      };
      const passages = [{ text: '番茄先浸种再育苗' }];
      const state = await handleKnowledgeCommand(
        ctx,
        h.service as unknown as Record<string, unknown>,
        { op: 'ask', question: '番茄怎么育苗', passages, requestId: 'r1' },
        { getSettings: () => Promise.resolve({ values: { 'knowledge.directory': h.notes } }) },
      );
      expect(state['ok']).toBe(true);
      expect(state['result']).toEqual({ ok: true, answer: '先浸种再育苗' });
      expect(state['requestId']).toBe('r1');
      expect(calls).toEqual([['番茄怎么育苗', passages]]);
      expect(states[0]).toBe(state);
    } finally {
      h.dispose();
    }
  });

  it('默认索引那路 title 是笔记名、heading 是小标题，不再重复', async () => {
    const h = setup({ withNotes: true });
    try {
      const result = await h.service.search(h.notes, '浸种', 10);
      const hit = result.passages.find((passage) => resolve(passage.path) === resolve(h.noteFile));
      expect(hit).toBeDefined();
      expect(hit?.title).toBe(basename(h.noteFile, '.md'));
      expect(hit?.heading).toBe('浸种方法');
      expect(hit?.titlePath).toEqual(['番茄育苗', '浸种方法']);
    } finally {
      h.dispose();
    }
  });

  it('没扫过目录时按意思找失败原因说资料后台整理，不再露扫描图', async () => {
    const h = setup();
    try {
      const result = await h.service.search(h.notes, '番茄怎么育苗', 5);
      expect(result.semantic).toEqual({
        state: 'failed',
        reason: '资料还在后台整理，这次先按字面找了，等几秒再问就能按意思找',
      });
      expect(JSON.stringify(result)).not.toContain('扫描图');
    } finally {
      h.dispose();
    }
  });

  it('带密钥服务连不上时按意思找失败原因不露外壳代为请求', async () => {
    const target = { baseUrl: 'https://embed.example.com/v1', model: 'bge-m3', serviceId: '7' };
    const missingCall = await embedTexts(target, ['一段文字'], () => {
      throw new Error('不该直连');
    });
    expect(missingCall).toEqual({
      ok: false,
      reason: '没能连上这个模型服务，稍后再试，或到设置的「模型服务」检查',
    });
    const failedCall = await embedTexts(
      target,
      ['一段文字'],
      () => {
        throw new Error('不该直连');
      },
      30_000,
      () =>
        Promise.resolve({ ok: false, reason: '插件「knowledge」没声明 host:modelServicesCall' }),
    );
    expect(failedCall).toEqual(missingCall);
    expect(JSON.stringify(failedCall)).not.toContain('外壳代为请求');
    expect(JSON.stringify(failedCall)).not.toContain('host:modelServicesCall');
  });

  it('资料文件夹标题显示资料文件夹，源码位置收进高级', () => {
    expect(settingsOf('knowledge.directory').aliases[0]).toBe('资料文件夹');
    expect(settingsOf('knowledge.repoRoot').advanced).toBe(true);
  });
});
