import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { 建立索引 } from './索引.ts';
import {
  切向量段,
  合并RRF,
  取向量扩展路径,
  挑出需重算的段,
  搜索混合,
  加载嵌入函数,
  默认向量段上限,
  只按字面找,
} from './嵌入.ts';
import type { 段信息, 嵌入函数 } from './嵌入.ts';
import { 创建默认范围配置 } from './范围默认值.ts';
import { 打开索引数据库 } from './sqlite.ts';
import type { 范围配置 } from './类型.ts';

const 嵌入源码路径 = fileURLToPath(new URL('./嵌入.ts', import.meta.url));

let 临时目录: string | undefined;

afterEach(() => {
  if (临时目录 !== undefined) rmSync(临时目录, { recursive: true, force: true });
  临时目录 = undefined;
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
  expect(建立索引({ 数据库路径, 配置 }).新增文件数).toBe(2);
  return { 数据库路径, 配置, 额度路径, 配额路径 };
}

describe('内置本地模型已移除', () => {
  it('不加载 transformers、不下载权重，也不取 sqlite-vec 路径', async () => {
    expect(await 加载嵌入函数('Xenova/bge-small-zh-v1.5')).toBeUndefined();
    expect(await 加载嵌入函数('任意模型', { 缓存目录: tmpdir() })).toBeUndefined();
    expect(await 取向量扩展路径()).toBeUndefined();
    const 源码 = readFileSync(嵌入源码路径, 'utf8');
    expect(源码).not.toContain('@huggingface/transformers');
    expect(源码).not.toContain('sqlite-vec');
    expect(源码).not.toContain('Xenova/bge-small-zh-v1.5');
    expect(源码).not.toContain('pipeline(');
  });
});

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

describe('纯字面与标题检索', () => {
  it('没有外部嵌入函数时按字面与文件名标题融合，命中带行号', async () => {
    const { 数据库路径 } = 建测试库();
    const { db } = 打开索引数据库(数据库路径);
    try {
      const 命中 = await 搜索混合(db, { 查询词: '额度', 嵌入函数: undefined });
      expect(命中.length).toBeGreaterThan(0);
      expect(命中.every((行) => 行.mode === 只按字面找)).toBe(true);
      const 额度 = 命中.find((行) => 行.内容.includes('额度每月一号重置。'));
      expect(额度?.文件路径.endsWith('额度.md')).toBe(true);
      expect(额度?.起始行).toBe(1);
      expect(命中.every((行) => Number.isInteger(行.起始行) && 行.起始行 > 0)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('外部注入函数报错或不建向量表时仍退回字面检索', async () => {
    const { 数据库路径 } = 建测试库();
    const { db } = 打开索引数据库(数据库路径);
    try {
      const 出错 = await 搜索混合(db, {
        查询词: '额度',
        嵌入函数: () => Promise.reject(new Error('外部服务不可用')),
      });
      expect(出错.length).toBeGreaterThan(0);
      expect(出错.every((行) => 行.mode === 只按字面找)).toBe(true);

      const 注入: 嵌入函数 = (文本) => Promise.resolve(new Float32Array([文本.length]));
      const 无表 = await 搜索混合(db, { 查询词: '额度', 嵌入函数: 注入 });
      expect(无表.length).toBeGreaterThan(0);
      expect(无表.every((行) => 行.mode === 只按字面找)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('标题命中让正文不含词的文档也进结果', async () => {
    临时目录 = mkdtempSync(join(tmpdir(), 'pa-' + (process.env.FENG_TEST_RUN_MARKER ?? '')));
    const 根目录 = 临时目录;
    const 目录 = join(根目录, '数据', '我的');
    mkdirSync(目录, { recursive: true });
    写文件(join(目录, '检索.md'), '# 检索机制\n\n正文里没有这个词。\n', 1000);
    写文件(join(目录, '其它.md'), '# 其它\n\n这是一份提到检索机制的调研资料。\n', 1000);
    const 配置 = 创建默认范围配置(根目录);
    const 数据库路径 = join(根目录, 'data', 'index.sqlite');
    expect(建立索引({ 数据库路径, 配置 }).新增文件数).toBe(2);
    const { db } = 打开索引数据库(数据库路径);
    try {
      const 命中 = await 搜索混合(db, { 查询词: '检索', 嵌入函数: undefined });
      expect(命中.some((行) => 行.相对路径.endsWith('检索.md') && 行.起始行 === 1)).toBe(true);
      expect(命中.some((行) => 行.内容.includes('提到检索机制') && 行.起始行 === 1)).toBe(true);
      expect(命中.every((行) => 行.mode === 只按字面找)).toBe(true);
    } finally {
      db.close();
    }
  });
});
