import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const cliPath = fileURLToPath(new URL('./cli.ts', import.meta.url));
let 临时目录: string | undefined;

afterEach(() => {
  if (临时目录 !== undefined) rmSync(临时目录, { recursive: true, force: true });
  临时目录 = undefined;
});

function 建测试库(): { 配置路径: string; 数据库路径: string; 文件路径: string } {
  临时目录 = mkdtempSync(join(tmpdir(), `pa-${process.env.FENG_TEST_RUN_MARKER ?? ''}`));
  const 根目录 = 临时目录;
  mkdirSync(join(根目录, 'Ai-Memory'));
  const 文件路径 = join(根目录, 'Ai-Memory', '额度.md');
  writeFileSync(文件路径, '# 额度上限\n\n第一行正文\n第二行正文\n派活上限在这里写死。\n');
  const 配置路径 = join(根目录, '范围.json');
  const 配置 = {
    索引范围: [
      {
        名称: '记忆仓库',
        根目录: join(根目录, 'Ai-Memory').split(String.fromCharCode(92)).join('/'),
        遍历: '递归',
      },
    ],
    排除目录名: ['交接', '.git', '参考源码', 'node_modules'],
    文件扩展名: ['.md'],
    单块最多字数: 800,
  };
  writeFileSync(配置路径, JSON.stringify(配置));
  return { 配置路径, 数据库路径: join(根目录, 'data', 'index.sqlite'), 文件路径 };
}

function 运行(参数: string[]): string {
  return execFileSync(process.execPath, ['--experimental-strip-types', cliPath, ...参数], {
    encoding: 'utf8',
  });
}

describe('命令行', () => {
  it('建索引、中英文搜、读行号范围、来源和状态都能跑', () => {
    const { 配置路径, 数据库路径, 文件路径 } = 建测试库();
    const 公共 = ['--config', 配置路径, '--db', 数据库路径];
    const 建库 = JSON.parse(运行(['建索引', '--全量', ...公共, '--json'])) as Record<
      string,
      number
    >;
    expect(建库['新增文件数']).toBe(1);

    const 短词 = JSON.parse(运行(['搜', '额度', ...公共, '--json'])) as unknown[];
    expect(短词.length).toBeGreaterThan(0);
    const 长词 = 运行(['search', '派活上限', ...公共]);
    expect(长词).toContain('额度.md:');

    const 行表 = JSON.parse(
      运行(['读', '--路径', 文件路径, '--起', '3', '--止', '4', ...公共, '--json']),
    ) as { 行号: number; 内容: string }[];
    expect(行表.map((行) => 行.内容)).toEqual(['第一行正文', '第二行正文']);

    const 来源 = 运行(['来源', ...公共]);
    expect(来源).toContain('记忆仓库');
    const 状态 = 运行(['status', ...公共]);
    expect(状态).toContain('文件数');
  });
});
