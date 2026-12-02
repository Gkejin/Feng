import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  startLine?: number;
  endLine?: number;
}
interface KnowledgeDirectBridge {
  search: (query: string, limit?: number) => Promise<SearchResult>;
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
});
