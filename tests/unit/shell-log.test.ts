import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createShellLog, SHELL_LOG_PREFIX } from '../../apps/shell/src/shell-log';

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'feng-shell-log-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('窗口壳日志落盘', () => {
  it('目录不存在自动建，按日期写进 窗口壳-<日期>.log', () => {
    const dir = join(root, '缓存', '日志');
    const now = (): Date => new Date(2026, 11, 4, 10, 0, 0);
    const log = createShellLog(dir, now);

    log('第一行');
    log('第二行');

    const file = join(dir, `${SHELL_LOG_PREFIX}-2026-12-04.log`);
    expect(existsSync(dir)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('第一行\n第二行\n');
  });

  it('带 error 时把原因一并写进同一行', () => {
    const dir = join(root, '日志');
    const now = (): Date => new Date(2026, 11, 4, 10, 0, 0);
    const log = createShellLog(dir, now);

    log('拼新版没成', new Error('底版对不上'));

    const file = join(dir, `${SHELL_LOG_PREFIX}-2026-12-04.log`);
    expect(readFileSync(file, 'utf8')).toBe('拼新版没成 Error: 底版对不上\n');
  });

  it('写满上限就轮转，只留 3 份旧文件', () => {
    const dir = join(root, '日志');
    const now = (): Date => new Date(2026, 11, 4, 10, 0, 0);
    // 每行 40 字节（含换行），上限 100 字节：写满两行后第三行会顶到 120，写前先把当前文件轮转掉。
    const log = createShellLog(dir, now, 100, 3);
    for (let index = 1; index <= 10; index += 1) {
      log('a'.repeat(39));
    }

    const files = readdirSync(dir).sort();
    expect(files).toEqual([
      `${SHELL_LOG_PREFIX}-2026-12-04.log`,
      `${SHELL_LOG_PREFIX}-2026-12-04.log.1`,
      `${SHELL_LOG_PREFIX}-2026-12-04.log.2`,
      `${SHELL_LOG_PREFIX}-2026-12-04.log.3`,
    ]);
    for (const name of files) {
      expect(statSync(join(dir, name)).size).toBeLessThanOrEqual(100);
    }
    // 轮转是往后挪，当前文件留的是最后两行，最老的已经出头被删掉。
    expect(readFileSync(join(dir, `${SHELL_LOG_PREFIX}-2026-12-04.log`), 'utf8')).toHaveLength(80);
  });

  it('目录是文件、写不进去时不抛错，只丢这一份', () => {
    const notDir = join(root, '不是目录');
    writeFileSync(notDir, 'x');
    const log = createShellLog(notDir);

    expect(() => log('写不进去的一行')).not.toThrow();
  });
});
