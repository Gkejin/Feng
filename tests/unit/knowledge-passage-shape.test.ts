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
  readonly matched?: readonly string[];
  readonly titlePath?: readonly string[];
  readonly tags?: readonly string[];
  readonly [key: string]: unknown;
}
interface SearchResult {
  readonly passages: Passage[];
  readonly semantic?: { readonly state: string };
}
interface KnowledgeService {
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
  passages(directory: string, question: string, limit?: number): Promise<SearchResult>;
}
type AskHost = (op: string, args: Record<string, unknown>) => Promise<unknown>;

const roots: string[] = [];
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 界面画一段原文要用到的字段：缺一个就整块面板崩（t2085 点「再多找 5 段」）。 */
const 必有字段 = [
  'path',
  'title',
  'heading',
  'dir',
  'titlePath',
  'tags',
  'startLine',
  'endLine',
  'text',
  'deprecated',
  'score',
  'matched',
];

function 建资料文件夹(名称: string) {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-passage-shape-' + 名称 + '-'));
  roots.push(root);
  const notes = join(root, 'notes');
  const data = join(root, 'data');
  const pluginData = join(data, '设置', '插件数据', 'knowledge');
  mkdirSync(notes, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  return { notes, data, pluginData };
}

function 建字面索引(notes: string, data: string) {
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
  return indexFile;
}

/** 起一份资料库插件：索引库已经建好，搜索时不刷库（免得把测试拖慢、也免得扫到别的目录）。 */
function 起插件(选项: {
  notes: string;
  data: string;
  pluginData: string;
  indexFile: string;
  withModel?: boolean;
  askHost?: AskHost;
}) {
  const caps = createPluginCapabilities('knowledge', {
    pluginDir: 选项.data,
    dataDir: 选项.pluginData,
  });
  const values: Record<string, unknown> = { 'knowledge.directory': 选项.notes };
  if (选项.withModel === true) {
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
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope),
    on: () => () => undefined,
    emit: () => undefined,
    'settings:service': { all: () => Promise.resolve({ values }) },
    ...(选项.withModel === true
      ? {
          // 基座给非管家插件的密钥服务只有 take：资料库取不到明文，只能请外壳代发。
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
        }
      : {}),
  };
  let service: KnowledgeService | undefined;
  const dispose = applyKnowledge(ctx, {
    dataDir: 选项.pluginData,
    pluginDir: 选项.data,
    knowledgeIndexFile: 选项.indexFile,
    indexRefreshIntervalMs: 600_000,
    knowledgeScope: () => Promise.resolve({ directory: 选项.notes, roots: [选项.notes] }),
    ...(选项.askHost === undefined ? {} : { askHost: 选项.askHost }),
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as KnowledgeService;
      return { dispose: () => undefined };
    },
  });
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return { service, dispose };
}

/** 每段都得是这套形状：matched 一定是字符串数组，必有字段一个不缺。 */
function 检查形状(passages: Passage[]) {
  expect(passages.length).toBeGreaterThan(0);
  for (const passage of passages) {
    expect(Array.isArray(passage.matched)).toBe(true);
    expect(Object.keys(passage)).toEqual(expect.arrayContaining(必有字段));
    expect(typeof passage.path).toBe('string');
    expect(Array.isArray(passage.titlePath)).toBe(true);
    expect(Array.isArray(passage.tags)).toBe(true);
  }
}

describe('资料库回包里的段落形状', () => {
  it('字面索引那路：每段都带 matched 数组，界面不会因为缺字段崩掉', async () => {
    const { notes, data, pluginData } = 建资料文件夹('indexed');
    const 笔记 = join(notes, '番茄育苗.md');
    writeFileSync(笔记, '# 番茄育苗\n\n番茄育苗先浸种，再撒在育苗盘里，出苗后间苗。\n');
    const indexFile = 建字面索引(notes, data);
    const plugin = 起插件({ notes, data, pluginData, indexFile });
    try {
      // 「再多找 5 段」走的是 passages，字面索引那路直接把它造的段落交给界面。
      const 回包 = await plugin.service.passages(notes, '番茄怎么育苗', 10);
      检查形状(回包.passages);
      const 命中 = 回包.passages.find((passage) => resolve(passage.path) === resolve(笔记));
      expect(命中).toBeDefined();
      // 字面索引那路也按问句和段落正文算命中词：界面才看得出这段是靠哪几个词搜到的，
      // 不会把靠关键词搜到的段落标成「按意思找到的」。
      expect(命中?.matched).toEqual(expect.arrayContaining(['番茄', '育苗']));
      expect(命中?.matched?.length).toBeGreaterThan(0);
    } finally {
      plugin.dispose();
    }
  });

  it('按词扫图那路：matched 是命中的词项数组', async () => {
    const { notes, data, pluginData } = 建资料文件夹('words');
    const 笔记 = join(notes, '番茄育苗.md');
    writeFileSync(笔记, '# 番茄育苗\n\n番茄育苗先浸种，再撒在育苗盘里。\n');
    // 不建索引库：字面索引那路交回 null，落到按词扫图找。
    const plugin = 起插件({ notes, data, pluginData, indexFile: join(data, 'knowledge.sqlite') });
    try {
      const 回包 = await plugin.service.search(notes, '番茄育苗', 5);
      检查形状(回包.passages);
      const 命中 = 回包.passages.find((passage) => resolve(passage.path) === resolve(笔记));
      expect(命中).toBeDefined();
      expect(Array.isArray(命中?.matched)).toBe(true);
      expect((命中?.matched ?? []).length).toBeGreaterThan(0);
    } finally {
      plugin.dispose();
    }
  });

  it('按意思找那路：只有意思上命中的那段也带 matched 数组', async () => {
    const { notes, data, pluginData } = 建资料文件夹('semantic');
    const 甲 = join(notes, '甲.md');
    const 乙 = join(notes, '乙.md');
    writeFileSync(甲, '# 甲\n\n猫在窗边看着小鸟。\n');
    writeFileSync(乙, '# 乙\n\n小路和树荫很安静。\n');
    const indexFile = 建字面索引(notes, data);
    const 问句 = '猫在窗边';
    const askHost: AskHost = (op, args) => {
      if (op !== 'modelServicesCall') throw new Error('资料库不该要这项代办：' + op);
      const parsed = (args['body'] ?? {}) as { input?: string[] | string };
      const texts = Array.isArray(parsed.input) ? parsed.input : [String(parsed.input ?? '')];
      return Promise.resolve({
        ok: true,
        status: 200,
        body: {
          data: texts.map((text, index) => ({
            index,
            // 问句和乙同向：乙字面上一个词都不沾，只靠意思找到。
            embedding: text === 问句 || text.includes('小路和树荫') ? [1, 0] : [0, 1],
          })),
        },
      });
    };
    const plugin = 起插件({
      notes,
      data,
      pluginData,
      indexFile,
      withModel: true,
      askHost,
    });
    try {
      let 回包: SearchResult | undefined;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        回包 = await plugin.service.search(notes, 问句, 5);
        if (回包.semantic?.state === 'ready') break;
        await new Promise((done) => setTimeout(done, 10));
      }
      expect(回包?.semantic?.state).toBe('ready');
      const passages = 回包?.passages ?? [];
      检查形状(passages);
      const 按意思 = passages.find((passage) => resolve(passage.path) === resolve(乙));
      expect(按意思).toBeDefined();
      expect(按意思?.matched).toEqual([]);
      expect(passages.map((passage) => resolve(passage.path))).toContain(resolve(甲));
    } finally {
      plugin.dispose();
    }
  });
});
