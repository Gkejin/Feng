import { readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import {
  mkdirSync as 建目录同步,
  mkdtempSync as 建临时目录,
  rmSync as 删目录,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { 创建默认范围配置 } from './范围默认值.ts';
import { 枚举待索引文件, 路径属于范围 } from './范围.ts';

let 临时目录: string | undefined;
const 原用户目录 = process.env.FENG_USER_DATA_DIR;

afterEach(() => {
  if (原用户目录 === undefined) delete process.env.FENG_USER_DATA_DIR;
  else process.env.FENG_USER_DATA_DIR = 原用户目录;
  if (临时目录 !== undefined) 删目录(临时目录, { recursive: true, force: true });
  临时目录 = undefined;
});

function 临时根目录(): string {
  临时目录 = 建临时目录(join(tmpdir(), 'pa-' + (process.env.FENG_TEST_RUN_MARKER ?? '')));
  return 临时目录;
}

const 正斜杠 = (路径: string): string => 路径.split(String.fromCharCode(92)).join('/');

describe('默认范围收进测试状态汇总', () => {
  it('docs/测试状态 在时收进默认范围，排在代码结构和机制手册后面', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    for (const 子目录 of ['docs/代码结构', 'docs/机制', 'docs/测试状态']) {
      建目录同步(join(根目录, 子目录), { recursive: true });
    }
    writeFileSync(join(根目录, 'docs', '测试状态', '测试状态.md'), '# 端到端测试状态\n正文\n');
    const 配置 = 创建默认范围配置(根目录);
    expect(配置.索引范围.map((项) => 项.名称)).toEqual([
      '记忆仓库',
      '术语表',
      '风的代码说明',
      '风的机制手册',
      '风的测试状态',
    ]);
    expect(配置.索引范围.at(-1)?.根目录).toBe(正斜杠(根目录) + '/docs/测试状态');
  });

  it('按默认范围筛：docs/测试状态/测试状态.md 留在枚举里，路径也认它', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    建目录同步(join(根目录, 'docs', '测试状态'), { recursive: true });
    const 汇总文件 = join(根目录, 'docs', '测试状态', '测试状态.md');
    writeFileSync(汇总文件, '# 端到端测试状态\n\n哪些测过看这张表。\n');
    const 配置 = 创建默认范围配置(根目录);
    expect(枚举待索引文件(配置).map((项) => 项.范围 + ':' + 项.相对路径)).toEqual([
      '风的测试状态:测试状态.md',
    ]);
    expect(路径属于范围(汇总文件, 配置)).toBe(true);
  });

  it('给了源码仓库位置时三份文档范围按仓库拼，程序根目录还留着收记忆和术语', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    const 仓库 = join(根目录, '源码仓库');
    for (const 子目录 of ['docs/代码结构', 'docs/机制', 'docs/测试状态']) {
      建目录同步(join(仓库, 子目录), { recursive: true });
    }
    const 配置 = 创建默认范围配置(根目录, 仓库);
    expect(配置.索引范围.map((项) => 项.名称)).toEqual([
      '记忆仓库',
      '术语表',
      '风的代码说明',
      '风的机制手册',
      '风的测试状态',
    ]);
    expect(配置.索引范围[2]?.根目录).toBe(正斜杠(仓库) + '/docs/代码结构');
    expect(配置.索引范围[3]?.根目录).toBe(正斜杠(仓库) + '/docs/机制');
    expect(配置.索引范围[4]?.根目录).toBe(正斜杠(仓库) + '/docs/测试状态');
  });

  it('没给源码仓库位置时三份文档跟程序根目录走，原样兼容开发仓库', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    for (const 子目录 of ['docs/代码结构', 'docs/机制']) {
      建目录同步(join(根目录, 子目录), { recursive: true });
    }
    const 配置 = 创建默认范围配置(根目录);
    expect(配置.索引范围.map((项) => 项.名称)).toEqual([
      '记忆仓库',
      '术语表',
      '风的代码说明',
      '风的机制手册',
    ]);
    expect(配置.索引范围[2]?.根目录).toBe(正斜杠(根目录) + '/docs/代码结构');
  });

  it('没有 docs/测试状态 目录时不多列这一项', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    建目录同步(join(根目录, 'docs', '机制'), { recursive: true });
    writeFileSync(join(根目录, 'docs', '机制', '检索.md'), '# 检索\n正文\n');
    const 配置 = 创建默认范围配置(根目录);
    expect(配置.索引范围.map((项) => 项.名称)).toEqual(['记忆仓库', '术语表', '风的机制手册']);
  });
});

interface 命中 {
  path: string;
}
interface 搜索结果 {
  passages: 命中[];
}
interface 资料库服务 {
  search(directory: string, question: string, limit?: number): Promise<搜索结果>;
}

/**
 * 插件级用例：仓库根用 FENG_REPO_ROOT 指到临时搭的假仓库，索引库落在临时数据文件夹里，
 * 走插件自己那条「默认范围 → 建索引 → 按范围筛结果」的真路径，不碰真实资料和真实索引。
 * 用例放在这里而不是插件目录下：插件 server 目录不许直接 import node:fs（单测也一样，
 * tests/unit/plugin-server-import-boundary.test.ts 按文件扫），建临时仓库要用 fs。
 */
describe('资料库按默认范围搜到测试状态汇总', () => {
  let 根 = '';
  let 汇总文件 = '';
  let 资料目录 = '';
  let 服务: 资料库服务 | undefined;
  let 停止: (() => void) | undefined;
  const 原仓库根 = process.env.FENG_REPO_ROOT;

  /** 插件要的那套 ScopedFs 能力：这里照 ctx.fs 的形状直接铺在临时仓库上。 */
  function 作用域fs() {
    return {
      list: async (目录: string) => readdir(目录),
      readText: (路径: string) => readFile(路径, 'utf8'),
      readBytes: (路径: string) => readFile(路径),
      writeText: async (路径: string, 内容: string) => {
        await writeFile(路径, 内容);
      },
      writeBytes: async (路径: string, 内容: Uint8Array) => {
        await writeFile(路径, 内容);
      },
      size: async (路径: string) => {
        const 信息 = await stat(路径);
        if (!信息.isFile()) throw new Error('不是文件：' + 路径);
        return 信息.size;
      },
      modifiedAt: async (路径: string) => (await stat(路径)).mtimeMs,
      mkdir: (路径: string) => {
        建目录同步(路径, { recursive: true });
        return Promise.resolve();
      },
      rename: async (从: string, 到: string) => {
        await rename(从, 到);
      },
      realpath: (路径: string) => realpath(路径),
    };
  }

  beforeAll(async () => {
    根 = 建临时目录(join(tmpdir(), 'pa-' + (process.env.FENG_TEST_RUN_MARKER ?? '')));
    const 仓库根 = join(根, '仓库');
    资料目录 = join(仓库根, '数据', '我的');
    汇总文件 = join(仓库根, 'docs', '测试状态', '测试状态.md');
    for (const 子目录 of ['docs/测试状态', 'docs/代码结构', 'docs/机制']) {
      建目录同步(join(仓库根, 子目录), { recursive: true });
    }
    建目录同步(资料目录, { recursive: true });
    writeFileSync(
      汇总文件,
      [
        '---',
        'title: 端到端测试状态',
        'keywords: [测试状态, 测过账本, 哪些测过]',
        '---',
        '',
        '# 端到端测试状态',
        '',
        '哪些测过看下面这张表：过且代码没变的不用再测。',
        '',
        '| 测试 | 状态 |',
        '| --- | --- |',
        '| 甲.spec.ts | 过（代码没变） |',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(仓库根, 'docs', '代码结构', '总览.md'),
      '# 代码结构总览\n\n由程序从代码生成。\n',
    );
    writeFileSync(join(仓库根, 'docs', '机制', '检索.md'), '# 检索机制\n\n一页讲一条机制。\n');
    writeFileSync(join(资料目录, '无关笔记.md'), '# 无关笔记\n\n丙笔记星标丙。\n');
    // 默认范围按这个仓库根拼，插件在载入时读一次，所以要先设再导入。
    process.env.FENG_REPO_ROOT = 仓库根;
    process.env.FENG_USER_DATA_DIR = '';
    const 插件地址 = new URL('../../../plugins/knowledge/server/index.mjs', import.meta.url).href;
    const { default: apply } = (await import(插件地址)) as {
      default: (ctx: unknown, resources: unknown) => () => void;
    };
    const 插件数据目录 = join(根, '数据文件夹', '设置', '插件数据', 'knowledge');
    建目录同步(插件数据目录, { recursive: true });
    停止 = apply(
      {
        fs: () => 作用域fs(),
        'settings:service': { all: () => Promise.resolve({ values: {} }) },
      },
      {
        dataDir: 插件数据目录,
        pluginDir: join(根, '数据文件夹'),
        provide: (名称: string, 值: unknown) => {
          if (名称 === 'service') 服务 = 值 as 资料库服务;
          return { dispose: () => undefined };
        },
        knowledgeIndexFile: join(根, '数据文件夹', '缓存', '知识库', 'knowledge.sqlite'),
        indexRefreshIntervalMs: 0,
      },
    );
    if (服务 === undefined) throw new Error('资料库插件没有提供服务');
  });

  afterAll(() => {
    if (typeof 停止 === 'function') 停止();
    if (原仓库根 === undefined) delete process.env.FENG_REPO_ROOT;
    else process.env.FENG_REPO_ROOT = 原仓库根;
    if (原用户目录 === undefined) delete process.env.FENG_USER_DATA_DIR;
    else process.env.FENG_USER_DATA_DIR = 原用户目录;
    if (根 !== '') 删目录(根, { recursive: true, force: true });
  });

  it('问「哪些测过 测试状态」第一页就是 docs/测试状态/测试状态.md', async () => {
    const 结果 = await 服务?.search(资料目录, '哪些测过 测试状态', 5);
    const 路径表 = (结果?.passages ?? []).map((条目) => 正斜杠(条目.path));
    expect(路径表).toContain(正斜杠(汇总文件));
    expect(路径表[0]).toBe(正斜杠(汇总文件));
  });

  it('默认范围里的代码结构和机制手册也一起收进索引', async () => {
    const 结果 = await 服务?.search(资料目录, '代码结构总览', 5);
    expect((结果?.passages ?? []).map((条目) => 正斜杠(条目.path))).toContain(
      正斜杠(join(根, '仓库', 'docs', '代码结构', '总览.md')),
    );
  });
});
