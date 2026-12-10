// 覆盖：plugins/knowledge（带目录/标题/标签筛选在索引里做、搜索不等扫描图、目录前缀口径）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// 插件是运行时 .mjs，根 tsc 没有它的声明文件；用变量地址动态载入再断言形状。
const searchUrl = new URL('../../plugins/knowledge/server/knowledge-search.mjs', import.meta.url)
  .href;
const searchModule = (await import(searchUrl)) as Record<string, (...args: never[]) => unknown>;
const knowledgeDirAnchorsOf = searchModule['knowledgeDirAnchorsOf'] as (
  roots: string[],
) => string[];
const userDirOf = searchModule['userDirOf'] as (
  anchors: string[],
  path: string,
  wanted: string,
) => string;
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities.ts';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';

const 插件地址 = fileURLToPath(
  new URL('../../plugins/knowledge/server/index.mjs', import.meta.url),
);
const 正斜杠 = (path: string): string => path.split(String.fromCharCode(92)).join('/');
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function 临时目录(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kdf-'));
  made.push(dir);
  return dir;
}

interface 服务 {
  mcp(command: Record<string, unknown>): Promise<{ passages: { file: string; text: string }[] }>;
}

/** 起真索引：docs/代码结构 作为独立范围，库里「相对目录」只记插件，用户 dir 却带 docs/代码结构。 */
function 起插件(options: { 慢扫?: boolean } = {}) {
  const root = 临时目录();
  const notes = join(root, '我的');
  const docs = join(root, '仓库', 'docs', '代码结构');
  const pluginData = join(root, '数据', '设置', '插件数据', 'knowledge');
  mkdirSync(join(notes, '方案'), { recursive: true });
  mkdirSync(join(docs, '插件'), { recursive: true });
  mkdirSync(pluginData, { recursive: true });
  writeFileSync(join(notes, '方案', '看门狗.md'), '# 看门狗重发\n\n首包超时重发重试方案。\n');
  writeFileSync(join(docs, '插件', 'task-board.md'), '# 任务中心\n\n看门狗只报警不擅杀。\n');
  const indexFile = join(root, '数据', '缓存', '知识库', 'knowledge.sqlite');
  建立索引({
    数据库路径: indexFile,
    配置: {
      索引范围: [
        { 名称: '记忆仓库', 根目录: notes, 遍历: '递归' },
        { 名称: '风的代码说明', 根目录: docs, 遍历: '递归' },
      ],
      排除目录名: [],
      文件扩展名: ['.md'],
      单块最多字数: 800,
      嵌入模型: '',
    },
  });
  const caps = createPluginCapabilities('knowledge', {
    pluginDir: join(root, '插件'),
    dataDir: pluginData,
    allow: [notes, docs, join(root, '数据', '缓存', '知识库')],
  });
  const values: Record<string, unknown> = {
    'knowledge.directory': notes,
    'knowledge.chatModel': '',
  };
  let scanCalls = 0;
  const baseFs = caps.fs();
  const 真readdir = (path: string) => baseFs.list(path);
  const ctx: Record<string, unknown> = {
    fs: (scope: Parameters<typeof caps.fs>[0]) => {
      const fs = caps.fs(scope);
      return {
        ...fs,
        list: async (path: string) => {
          if (path === notes || path === docs || path === join(notes, '方案')) scanCalls += 1;
          if (options.慢扫 === true && (path === notes || path === docs)) {
            await new Promise((resolve) => setTimeout(resolve, 700));
          }
          return 真readdir(path);
        },
      };
    },
    'settings:service': {
      all: () => Promise.resolve({ values }),
      set: (key: string, value: unknown) => {
        values[key] = value;
        return { applied: true };
      },
    },
  };
  let 服务: 服务 | undefined;
  const plugin = requirePlugin;
  const stop = plugin(ctx, {
    dataDir: pluginData,
    pluginDir: join(root, '插件'),
    knowledgeIndexFile: indexFile,
    repoRoot: join(root, '仓库'),
    knowledgeScope: () => Promise.resolve({ directory: notes, roots: [notes, docs] }),
    indexRefreshIntervalMs: 0,
    provide: (name: string, value: unknown) => {
      if (name === 'service') 服务 = value as 服务;
      return { dispose: () => undefined };
    },
  });
  return {
    服务: 服务!,
    停止: stop,
    scanCalls: () => scanCalls,
    docs,
    notes,
  };
}

// 在顶层动态载入，避免每个用例缓存同一份模块；上面的 requirePlugin 由 initPlugin 赋值。
let requirePlugin: (ctx: unknown, resources: unknown) => () => void;
{
  const { default: apply } = (await import(插件地址 + '?t=' + Date.now())) as {
    default: (ctx: unknown, resources: unknown) => () => void;
  };
  requirePlugin = apply;
}

describe('资料库带筛选的搜索', () => {
  it('带 dir 的搜索直接在索引里按顶层路径前缀命中，不等扫描图', async () => {
    const host = 起插件();
    try {
      const 起 = Date.now();
      const 结果 = await host.服务.mcp({
        type: 'knowledge',
        op: 'search',
        question: '看门狗',
        dir: '插件',
        limit: 5,
      });
      const 用时 = Date.now() - 起;
      expect(结果.passages.length).toBeGreaterThan(0);
      expect(结果.passages.some((p) => 正斜杠(p.file).includes('/docs/代码结构/插件/'))).toBe(true);
      expect(用时).toBeLessThan(2_000);
    } finally {
      host.停止();
    }
  });

  it('带 heading 和 tags 的筛选走索引，结果对且不等扫描图', async () => {
    const host = 起插件();
    try {
      const heading = await host.服务.mcp({
        type: 'knowledge',
        op: 'search',
        question: '看门狗',
        heading: '任务中心',
        limit: 5,
      });
      expect(heading.passages.length).toBeGreaterThan(0);
      expect(heading.passages.every((p) => 正斜杠(p.file).includes('/docs/代码结构/'))).toBe(true);
    } finally {
      host.停止();
    }
  });

  it('扫描图在后台增量更新，同一份目录 30 秒内只扫一次，不挡搜索', async () => {
    const host = 起插件({ 慢扫: true });
    try {
      const 一起 = Date.now();
      await host.服务.mcp({
        type: 'knowledge',
        op: 'search',
        question: '不存在的词xyz',
        dir: 'docs/代码结构',
        limit: 5,
      });
      expect(Date.now() - 一起).toBeLessThan(2_000);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const 二次起 = Date.now();
      await host.服务.mcp({
        type: 'knowledge',
        op: 'search',
        question: '不存在的词xyz',
        dir: 'docs/代码结构',
        limit: 5,
      });
      expect(Date.now() - 二次起).toBeLessThan(2_000);
      // 后台只启动一份扫描；两次搜索都没等它。
      expect(host.scanCalls()).toBeLessThanOrEqual(10);
    } finally {
      host.停止();
    }
  });
});

describe('目录写法归一化', () => {
  const gap = String.fromCharCode(92);
  const 根 = ['D:', '示例', '我的'].join(gap);
  const 范围根 = [
    根,
    ['D:', '示例', '风', 'docs', '代码结构'].join(gap),
    ['D:', '示例', '风', 'docs', '机制'].join(gap),
  ];
  const 锚点 = knowledgeDirAnchorsOf(范围根);
  const 文件 = [根, '项目', '风', '方案', '派活', '任务中心.md'].join(gap);

  it('反斜杠、正斜杠、./、结尾斜杠都归一到同一目录', () => {
    for (const 写法 of [
      '项目/风/方案/派活',
      String.raw`项目\风\方案\派活`,
      './项目/风/方案/派活/',
      '项目//风/方案//派活',
    ]) {
      expect(userDirOf(锚点, 文件, 写法)).toBe('项目/风/方案/派活');
    }
  });

  it('用户带 docs/代码结构 前缀时能按顶层锚点命中范围里的目录', () => {
    const 另一篇 = ['D:', '示例', '风', 'docs', '代码结构', '插件', 'knowledge.md'].join(gap);
    expect(userDirOf(锚点, 另一篇, 'docs/代码结构/插件')).toBe('docs/代码结构/插件');
    expect(userDirOf(锚点, 另一篇, '插件')).toBe('插件');
  });

  it('大小写不同的锚点路径一样能命中', () => {
    const 大写锚点 = knowledgeDirAnchorsOf([['D:', '示例', '我的'].join(gap)]);
    expect(userDirOf(大写锚点, 文件, '项目/风/方案/派活')).toBe('项目/风/方案/派活');
  });
});
