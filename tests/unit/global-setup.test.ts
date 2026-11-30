import { describe, expect, it } from 'vitest';
import { e2eTempNames } from '../e2e/helpers/e2eTempDirs.mjs';
import { leakedTempDirs, staleTempDirs } from './helpers/leaked-temp-dirs';

const MARKER = 'ut-run1-';

describe('单测全局收尾只认本次运行建的 pa- 目录', () => {
  it('本次新建却没清掉：照旧判为漏删', () => {
    const before = new Set<string>(['pa-ut-run1-old-000']);
    const after = ['pa-ut-run1-old-000', 'pa-ut-run1-leaked-111'];
    expect(leakedTempDirs(before, after, MARKER)).toEqual(['pa-ut-run1-leaked-111']);
  });

  it('别的进程留着的同前缀目录：不判红', () => {
    const before = new Set<string>();
    // 两个目录同属 pa- 前缀、都是本次开跑后新增；但一个是别的会话/进程建的（带别的运行标记）。
    const after = ['pa-ut-run1-mine-111', 'pa-ut-run2-other-222'];
    expect(leakedTempDirs(before, after, MARKER)).toEqual(['pa-ut-run1-mine-111']);
  });
});

describe('漏下的临时目录下一轮收掉', () => {
  it('单测开跑前只收一天以前的', () => {
    const now = Date.UTC(2026, 10, 27, 12);
    const day = 24 * 60 * 60 * 1000;
    const entries = [
      { name: 'pa-m10-repo-old', mtimeMs: now - day - 1 },
      { name: 'pa-ut-run2-busy', mtimeMs: now - 60_000 },
    ];
    expect(staleTempDirs(entries, now, day)).toEqual(['pa-m10-repo-old']);
  });

  it('e2e 跑完只收自己建的，单测目录和锁的管道名不碰', () => {
    expect(
      e2eTempNames([
        'pa-e2e-data-abc',
        'pa-e2e-feng-abc',
        'pa-e2e-lock-unit-crash-12',
        'pa-o6d-block-abc',
        'pa-m10-e2e-repo-abc',
        'pa-ut-run1-m10-repo-abc',
        'tmp.abc',
      ]),
    ).toEqual(['pa-e2e-data-abc', 'pa-e2e-feng-abc', 'pa-m10-e2e-repo-abc', 'pa-o6d-block-abc']);
  });
});
