import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const cliPath = fileURLToPath(new URL('./cli.ts', import.meta.url));
const cli源码 = readFileSync(cliPath, 'utf8');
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

function 运行(参数: string[], 环境: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(process.execPath, ['--experimental-strip-types', cliPath, ...参数], {
    encoding: 'utf8',
    env: 环境,
  });
}

// execFileSync 在非零退出码时抛出，把子进程的 stderr 原样取出来看报错文案。
function 运行看报错(参数: string[]): string {
  try {
    运行(参数);
  } catch (错误) {
    const 详情 = 错误 as { stderr?: string | Buffer; message?: string };
    const 报错 = typeof 详情.stderr === 'string' ? 详情.stderr : String(详情.stderr ?? '');
    return 报错.trim() === '' ? String(详情.message ?? '') : 报错;
  }
  throw new Error('本该失败却跑成功了：' + 参数.join(' '));
}

describe('命令行', () => {
  it('不加载本地模型也不下载权重', () => {
    expect(cli源码).not.toContain('@huggingface/transformers');
    expect(cli源码).not.toContain('取向量扩展路径');
    expect(cli源码).not.toContain('加载配置里的嵌入');
    expect(cli源码).not.toContain('模型缓存目录');
  });

  it('随包默认配置的范围为空时按程序根目录算默认范围', () => {
    const 环境: NodeJS.ProcessEnv = { ...process.env };
    delete 环境.FENG_USER_DATA_DIR;
    const 来源 = 运行(['来源'], 环境);
    const 行表 = 来源
      .split(/\r?\n/u)
      .filter((行) => 行.trim() !== '')
      .map((行) => 行.split('\t'));
    expect(行表.map((列) => 列[0])).toEqual([
      '记忆仓库',
      '术语表',
      '风的代码说明',
      '风的机制手册',
      '风的测试状态',
    ]);
    const 机制行 = 行表[3] ?? [];
    expect(Number(机制行[1])).toBeGreaterThan(0);
    expect(String(机制行[3])).toContain('/docs/机制');
  });

  it('建索引、中英文搜、读行号范围、来源和状态都能跑', () => {
    const { 配置路径, 数据库路径, 文件路径 } = 建测试库();
    const 公共 = ['--config', 配置路径, '--db', 数据库路径];
    const 建库 = JSON.parse(运行(['建索引', '--全量', ...公共, '--json'])) as Record<
      string,
      number
    >;
    expect(建库['新增文件数']).toBe(1);
    expect('向量' in 建库).toBe(false);

    const 短词 = JSON.parse(运行(['搜', '额度', ...公共, '--json'])) as {
      起始行: number;
      mode: string;
      内容: string;
    }[];
    expect(短词.length).toBeGreaterThan(0);
    expect(短词.every((行) => 行.mode === '只按字面找')).toBe(true);
    expect(短词.some((行) => 行.起始行 === 1 && 行.内容.includes('第一行正文'))).toBe(true);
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

  it('搜支持按目录、标题路径、标签筛选，作废排后且结果带新字段', () => {
    临时目录 = mkdtempSync(join(tmpdir(), `pa-${process.env.FENG_TEST_RUN_MARKER ?? ''}`));
    const 根目录 = 临时目录;
    const 项目目录 = join(根目录, 'Ai-Memory', '项目');
    mkdirSync(join(项目目录, '归档'), { recursive: true });
    mkdirSync(join(项目目录, '其它'), { recursive: true });
    const 正常路径 = join(项目目录, '额度.md');
    const 归档路径 = join(项目目录, '归档', '旧额度.md');
    const 同级路径 = join(项目目录, '其它', '额度.md');
    writeFileSync(
      正常路径,
      '---\ntags: [财务, 额度]\n---\n# 额度上限\n\n## 细则\n\n额度上限的细则说明，派活上限在这里写死。\n',
    );
    writeFileSync(归档路径, '---\ntags: [财务]\n---\n# 额度上限（作废）\n\n旧的额度上限说明。\n');
    writeFileSync(
      同级路径,
      '---\ntags: [人事]\n---\n# 额度上限\n\n## 细则\n\n人事口径的额度上限细则。\n',
    );
    const 配置路径 = join(根目录, '范围.json');
    writeFileSync(
      配置路径,
      JSON.stringify({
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
      }),
    );
    const 公共 = ['--config', 配置路径, '--db', join(根目录, 'data', 'index.sqlite')];
    const 建库 = JSON.parse(运行(['建索引', '--全量', ...公共, '--json'])) as Record<
      string,
      number
    >;
    expect(建库['新增文件数']).toBe(3);

    const 搜 = (参数: string[]): Record<string, unknown>[] =>
      JSON.parse(运行(['搜', '额度上限', ...公共, '--json', ...参数])) as Record<string, unknown>[];

    const 全部 = 搜([]);
    expect(全部.length).toBeGreaterThan(0);
    expect(String(全部[全部.length - 1]?.['相对路径'])).toBe('项目/归档/旧额度.md');
    const 任一条 = 全部[0];
    expect('目录' in (任一条 ?? {})).toBe(true);
    expect('标题路径' in (任一条 ?? {})).toBe(true);
    expect(Array.isArray(任一条?.['标签'])).toBe(true);

    const 按目录 = 搜(['--目录', '项目/归档']);
    expect(按目录.length).toBeGreaterThan(0);
    expect(按目录.every((行) => String(行['目录']).startsWith('项目/归档'))).toBe(true);
    expect(new Set(按目录.map((行) => String(行['相对路径'])))).toEqual(
      new Set(['项目/归档/旧额度.md']),
    );

    const 按标题 = 搜(['--标题', '细则']);
    expect(new Set(按标题.map((行) => String(行['相对路径'])))).toEqual(
      new Set(['项目/额度.md', '项目/其它/额度.md']),
    );

    const 按标签 = 搜(['--标签', '财务']);
    expect(new Set(按标签.map((行) => String(行['相对路径'])))).toEqual(
      new Set(['项目/额度.md', '项目/归档/旧额度.md']),
    );

    const 组合 = 搜(['--目录', '项目', '--标题', '细则', '--标签', '财务']);
    expect(new Set(组合.map((行) => String(行['相对路径'])))).toEqual(new Set(['项目/额度.md']));
  });

  it('读按真实路径判范围：经范围里指向范围外的目录链接读到范围外就拒，范围内普通文件照读', () => {
    临时目录 = mkdtempSync(join(tmpdir(), `pa-${process.env.FENG_TEST_RUN_MARKER ?? ''}`));
    const 根目录 = 临时目录;
    const 范围目录 = join(根目录, 'Ai-Memory');
    const 范围外目录 = join(根目录, '范围外');
    mkdirSync(范围目录);
    mkdirSync(范围外目录);
    const 范围内文件 = join(范围目录, '额度.md');
    writeFileSync(范围内文件, '# 额度上限\n\n范围里的正文\n');
    writeFileSync(join(范围外目录, '机密.md'), '# 机密\n\n范围外的正文\n');
    // Windows 用 junction 建目录链接，不需要管理员权限；其它平台是普通符号链接。
    const 链接目录 = join(范围目录, '外链');
    symlinkSync(范围外目录, 链接目录, 'junction');
    const 配置路径 = join(根目录, '范围.json');
    writeFileSync(
      配置路径,
      JSON.stringify({
        索引范围: [
          {
            名称: '记忆仓库',
            根目录: 范围目录.split(String.fromCharCode(92)).join('/'),
            遍历: '递归',
          },
        ],
        排除目录名: ['交接', '.git', '参考源码', 'node_modules'],
        文件扩展名: ['.md'],
        单块最多字数: 800,
      }),
    );
    const 公共 = ['--config', 配置路径, '--db', join(根目录, 'data', 'index.sqlite')];

    expect(运行(['读', '--路径', 范围内文件, ...公共])).toContain('范围里的正文');

    const 报错 = 运行看报错(['读', '--路径', join(链接目录, '机密.md'), ...公共]);
    expect(报错).toContain('路径不在配置范围内');
    expect(报错).not.toContain('范围外的正文');
  });
});
