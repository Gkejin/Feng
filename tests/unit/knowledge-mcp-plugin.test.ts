import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
interface KnowledgeGraph {
  nodes: { id: string; title: string; path: string; text: string; links: string[] }[];
  links: unknown[];
}

interface KnowledgeMcpDeps {
  directory: () => Promise<string | null>;
  graph: () => Promise<KnowledgeGraph>;
  search: (
    directory: string,
    question: string,
    limit: number,
    filters?: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  validate: (directory: string, node: string) => Promise<string>;
  readFile: () => Promise<string>;
  platform?: string;
}
const mcpUrl = new URL('../../plugins/knowledge/server/knowledge-mcp.mjs', import.meta.url).href;
const { handleKnowledgeMcp, READ_MAX_LINES } = (await import(mcpUrl)) as unknown as {
  READ_MAX_LINES: number;
  handleKnowledgeMcp: (
    command: Record<string, unknown>,
    deps: KnowledgeMcpDeps,
  ) => Promise<Record<string, unknown>>;
};

const DIR = join('D:', '知识');
const NOTE = join(DIR, '记忆', '界面.md');
const SECRET = ['sk', 'ant', 'api03', 'w'.repeat(40)].join('-');

const GRAPH: KnowledgeGraph = {
  nodes: [{ id: '界面', title: '界面', path: NOTE, text: '', links: [] }],
  links: [],
};

function deps(overrides: Partial<KnowledgeMcpDeps> = {}) {
  const asked: { question: string; limit: number; filters?: Record<string, unknown> }[] = [];
  const optionCalls: Record<string, unknown>[] = [];
  const validated: string[] = [];
  const value: KnowledgeMcpDeps = {
    directory: () => Promise.resolve(DIR),
    graph: () => Promise.resolve(GRAPH),
    search: (_directory, question, limit, filters, options) => {
      asked.push({
        question,
        limit,
        ...(filters === undefined || Object.keys(filters).length === 0 ? {} : { filters }),
      });
      if (options !== undefined) optionCalls.push(options);
      return Promise.resolve({
        passages: [
          {
            path: NOTE,
            title: '界面',
            heading: '按钮',
            dir: '记忆',
            titlePath: ['界面', '按钮'],
            tags: ['财务'],
            startLine: 2,
            endLine: 3,
            text: `按钮左对齐\n钥匙 ${SECRET}`,
            score: 1,
            matched: ['按钮'],
          },
        ],
        semantic: { state: 'indexing', done: 3, total: 10 },
      });
    },
    validate: (_directory, node) => {
      validated.push(node);
      return Promise.resolve(node);
    },
    readFile: () =>
      Promise.resolve(Array.from({ length: 700 }, (_, index) => `第 ${index + 1} 行`).join('\r\n')),
    platform: 'win32',
    ...overrides,
  };
  return { value, asked, validated, optionCalls };
}

describe('各家 AI 搜索笔记', () => {
  it('给相对知识目录的 file、行号和这次怎么找的；原文先打码', async () => {
    const fake = deps();
    const result = await handleKnowledgeMcp(
      { type: 'knowledge', op: 'search', question: '按钮怎么对齐' },
      fake.value,
    );
    expect(fake.asked).toEqual([{ question: '按钮怎么对齐', limit: 5 }]);
    expect(fake.optionCalls[0]).toEqual({ smart: false, budgetMs: 3_500 });
    expect(result['mode']).toBe('按意思找的索引还在算（3/10 段），这次主要按字面找');
    expect(result['passages']).toEqual([
      expect.objectContaining({ file: '记忆/界面.md', heading: '按钮', startLine: 2, endLine: 3 }),
    ]);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('模型那半失败的原因跟着回包走：只说「模型出错」调用方分不出是没配、没额度还是回话不对', async () => {
    const fake = deps({
      search: () =>
        Promise.resolve({
          passages: [],
          mode: 'literal',
          note: '模型出错，按字面结果',
          modelError: 'HTTP 401：密钥不对',
        }),
    });
    const result = await handleKnowledgeMcp(
      { type: 'knowledge', op: 'search', question: '按钮' },
      fake.value,
    );
    expect(result['note']).toBe('模型出错，按字面结果');
    expect(result['modelError']).toBe('HTTP 401：密钥不对');
  });

  it('没给原因就不带 modelError 字段，不凭空造一句', async () => {
    const fake = deps({
      search: () =>
        Promise.resolve({ passages: [], mode: 'literal', note: '模型超时，按字面结果' }),
    });
    const result = await handleKnowledgeMcp(
      { type: 'knowledge', op: 'search', question: '按钮' },
      fake.value,
    );
    expect(result['modelError']).toBeUndefined();
  });

  it('统一索引的模式翻成中文；smart 请求把开关传给检索', async () => {
    const record: Record<string, unknown> = {};
    const fake = deps({
      search: (_directory, _question, _limit, _filters, options) => {
        record['options'] = options ?? {};
        return Promise.resolve({ passages: [], mode: 'chat' });
      },
    });
    const result = await handleKnowledgeMcp(
      { type: 'knowledge', op: 'search', question: '按钮', smart: true },
      fake.value,
    );
    expect(record['options']).toEqual({ smart: true, budgetMs: 3_500 });
    expect(result['mode']).toBe('索引加对话模型扩词重排');

    for (const [mode, label] of [
      ['literal', '字面与标题索引'],
      ['vector', '含可选向量混合'],
      ['chat+vector', '含可选向量混合'],
    ] as const) {
      const one = deps({
        search: () => Promise.resolve({ passages: [], mode }),
      });
      const answer = await handleKnowledgeMcp(
        { type: 'knowledge', op: 'search', question: '按钮' },
        one.value,
      );
      expect(answer['mode']).toBe(label);
    }
  });

  it('目录、标题、标签筛选转给检索，结果带目录、标题路径和标签', async () => {
    const fake = deps();
    const result = await handleKnowledgeMcp(
      {
        type: 'knowledge',
        op: 'search',
        question: '按钮',
        dir: '记忆',
        heading: '按钮',
        tags: ['财务'],
      },
      fake.value,
    );
    expect(fake.asked).toEqual([
      {
        question: '按钮',
        limit: 5,
        filters: { dir: '记忆', heading: '按钮', tags: ['财务'] },
      },
    ]);
    expect(result['passages']).toEqual([
      expect.objectContaining({
        file: '记忆/界面.md',
        dir: '记忆',
        titlePath: ['界面', '按钮'],
        tags: ['财务'],
      }),
    ]);
  });

  it('筛选里的越界目录在插件入口就被拒，不发检索', async () => {
    const fake = deps();
    await expect(
      handleKnowledgeMcp(
        { type: 'knowledge', op: 'search', question: '按钮', dir: '../越界' },
        fake.value,
      ),
    ).rejects.toThrow(/不许填/);
    expect(fake.asked).toEqual([]);
  });

  it('没选知识目录就说清原因', async () => {
    const fake = deps({ directory: () => Promise.resolve(null) });
    await expect(
      handleKnowledgeMcp({ type: 'knowledge', op: 'search', question: '按钮' }, fake.value),
    ).rejects.toThrow('还没在风的设置里选资料文件夹');
  });
});

describe('各家 AI 读原文', () => {
  it('照搜索给的 file 读；大小写不同也认；一次最多 300 行，没读完给下一段从哪行开始', async () => {
    const fake = deps();
    const result = await handleKnowledgeMcp(
      { type: 'knowledge', op: 'read', file: '记忆/界面.MD' },
      fake.value,
    );
    expect(fake.validated).toEqual([NOTE]);
    expect(result).toMatchObject({
      file: '记忆/界面.md',
      startLine: 1,
      endLine: READ_MAX_LINES,
      totalLines: 700,
      nextStartLine: READ_MAX_LINES + 1,
    });
    expect(String(result['text']).split('\n')).toHaveLength(READ_MAX_LINES);

    const tail = await handleKnowledgeMcp(
      { type: 'knowledge', op: 'read', file: '记忆/界面.md', startLine: 690, endLine: 900 },
      fake.value,
    );
    expect(tail).toMatchObject({ startLine: 690, endLine: 700 });
    expect(tail).not.toHaveProperty('nextStartLine');
  });

  it('行号 0 或负数都从第 1 行读', async () => {
    const fake = deps();
    for (const startLine of [0, -5]) {
      const result = await handleKnowledgeMcp(
        { type: 'knowledge', op: 'read', file: '记忆/界面.md', startLine },
        fake.value,
      );
      expect(result).toMatchObject({ startLine: 1, endLine: READ_MAX_LINES });
      expect(String(result['text']).split('\n')[0]).toBe('第 1 行');
    }
  });

  it('不在知识目录笔记里的（含跳出目录的路径）一律不读', async () => {
    const fake = deps();
    for (const file of ['记忆/没有这篇.md', '../外面/密码.md', 'C:/Windows/win.ini']) {
      await expect(
        handleKnowledgeMcp({ type: 'knowledge', op: 'read', file }, fake.value),
      ).rejects.toThrow('先用搜索笔记找到它');
    }
    expect(fake.validated).toEqual([]);
  });

  it('校验没过（比如符号链接）就不读，原因照实给', async () => {
    const fake = deps({
      validate: () => Promise.reject(new Error('文件是符号链接，不允许操作')),
    });
    await expect(
      handleKnowledgeMcp({ type: 'knowledge', op: 'read', file: '记忆/界面.md' }, fake.value),
    ).rejects.toThrow('符号链接');
  });

  it('读出来的原文也打码', async () => {
    const fake = deps({ readFile: () => Promise.resolve(`第一行\n钥匙 ${SECRET}`) });
    const result = await handleKnowledgeMcp(
      { type: 'knowledge', op: 'read', file: '记忆/界面.md' },
      fake.value,
    );
    expect(String(result['text'])).toContain('第一行');
    expect(String(result['text'])).not.toContain(SECRET);
  });
});
