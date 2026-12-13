import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { 混合搜索选项, 混合命中 } from '../../apps/知识库/src/嵌入.ts';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';
// @ts-expect-error 插件入口是生产直接跑的无类型 .mjs
import applyUntyped from '../../plugins/knowledge/server/index.mjs';
// @ts-expect-error 纯逻辑模块是生产直接跑的无类型 .mjs
import { createKnowledgeFileValidator as validatorUntyped } from '../../plugins/knowledge/server/knowledge-search.mjs';

// 记下插件传给 apps/知识库 混合检索的选项和它拿回的命中；真实检索照跑，命中还是从索引里出来。
const 混合检索 = vi.hoisted(() => ({
  调用: [] as { 选项: unknown; 命中: string[] }[],
}));
vi.mock('../../apps/知识库/src/嵌入.ts', async (importOriginal) => {
  const 原 = await importOriginal<{
    搜索混合: (db: DatabaseSync, 选项: 混合搜索选项) => Promise<混合命中[]>;
  }>();
  return {
    ...原,
    搜索混合: async (db: DatabaseSync, 选项: 混合搜索选项) => {
      const 命中 = await 原.搜索混合(db, 选项);
      混合检索.调用.push({
        选项,
        命中: 命中.map((行) => String(行['相对路径'])),
      });
      return 命中;
    },
  };
});

interface Passage {
  file: string;
  text: string;
}
interface McpResult {
  passages: Passage[];
  text: string;
  mode: string;
}
interface Service {
  mcp: (command: Record<string, unknown>) => Promise<McpResult>;
}
type ApplyFn = (ctx: unknown, resources: unknown) => () => void;
interface ValidatorDeps {
  realpath: (path: string) => Promise<string>;
  lstat: (path: string) => Promise<{ isSymbolicLink: () => boolean }>;
}
type Validator = (id: string) => Promise<string>;

const apply = applyUntyped as unknown as ApplyFn;
const createKnowledgeFileValidator = validatorUntyped as unknown as (
  source: Record<string, unknown>,
  deps: ValidatorDeps,
) => Validator;

let 临时目录 = '';
let 记忆目录 = '';
let 范围: string[] = [];
let 索引库 = '';
let 停止: () => void = () => undefined;
let 服务: Service;
const mcp = (command: Record<string, unknown>): Promise<McpResult> => 服务.mcp(command);

beforeAll(() => {
  临时目录 = mkdtempSync(join(tmpdir(), 'pa-knowledge-unified-'));
  记忆目录 = join(临时目录, '数据', '我的');
  const 代码结构 = join(临时目录, 'docs', '代码结构');
  const 机制 = join(临时目录, 'docs', '机制');
  for (const dir of [记忆目录, 代码结构, 机制]) mkdirSync(dir, { recursive: true });
  const 界面目录 = join(代码结构, '界面');
  const 部署目录 = join(机制, '部署');
  for (const dir of [界面目录, 部署目录]) mkdirSync(dir, { recursive: true });
  const 文件表: [string, string][] = [
    [join(记忆目录, '记忆条目.md'), '# 记忆条目\n\n记忆仓库里的唯一标记词 记忆星标甲。\n'],
    [join(代码结构, '结构条目.md'), '# 结构条目\n\n代码结构里的唯一标记词 结构星标乙。\n'],
    [join(机制, '机制条目.md'), '# 机制条目\n\n机制手册里的唯一标记词 机制星标丙。\n'],
    [
      join(界面目录, '按钮.md'),
      '---\ntags: [界面]\n---\n\n# 按钮对齐\n\n界面里的段落筛选标记 界面筛选甲。\n',
    ],
    [join(部署目录, '发布.md'), '# 发布流程\n\n部署里的段落筛选标记 部署筛选乙。\n'],
    [join(界面目录, '界面同词.md'), '# 界面同词\n\n两个目录都有的词 目录筛共用词。\n'],
    [join(部署目录, '部署同词.md'), '# 部署同词\n\n两个目录都有的词 目录筛共用词。\n'],
  ];
  for (const [path, text] of 文件表) {
    writeFileSync(path, text);
    utimesSync(path, new Date(1000), new Date(1000));
  }
  范围 = [记忆目录, 代码结构, 机制];
  const 配置 = {
    索引范围: 范围.map((root, index) => ({ 名称: '范围' + index, 根目录: root, 遍历: '递归' })),
    排除目录名: ['交接', '.git', '参考源码', 'node_modules'],
    文件扩展名: ['.md'],
    单块最多字数: 800,
    嵌入模型: '',
  };
  索引库 = join(临时目录, 'data', 'index.sqlite');
  建立索引({ 数据库路径: 索引库, 配置 } as unknown as Parameters<typeof 建立索引>[0]);
  const ctx = {
    fs: () => ({
      list: (dir: string) => Promise.resolve(readdirSync(dir).map(String)),
      readText: (path: string) => Promise.resolve(readFileSync(path, 'utf8')),
      size: (path: string) => Promise.resolve(statSync(path).size),
      modifiedAt: (path: string) => Promise.resolve(statSync(path).mtimeMs),
      realpath: (path: string) => Promise.resolve(realpathSync(path)),
      mkdir: () => Promise.resolve(undefined),
      rename: () => Promise.resolve(undefined),
      writeText: () => Promise.resolve(undefined),
    }),
    'settings:service': {
      all: () => Promise.resolve({ values: { 'knowledge.directory': 记忆目录 } }),
    },
  };
  停止 = apply(ctx, {
    provide: (name: string, value: unknown) => {
      if (name === 'service') 服务 = value as Service;
      return { dispose: () => undefined };
    },
    knowledgeIndexFile: 索引库,
    knowledgeScope: () => Promise.resolve({ directory: 记忆目录, roots: 范围 }),
  });
});

afterAll(() => {
  停止();
  if (临时目录 !== '') rmSync(临时目录, { recursive: true, force: true });
});

describe('知识库统一入口', () => {
  it('三个范围各搜得到一条，默认回包写明走的是字面与标题索引', async () => {
    for (const 标记 of ['记忆星标甲', '结构星标乙', '机制星标丙']) {
      const 结果 = await mcp({ type: 'knowledge', op: 'search', question: 标记, limit: 5 });
      expect(结果.passages.some((passage) => passage.text.includes(标记))).toBe(true);
      expect(结果.mode).toBe('字面与标题索引');
    }
  });

  it('三个范围里的文件都能读', async () => {
    for (const 标记 of ['记忆星标甲', '结构星标乙', '机制星标丙']) {
      const 搜 = await mcp({ type: 'knowledge', op: 'search', question: 标记, limit: 5 });
      const 命中 = 搜.passages.find((passage) => passage.text.includes(标记));
      if (命中 === undefined) throw new Error('没搜到 ' + 标记);
      const 读 = await mcp({ type: 'knowledge', op: 'read', file: 命中.file });
      expect(读.text).toContain(标记);
    }
  });

  it('带目录、标题、标签筛选：筛选条件传给混合检索，命中只剩符合筛选的段落', async () => {
    混合检索.调用.length = 0;
    const 全部 = await mcp({ type: 'knowledge', op: 'search', question: '段落筛选', limit: 5 });
    const 全部文本 = 全部.passages.map((passage) => passage.text).join('\n');
    expect(全部文本).toContain('界面筛选甲');
    expect(全部文本).toContain('部署筛选乙');
    expect([...(混合检索.调用.at(-1)?.命中 ?? [])].sort()).toEqual([
      '界面/按钮.md',
      '部署/发布.md',
    ]);

    const 筛选后 = await mcp({
      type: 'knowledge',
      op: 'search',
      question: '段落筛选',
      dir: '界面',
      heading: '按钮',
      tags: ['界面'],
      limit: 5,
    });
    const 最后调用 = 混合检索.调用.at(-1);
    expect(最后调用?.选项).toMatchObject({
      查询词: '段落筛选',
      嵌入函数: undefined,
      筛选: { 标题关键词: '按钮', 标签名: '界面' },
    });
    expect(Array.isArray(最后调用?.命中) ? 最后调用.命中 : []).toContain('界面/按钮.md');
    expect(筛选后.passages.map((passage) => passage.text).join('\n')).not.toContain('部署筛选乙');
  });

  it('带目录筛选：索引里该目录下的命中照常返回，别的目录的不出现', async () => {
    const 筛选后 = await mcp({
      type: 'knowledge',
      op: 'search',
      question: '目录筛共用词',
      dir: '界面',
      limit: 5,
    });
    const 文本 = 筛选后.passages.map((passage) => passage.text).join('\n');
    expect(文本).toContain('界面同词');
    expect(文本).not.toContain('部署同词');
  });

  it('只给标题关键词：命中只剩标题含关键词的段落', async () => {
    混合检索.调用.length = 0;
    const 筛选后 = await mcp({
      type: 'knowledge',
      op: 'search',
      question: '段落筛选',
      heading: '发布',
      limit: 5,
    });
    expect(混合检索.调用.at(-1)).toMatchObject({
      选项: { 筛选: { 标题关键词: '发布' } },
      命中: ['部署/发布.md'],
    });
    expect(筛选后.passages).toHaveLength(1);
    expect(筛选后.passages[0]?.text).toContain('部署筛选乙');
  });

  it('范围外的路径读不了', async () => {
    const 范围外 = join(临时目录, '范围外.md');
    writeFileSync(范围外, '# 范围外\n\n范围外星标丁。\n');
    const validate = createKnowledgeFileValidator(
      {
        directory: () => 记忆目录,
        roots: () => 范围,
        indexed: () => new Set([范围外]),
      },
      {
        realpath: (path) => Promise.resolve(realpathSync(path)),
        lstat: () => Promise.resolve({ isSymbolicLink: () => false }),
      },
    );
    await expect(validate(范围外)).rejects.toThrow(/范围/);
    const 相对 = relative(记忆目录, 范围外).split(sep).join('/');
    await expect(mcp({ type: 'knowledge', op: 'read', file: 相对 })).rejects.toThrow();
  });
});
