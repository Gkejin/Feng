import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { 切分文件 } from './切块.ts';
import type { 文件记录 } from './类型.ts';

let 临时目录: string | undefined;

afterEach(() => {
  if (临时目录 !== undefined) rmSync(临时目录, { recursive: true, force: true });
  临时目录 = undefined;
});

function 建文件(内容: string): { 文件: 文件记录; 路径: string } {
  临时目录 = mkdtempSync(join(tmpdir(), `pa-${process.env.FENG_TEST_RUN_MARKER ?? ''}`));
  const 路径 = join(临时目录, '测试.md');
  writeFileSync(路径, 内容);
  const 修改时间 = new Date('2026-11-23T00:00:00.000Z');
  utimesSync(路径, 修改时间, 修改时间);
  return {
    路径,
    文件: {
      路径,
      相对路径: '测试.md',
      范围: '测试',
      修改时间毫秒: 修改时间.getTime(),
      修改时间: 修改时间.toISOString(),
      大小: Buffer.byteLength(内容),
    },
  };
}

describe('按标题切块', () => {
  it('按标题层级切块，记录文件路径、标题层级、起止行和修改时间', () => {
    const 内容 = [
      '# 项目总览',
      '开头说明。',
      '## 背景',
      '背景正文。',
      '### 决策',
      '决策正文。',
      '## 用法',
      '用法正文。',
    ].join('\n');
    const { 文件 } = 建文件(内容);
    const 块 = 切分文件(文件, 800);
    expect(块.map((项) => [项.标题, 项.标题层级, 项.起始行, 项.结束行])).toEqual([
      ['项目总览', 1, 1, 2],
      ['背景', 2, 3, 4],
      ['决策', 3, 5, 6],
      ['用法', 2, 7, 8],
    ]);
    expect(块[2]?.标题路径).toEqual(['项目总览', '背景', '决策']);
    expect(块[0]?.文件路径).toBe(文件.路径);
    expect(块[0]?.修改时间).toBe(文件.修改时间);
  });

  it('标题重复时按井号层级记录标题层级', () => {
    const { 文件 } = 建文件(['# 甲', '正文', '## 甲', '正文'].join('\n'));
    const 块 = 切分文件(文件, 800);
    expect(块.map((项) => 项.标题层级)).toEqual([1, 2]);
  });

  it('单块过长时按空行再切，单块不超过约 800 字', () => {
    const 段落 = (名称: string) =>
      ['', 名称 + '：' + '记'.repeat(180), '', 名称 + '后半：' + '录'.repeat(180), ''].join('\n');
    const { 文件 } = 建文件('# 长章节\n' + 段落('第一段') + 段落('第二段') + 段落('第三段'));
    const 块 = 切分文件(文件, 800);
    expect(块.length).toBeGreaterThan(1);
    for (const 项 of 块) expect([...项.内容].length).toBeLessThanOrEqual(800);
    expect(new Set(块.map((项) => 项.块标识)).size).toBe(块.length);
  });

  it('只有一行超长正文时按上限切成几块，拼起来还是原行', () => {
    const 长行 = '超'.repeat(1200);
    const { 文件 } = 建文件(长行 + '\n');
    const 块 = 切分文件(文件, 800);
    expect(块.length).toBe(2);
    expect(块.map((项) => 项.内容).join('')).toBe(长行);
    expect(块.every((项) => [...项.内容].length <= 800)).toBe(true);
    expect(块.every((项) => 项.起始行 === 1 && 项.结束行 === 1)).toBe(true);
    expect(new Set(块.map((项) => 项.块标识)).size).toBe(块.length);
  });

  it('标题下的一行超长正文也切成块进索引', () => {
    const 长行 = '记'.repeat(1200);
    const { 文件 } = 建文件('# 标题\n' + 长行 + '\n');
    const 块 = 切分文件(文件, 800);
    expect(块.map((项) => 项.内容)).toEqual(['# 标题', '记'.repeat(800), '记'.repeat(400)]);
    expect(
      块
        .slice(1)
        .map((项) => 项.内容)
        .join(''),
    ).toBe(长行);
    expect(块.slice(1).every((项) => 项.起始行 === 2 && 项.结束行 === 2)).toBe(true);
  });

  it('代码围栏里的井号不当标题', () => {
    const 内容 = [
      '# 真标题',
      '',
      '```bash',
      '# 代码注释',
      'echo 甲',
      '```',
      '',
      '~~~',
      '# 也算代码注释',
      '~~~',
      '',
      '正文甲。',
    ].join('\n');
    const { 文件 } = 建文件(内容);
    const 块 = 切分文件(文件, 800);
    expect(块.map((项) => 项.标题)).toEqual(['真标题']);
    expect(块[0]?.起始行).toBe(1);
    expect(块[0]?.内容).toContain('# 代码注释');
    expect(块[0]?.内容).toContain('# 也算代码注释');
  });

  it('文件开头有空行时块的起始行等于正文所在行', () => {
    const { 文件 } = 建文件('\n\n正文星标甲\n');
    const 块 = 切分文件(文件, 800);
    expect(块.length).toBe(1);
    expect(块[0]?.内容).toBe('正文星标甲');
    expect(块[0]?.起始行).toBe(3);
    expect(块[0]?.结束行).toBe(3);
  });
});
