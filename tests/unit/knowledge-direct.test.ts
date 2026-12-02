import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile as readBytes, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore } from '../../packages/store/src/index';
import { 建立索引, 建立向量索引 } from '../../apps/知识库/src/索引';
import {
  取向量扩展路径,
  登记嵌入模型,
  清除当前向量规格,
  只按字面找,
  混合检索,
  默认向量维度,
} from '../../apps/知识库/src/嵌入';
import type { 嵌入函数 } from '../../apps/知识库/src/嵌入';
import type { 范围配置 } from '../../apps/知识库/src/类型';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 直查桥的返回形状；.mjs 没有类型声明，按形状接进来，免得单测里全量 any。 */
interface Passage {
  file: string;
  title: string;
  heading: string;
  dir: string;
  titlePath: string[];
  tags: string[];
  startLine: number;
  endLine: number;
  text: string;
}
interface SearchResult {
  mode: string;
  passages: Passage[];
}
interface ReadResult {
  file: string;
  title: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  nextStartLine?: number;
  text: string;
}
interface KnowledgeCommand {
  type: 'knowledge';
  op: 'search' | 'read';
  question?: string;
  file?: string;
  limit?: number;
  dir?: string;
  heading?: string;
  tags?: string[];
  startLine?: number;
  endLine?: number;
}
interface KnowledgeFilters {
  dir?: string;
  heading?: string;
  tags?: string[];
}
interface KnowledgeDirectBridge {
  search: (query: string, limit?: number, filters?: KnowledgeFilters) => Promise<SearchResult>;
  read: (file: string, startLine?: number, endLine?: number) => Promise<ReadResult>;
  sendCommand: (command: KnowledgeCommand) => Promise<SearchResult | ReadResult>;
}
interface KnowledgeDirectOptions {
  dataDir: string;
  indexFile?: string;
  loadEmbedding?: (
    model: string,
    cacheDir: string,
  ) => Promise<嵌入函数 | undefined> | 嵌入函数 | undefined;
}
interface KnowledgeDirectModule {
  createKnowledgeDirectBridge: (options: KnowledgeDirectOptions) => KnowledgeDirectBridge;
}
interface ServerModule {
  knowledgeFallback: (
    command: KnowledgeCommand,
    error: Error,
    direct: { sendCommand: (command: KnowledgeCommand) => Promise<unknown> } | null,
  ) => Promise<unknown>;
}

// .mjs 没有声明文件：按地址动态 import，类型由下面本地的接口说了算。
const 直查桥地址 = new URL('../../plugins/dispatch/mcp/knowledge-direct.mjs', import.meta.url).href;
const 派活服务地址 = new URL('../../plugins/dispatch/mcp/server.mjs', import.meta.url).href;
const { createKnowledgeDirectBridge } = (await import(
  直查桥地址
)) as unknown as KnowledgeDirectModule;
const { knowledgeFallback } = (await import(派活服务地址)) as unknown as ServerModule;

interface KnowledgeGraph {
  nodes: { id: string; title: string; path: string; text: string; links: string[] }[];
  links: unknown[];
}
interface KnowledgeSearchModule {
  scanKnowledgeGraph: (
    directory: string,
    dependencies: Record<string, unknown>,
  ) => Promise<KnowledgeGraph>;
  searchPassages: (question: string, options: Record<string, unknown>) => Passage[];
}
interface KnowledgeMcpModule {
  handleKnowledgeMcp: (
    command: Record<string, unknown>,
    deps: Record<string, unknown>,
  ) => Promise<SearchResult>;
}
const 知识检索地址 = new URL('../../plugins/knowledge/server/knowledge-search.mjs', import.meta.url)
  .href;
const 知识服务地址 = new URL('../../plugins/knowledge/server/knowledge-mcp.mjs', import.meta.url)
  .href;
const { scanKnowledgeGraph, searchPassages } = (await import(
  知识检索地址
)) as unknown as KnowledgeSearchModule;
const { handleKnowledgeMcp } = (await import(知识服务地址)) as unknown as KnowledgeMcpModule;

/** 插件在线那条路：同一套 handleKnowledgeMcp，只是文件能力由 Node fs 直接给。 */
const graphFs = {
  readdir,
  readFile: (path: string) => readBytes(path),
  realpath,
  stat,
};
async function pluginBridge(directory: string) {
  // 直查桥会把设置里的目录统一成 realpath，插件这条也照它来，file 才对得上。
  const root = await realpath(directory);
  const graph = () => scanKnowledgeGraph(root, graphFs);
  return {
    sendCommand: (command: KnowledgeCommand) =>
      handleKnowledgeMcp(command as unknown as Record<string, unknown>, {
        directory: () => Promise.resolve(root),
        graph,
        search: async (_dir: string, question: string, limit: number) => ({
          passages: searchPassages(question, { graph: await graph(), limit }),
          semantic: { state: 'off' },
        }),
        validate: (_dir: string, node: string) => Promise.resolve(node),
        readFile: (path: string) => readBytes(path, 'utf8'),
        platform: process.platform,
      }),
  };
}

/** 每例一个系统临时目录，跑完当场永久删。 */
function tempDataDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-knowledge-direct-'));
  made.push(root);
  return root;
}

/** 造一份真设置库；directory 为 null 时刻意不写 knowledge.directory。 */
function settingsWithDirectory(root: string, directory: string | null): void {
  const settings = join(root, '设置');
  mkdirSync(settings, { recursive: true });
  const store = openStore(join(settings, 'settings.db'), migrationsDir);
  try {
    if (directory !== null) {
      store.db
        .prepare(
          'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
        )
        .run('knowledge.directory', JSON.stringify(directory), 'test', Date.now());
    }
  } finally {
    store.close();
  }
}

/** 两份笔记：一份带中文双字和 305 行，另一份也提到同一个词。 */
function notes(root: string): string {
  const dir = join(root, '资料');
  mkdirSync(join(dir, '记忆'), { recursive: true });
  mkdirSync(join(dir, '规则'), { recursive: true });
  const lines = ['# 界面对齐', '', '中文双字「对齐」要照规矩来。'];
  for (let index = 4; index <= 305; index += 1) lines.push(`第 ${index} 行正文`);
  writeFileSync(join(dir, '记忆', '界面.md'), lines.join('\n'), 'utf8');
  writeFileSync(join(dir, '规则', '规矩.md'), '# 规矩\n按钮对齐先看界面笔记。\n', 'utf8');
  return dir;
}

/** 每例都用自己那份（不存在的）索引库，别碰用户机器上知识库应用的真索引。 */
function bridgeFor(
  root: string,
  extra: Partial<KnowledgeDirectOptions> = {},
): KnowledgeDirectBridge {
  return createKnowledgeDirectBridge({
    dataDir: root,
    indexFile: join(root, '索引', 'knowledge.sqlite'),
    ...extra,
  });
}

function bridgeWithNotes(): KnowledgeDirectBridge {
  const root = tempDataDir();
  const directory = notes(root);
  settingsWithDirectory(root, directory);
  return bridgeFor(root);
}

/** 带 frontmatter 标签、归档目录、同级重名标题的样本库。 */
function filteredNotes(root: string): string {
  const dir = join(root, '资料');
  mkdirSync(join(dir, '项目'), { recursive: true });
  mkdirSync(join(dir, '归档'), { recursive: true });
  writeFileSync(
    join(dir, '项目', '额度.md'),
    '---\ntags: [财务, 现行]\n---\n# 额度上限\n\n## 审批\n额度上限 今天 按新规矩来。\n',
    'utf8',
  );
  writeFileSync(
    join(dir, '项目', '额度旧.md'),
    '---\ntags:\n  - 财务\n  - 旧规\n---\n# 额度上限\n\n## 审批\n额度上限 旧版 先别用。\n',
    'utf8',
  );
  writeFileSync(
    join(dir, '归档', '旧额度.md'),
    '---\ntags: [财务]\n---\n# 额度上限（作废）\n\n## 审批\n额度上限 归档 留底。\n',
    'utf8',
  );
  return dir;
}

const searchCommand = { type: 'knowledge', op: 'search', question: '对齐' } as KnowledgeCommand;

describe('风没开时的资料库直查', () => {
  it('knowledge_search 命中中文双字，返回标题和行号，并写明只按字面找', async () => {
    const bridge = bridgeWithNotes();
    const result = (await bridge.sendCommand(searchCommand)) as SearchResult;
    expect(result.mode).toBe('只按字面找');
    expect(
      result.passages.some(
        (passage) => passage.title === '界面对齐' && passage.file === '记忆/界面.md',
      ),
    ).toBe(true);
    for (const passage of result.passages) expect(passage.startLine).toBeGreaterThan(0);
  });

  it('knowledge_read 读到原文和 nextStartLine', async () => {
    const bridge = bridgeWithNotes();
    const result = await bridge.read('记忆/界面.md', 1);
    expect(result.file).toBe('记忆/界面.md');
    expect(result.title).toBe('界面对齐');
    expect(result.text).toContain('中文双字「对齐」要照规矩来。');
    expect(result.endLine).toBe(300);
    expect(result.nextStartLine).toBe(301);
  });

  it('越界路径被拒：资料文件夹外的笔记读不到', async () => {
    const root = tempDataDir();
    settingsWithDirectory(root, notes(root));
    const bridge = bridgeFor(root);
    writeFileSync(join(root, '越界.md'), '# 不该读到\n这是资料文件夹外的笔记\n', 'utf8');
    await expect(bridge.read('../越界.md')).rejects.toThrow(/资料文件夹里没有/);
    await expect(bridge.read(join(root, '越界.md'))).rejects.toThrow(/资料文件夹里没有/);
  });

  it('设置里没选资料文件夹时照原说法报错', async () => {
    const root = tempDataDir();
    settingsWithDirectory(root, null);
    const bridge = bridgeFor(root);
    await expect(bridge.search('对齐')).rejects.toThrow(/还没在风的设置里选资料文件夹/);
  });

  it('管道失败先试直查；直查也失败才抛原来的错', async () => {
    const answer: SearchResult = { mode: '只按字面找', passages: [] };
    const direct = { sendCommand: () => Promise.resolve(answer) };
    await expect(
      knowledgeFallback(searchCommand, new Error('管道没连上'), direct),
    ).resolves.toEqual(answer);
    const broken = { sendCommand: () => Promise.reject(new Error('资料文件夹没选')) };
    await expect(knowledgeFallback(searchCommand, new Error('管道没连上'), broken)).rejects.toThrow(
      /连不上风，查不了知识库：管道没连上/,
    );
  });

  it('没给数据文件夹（没有直查桥）仍报原错', async () => {
    await expect(knowledgeFallback(searchCommand, new Error('管道没连上'), null)).rejects.toThrow(
      /连不上风，查不了知识库：管道没连上/,
    );
  });

  it('目录、标题路径、标签筛选：插件和直查两条路结果一致，归档排后', async () => {
    const root = tempDataDir();
    const directory = filteredNotes(root);
    settingsWithDirectory(root, directory);
    const direct = bridgeFor(root);
    const online = await pluginBridge(directory);
    const filters: KnowledgeFilters = { dir: '项目', heading: '审批', tags: ['财务'] };
    const command: KnowledgeCommand = {
      type: 'knowledge',
      op: 'search',
      question: '额度上限',
      limit: 10,
      ...filters,
    };
    const fromDirect = (await direct.sendCommand(command)) as SearchResult;
    const fromOnline = await online.sendCommand(command);
    expect(fromOnline.passages).toEqual(fromDirect.passages);
    expect(fromDirect.passages.map((passage) => passage.file).sort()).toEqual([
      '项目/额度.md',
      '项目/额度旧.md',
    ]);
    for (const passage of fromDirect.passages) {
      expect(passage.dir).toBe('项目');
      expect(passage.titlePath).toContain('审批');
      expect(passage.tags).toContain('财务');
    }
    const oldOnly = (await direct.search('额度上限', 10, { tags: ['旧规'] })).passages;
    expect([...new Set(oldOnly.map((passage) => passage.file))]).toEqual(['项目/额度旧.md']);
    const all = (await direct.search('额度上限', 10)).passages;
    expect(all[all.length - 1]?.file).toBe('归档/旧额度.md');
    expect(all[all.length - 1]?.titlePath).toEqual(['额度上限（作废）', '审批']);
    expect(all[all.length - 1]?.tags).toEqual(['财务']);
  });

  it('越界目录在直查和插件入口都被拒', async () => {
    const root = tempDataDir();
    const directory = filteredNotes(root);
    settingsWithDirectory(root, directory);
    const direct = bridgeFor(root);
    const online = await pluginBridge(directory);
    for (const dir of ['../越界', 'C:/Windows', '/etc']) {
      await expect(direct.search('额度上限', 10, { dir })).rejects.toThrow(/不许填/);
      await expect(
        online.sendCommand({ type: 'knowledge', op: 'search', question: '额度上限', dir }),
      ).rejects.toThrow(/不许填/);
    }
  });
});

const 扩展路径 = await 取向量扩展路径();
const 有扩展 = 扩展路径 !== undefined;

/** 假嵌入：不下载模型。「界面」和「页面」落到同一维，只含同义词的块也能被向量那半搜到。 */
function 假嵌入(): 嵌入函数 {
  return (文本) => {
    const 向量 = new Float32Array(默认向量维度);
    if (文本.includes('界面') || 文本.includes('页面')) 向量[1] = 1;
    else 向量[0] = 1;
    return Promise.resolve(向量);
  };
}

/** 一份只有同义词「页面」的笔记：按字面搜「界面」搜不到它，只有向量那半能捞到。 */
function 同义笔记(root: string): string {
  const directory = join(root, '资料');
  mkdirSync(join(directory, '记忆'), { recursive: true });
  writeFileSync(
    join(directory, '记忆', '界面.md'),
    '# 界面对齐\n\n中文双字「对齐」要照规矩来。\n',
    'utf8',
  );
  writeFileSync(
    join(directory, '记忆', '排版.md'),
    '# 排版\n\n页面上的按钮排得整整齐齐。\n',
    'utf8',
  );
  return directory;
}

/** 照知识库应用的方式建一份临时索引库：先建块，需要时再用假嵌入算向量。 */
async function 建索引库(
  root: string,
  directory: string,
  options: { 向量: boolean },
): Promise<string> {
  const 数据库路径 = join(root, '索引', 'knowledge.sqlite');
  const 配置: 范围配置 = {
    索引范围: [{ 名称: '资料', 根目录: await realpath(directory), 遍历: '递归' }],
    排除目录名: ['.git', 'node_modules'],
    文件扩展名: ['.md'],
    单块最多字数: 800,
    嵌入模型: '假模型',
  };
  建立索引({
    数据库路径,
    配置,
    ...(options.向量 && 扩展路径 !== undefined ? { vec扩展路径: 扩展路径 } : {}),
  });
  if (!options.向量) return 数据库路径;
  // 走到这里说明本机装了向量扩展：上面已经筛过 undefined，这里给 TS 一个明确的收窄。
  if (扩展路径 === undefined) throw new Error('有扩展 和 扩展路径 对不上');
  登记嵌入模型('假模型', 默认向量维度);
  try {
    const 结果 = await 建立向量索引({
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型',
      嵌入函数: 假嵌入(),
    });
    expect(结果.模式).toBe(混合检索);
  } finally {
    清除当前向量规格();
  }
  return 数据库路径;
}

describe('直查接上本机向量检索', () => {
  it.skipIf(!有扩展)('向量表在时回包写混合检索，只含同义词的块也搜得到', async () => {
    const root = tempDataDir();
    const directory = 同义笔记(root);
    settingsWithDirectory(root, directory);
    const indexFile = await 建索引库(root, directory, { 向量: true });
    const bridge = bridgeFor(root, { indexFile, loadEmbedding: () => 假嵌入() });
    const result = await bridge.search('界面', 5);
    expect(result.mode).toBe(混合检索);
    // 「排版」笔记没有「界面」两个字，只有向量那半能把它捞回来。
    expect(result.passages.map((passage) => passage.file)).toContain('记忆/排版.md');
    expect(result.passages.map((passage) => passage.file)).toContain('记忆/界面.md');
  });

  it('向量表不在时退回只按字面找，连模型都不去加载', async () => {
    const root = tempDataDir();
    const directory = 同义笔记(root);
    settingsWithDirectory(root, directory);
    const indexFile = await 建索引库(root, directory, { 向量: false });
    let 加载次数 = 0;
    const bridge = bridgeFor(root, {
      indexFile,
      loadEmbedding: () => {
        加载次数 += 1;
        return 假嵌入();
      },
    });
    const result = await bridge.search('界面', 5);
    expect(result.mode).toBe(只按字面找);
    expect(加载次数).toBe(0);
    expect(result.passages.map((passage) => passage.file)).toEqual(['记忆/界面.md']);
  });

  it.skipIf(!有扩展)('模型没下载（加载交回 undefined）时也只按字面找', async () => {
    const root = tempDataDir();
    const directory = 同义笔记(root);
    settingsWithDirectory(root, directory);
    const indexFile = await 建索引库(root, directory, { 向量: true });
    const bridge = bridgeFor(root, { indexFile, loadEmbedding: () => undefined });
    const result = await bridge.search('界面', 5);
    expect(result.mode).toBe(只按字面找);
    expect(result.passages.map((passage) => passage.file)).toEqual(['记忆/界面.md']);
  });
});
