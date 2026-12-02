import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { 建立索引, 建立向量索引 } from './索引.ts';
import {
  切向量段,
  合并RRF,
  取向量扩展路径,
  挑出需重算的段,
  搜索混合,
  默认向量段上限,
  默认向量维度,
  登记嵌入模型,
  清除当前向量规格,
  只按字面找,
  混合检索,
} from './嵌入.ts';
import type { 段信息, 嵌入函数 } from './嵌入.ts';
import { 创建默认范围配置 } from './范围默认值.ts';
import {
  打开索引数据库,
  读取索引状态,
  统计向量段数,
  向量维度状态键,
  向量模型状态键,
} from './sqlite.ts';
import type { 范围配置 } from './类型.ts';

// sqlite-vec 的平台包是可选依赖，装不上就只跳过向量表相关的用例，不在这里假造扩展。
const 扩展路径 = await 取向量扩展路径();
const 有扩展 = 扩展路径 !== undefined;

let 临时目录: string | undefined;

afterEach(() => {
  if (临时目录 !== undefined) rmSync(临时目录, { recursive: true, force: true });
  临时目录 = undefined;
  清除当前向量规格();
});

function 写文件(路径: string, 内容: string, 时间: number): void {
  writeFileSync(路径, 内容);
  const 日期 = new Date(时间);
  utimesSync(路径, 日期, 日期);
}

interface 测试库 {
  数据库路径: string;
  配置: 范围配置;
  额度路径: string;
  配额路径: string;
}

function 建测试库(): 测试库 {
  临时目录 = mkdtempSync(join(tmpdir(), 'pa-' + (process.env.FENG_TEST_RUN_MARKER ?? '')));
  const 根目录 = 临时目录;
  const 目录 = join(根目录, '数据', '我的');
  mkdirSync(目录, { recursive: true });
  const 额度路径 = join(目录, '额度.md');
  const 配额路径 = join(目录, '配额.md');
  写文件(额度路径, '# 额度\n\n额度每月一号重置。\n', 1000);
  写文件(配额路径, '# 配额\n\n配额按季度发放。\n', 1000);
  const 配置 = 创建默认范围配置(根目录);
  const 数据库路径 = join(根目录, 'data', 'index.sqlite');
  expect(建立索引({ 数据库路径, 配置, vec扩展路径: 扩展路径 }).新增文件数).toBe(2);
  return { 数据库路径, 配置, 额度路径, 配额路径 };
}

// 假嵌入：按关键词落到不同的一维 one-hot，单测不下载真模型，也不算网络。
function 假嵌入(模型名: string, 维度 = 默认向量维度): 嵌入函数 {
  登记嵌入模型(模型名, 维度);
  return async (文本) => {
    const 向量 = new Float32Array(维度);
    if (文本.includes('配额') && 向量.length > 1) 向量[1] = 1;
    else if (文本.includes('额度') && 向量.length > 2) 向量[2] = 1;
    else 向量[0] = 1;
    return 向量;
  };
}

describe('向量段与融合', () => {
  it('块内容另切到 500 字以内，短块不切', () => {
    const 短 = '短短一段话';
    expect(切向量段(短)).toEqual([短]);

    const 长 = Array.from({ length: 30 }, (_, 序) => '第' + 序 + '行' + '啊'.repeat(60)).join('\n');
    const 段表 = 切向量段(长);
    expect(段表.length).toBeGreaterThan(1);
    expect(段表.every((段) => [...段].length <= 默认向量段上限)).toBe(true);
    expect(段表.join('')).toContain('第29行');
  });

  it('RRF 按 k=60 融合两路，两路都命中的排最前', () => {
    const 融合 = 合并RRF([{ 块标识: 'a' }, { 块标识: 'b' }], [{ 块标识: 'b' }, { 块标识: 'c' }]);
    expect(融合.map((行) => 行.块标识)).toEqual(['b', 'a', 'c']);
    const 分值 = new Map(融合.map((行) => [行.块标识, 行.rrf分值]));
    expect(分值.get('b')).toBeCloseTo(1 / 62 + 1 / 61, 10);
    expect(分值.get('a')).toBeCloseTo(1 / 61, 10);
    expect(分值.get('c')).toBeCloseTo(1 / 62, 10);
  });

  it('哈希没变的段不重算，换模型时全部重算', () => {
    const 当前: 段信息[] = [
      { 段标识: 'a#0', 块标识: 'a', 内容: '甲', 哈希: 'h1' },
      { 段标识: 'b#0', 块标识: 'b', 内容: '乙', 哈希: 'h2' },
    ];
    const 已有 = new Map([
      ['a#0', 'h1'],
      ['b#0', '旧'],
    ]);
    expect(挑出需重算的段(当前, 已有, false).map((段) => 段.段标识)).toEqual(['b#0']);
    expect(挑出需重算的段(当前, 已有, true)).toHaveLength(2);
  });
});

describe('混合检索降级', () => {
  it('没有模型或模型出错时只按字面找，不抛错也不返回空', async () => {
    const { 数据库路径 } = 建测试库();
    const { db } = 打开索引数据库(数据库路径, 扩展路径);
    try {
      const 无模型 = await 搜索混合(db, { 查询词: '额度', 嵌入函数: undefined });
      expect(无模型.length).toBeGreaterThan(0);
      expect(无模型.every((行) => 行.mode === 只按字面找)).toBe(true);

      const 出错 = await 搜索混合(db, {
        查询词: '额度',
        嵌入函数: async () => {
          throw new Error('断网了');
        },
      });
      expect(出错.length).toBeGreaterThan(0);
      expect(出错.every((行) => 行.mode === 只按字面找)).toBe(true);
    } finally {
      db.close();
    }
  });

  it.skipIf(!有扩展)('向量能找出只写着「配额」的块，结果标成混合检索', async () => {
    const { 数据库路径 } = 建测试库();
    const 向量结果 = await 建立向量索引({
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型',
      嵌入函数: 假嵌入('假模型'),
    });
    expect(向量结果.模式).toBe(混合检索);
    expect(向量结果.段数).toBe(2);

    const { db } = 打开索引数据库(数据库路径, 扩展路径);
    try {
      expect(搜索混合 !== undefined).toBe(true);
      const 命中 = await 搜索混合(db, { 查询词: '额度', 嵌入函数: 假嵌入('假模型') });
      expect(命中.length).toBeGreaterThan(0);
      expect(命中.every((行) => 行.mode === 混合检索)).toBe(true);
      expect(命中.some((行) => 行.内容.includes('配额'))).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe('向量增量', () => {
  it.skipIf(!有扩展)('第二次不重算，改过的块重算，删掉的文件不留向量', async () => {
    const { 数据库路径, 配置, 额度路径, 配额路径 } = 建测试库();
    const 选 = {
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型',
      嵌入函数: 假嵌入('假模型'),
    };

    const 首次 = await 建立向量索引(选);
    expect([首次.段数, 首次.重算段数, 首次.换模型]).toEqual([2, 2, true]);

    const 二次 = await 建立向量索引(选);
    expect([二次.段数, 二次.重算段数, 二次.换模型]).toEqual([2, 0, false]);

    写文件(额度路径, '# 额度\n\n改过的额度说明。\n', 2000);
    建立索引({ 数据库路径, 配置, vec扩展路径: 扩展路径 });
    const 三次 = await 建立向量索引(选);
    expect([三次.段数, 三次.重算段数]).toEqual([2, 1]);

    rmSync(配额路径);
    建立索引({ 数据库路径, 配置, vec扩展路径: 扩展路径 });
    const 四次 = await 建立向量索引(选);
    expect(四次.段数).toBe(1);
    const { db } = 打开索引数据库(数据库路径, 扩展路径);
    try {
      expect(统计向量段数(db)).toBe(1);
    } finally {
      db.close();
    }
  });

  it.skipIf(!有扩展)('换模型名后旧向量整体作废重算', async () => {
    const { 数据库路径 } = 建测试库();
    const 甲 = await 建立向量索引({
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型甲',
      嵌入函数: 假嵌入('假模型甲'),
    });
    expect([甲.重算段数, 甲.换模型]).toEqual([2, true]);

    const 乙 = await 建立向量索引({
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型乙',
      嵌入函数: 假嵌入('假模型乙'),
    });
    expect([乙.重算段数, 乙.换模型]).toEqual([2, true]);

    const 再乙 = await 建立向量索引({
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型乙',
      嵌入函数: 假嵌入('假模型乙'),
    });
    expect([再乙.重算段数, 再乙.换模型]).toEqual([0, false]);
  });

  it.skipIf(!有扩展)('模型维度从 512 换成 384 时重建表、全部重算，搜索回到混合检索', async () => {
    const { 数据库路径 } = 建测试库();
    const 首次 = await 建立向量索引({
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型甲',
      嵌入函数: 假嵌入('假模型甲', 512),
    });
    expect([首次.模式, 首次.段数, 首次.重算段数, 首次.换模型]).toEqual([混合检索, 2, 2, true]);

    const 二次 = await 建立向量索引({
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型甲',
      嵌入函数: 假嵌入('假模型甲', 384),
    });
    expect([二次.模式, 二次.段数, 二次.重算段数, 二次.换模型]).toEqual([混合检索, 2, 2, true]);

    const { db } = 打开索引数据库(数据库路径, 扩展路径);
    try {
      const 行 = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '块向量'")
        .get();
      expect(String(行?.['sql'] ?? '')).toContain('FLOAT[384]');
      expect(读取索引状态(db, 向量维度状态键)).toBe('384');
      expect(读取索引状态(db, 向量模型状态键)).toBe('假模型甲');
      const 命中 = await 搜索混合(db, {
        查询词: '额度',
        嵌入函数: 假嵌入('假模型甲', 384),
      });
      expect(命中.length).toBeGreaterThan(0);
      expect(命中.every((行) => 行.mode === 混合检索)).toBe(true);
    } finally {
      db.close();
    }
  });

  it.skipIf(!有扩展)('维度不变时不重建向量表，也不重算已有段', async () => {
    const { 数据库路径 } = 建测试库();
    const 选 = {
      数据库路径,
      vec扩展路径: 扩展路径,
      嵌入模型: '假模型',
      嵌入函数: 假嵌入('假模型', 默认向量维度),
    };
    await 建立向量索引(选);
    const { db: 开库前 } = 打开索引数据库(数据库路径, 扩展路径);
    const 前版本 = Number(开库前.prepare('PRAGMA schema_version').get()?.['schema_version']);
    开库前.close();

    const 二次 = await 建立向量索引(选);
    expect([二次.段数, 二次.重算段数, 二次.换模型]).toEqual([2, 0, false]);

    const { db: 开库后 } = 打开索引数据库(数据库路径, 扩展路径);
    try {
      const 后版本 = Number(开库后.prepare('PRAGMA schema_version').get()?.['schema_version']);
      expect(后版本).toBe(前版本);
      const 行 = 开库后
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '块向量'")
        .get();
      expect(String(行?.['sql'] ?? '')).toContain('FLOAT[' + 默认向量维度 + ']');
    } finally {
      开库后.close();
    }
  });
});
