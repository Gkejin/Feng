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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { 建立索引 } from '../../apps/知识库/src/索引.ts';
// @ts-expect-error 插件入口是生产直接跑的无类型 .mjs
import applyUntyped from '../../plugins/knowledge/server/index.mjs';
// @ts-expect-error 纯逻辑模块是生产直接跑的无类型 .mjs
import { createKnowledgeFileValidator as validatorUntyped } from '../../plugins/knowledge/server/knowledge-search.mjs';

interface Passage {
  file: string;
  text: string;
}
interface McpResult {
  passages: Passage[];
  text: string;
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
  const 文件表: [string, string][] = [
    [join(记忆目录, '记忆条目.md'), '# 记忆条目\n\n记忆仓库里的唯一标记词 记忆星标甲。\n'],
    [join(代码结构, '结构条目.md'), '# 结构条目\n\n代码结构里的唯一标记词 结构星标乙。\n'],
    [join(机制, '机制条目.md'), '# 机制条目\n\n机制手册里的唯一标记词 机制星标丙。\n'],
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
  it('三个范围各搜得到一条', async () => {
    for (const 标记 of ['记忆星标甲', '结构星标乙', '机制星标丙']) {
      const 结果 = await mcp({ type: 'knowledge', op: 'search', question: 标记, limit: 5 });
      expect(结果.passages.some((passage) => passage.text.includes(标记))).toBe(true);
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
