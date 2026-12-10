/* global URL, process */
// 覆盖：plugins/dispatch/mcp/knowledge-direct（直查认 knowledge.repoRoot，收风的文档三份）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore } from '../../../packages/store/src/index.ts';
import { 建立索引 } from '../../../apps/知识库/src/索引.ts';

const migrationsDir = fileURLToPath(new URL('../../../packages/store/migrations', import.meta.url));
const bridgeUrl = new URL('./knowledge-direct.mjs', import.meta.url).href;
const { createKnowledgeDirectBridge } = await import(bridgeUrl);

const made = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'kd-root-' + (process.env.FENG_TEST_RUN_MARKER ?? '')));
  made.push(dir);
  return dir;
}

/** 造一个 repo：三份文档都在，代码结构里写 watchAlert 这个词。 */
function makeRepo(root) {
  const repo = join(root, '源码仓库');
  for (const sub of ['docs/代码结构', 'docs/机制', 'docs/测试状态']) {
    mkdirSync(join(repo, sub), { recursive: true });
  }
  writeFileSync(
    join(repo, 'docs', '代码结构', '检索.md'),
    '# 代码结构\n\nwatchAlert 看门狗预警写在这里。\n',
  );
  writeFileSync(join(repo, 'docs', '机制', '检索.md'), '# 机制\n\nwatchAlert 看门狗机制。\n');
  writeFileSync(
    join(repo, 'docs', '测试状态', '测试状态.md'),
    '# 测试状态\n\nwatchAlert 看门狗预警测试状态。\n',
  );
  return repo;
}

/** 写真设置库：knowledge.directory 指资料夹，knowledge.repoRoot 指仓库（可空）。 */
function makeSettings(root, directory, repoRoot) {
  const settingsDir = join(root, '设置');
  mkdirSync(settingsDir, { recursive: true });
  const store = openStore(join(settingsDir, 'settings.db'), migrationsDir);
  try {
    const put = (key, value) =>
      store.db
        .prepare(
          'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
        )
        .run(key, JSON.stringify(value), 'test', Date.now());
    put('knowledge.directory', directory);
    if (repoRoot !== null) put('knowledge.repoRoot', repoRoot);
  } finally {
    store.close();
  }
}

/** 建一份索引库，索引范围含三份文档和资料夹。 */
function makeIndex(indexFile, repo, directory) {
  建立索引({
    数据库路径: indexFile,
    配置: {
      索引范围: [
        { 名称: '风的代码说明', 根目录: join(repo, 'docs', '代码结构'), 遍历: '递归' },
        { 名称: '风的机制手册', 根目录: join(repo, 'docs', '机制'), 遍历: '递归' },
        { 名称: '风的测试状态', 根目录: join(repo, 'docs', '测试状态'), 遍历: '递归' },
        { 名称: '资料文件夹', 根目录: directory, 遍历: '递归' },
      ],
      排除目录名: ['.git', 'node_modules'],
      文件扩展名: ['.md'],
      单块最多字数: 800,
      嵌入模型: '',
    },
  });
}

const 正斜杠 = (path) => path.split(String.fromCharCode(92)).join('/');

describe('直查认 knowledge.repoRoot', () => {
  it('设了源码仓库位置时三份文档都能直查到，按仓库位置可区分', async () => {
    const root = tempDir();
    const repo = makeRepo(root);
    const directory = join(root, '资料');
    mkdirSync(directory, { recursive: true });
    makeSettings(root, directory, repo);
    const indexFile = join(root, '索引', 'knowledge.sqlite');
    mkdirSync(join(root, '索引'), { recursive: true });
    makeIndex(indexFile, repo, directory);
    const bridge = createKnowledgeDirectBridge({ dataDir: root, indexFile });
    try {
      const all = await bridge.search('watchAlert', 20);
      const paths = all.passages.map((item) => 正斜杠(resolve(directory, item.file)));
      expect(paths).toContain(正斜杠(join(repo, 'docs', '代码结构', '检索.md')));
      expect(paths).toContain(正斜杠(join(repo, 'docs', '机制', '检索.md')));
      expect(paths).toContain(正斜杠(join(repo, 'docs', '测试状态', '测试状态.md')));
      // 三份文档按仓库里的位置可区分：file 里带各自的 docs 子目录。
      const 测试状态那份 = all.passages.filter((item) =>
        resolve(directory, item.file).includes(join(repo, 'docs', '测试状态')),
      );
      expect(测试状态那份).toHaveLength(1);
      expect(正斜杠(测试状态那份[0].file)).toContain('docs/测试状态/');
    } finally {
      // 临时目录由 afterEach 删。
    }
  });
});
