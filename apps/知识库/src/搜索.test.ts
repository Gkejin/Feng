import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { 建立索引 } from './索引.ts';
import { 创建默认范围配置 } from './范围默认值.ts';
import { 加载嵌入函数, 搜索混合, 只按字面找 } from './嵌入.ts';
import { 打开索引数据库, 是否降权, 搜索块 } from './sqlite.ts';
import type { 范围配置 } from './类型.ts';

let 临时目录: string | undefined;

afterEach(() => {
  if (临时目录 !== undefined) rmSync(临时目录, { recursive: true, force: true });
  临时目录 = undefined;
});

function 规范路径(路径: string): string {
  return 路径.split(String.fromCharCode(92)).join('/');
}

function 建测试库(): { 配置: 范围配置; 数据库路径: string; 正常路径: string } {
  临时目录 = mkdtempSync(join(tmpdir(), `pa-${process.env.FENG_TEST_RUN_MARKER ?? ''}`));
  const 根目录 = 临时目录;
  mkdirSync(join(根目录, '数据', '我的', '归档'), { recursive: true });
  const 正常路径 = join(根目录, '数据', '我的', '额度.md');
  const 旧路径 = join(根目录, '数据', '我的', '旧额度.md');
  const 归档路径 = join(根目录, '数据', '我的', '归档', '额度归档.md');
  const 时间 = new Date(1000);
  writeFileSync(正常路径, '# 额度上限\n\n额度上限由财务配置，派活上限在这里写死。\n');
  writeFileSync(旧路径, '# 额度上限（作废）\n\n旧的额度上限说明。\n');
  writeFileSync(归档路径, '# 额度上限\n\n归档里的额度上限。\n');
  for (const 路径 of [正常路径, 旧路径, 归档路径]) utimesSync(路径, 时间, 时间);
  const 配置 = 创建默认范围配置(根目录);
  const 数据库路径 = join(根目录, 'data', 'index.sqlite');
  const 结果 = 建立索引({ 数据库路径, 配置 });
  expect(结果.新增文件数).toBe(3);
  return { 配置, 数据库路径, 正常路径: 规范路径(正常路径) };
}

describe('关键词搜索', () => {
  it('两字词走 LIKE 扫描，三字以上走 trigram，两者都能查到', () => {
    const { 数据库路径, 正常路径 } = 建测试库();
    const { db } = 打开索引数据库(数据库路径);
    try {
      const 短词 = 搜索块(db, '额度', 20);
      expect(短词.length).toBe(3);
      const 长词 = 搜索块(db, '派活上限', 20);
      expect(长词.length).toBeGreaterThan(0);
      expect(长词[0]?.文件路径).toBe(正常路径);
    } finally {
      db.close();
    }
  });

  it('标题作废和归档路径的块排到正常结果后面', () => {
    const { 数据库路径, 正常路径 } = 建测试库();
    const { db } = 打开索引数据库(数据库路径);
    try {
      const 命中 = 搜索块(db, '额度上限', 20);
      expect(命中.length).toBe(3);
      expect(命中[0]?.文件路径).toBe(正常路径);
      expect(命中.slice(1).every((行) => 是否降权(行))).toBe(true);
    } finally {
      db.close();
    }
  });
});

function 建检索测试库(): { 数据库路径: string } {
  临时目录 = mkdtempSync(join(tmpdir(), `pa-retrieval-${process.env.FENG_TEST_RUN_MARKER ?? ''}`));
  const 根目录 = 临时目录;
  mkdirSync(join(根目录, '数据', '我的'), { recursive: true });
  const 时间 = new Date(1000);
  // 调研文档：文件名与标题都不含「检索」，只有正文含；让机制文档在字面那路排到很后面。
  for (let 序 = 0; 序 < 60; 序 += 1) {
    const 路径 = join(根目录, '数据', '我的', `${String(序).padStart(3, '0')}.md`);
    writeFileSync(路径, '# 调研笔记\n\n这是一份调研资料，正文里提到了检索机制的参考资料。\n');
    utimesSync(路径, 时间, 时间);
  }
  // 机制文档：文件名与标题都含「检索」，靠第三路拿到额外加分。
  const 机制路径 = join(根目录, '数据', '我的', '检索.md');
  writeFileSync(机制路径, '# 知识库检索\n\n检索机制的实现说明：字面召回、向量召回与 RRF 融合。\n');
  utimesSync(机制路径, 时间, 时间);
  const 配置 = 创建默认范围配置(根目录);
  const 数据库路径 = join(根目录, 'data', 'index.sqlite');
  建立索引({ 数据库路径, 配置 });
  return { 数据库路径 };
}

describe('知识库检索排序', () => {
  it('资料很多时，文件名或标题命中的机制文档仍进前 5', async () => {
    const { 数据库路径 } = 建检索测试库();
    const { db } = 打开索引数据库(数据库路径);
    try {
      const 命中 = await 搜索混合(db, { 查询词: '检索', 嵌入函数: undefined });
      expect(命中.length).toBeGreaterThanOrEqual(5);
      expect(命中.slice(0, 5).some((行) => 行.相对路径.endsWith('检索.md'))).toBe(true);
    } finally {
      db.close();
    }
  });

  it('无嵌入函数时不加载本地模型，字面与标题命中都带行号', async () => {
    expect(await 加载嵌入函数('Xenova/bge-small-zh-v1.5')).toBeUndefined();
    const { 数据库路径 } = 建检索测试库();
    const { db } = 打开索引数据库(数据库路径);
    try {
      const 命中 = await 搜索混合(db, { 查询词: '检索', 嵌入函数: undefined });
      expect(命中.length).toBeGreaterThan(0);
      expect(命中.every((行) => 行.mode === 只按字面找)).toBe(true);
      const 机制 = 命中.find((行) => 行.相对路径.endsWith('检索.md'));
      expect(机制?.起始行).toBe(1);
      const 调研 = 命中.find((行) => 行.内容.includes('提到了检索机制'));
      expect(调研?.起始行).toBe(1);
    } finally {
      db.close();
    }
  });
});
