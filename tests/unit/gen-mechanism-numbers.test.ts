import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OUT_FILE,
  checkMechanismNumbers,
  collectMechanismNumbers,
  evaluateExpression,
  firstCommentSentence,
  formatHumanValue,
  renderMechanismNumbers,
  writeMechanismNumbers,
} from '../../scripts/gen-mechanism-numbers.mjs';

const tempDirs: string[] = [];
const script = fileURLToPath(new URL('../../scripts/gen-mechanism-numbers.mjs', import.meta.url));

afterEach(() => {
  // 测试自己建的临时仓库，跑完当场删。
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, path: string, text: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text, 'utf8');
}

function tempRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'gen-mechanism-numbers-'));
  tempDirs.push(root);
  write(
    root,
    'apps/demo/src/config.ts',
    [
      '// 等待上游返回。超过就放弃。',
      'export const TIMEOUT_MS = 5 * 60_000;',
      'const MAX_RETRIES = 1 + 2;',
      'const COUNT = 10;',
    ].join('\n'),
  );
  write(
    root,
    'plugins/demo/server/core.mjs',
    ['/**', ' * 轮询间隔。每轮最多取一页。', ' */', 'const INTERVAL = 2 * 60 * 1000;'].join('\n'),
  );
  write(root, 'plugins/demo/server/core.test.mjs', 'const TEST_TIMEOUT_MS = 1;\n');
  write(root, 'apps/demo/src/types.d.ts', 'const SKIPPED_TIMEOUT_MS = 1;\n');
  write(root, 'apps/demo/src/__tests__/inside.ts', 'const SKIPPED_INTERVAL = 1;\n');
  write(root, 'packages/demo/src/limit.ts', 'const LIMIT = 100;\n');
  return root;
}

describe('机制手册数值总表', () => {
  it('只算数字表达式，非法表达式和除零不算', () => {
    expect(evaluateExpression('10 * 60_000')).toBe(600_000);
    expect(evaluateExpression('(1 + 2) * 3')).toBe(9);
    expect(evaluateExpression('2e3 + 500')).toBe(2_500);
    expect(evaluateExpression('10 / 0')).toBeNull();
    expect(evaluateExpression('Date.now()')).toBeNull();
  });

  it('毫秒常量按秒、分钟、小时说人话，普通数字照原值', () => {
    const tenMinutes = evaluateExpression('10 * 60_000');
    expect(tenMinutes).toBe(600_000);
    expect(formatHumanValue(tenMinutes ?? 0, true)).toBe('10 分钟');
    expect(formatHumanValue(2 * 60 * 60 * 1000, true)).toBe('2 小时');
    expect(formatHumanValue(1_500, true)).toBe('1.5 秒');
    expect(formatHumanValue(500, true)).toBe('500 毫秒');
    expect(formatHumanValue(3, false)).toBe('3');
  });

  it('扫源码、取上方注释第一句，跳过测试和声明文件', () => {
    const entries = collectMechanismNumbers(tempRepo());
    expect(entries.map((entry) => entry.name).sort()).toEqual([
      'COUNT',
      'INTERVAL',
      'LIMIT',
      'MAX_RETRIES',
      'TIMEOUT_MS',
    ]);
    const timeout = entries.find((entry) => entry.name === 'TIMEOUT_MS');
    expect(timeout?.comment).toBe('等待上游返回。');
    expect(timeout?.duration).toBe(true);
    expect(entries.find((entry) => entry.name === 'MAX_RETRIES')?.duration).toBe(false);
    expect(firstCommentSentence(['// 第一行。后面不要。', 'const X = 1;'], 1)).toBe('第一行。');
  });

  it('按应用、插件、包分节写表格，--check 过期返回非零', () => {
    const root = tempRepo();
    const markdown = renderMechanismNumbers(root);
    expect(markdown).toContain('## 应用：demo');
    expect(markdown).toContain('## 插件：demo');
    expect(markdown).toContain('## 包：demo');
    expect(markdown).toContain(
      '| `TIMEOUT_MS` | 5 分钟 | `apps/demo/src/config.ts:2` | 等待上游返回。 |',
    );
    expect(markdown).toContain(
      '| `INTERVAL` | 2 分钟 | `plugins/demo/server/core.mjs:4` | 轮询间隔。 |',
    );
    expect(markdown).not.toContain('TEST_TIMEOUT_MS');
    expect(markdown).not.toContain('SKIPPED_TIMEOUT_MS');

    const out = join(root, OUT_FILE);
    expect(checkMechanismNumbers(root, out).ok).toBe(false);
    writeMechanismNumbers(root, out);
    expect(checkMechanismNumbers(root, out).ok).toBe(true);

    writeFileSync(out, '# 过期\n', 'utf8');
    const stale = checkMechanismNumbers(root, out);
    expect(stale.ok).toBe(false);
    expect(stale.message).toContain('过期');
    const staleCli = spawnSync(
      process.execPath,
      [script, '--check', '--root', root, '--out', out],
      { encoding: 'utf8' },
    );
    expect(staleCli.status).toBe(1);
    expect(staleCli.stderr).toContain('过期');

    writeMechanismNumbers(root, out);
    const freshCli = spawnSync(
      process.execPath,
      [script, '--check', '--root', root, '--out', out],
      { encoding: 'utf8' },
    );
    expect(freshCli.status).toBe(0);
  });
});
