import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const mod = (await import(dispatchUrl)) as unknown as {
  cardWithRules: (
    memberId: string,
    card: string,
    task?: { writeScope?: string[]; readOnly?: boolean },
  ) => Promise<string>;
  shouldRecycleIndexLock: (input: {
    gitProcessCount?: number;
    lockMtimeMs?: number;
    nowMs?: number;
  }) => boolean;
  recycleIndexLockCommand: (lockPath?: string) => string;
};
const { cardWithRules, shouldRecycleIndexLock, recycleIndexLockCommand } = mod;

const card = '【任务卡】把 README 里的错字改掉';

describe('派活卡首 index.lock 规矩', () => {
  it('有写范围的卡首：没有 git 进程且锁超过 2 分钟就送回收站再提交', async () => {
    const text = await cardWithRules('feng', card, { writeScope: ['README.md'] });
    expect(text).toContain('碰到 .git/index.lock 被占');
    expect(text).toContain('先看有没有 git 进程在跑');
    expect(text).toContain('没有 git 进程、锁文件修改时间又超过 2 分钟');
    expect(text).toContain('先把锁送回收站再照原样提交');
    expect(text).toContain('有 git 进程在跑才照旧每 15 秒重试一次、最多等 10 分钟，不删锁');
    expect(text).toContain('SendToRecycleBin');
    expect(text).toContain('把 README 里的错字改掉');
  });

  it('只读件不加提交和清锁那句', async () => {
    for (const task of [{ writeScope: [] as string[] }, { readOnly: true }]) {
      const text = await cardWithRules('feng', card, task);
      expect(text).not.toContain('index.lock');
      expect(text).not.toContain('git commit');
    }
  });

  it('清锁命令送回收站、按给定路径、不用直接删', () => {
    const commands = [
      recycleIndexLockCommand(),
      recycleIndexLockCommand('D:/仓库/.git/index.lock'),
    ];
    expect(commands[0]).toContain(
      "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile((Resolve-Path '.git/index.lock').Path,",
    );
    expect(commands[1]).toContain("(Resolve-Path 'D:/仓库/.git/index.lock').Path");
    for (const command of commands) {
      expect(command).toContain('Add-Type -AssemblyName Microsoft.VisualBasic');
      expect(command).toContain("'OnlyErrorDialogs','SendToRecycleBin'");
      expect(command).not.toContain('Remove-Item');
    }
  });
});

describe('index.lock 死锁判定', () => {
  /** 12-06 的真实情形：18:49 写下锁，本机一个 git 进程都没有。 */
  const lockMtimeMs = Date.UTC(2026, 11, 6, 10, 49, 0);
  const twoMinutes = 2 * 60 * 1000;

  it('没有 git 进程、锁超过 2 分钟：清锁', () => {
    expect(
      shouldRecycleIndexLock({
        gitProcessCount: 0,
        lockMtimeMs,
        nowMs: lockMtimeMs + twoMinutes + 1,
      }),
    ).toBe(true);
    expect(
      shouldRecycleIndexLock({
        gitProcessCount: 0,
        lockMtimeMs,
        nowMs: lockMtimeMs + 10 * 60 * 1000,
      }),
    ).toBe(true);
  });

  it('锁还没到 2 分钟：等，不清', () => {
    for (const elapsedMs of [0, 15 * 1000, twoMinutes - 1, twoMinutes]) {
      expect(
        shouldRecycleIndexLock({ gitProcessCount: 0, lockMtimeMs, nowMs: lockMtimeMs + elapsedMs }),
      ).toBe(false);
    }
  });

  it('有 git 进程在跑：锁再旧也等，不清', () => {
    expect(
      shouldRecycleIndexLock({
        gitProcessCount: 1,
        lockMtimeMs,
        nowMs: lockMtimeMs + 30 * 60 * 1000,
      }),
    ).toBe(false);
  });

  it('数不清有没有 git 进程、锁时间读不到：都不清', () => {
    const nowMs = lockMtimeMs + 30 * 60 * 1000;
    expect(shouldRecycleIndexLock({ lockMtimeMs, nowMs })).toBe(false);
    expect(shouldRecycleIndexLock({ gitProcessCount: Number.NaN, lockMtimeMs, nowMs })).toBe(false);
    expect(shouldRecycleIndexLock({ gitProcessCount: 0, nowMs })).toBe(false);
    expect(shouldRecycleIndexLock({ gitProcessCount: 0, lockMtimeMs })).toBe(false);
  });
});
