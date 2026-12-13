// 覆盖：资料库
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KNOWLEDGE_CHAT_SETTING_KEY, MODEL_SERVICES_SETTING_KEY } from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

type ApplyFn = (ctx: unknown, resources: unknown) => () => void;

interface Passage {
  path: string;
  startLine: number;
  text: string;
}

interface SearchResult {
  passages: Passage[];
  mode: string;
  note?: string;
  modelError?: string;
  timings?: { indexMs: number; literalMs: number; modelMs: number };
}

interface McpResult {
  passages: { file: string; text: string }[];
  note?: string;
}

interface Service {
  search: (directory: string, question: string, limit?: number) => Promise<SearchResult>;
  mcp: (command: Record<string, unknown>) => Promise<McpResult>;
}

interface LogRow {
  question: string;
  hits: number;
  note?: string;
  modelError?: string;
}

const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const apply = ((await import(pluginUrl)) as { default: ApplyFn }).default;

const 临时目录: string[] = [];

afterEach(() => {
  for (const dir of 临时目录.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// 照本机真实资料的形状铺一份：任务中心.md 里「派活」「卡」都有、就是没有「派活卡」三个字连写，
// 问句「派活卡怎么写」只能靠二字窗口加路径加权命中它；测过账本那份在仓库的 docs/测试状态 下。
const 任务中心正文 = [
  '# 任务中心',
  '',
  '已做｜主脑在风里发布、拆细、改、验收任务，派活程序替成员领活、给它一份工作副本、起会话。',
  '',
  '## 派活规则',
  '',
  '派活程序替成员领活；派活规则插件答派给谁；派活卡上写清改哪些文件、步骤和验法。',
  '',
  '## 特殊情况怎么处理',
  '',
  '成员报卡住就标卡住，退回还是换人由主脑定；卡住的活不占名额，下一轮重新派活。',
  '任务卡丢了、卡住的次数超过三次，派活程序报停摆。',
].join('\n');
const 计划卡正文 = [
  '# 计划卡和决策门怎么做',
  '',
  '计划卡写清步骤和验法，卡住怎么退回、怎么换人，做完再走决策门。',
].join('\n');
const 测试状态正文 = [
  '# 测试状态',
  '',
  '哪些功能测过了、测试状态怎么样，看下面这份账本汇总。',
  '',
  '| 覆盖 | 状态 |',
  '| --- | --- |',
  '| 资料库搜索 | 已测过 |',
].join('\n');
// 和真实资料一样：调研目录里有一堆正文反复讲「测试」的笔记。问句「测试状态」整词落在
// docs/测试状态 那份的标题和路径上，才是最硬的命中；没有这个强信号，这些笔记靠正文重复会挤到前面。
const 测试踩坑正文 = [
  '# 测试与验收踩坑',
  '',
  '测试前先挑刺。测试要跑通过。测试完了记一笔。',
  '测试和构建踩过的坑：测试没跑、测试漏跑、测试报错。',
  '每次测试都先看测试跑没跑、测试报没报错。',
].join('\n');

interface HostCall {
  readonly op: string;
  readonly args: Record<string, unknown>;
}

interface SetupOptions {
  chatModel?: string;
  /** 假代办回包：带密钥的对话服务由外壳代发，外壳照这个回。 */
  hostReply?: (path: string) => unknown;
}

/**
 * 起一份照真实形状的资料库：资料文件夹里有派活任务中心和别的方案，
 * docs/测试状态 单独一个范围；索引先只建资料文件夹那份（库里存的范围是旧的，没有 docs/测试状态）。
 */
function 起资料库(options: SetupOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pa-knowledge-live-'));
  临时目录.push(root);
  const notes = join(root, '我的');
  const docsDir = join(root, '仓库', 'docs', '测试状态');
  const pluginData = join(root, '数据', '设置', '插件数据', 'knowledge');
  mkdirSync(join(notes, '项目', '风', '方案', '派活'), { recursive: true });
  mkdirSync(join(notes, '项目', '风', '调研', '执行界面'), { recursive: true });
  mkdirSync(join(notes, '记忆', '验收'), { recursive: true });
  mkdirSync(join(notes, '项目', '风', '调研', '测试与验收'), { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  writeFileSync(join(notes, '项目', '风', '方案', '派活', '任务中心.md'), 任务中心正文);
  writeFileSync(
    join(notes, '项目', '风', '调研', '执行界面', '计划卡和决策门怎么做.md'),
    计划卡正文,
  );
  writeFileSync(
    join(notes, '记忆', '验收', '测试与挑刺.md'),
    '# 测试与挑刺\n\n验收时先挑刺，测过的记在账本。\n',
  );
  writeFileSync(join(notes, '记忆', '验收', '丁.md'), '# 丁\n\n独有的词丁，只有这里出现。\n');
  writeFileSync(join(notes, '项目', '风', '调研', '测试与验收', '踩坑.md'), 测试踩坑正文);
  writeFileSync(join(docsDir, '测试状态.md'), 测试状态正文);
  const indexFile = join(root, '数据', '缓存', '知识库', 'knowledge.sqlite');
  // 索引先按「资料文件夹」建好：库里存的范围是旧的，没有 docs/测试状态。
  const 首次 = 建立索引({
    数据库路径: indexFile,
    配置: {
      索引范围: [{ 名称: '记忆仓库', 根目录: notes, 遍历: '递归' as const }],
      排除目录名: [],
      文件扩展名: ['.md'],
      单块最多字数: 800,
      嵌入模型: '',
    },
  });
  const values: Record<string, unknown> = {
    'knowledge.directory': notes,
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
  // 和基座里的布局一样：插件目录是数据文件夹，插件数据在它下面的「设置/插件数据/knowledge」。
  const caps = createPluginCapabilities('knowledge', {
    pluginDir: join(root, '数据'),
    dataDir: pluginData,
  });
  const hostCalls: HostCall[] = [];
  const ctx: Record<string, unknown> = {
    fs: (scope?: Parameters<typeof caps.fs>[0]) => caps.fs(scope ?? {}),
    'settings:service': { all: () => Promise.resolve({ values }) },
    // 基座给非管家插件的密钥服务只有 take：资料库本来就取不到明文。
    'butler:secret': { take: () => ({ ok: false, reason: '非管家插件取不到明文' }) },
    'model-services:service': { list: () => ({ services: [], problems: [] }) },
  };
  let service: Service | undefined;
  const resources: Record<string, unknown> = {
    dataDir: pluginData,
    pluginDir: join(root, '数据'),
    knowledgeIndexFile: indexFile,
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes, docsDir] }),
    // 间隔给 0：每次搜索都试一次刷新，用来证明第二次起不再整库重建。
    indexRefreshIntervalMs: 0,
    // 免密服务才由插件自己直发；带密钥的一律请外壳代发，直连这次永不落地。
    chatFetch: () => new Promise(() => undefined),
    // 带密钥的服务插件拿不到明文：只交服务编号、接口路径和请求体，由外壳补鉴权头代发。
    askHost: (op: string, args: Record<string, unknown>) => {
      hostCalls.push({ op, args });
      if (op !== 'modelServicesCall') throw new Error('资料库不该要这项代办：' + op);
      const path = typeof args['path'] === 'string' ? args['path'] : '';
      return Promise.resolve(
        options.hostReply?.(path) ?? { ok: false, reason: '测试没给代发回包' },
      );
    },
    chatTimeoutMs: 500,
    indexWaitMs: 10_000,
    literalWaitMs: 15_000,
    graphWaitMs: 10_000,
    searchBudgetMs: 60_000,
    provide: (name: string, value: unknown) => {
      if (name === 'service') service = value as Service;
      return { dispose: () => undefined };
    },
  };
  const dispose = apply(ctx, resources);
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return { service, dispose, notes, docsDir, dataDir: pluginData, indexFile, 首次, hostCalls };
}

/** 读插件数据目录里那份调用日志。 */
function 日志行(dataDir: string): LogRow[] {
  const text = readFileSync(join(dataDir, '知识日志', '调用.jsonl'), 'utf8').trim();
  return text.split('\n').map((line) => JSON.parse(line) as LogRow);
}

describe('资料库照真实数据的形状搜长中文问句', () => {
  it('「派活卡怎么写」命中派活目录下的任务中心.md', async () => {
    const h = 起资料库();
    try {
      const result = await h.service.search(h.notes, '派活卡怎么写', 3);
      // 索引里的路径统一是正斜杠。
      const paths = result.passages.map((passage) => passage.path);
      expect(paths.length).toBeGreaterThan(0);
      expect(paths[0]?.endsWith('方案/派活/任务中心.md')).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('「哪些功能测过了，测试状态怎么样」命中 docs/测试状态 下的汇总', async () => {
    const h = 起资料库();
    try {
      const result = await h.service.search(h.notes, '哪些功能测过了，测试状态怎么样', 3);
      const paths = result.passages.map((passage) => passage.path);
      // 强信号：标题和路径里有问句整词「测试状态」的那份排第一，
      // 不是只在正文反复出现「测试」的调研笔记。
      expect(paths[0]?.endsWith('docs/测试状态/测试状态.md')).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('第二次搜索不再整库重建：库里范围比算出来的旧也只补新文件', async () => {
    const h = 起资料库();
    try {
      await h.service.search(h.notes, '派活卡怎么写', 3);
      const 第二次 = await h.service.search(h.notes, '哪些功能测过了，测试状态怎么样', 3);
      // 加了一个范围（docs/测试状态）之后，只有新目录的文件进索引，其余文件没被重切。
      expect(第二次.timings?.indexMs).toBeLessThan(1000);
      const 增量库 = join(h.indexFile, '..', '增量.sqlite');
      const 只资料 = 建立索引({
        数据库路径: 增量库,
        配置: {
          索引范围: [{ 名称: '记忆仓库', 根目录: h.notes, 遍历: '递归' as const }],
          排除目录名: [],
          文件扩展名: ['.md'],
          单块最多字数: 800,
          嵌入模型: '',
        },
      });
      const 再加范围 = 建立索引({
        数据库路径: 增量库,
        配置: {
          索引范围: [
            { 名称: '记忆仓库', 根目录: h.notes, 遍历: '递归' as const },
            { 名称: '风的测试状态', 根目录: h.docsDir, 遍历: '递归' as const },
          ],
          排除目录名: [],
          文件扩展名: ['.md'],
          单块最多字数: 800,
          嵌入模型: '',
        },
      });
      expect(再加范围.更新文件数).toBe(0);
      expect(再加范围.新增文件数).toBe(1);
      expect(再加范围.未变文件数).toBe(只资料.扫描文件数);
    } finally {
      h.dispose();
    }
  });
});

describe('资料库模型出错写明具体原因', () => {
  it('请求失败：说明和调用日志都记下失败原因', async () => {
    const h = 起资料库({
      chatModel: 'svc/chat-model',
      // 带密钥的服务由外壳代发：外壳连不上服务时回这句人话原因。
      hostReply: () => ({ ok: false, reason: '连不上这个服务，检查网络或服务地址' }),
    });
    try {
      // 走 MCP 那条线：只有它把每次搜索记进调用日志。
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      expect(result.note).toContain('模型出错');
      const last = 日志行(h.dataDir).at(-1);
      expect(last?.question).toBe('独有的词丁');
      // 外壳回的失败原因照旧写进调用日志，不只写「模型出错」。
      expect(last?.modelError).toContain('连不上这个服务，检查网络或服务地址');
      // 请求只请外壳代发：插件只交服务编号和接口路径，地址和密钥都不在插件手里。
      expect(h.hostCalls.length).toBeGreaterThan(0);
      for (const call of h.hostCalls) {
        expect(call.op).toBe('modelServicesCall');
        expect(call.args['serviceId']).toBe('svc');
        expect(call.args['path']).toBe('/chat/completions');
      }
    } finally {
      h.dispose();
    }
  });

  it('模型服务回 HTTP 401：说明里写明状态码', async () => {
    const h = 起资料库({
      chatModel: 'svc/chat-model',
      // 外壳代发时服务商回 401：外壳把状态码写进原因回给插件。
      hostReply: () => ({ ok: false, reason: '服务商返回了 401，没取到回话' }),
    });
    try {
      const result = await h.service.mcp({
        type: 'knowledge',
        op: 'search',
        question: '独有的词丁',
        limit: 5,
      });
      expect(result.note).toContain('模型出错');
      // 调用日志写明状态码，不只写「模型出错」。
      expect(日志行(h.dataDir).at(-1)?.modelError).toContain('401');
      expect(h.hostCalls.length).toBeGreaterThan(0);
    } finally {
      h.dispose();
    }
  });
});
