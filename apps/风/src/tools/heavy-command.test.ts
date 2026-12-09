import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HEAVY_MEMORY_WAIT,
  acquireHeavySlot,
  formatHeavyWaitMessage,
  heavySlots,
} from './heavy-command.ts';

const GB = 1024 ** 3;

describe('重活名额按空闲内存', () => {
  it('空闲不到 1GB 一个也不给，先等内存', () => {
    expect(heavySlots({}, 0.8 * GB)).toBe(0);
    expect(heavySlots({}, GB - 1)).toBe(0);
  });

  it('空闲 1GB 到 1.5GB 给 1 个', () => {
    expect(heavySlots({}, 1.2 * GB)).toBe(1);
    expect(heavySlots({}, 1.5 * GB - 1)).toBe(1);
  });

  it('空闲 1.5GB 到 5GB 给 2 个', () => {
    expect(heavySlots({}, 1.5 * GB)).toBe(2);
    expect(heavySlots({}, 5 * GB - 1)).toBe(2);
  });

  it('空闲 5GB 到 8GB 给 3 个', () => {
    expect(heavySlots({}, 5 * GB)).toBe(3);
    expect(heavySlots({}, 8 * GB - 1)).toBe(3);
  });

  it('空闲 8GB 以上给 4 个', () => {
    expect(heavySlots({}, 8 * GB)).toBe(4);
    expect(heavySlots({}, 16 * GB)).toBe(4);
  });

  it('设了 PA_HEAVY_SLOTS 照设的，不看内存', () => {
    expect(heavySlots({ PA_HEAVY_SLOTS: '3' }, 0)).toBe(3);
    expect(heavySlots({ PA_HEAVY_SLOTS: '2' }, 0.8 * GB)).toBe(2);
    expect(heavySlots({ PA_HEAVY_SLOTS: '1' }, 16 * GB)).toBe(1);
  });

  it('PA_HEAVY_SLOTS 不合法时按内存给', () => {
    expect(heavySlots({ PA_HEAVY_SLOTS: 'abc' }, 16 * GB)).toBe(4);
    expect(heavySlots({ PA_HEAVY_SLOTS: '0' }, 1.5 * GB)).toBe(2);
    expect(heavySlots({ PA_HEAVY_SLOTS: '0' }, 0.8 * GB)).toBe(0);
    expect(heavySlots({ PA_HEAVY_SLOTS: 'NaN' }, 5 * GB)).toBe(3);
  });
});

describe('等内存时排队放行', () => {
  it('名额为 0 时排队不占核、报「重活在等内存」，内存回来就拿到名额', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'feng-heavy-test-'));
    let free = 0.8 * GB;
    const waiting: string[] = [];
    const pending = acquireHeavySlot({
      slots: 0,
      dir,
      pollMs: 5,
      freeBytes: () => free,
      onWaiting: (ahead) => waiting.push(formatHeavyWaitMessage(ahead)),
    });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    try {
      // 等内存期间：经原有通道报「重活在等内存」，还没放行。
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(waiting).toEqual(['重活在等内存：空闲内存不到 1GB，回来再放行']);
      expect(settled).toBe(false);

      // 内存回到 1GB 以上：下一轮轮询按新内存放行，拿到名额。
      free = 1.2 * GB;
      const lease = await pending;
      expect(settled).toBe(true);
      expect(typeof lease.release).toBe('function');
      await lease.release();
    } finally {
      await pending.then(
        (lease) => lease.release(),
        () => undefined,
      );
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('带哨兵走原有通道：formatHeavyWaitMessage 认得出等内存', () => {
    expect(formatHeavyWaitMessage(HEAVY_MEMORY_WAIT)).toBe(
      '重活在等内存：空闲内存不到 1GB，回来再放行',
    );
    expect(formatHeavyWaitMessage(0)).toBe('等重活名额：前面还有 0 个');
  });
});
