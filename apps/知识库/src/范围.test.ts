import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { 创建默认范围配置, 默认排除目录名 } from './范围默认值.ts';
import { 枚举待索引文件, 路径属于范围, 读取范围配置 } from './范围.ts';
import type { 范围配置, 文件记录 } from './类型.ts';

let 临时目录: string | undefined;
const 原用户目录 = process.env.FENG_USER_DATA_DIR;

afterEach(() => {
  if (原用户目录 === undefined) delete process.env.FENG_USER_DATA_DIR;
  else process.env.FENG_USER_DATA_DIR = 原用户目录;
  if (临时目录 !== undefined) rmSync(临时目录, { recursive: true, force: true });
  临时目录 = undefined;
});

function 临时根目录(): string {
  临时目录 = mkdtempSync(join(tmpdir(), 'pa-' + (process.env.FENG_TEST_RUN_MARKER ?? '')));
  return 临时目录;
}

describe('索引范围配置', () => {
  it('仓库里没有代码结构文档时默认配置跳过代码说明这一项', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 配置 = 创建默认范围配置(临时根目录());
    expect(配置.索引范围.map((项) => [项.名称, 项.遍历])).toEqual([
      ['记忆仓库', '递归'],
      ['术语表', '递归'],
    ]);
    expect(配置.排除目录名).toEqual(默认排除目录名);
    expect(配置.文件扩展名).toEqual(['.md']);
    expect(配置.单块最多字数).toBe(800);
  });

  it('仓库里有代码结构文档时默认配置加上风的代码说明', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    const 代码说明目录 = join(根目录, 'docs', '代码结构');
    mkdirSync(代码说明目录, { recursive: true });
    writeFileSync(join(代码说明目录, '总览.md'), '# 总览\n正文\n');
    const 配置 = 创建默认范围配置(根目录);
    const 规范根目录 = 根目录.split(String.fromCharCode(92)).join('/');
    expect(配置.索引范围.map((项) => [项.名称, 项.遍历])).toEqual([
      ['记忆仓库', '递归'],
      ['术语表', '递归'],
      ['风的代码说明', '递归'],
    ]);
    expect(配置.索引范围[2]?.根目录).toBe(规范根目录 + '/docs/代码结构');
    const 文件表 = 枚举待索引文件(配置).map((项) => 项.相对路径);
    expect(文件表).toEqual(['总览.md']);
  });

  it('仓库里有机制手册时默认配置加上机制手册', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    const 机制目录 = join(根目录, 'docs', '机制', '知识库');
    mkdirSync(机制目录, { recursive: true });
    writeFileSync(join(机制目录, '检索.md'), '# 检索\n正文\n');
    const 配置 = 创建默认范围配置(根目录);
    expect(配置.索引范围.map((项) => [项.名称, 项.遍历])).toEqual([
      ['记忆仓库', '递归'],
      ['术语表', '递归'],
      ['风的机制手册', '递归'],
    ]);
    expect(配置.索引范围.at(-1)?.根目录).toBe(
      根目录.split(String.fromCharCode(92)).join('/') + '/docs/机制',
    );
    expect(枚举待索引文件(配置).map((项) => 项.范围 + ':' + 项.相对路径)).toEqual([
      '风的机制手册:知识库/检索.md',
    ]);
  });

  it('代码结构文档和机制手册都在时按顺序都收进默认范围', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    mkdirSync(join(根目录, 'docs', '代码结构'), { recursive: true });
    mkdirSync(join(根目录, 'docs', '机制'), { recursive: true });
    writeFileSync(join(根目录, 'docs', '代码结构', '总览.md'), '# 总览\n');
    writeFileSync(join(根目录, 'docs', '机制', 'README.md'), '# 机制手册\n');
    const 配置 = 创建默认范围配置(根目录);
    expect(配置.索引范围.map((项) => 项.名称)).toEqual([
      '记忆仓库',
      '术语表',
      '风的代码说明',
      '风的机制手册',
    ]);
  });

  it('设了用户资料位置时默认配置加上用户资料', () => {
    const 根目录 = 临时根目录();
    const 用户目录 = join(根目录, '用户资料');
    process.env.FENG_USER_DATA_DIR = 用户目录;
    const 配置 = 创建默认范围配置(根目录);
    expect(配置.索引范围.map((项) => [项.名称, 项.遍历])).toEqual([
      ['记忆仓库', '递归'],
      ['术语表', '递归'],
      ['用户资料', '递归'],
    ]);
    expect(配置.索引范围[2]?.根目录).toBe(用户目录.split(String.fromCharCode(92)).join('/'));
  });

  it('用户资料已在记忆仓库里时不重复加', () => {
    const 根目录 = 临时根目录();
    process.env.FENG_USER_DATA_DIR = join(根目录, '数据', '我的', '项目', '风');
    const 配置 = 创建默认范围配置(根目录);
    expect(配置.索引范围.map((项) => 项.名称)).toEqual(['记忆仓库', '术语表']);
  });

  it('只收配置范围内 Markdown，跳过交接、参考源码和依赖目录', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    const 规范根目录 = join(根目录, '').split(String.fromCharCode(92)).join('/');
    const 配置: 范围配置 = {
      索引范围: [
        { 名称: '记忆仓库', 根目录: join(根目录, '数据', '我的'), 遍历: '递归' },
        { 名称: '项目知识库', 根目录, 遍历: '一层子目录' },
        { 名称: '术语表', 根目录: join(根目录, '术语表'), 遍历: '递归' },
      ],
      排除目录名: 默认排除目录名,
      文件扩展名: ['.md'],
      单块最多字数: 800,
    };
    const 保留 = [
      '数据/我的/通用记忆.md',
      '数据/我的/技能/写入.md',
      '术语表/通用/工具.md',
      '项目甲/项目知识库/知识卡.md',
    ];
    const 跳过 = [
      '数据/我的/交接/任务.md',
      '数据/我的/.git/配置.md',
      '数据/我的/参考源码/来源.md',
      '术语表/node_modules/包.md',
      '项目甲/项目知识库/交接/回执.md',
      '项目甲/项目知识库/参考源码/来源.md',
      '项目甲/业务.md',
    ];
    for (const 相对 of [...保留, ...跳过]) {
      const 路径 = join(根目录, 相对);
      mkdirSync(join(路径, '..'), { recursive: true });
      writeFileSync(路径, '# ' + 相对 + '\n正文\n');
    }
    const 文件表 = 枚举待索引文件(配置).map((项) => 项.路径.slice(规范根目录.length + 1));
    expect(文件表.sort()).toEqual(
      [
        '数据/我的/技能/写入.md',
        '数据/我的/通用记忆.md',
        '术语表/通用/工具.md',
        '项目甲/项目知识库/知识卡.md',
      ].sort(),
    );
    expect(路径属于范围(join(根目录, '数据/我的/通用记忆.md'), 配置)).toBe(true);
    expect(路径属于范围(join(根目录, '数据/我的/交接/任务.md'), 配置)).toBe(false);
    expect(路径属于范围(join(根目录, '项目甲/项目知识库/知识卡.md'), 配置)).toBe(true);
    expect(路径属于范围(join(根目录, '项目甲/项目知识库/交接/回执.md'), 配置)).toBe(false);
  });

  it('扩展名不分大小写，README.MD 也进枚举', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    const 配置: 范围配置 = {
      索引范围: [{ 名称: '记忆仓库', 根目录, 遍历: '递归' }],
      排除目录名: 默认排除目录名,
      文件扩展名: ['.md'],
      单块最多字数: 800,
    };
    writeFileSync(join(根目录, 'README.MD'), '# 说明\n');
    writeFileSync(join(根目录, '普通.md'), '# 普通\n');
    const 文件表 = 枚举待索引文件(配置)
      .map((项) => 项.相对路径)
      .sort();
    expect(文件表).toEqual(['README.MD', '普通.md']);
  });

  it('超过 1 MB 的文件不进枚举，小文件照收', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    const 配置: 范围配置 = {
      索引范围: [{ 名称: '记忆仓库', 根目录, 遍历: '递归' }],
      排除目录名: 默认排除目录名,
      文件扩展名: ['.md'],
      单块最多字数: 800,
    };
    const 大文件 = join(根目录, '巨大.md');
    const 小文件 = join(根目录, '小文件.md');
    writeFileSync(大文件, Buffer.alloc(1024 * 1024 + 1, 0x61));
    writeFileSync(小文件, '# 小文件\n');
    const 跳过清单: string[] = [];
    const 文件表 = 枚举待索引文件(配置, 跳过清单).map((项) => 项.相对路径);
    expect(文件表).toEqual(['小文件.md']);
    expect(跳过清单).toEqual([大文件]);
  });

  it('一层子目录范围的根目录读不到时不抛错并报出来', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    const 不存在 = join(根目录, '没有这个根目录');
    const 配置: 范围配置 = {
      索引范围: [{ 名称: '项目知识库', 根目录: 不存在, 遍历: '一层子目录' }],
      排除目录名: 默认排除目录名,
      文件扩展名: ['.md'],
      单块最多字数: 800,
    };
    const 警告 = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let 文件表: 文件记录[] = [];
      expect(() => {
        文件表 = 枚举待索引文件(配置);
      }).not.toThrow();
      expect(文件表).toEqual([]);
      expect(警告).toHaveBeenCalledWith(expect.stringContaining('这个范围目录读不到'));
    } finally {
      警告.mockRestore();
    }
  });

  it('读取磁盘上的范围配置并拒绝不合法格式', () => {
    delete process.env.FENG_USER_DATA_DIR;
    const 根目录 = 临时根目录();
    const 配置路径 = join(根目录, '范围.json');
    const 配置: 范围配置 = {
      索引范围: [{ 名称: '测试', 根目录, 遍历: '递归' }],
      排除目录名: ['.git'],
      文件扩展名: ['.md'],
      单块最多字数: 300,
    };
    writeFileSync(配置路径, JSON.stringify(配置));
    expect(读取范围配置(配置路径)).toEqual(配置);
    writeFileSync(配置路径, JSON.stringify({ ...配置, 单块最多字数: 2 }));
    expect(() => 读取范围配置(配置路径)).toThrow('范围配置格式不合法');
  });
});
