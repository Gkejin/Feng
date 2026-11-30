import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { 建立索引 } from './索引.ts';
import { 创建默认范围配置 } from './范围默认值.ts';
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
