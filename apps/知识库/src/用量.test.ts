// 覆盖：apps/知识库（用量：按天按调用方算次数、命中率、耗时中位数和 95 分位）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { 分位数, 取最近天数, 汇总用量, 读取用量, 本地日期, 解析用量行 } from './用量.ts';

const 建过的目录: string[] = [];
afterEach(() => {
  for (const 目录 of 建过的目录.splice(0)) rmSync(目录, { recursive: true, force: true });
});

function 临时目录(): string {
  const 目录 = mkdtempSync(join(tmpdir(), 'zl-usage-'));
  建过的目录.push(目录);
  return 目录;
}

function 行(fields: Record<string, unknown>): string {
  return JSON.stringify(fields);
}

describe('用量汇总', () => {
  it('按天按调用方分开算：搜索、读原文各几次，命中率、中位数、95 分位都对', () => {
    const 条目 = [
      行({ date: '2026-12-10', caller: '主助手', tool: 'knowledge_search', hits: 3, ms: 100 }),
      行({ date: '2026-12-10', caller: '主助手', tool: 'knowledge_search', hits: 0, ms: 300 }),
      行({ date: '2026-12-10', caller: '主助手', tool: 'knowledge_search', hits: 2, ms: 200 }),
      行({ date: '2026-12-10', caller: '主助手', tool: 'knowledge_read', hits: 1, ms: 40 }),
      行({ date: '2026-12-10', caller: '成员 claude', tool: 'knowledge_search', hits: 1, ms: 900 }),
      行({ date: '2026-12-11', caller: '主助手', tool: 'knowledge_search', hits: 5, ms: 50 }),
    ]
      .map(解析用量行)
      .filter((一条) => 一条 !== null);
    const 汇总 = 汇总用量(条目);
    expect(汇总.map((一条) => [一条.日期, 一条.调用方])).toEqual(
      [
        ['2026-12-10', '主助手'],
        ['2026-12-10', '成员 claude'],
        ['2026-12-11', '主助手'],
      ].sort((左, 右) =>
        左[0] === 右[0] ? 左[1].localeCompare(右[1]) : 左[0].localeCompare(右[0]),
      ),
    );
    const 主助手那天 = 汇总.find((一条) => 一条.日期 === '2026-12-10' && 一条.调用方 === '主助手');
    expect(主助手那天?.搜索次数).toBe(3);
    expect(主助手那天?.读原文次数).toBe(1);
    expect(主助手那天?.命中次数).toBe(2);
    // 3 次搜索里 2 次有命中。
    expect(主助手那天?.命中率).toBe(66.7);
    // 四次调用 100、200、300、40 毫秒：中位数 (100+200)/2，95 分位取最大那次。
    expect(主助手那天?.耗时中位数).toBe(150);
    expect(主助手那天?.['95 分位']).toBe(300);
    // 成员那天只有搜索，没有读原文；命中率按搜索算。
    const 成员那天 = 汇总.find((一条) => 一条.调用方 === '成员 claude');
    expect(成员那天?.搜索次数).toBe(1);
    expect(成员那天?.读原文次数).toBe(0);
    expect(成员那天?.命中率).toBe(100);
  });

  it('分位数：偶数个取中间两个平均，95 分位取到最大那次，空表算 0', () => {
    expect(分位数([40, 10, 30, 20], 0.5)).toBe(25);
    expect(分位数([40, 10, 30, 20], 0.95)).toBe(40);
    expect(分位数([7], 0.5)).toBe(7);
    expect(分位数([], 0.95)).toBe(0);
  });

  it('坏行跳过，缺调用方的记「未知」', () => {
    expect(解析用量行('不是 JSON')).toBeNull();
    expect(解析用量行('')).toBeNull();
    expect(解析用量行(行({ date: '2026-12-10', tool: 'knowledge_search' }))?.调用方).toBe('未知');
  });

  it('最近几天只看天数以内的，今天算一天', () => {
    const 今天 = new Date(2026, 11, 12);
    const 条目 = [
      行({ date: '2026-12-05', caller: '主助手', tool: 'knowledge_search', hits: 1, ms: 1 }),
      行({ date: '2026-12-06', caller: '主助手', tool: 'knowledge_search', hits: 1, ms: 1 }),
      行({ date: '2026-12-12', caller: '主助手', tool: 'knowledge_search', hits: 1, ms: 1 }),
    ]
      .map(解析用量行)
      .filter((一条) => 一条 !== null);
    // 7 天：12-06 到 12-12，12-05 那天不算。
    expect(取最近天数(条目, 7, 今天).map((一条) => 一条.日期)).toEqual([
      '2026-12-06',
      '2026-12-12',
    ]);
    expect(本地日期(今天)).toBe('2026-12-12');
  });

  it('读目录里所有用量文件，别的文件不读', () => {
    const 目录 = 临时目录();
    mkdirSync(join(目录, '缓存', '日志'), { recursive: true });
    const 日志目录 = join(目录, '缓存', '日志');
    writeFileSync(
      join(日志目录, '资料库调用-2026-12-10.jsonl'),
      [
        行({ date: '2026-12-10', caller: '在线', tool: 'knowledge_search', hits: 2, ms: 30 }),
        '坏行',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(日志目录, '资料库调用-2026-12-11.jsonl'),
      行({ date: '2026-12-11', caller: '在线', tool: 'knowledge_read', hits: 1, ms: 20 }),
    );
    writeFileSync(join(日志目录, '运行-2026-12-11.log'), '不是用量文件');
    const 条目 = 读取用量(日志目录);
    expect(条目).toHaveLength(2);
    expect(汇总用量(条目)).toMatchObject([
      { 日期: '2026-12-10', 调用方: '在线', 搜索次数: 1, 读原文次数: 0 },
      { 日期: '2026-12-11', 调用方: '在线', 搜索次数: 0, 读原文次数: 1 },
    ]);
  });
});
