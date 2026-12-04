import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLog, writeLogLine } from '../../apps/base/src/log';

/** 和实现同一口径的本地日期，用来拼出今天这份日志的文件名。 */
function localDate(now: Date = new Date()): string {
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

let root = '';
const savedArgv = process.argv;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'feng-log-file-'));
});

afterEach(() => {
  process.argv = savedArgv;
  rmSync(root, { recursive: true, force: true });
});

describe('基座日志落盘', () => {
  it('目录不存在自动建，按日期写进 基座-<日期>.log', () => {
    const dir = join(root, '缓存', '日志');
    const now = (): Date => new Date(2026, 11, 4, 10, 0, 0);

    writeLogLine({ dir, prefix: '基座', now }, '2026-12-04T02:00:00.000Z INFO [canvas] 第一行');
    writeLogLine({ dir, prefix: '基座', now }, '2026-12-04T02:00:01.000Z ERROR [canvas] 第二行');

    const file = join(dir, '基座-2026-12-04.log');
    expect(existsSync(dir)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(
      '2026-12-04T02:00:00.000Z INFO [canvas] 第一行\n2026-12-04T02:00:01.000Z ERROR [canvas] 第二行\n',
    );
  });

  it('写满上限就轮转，只留 3 份旧文件', () => {
    const dir = join(root, '日志');
    const now = (): Date => new Date(2026, 11, 4, 10, 0, 0);
    // 每行 40 字节（含换行），上限 100 字节：第三行会顶到 120，写前先把当前文件轮转掉。
    for (let index = 1; index <= 10; index += 1) {
      writeLogLine({ dir, prefix: '基座', maxBytes: 100, keep: 3, now }, 'a'.repeat(39));
    }

    const files = readdirSync(dir).sort();
    expect(files).toEqual([
      '基座-2026-12-04.log',
      '基座-2026-12-04.log.1',
      '基座-2026-12-04.log.2',
      '基座-2026-12-04.log.3',
    ]);
    for (const name of files) {
      expect(statSync(join(dir, name)).size).toBeLessThanOrEqual(100);
    }
    // 轮转是往后挪，当前文件留的是最后两行，最老的已经出头被删掉。
    expect(readFileSync(join(dir, '基座-2026-12-04.log'), 'utf8')).toHaveLength(80);
  });

  it('默认出口除了 stderr，也写进 数据/缓存/日志/基座-<日期>.log，且密钥照样打码', () => {
    const cache = join(root, '缓存');
    process.argv = [...savedArgv, '--data-dir', cache];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const log = createLog();
      log.info('canvas', '画布插件入口加载失败');
      log.error('secret', 'password=hunter2secret');
      const file = join(cache, '日志', `基座-${localDate()}.log`);
      const text = readFileSync(file, 'utf8');
      expect(stderr).toHaveBeenCalled();
      expect(text).toContain('[canvas] 画布插件入口加载失败');
      expect(text).not.toContain('hunter2secret');
    } finally {
      stderr.mockRestore();
    }
  });

  it('没有 --data-dir 时只写 stderr，不落文件也不抛错', () => {
    process.argv = savedArgv.filter((arg) => arg !== '--data-dir');
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(() => createLog().warn('probe', '没有数据目录')).not.toThrow();
      expect(stderr).toHaveBeenCalled();
      expect(existsSync(join(root, '日志'))).toBe(false);
    } finally {
      stderr.mockRestore();
    }
  });
});
