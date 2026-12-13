// 覆盖：plugins/knowledge（记用量：搜一次记一行、字段齐、写不进不影响搜索）
import { afterEach, describe, expect, it } from 'vitest';

const mcpUrl = new URL('./knowledge-mcp.mjs', import.meta.url).href;
const { handleKnowledgeMcp } = await import(mcpUrl);
const 记录Url = new URL('./调用记录.mjs', import.meta.url).href;
const { 本地日期, 摘要问题, 造用量行, 用量文件名 } = await import(记录Url);

const 资料夹 = 'C:\\资料';

function 段落(行号) {
  return {
    path: `${资料夹}\\笔记.md`,
    title: '笔记',
    heading: '按钮',
    dir: '',
    titlePath: ['笔记', '按钮'],
    tags: [],
    startLine: 行号,
    endLine: 行号 + 2,
    text: '按钮 怎么改',
  };
}

/** 在线那半的形状：目录、扫图、搜索、读文件都由外壳给，用量整行交 recordUsage 收。 */
function 假的依赖(记录, 覆盖 = {}) {
  return {
    directory: async () => 资料夹,
    graph: async () => ({ nodes: [], skipped: { count: 0, reasons: [] } }),
    graphIfCached: () => null,
    search: async () => ({
      passages: [段落(1), 段落(10)],
      mode: 'chat',
      timings: { indexMs: 1, literalMs: 2, modelMs: 3 },
    }),
    validate: async (_directory, path) => path,
    readFile: async () => '# 笔记\n\n按钮 怎么改\n',
    platform: 'win32',
    usageCaller: '主助手',
    recordUsage: async ({ line }) => 记录.push(JSON.parse(line.trim())),
    ...覆盖,
  };
}

afterEach(() => {
  // 这几例不碰盘，留个钩子给以后加写盘用例时收尾。
});

describe('记用量', () => {
  it('搜一次记一行，调用方、工具、问题、命中条数、耗时、模式都齐', async () => {
    const 记录 = [];
    const 结果 = await handleKnowledgeMcp(
      { op: 'search', question: '按钮 怎么改' },
      假的依赖(记录),
    );
    expect(结果.passages).toHaveLength(2);
    expect(记录).toHaveLength(1);
    const 一条 = 记录[0];
    expect(一条.caller).toBe('主助手');
    expect(一条.tool).toBe('knowledge_search');
    expect(一条.question).toBe('按钮 怎么改');
    expect(一条.hits).toBe(2);
    expect(一条.mode).toBe('扩词');
    expect(一条.date).toBe(本地日期(Date.now()));
    expect(typeof 一条.time).toBe('string');
    expect(Number.isInteger(一条.ms)).toBe(true);
    expect(一条.ms).toBeGreaterThanOrEqual(0);
  });

  it('文件名照当天算，交出去的是整行 JSON', async () => {
    const 收到 = [];
    const 依赖 = 假的依赖([], {
      recordUsage: async (一条) => 收到.push(一条),
    });
    await handleKnowledgeMcp({ op: 'search', question: '按钮' }, 依赖);
    expect(收到).toHaveLength(1);
    expect(收到[0].fileName).toBe(用量文件名());
    expect(收到[0].line.endsWith('\n')).toBe(true);
    expect(JSON.parse(收到[0].line).tool).toBe('knowledge_search');
  });

  it('读原文也记一行：读到记 1，模式写读原文', async () => {
    const 记录 = [];
    const 文件 = `${资料夹}\\笔记.md`;
    const 依赖 = 假的依赖(记录, {
      graph: async () => ({ nodes: [{ path: 文件, title: '笔记' }] }),
    });
    const 结果 = await handleKnowledgeMcp({ op: 'read', file: '笔记.md' }, 依赖);
    expect(结果.text).toContain('按钮');
    expect(记录).toHaveLength(1);
    expect(记录[0]).toMatchObject({
      tool: 'knowledge_read',
      question: '笔记.md',
      hits: 1,
      mode: '读原文',
    });
  });

  it('模型超时退回单独记一档', async () => {
    const 记录 = [];
    const 依赖 = 假的依赖(记录, {
      search: async () => ({
        passages: [段落(1)],
        mode: 'literal',
        timings: { modelMs: 3500 },
        note: '模型超时，按字面结果',
      }),
    });
    await handleKnowledgeMcp({ op: 'search', question: '按钮' }, 依赖);
    expect(记录[0]?.mode).toBe('模型超时退回');
  });

  it('只按字面找那一路不算扩词', async () => {
    const 记录 = [];
    const 依赖 = 假的依赖(记录, {
      search: async () => ({
        passages: [],
        semantic: { state: 'off' },
        timings: {},
      }),
    });
    await handleKnowledgeMcp({ op: 'search', question: '按钮' }, 依赖);
    expect(记录[0]).toMatchObject({ mode: '字面', hits: 0 });
  });

  it('记用量写不进去不报错，搜索照常回包', async () => {
    const 依赖 = 假的依赖([], {
      recordUsage: async () => {
        throw new Error('盘满了');
      },
    });
    const 结果 = await handleKnowledgeMcp({ op: 'search', question: '按钮' }, 依赖);
    expect(结果.passages).toHaveLength(2);
  });

  it('搜索出错也记一行，带出错原因，错误照旧抛给调用方', async () => {
    const 记录 = [];
    const 依赖 = 假的依赖(记录, {
      search: async () => {
        throw new Error('索引库被占');
      },
    });
    await expect(handleKnowledgeMcp({ op: 'search', question: '按钮' }, 依赖)).rejects.toThrow(
      '索引库被占',
    );
    expect(记录).toHaveLength(1);
    expect(记录[0]).toMatchObject({ tool: 'knowledge_search', hits: 0, error: '索引库被占' });
  });
});

describe('用量行', () => {
  it('问题只留前 80 个字，时间、日期、调用方都在', () => {
    const 现在 = new Date(2026, 11, 12, 9, 30).getTime();
    const 问题 = '问'.repeat(100);
    const 行 = 造用量行(
      { caller: '主助手', tool: 'knowledge_search', question: 问题, hits: 3, ms: 12, mode: '字面' },
      现在,
    );
    const 值 = JSON.parse(行.trim());
    expect(值.date).toBe('2026-12-12');
    expect(值.caller).toBe('主助手');
    expect(值.tool).toBe('knowledge_search');
    expect(值.question).toHaveLength(80);
    expect(值.hits).toBe(3);
    expect(值.ms).toBe(12);
    expect(值.mode).toBe('字面');
    expect(值.time).toBe(new Date(现在).toISOString());
    expect(行.endsWith('\n')).toBe(true);
    expect(本地日期(现在)).toBe('2026-12-12');
    expect(用量文件名(现在)).toBe('资料库调用-2026-12-12.jsonl');
  });

  it('没给调用方时记「未知」，问题里的换行压成一行', () => {
    const 值 = JSON.parse(造用量行({ tool: 'knowledge_read', question: '甲\n乙' }).trim());
    expect(值.caller).toBe('未知');
    expect(值.question).toBe('甲 乙');
    expect(摘要问题('')).toBe('');
  });
});
