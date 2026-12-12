// 覆盖 t2194：数据文件夹第一层的旧「知识日志」并进插件数据目录同一份，并完删旧文件与空目录，别的文件不动。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities.ts';

const 插件地址 = fileURLToPath(
  new URL('../../plugins/knowledge/server/index.mjs', import.meta.url),
);
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function 临时目录(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kloc-'));
  made.push(dir);
  return dir;
}

const 加载 = (await import(插件地址 + '?t=' + Date.now())) as {
  migrateKnowledgeLogs: (
    fs: {
      list: (path: string) => Promise<string[]>;
      readText: (path: string) => Promise<string>;
      writeText: (path: string, text: string) => Promise<void>;
      mkdir: (path: string) => Promise<void>;
      remove: (path: string, options?: { recursive?: boolean; force?: boolean }) => Promise<void>;
    },
    oldDir: string,
    newDir: string,
  ) => Promise<void>;
};

describe('知识日志并到插件数据目录', () => {
  it('旧的两份按时间并进新位置，旧文件与空目录删掉；旧目录里别的文件不动', async () => {
    const root = 临时目录();
    const dataDir = join(root, '数据文件夹', '设置', '插件数据', 'knowledge');
    const oldDir = join(root, '数据文件夹', '知识日志');
    mkdirSync(oldDir, { recursive: true });
    mkdirSync(join(dataDir, '知识日志'), { recursive: true });
    const line = (at: string, question: string): string =>
      `${JSON.stringify({ at, time: at, caller: '离线', question, filters: {}, limit: 5, hits: 0, mode: '', files: [] })}\n`;
    writeFileSync(
      join(oldDir, '调用.jsonl'),
      line('2026-01-01T00:00:00.000Z', '旧一') + line('2026-01-03T00:00:00.000Z', '旧三'),
    );
    writeFileSync(
      join(dataDir, '知识日志', '调用.jsonl'),
      line('2026-01-02T00:00:00.000Z', '新二'),
    );
    writeFileSync(join(oldDir, '仓库推断.jsonl'), line('2026-01-04T00:00:00.000Z', '推断'));
    writeFileSync(join(oldDir, '别的.txt'), '别动我\n');

    const caps = createPluginCapabilities('knowledge', {
      pluginDir: dataDir,
      dataDir,
      allow: [root],
    });
    await 加载.migrateKnowledgeLogs(
      caps.fs({ allow: [oldDir, join(dataDir, '知识日志')] }),
      oldDir,
      join(dataDir, '知识日志'),
    );

    const merged = readFileSync(join(dataDir, '知识日志', '调用.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((item) => (JSON.parse(item) as { question: string }).question);
    expect(merged).toEqual(['旧一', '新二', '旧三']);
    expect(readFileSync(join(dataDir, '知识日志', '仓库推断.jsonl'), 'utf8')).toContain('推断');
    expect(existsSync(join(oldDir, '调用.jsonl'))).toBe(false);
    expect(existsSync(join(oldDir, '仓库推断.jsonl'))).toBe(false);
    expect(readFileSync(join(oldDir, '别的.txt'), 'utf8')).toBe('别动我\n');
    expect(existsSync(oldDir)).toBe(true);
  });

  it('旧目录只有两份日志时并完整个目录删掉', async () => {
    const root = 临时目录();
    const dataDir = join(root, '数据文件夹', '设置', '插件数据', 'knowledge');
    const oldDir = join(root, '数据文件夹', '知识日志');
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(
      join(oldDir, '调用.jsonl'),
      '{"at":"2026-01-01T00:00:00.000Z","question":"旧"}\n',
    );

    const caps = createPluginCapabilities('knowledge', {
      pluginDir: dataDir,
      dataDir,
      allow: [root],
    });
    await 加载.migrateKnowledgeLogs(
      caps.fs({ allow: [oldDir, join(dataDir, '知识日志')] }),
      oldDir,
      join(dataDir, '知识日志'),
    );

    expect(existsSync(oldDir)).toBe(false);
    expect(readFileSync(join(dataDir, '知识日志', '调用.jsonl'), 'utf8')).toContain('旧');
  });
});
