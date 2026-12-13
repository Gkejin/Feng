#!/usr/bin/env node
// 转到能跑本应用的 node 再执行 src/cli.ts。
// 要求：node:sqlite 能用，且编译进去的 SQLite 带 fts5（三字以上词的检索靠 fts5 trigram）。
// Marvis 自带的 node 22.12 两样都不满足：node:sqlite 要加 --experimental-sqlite 才暴露，那份 node 也没编 fts5，
// 加了 flag 仍旧报 no such module: fts5。所以这里不靠调用方改 PATH，自己挑一份能用的再起子进程。

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const 应用根 = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const 入口 = join(应用根, 'src', 'cli.ts');
const NODE程序名 = process.platform === 'win32' ? 'node.exe' : 'node';

// 探测脚本跑通说明这份 node 既能加载 node:sqlite，也能用 fts5 建虚表，成功后把版本号打到标准输出。
const 探测脚本 = [
  "import('node:sqlite')",
  '  .then((m) => {',
  "    const db = new m.DatabaseSync(':memory:');",
  "    db.exec('create virtual table probe using fts5(x)');",
  '    db.close();',
  '    process.stdout.write(process.versions.node);',
  '  })',
  '  .catch(() => process.exit(1));',
].join('\n');

function 探测(node路径) {
  const 结果 = spawnSync(node路径, ['-e', 探测脚本], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 20000,
    windowsHide: true,
  });
  if (结果.status !== 0) return { 可用: false, 版本: '' };
  return { 可用: true, 版本: 结果.stdout.trim() };
}

// 先试当前 node，再顺着 PATH 和几个常见安装目录找，去重后逐个探测。
function 候选node() {
  const 名单 = [];
  const 加 = (路径) => {
    if (路径 === undefined || 路径 === '') return;
    const 绝对 = resolve(路径);
    if (!existsSync(绝对) || 名单.includes(绝对)) return;
    名单.push(绝对);
  };
  加(process.execPath);

  const 目录 = [];
  const 环境目录 = [
    process.env.ProgramFiles === undefined ? undefined : join(process.env.ProgramFiles, 'nodejs'),
    process.env['ProgramFiles(x86)'] === undefined
      ? undefined
      : join(process.env['ProgramFiles(x86)'], 'nodejs'),
    process.env.LOCALAPPDATA === undefined
      ? undefined
      : join(process.env.LOCALAPPDATA, 'Programs', 'nodejs'),
  ];
  for (const 项 of 环境目录) if (项 !== undefined) 目录.push(项);
  for (const 项 of (process.env.PATH ?? '').split(delimiter)) if (项 !== '') 目录.push(项);

  for (const 项 of 目录) 加(join(项, NODE程序名));
  return 名单;
}

function 挑node() {
  for (const 路径 of 候选node()) {
    const 结果 = 探测(路径);
    if (结果.可用) return { 路径, 版本: 结果.版本 };
  }
  return undefined;
}

function 报错(查找过) {
  process.stderr.write(
    [
      '找不到能跑本地知识库的 node。要求 node:sqlite 可用且带 fts5，实测 Node 24.22.1 及以上满足。',
      `查找过：${查找过.join('、') === '' ? '（无）' : 查找过.join('、')}`,
      '装一份 24 以上的 node，或把它的安装目录加进 PATH 后重试。',
      'Marvis 自带的 node 22.12 加了 --experimental-sqlite 也补不上 fts5，不要用它跑本应用。',
      '',
    ].join('\n'),
  );
}

const 参数 = process.argv.slice(2);
const 查找过 = 候选node();

if (参数[0] === '--用哪个node') {
  const 选中 = 挑node();
  if (选中 === undefined) {
    报错(查找过);
    process.exit(1);
  }
  process.stdout.write(`${选中.路径} (node ${选中.版本})\n`);
  process.exit(0);
}

const 选中 = 挑node();
if (选中 === undefined) {
  报错(查找过);
  process.exit(1);
}

const 主版本 = Number(选中.版本.split('.')[0]);
const 启动参数 = 主版本 < 24 ? ['--experimental-strip-types', 入口, ...参数] : [入口, ...参数];
const 子进程 = spawnSync(选中.路径, 启动参数, { stdio: 'inherit', windowsHide: true });

if (子进程.error !== undefined) {
  process.stderr.write(`启动 ${选中.路径} 失败：${子进程.error.message}\n`);
  process.exit(1);
}
process.exit(子进程.status ?? 1);
