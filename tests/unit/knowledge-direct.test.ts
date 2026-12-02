import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile as readBytes, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore } from '../../packages/store/src/index';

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
interface KnowledgeDirectModule {
  createKnowledgeDirectBridge: (options: { dataDir: string }) => KnowledgeDirectBridge;
}
interface ServerModule {
  knowledgeFallback: (
    command: KnowledgeCommand,
    error: Error,
    direct: { sendCommand: (command: KnowledgeCommand) => Promise<unknown> } | null,
  ) => Promise<unknown>;
}

const { createKnowledgeDirectBridge } =
  (await import('../../plugins/dispatch/mcp/knowledge-direct.mjs')) as unknown as KnowledgeDirectModule;
const { knowledgeFallback } =
  (await import('../../plugins/dispatch/mcp/server.mjs')) as unknown as ServerModule;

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
const { scanKnowledgeGraph, searchPassages } = (await import(
  '../../plugins/knowledge/server/knowledge-search.mjs'
)) as unknown as KnowledgeSearchModule;
const { handleKnowledgeMcp } = (await import(
  '../../plugins/knowledge/server/knowledge-mcp.mjs'
)) as unknown as KnowledgeMcpModule;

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

function bridgeWithNotes(): KnowledgeDirectBridge {
  const root = tempDataDir();
  const directory = notes(root);
  settingsWithDirectory(root, directory);
  return createKnowledgeDirectBridge({ dataDir: root });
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
    const bridge = createKnowledgeDirectBridge({ dataDir: root });
    writeFileSync(join(root, '越界.md'), '# 不该读到\n这是资料文件夹外的笔记\n', 'utf8');
    await expect(bridge.read('../越界.md')).rejects.toThrow(/资料文件夹里没有/);
    await expect(bridge.read(join(root, '越界.md'))).rejects.toThrow(/资料文件夹里没有/);
  });

  it('设置里没选资料文件夹时照原说法报错', async () => {
    const root = tempDataDir();
    settingsWithDirectory(root, null);
    const bridge = createKnowledgeDirectBridge({ dataDir: root });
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
    const direct = createKnowledgeDirectBridge({ dataDir: root });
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
    const fromOnline = (await online.sendCommand(command)) as SearchResult;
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
    const direct = createKnowledgeDirectBridge({ dataDir: root });
    const online = await pluginBridge(directory);
    for (const dir of ['../越界', 'C:/Windows', '/etc']) {
      await expect(direct.search('额度上限', 10, { dir })).rejects.toThrow(/不许填/);
      await expect(
        online.sendCommand({ type: 'knowledge', op: 'search', question: '额度上限', dir }),
      ).rejects.toThrow(/不许填/);
    }
  });
});
