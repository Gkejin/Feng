import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const 启动器路径 = fileURLToPath(new URL('../bin/知识库.mjs', import.meta.url));

// 启动器跑的 node 必须真的能加载 node:sqlite 并用 fts5 建虚表，只看版本号不算数。
const 实测脚本 = [
  "import('node:sqlite')",
  '  .then((m) => {',
  "    const db = new m.DatabaseSync(':memory:');",
  "    db.exec('create virtual table probe using fts5(x)');",
  '    db.close();',
  '  })',
  '  .catch(() => process.exit(1));',
].join('\n');

describe('启动器', () => {
  it('挑出的 node 能连 node:sqlite 并带 fts5', () => {
    const 输出 = execFileSync(process.execPath, [启动器路径, '--用哪个node'], {
      encoding: 'utf8',
    }).trim();
    const 命中 = /^(.+) \(node (\d+\.\d+\.\d+)\)$/.exec(输出);
    expect(命中).not.toBeNull();

    const node路径 = 命中![1];
    expect(existsSync(node路径)).toBe(true);

    // 版本号不是门槛：本机 Node 22.23.2 已能加载 node:sqlite 并建 fts5 虚表，
    // 启动器本来就是靠下面的实测脚本挑 node，不能再用 >=24 把它误判掉。
    expect(() => execFileSync(node路径, ['-e', 实测脚本], { stdio: 'ignore' })).not.toThrow();
  });
});
