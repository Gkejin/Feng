import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { 建立索引 } from './索引.ts';
import { 创建默认范围配置, 默认排除目录名 } from './范围默认值.ts';
import { 打开索引数据库, 统计块数 } from './sqlite.ts';
import type { 范围配置, 文件记录, 文本块 } from './类型.ts';

vi.mock('./切块.ts', async () => {
  const 实际 = await vi.importActual<{
    切分文件: (文件: 文件记录, 上限: number) => 文本块[];
  }>('./切块.ts');
  return {
    ...实际,
    切分文件: (文件: 文件记录, 上限: number) => {
      if (文件.路径.includes('坏文件')) throw new Error('模拟读不了');
      return 实际.切分文件(文件, 上限);
    },
  };
});

let 临时目录: string | undefined;

afterEach(() => {
  if (临时目录 !== undefined) rmSync(临时目录, { recursive: true, force: true });
  临时目录 = undefined;
});

function 建测试目录(): { 数据库路径: string; 配置: 范围配置; 根目录: string } {
  临时目录 = mkdtempSync(join(tmpdir(), `pa-${process.env.FENG_TEST_RUN_MARKER ?? ''}`));
  const 根目录 = 临时目录;
  mkdirSync(join(根目录, '数据', '我的'), { recursive: true });
  mkdirSync(join(根目录, '术语表'));
  return {
    根目录,
    数据库路径: join(根目录, 'data', 'index.sqlite'),
    配置: {
      ...创建默认范围配置(根目录),
      排除目录名: 默认排除目录名,
    },
  };
}

function 写文件(路径: string, 内容: string, 时间: number): void {
  writeFileSync(路径, 内容);
  const 日期 = new Date(时间);
  utimesSync(路径, 日期, 日期);
}

describe('增量索引', () => {
  it('首次建全部文件，修改一个文件只重建该文件，删除文件同时删掉它的块', () => {
    const { 数据库路径, 配置, 根目录 } = 建测试目录();
    const 甲 = join(根目录, '数据', '我的', '甲.md');
    const 乙 = join(根目录, '数据', '我的', '乙.md');
    写文件(甲, '# 甲\n原始内容\n', 1000);
    写文件(乙, '# 乙\n另一份内容\n', 1000);

    const 首次 = 建立索引({ 数据库路径, 配置 });
    expect([首次.新增文件数, 首次.更新文件数, 首次.未变文件数]).toEqual([2, 0, 0]);
    expect(首次.索引块数).toBe(2);

    const 二次 = 建立索引({ 数据库路径, 配置 });
    expect([二次.新增文件数, 二次.更新文件数, 二次.未变文件数]).toEqual([0, 0, 2]);

    写文件(甲, '# 甲\n改过的内容\n', 2000);
    const 三次 = 建立索引({ 数据库路径, 配置 });
    expect([三次.新增文件数, 三次.更新文件数, 三次.未变文件数]).toEqual([0, 1, 1]);
    const 读取 = 打开索引数据库(数据库路径);
    try {
      const 规范甲 = join(根目录, '数据', '我的', '甲.md').split(String.fromCharCode(92)).join('/');
      const 行 = 读取.db.prepare('SELECT 内容 FROM 块 WHERE 文件路径 = ?').all(规范甲);
      expect(行.map((项) => String(项['内容']))).toEqual(['# 甲\n改过的内容']);
    } finally {
      读取.db.close();
    }

    rmSync(甲);
    const 四次 = 建立索引({ 数据库路径, 配置 });
    expect(四次.删除文件数).toBe(1);
    const 复核 = 打开索引数据库(数据库路径);
    try {
      expect(统计块数(复核.db)).toBe(1);
    } finally {
      复核.db.close();
    }
  });

  it('中间一篇读不了时跳过它，其余照常进索引', () => {
    const { 数据库路径, 配置, 根目录 } = 建测试目录();
    const 甲 = join(根目录, '数据', '我的', '甲.md');
    const 乙 = join(根目录, '数据', '我的', '坏文件.md');
    const 丙 = join(根目录, '数据', '我的', '丙.md');
    写文件(甲, '# 甲\n内容甲\n', 1000);
    写文件(乙, '# 乙\n内容乙\n', 1000);
    写文件(丙, '# 丙\n内容丙\n', 1000);
    const 规范 = (路径: string) => 路径.split(String.fromCharCode(92)).join('/');
    const 警告 = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const 结果 = 建立索引({ 数据库路径, 配置 });
      expect(结果.新增文件数).toBe(2);
      expect(结果.跳过清单).toEqual([规范(乙)]);
      const 读取 = 打开索引数据库(数据库路径);
      try {
        const 路径表 = 读取.db
          .prepare('SELECT 文件路径 FROM 块')
          .all()
          .map((项) => String(项['文件路径']));
        expect(路径表).toContain(规范(甲));
        expect(路径表).toContain(规范(丙));
        expect(路径表).not.toContain(规范(乙));
        expect(统计块数(读取.db)).toBe(2);
      } finally {
        读取.db.close();
      }
      expect(警告).toHaveBeenCalledWith('跳过读不了的文件：' + 规范(乙));
    } finally {
      警告.mockRestore();
    }
  });

  it('默认配置不带本地模型名，纯 SQLite 索引也能写入块与行号', () => {
    const { 数据库路径, 配置, 根目录 } = 建测试目录();
    expect(配置.嵌入模型 ?? '').toBe('');
    const 文件 = join(根目录, '数据', '我的', '甲.md');
    写文件(文件, '# 甲\n纯字面索引。\n', 1000);
    const 结果 = 建立索引({ 数据库路径, 配置 });
    expect(结果.新增文件数).toBe(1);
    const 读取 = 打开索引数据库(数据库路径);
    try {
      const 行 = 读取.db
        .prepare('SELECT 起始行, 内容 FROM 块')
        .all()
        .map((项) => ({ 起始行: Number(项['起始行']), 内容: String(项['内容']) }));
      expect(行).toEqual([{ 起始行: 1, 内容: '# 甲\n纯字面索引。' }]);
    } finally {
      读取.db.close();
    }
  });
});
