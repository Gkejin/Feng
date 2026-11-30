import { describe, expect, it, vi } from 'vitest';
import { createWakeLockController, type PowerSaveBlockerLike } from './wake-lock';

function fakeBlocker(): PowerSaveBlockerLike & { started: Set<number>; sequence: number } {
  const started = new Set<number>();
  return {
    started,
    sequence: 0,
    start() {
      this.sequence += 1;
      started.add(this.sequence);
      return this.sequence;
    },
    stop(id) {
      started.delete(id);
    },
    isStarted(id) {
      return started.has(id);
    },
  };
}

describe('唤醒锁控制器', () => {
  it('只申请一个 id，重复申请不叠加', () => {
    const blocker = fakeBlocker();
    const controller = createWakeLockController(blocker);
    controller.setEnabled(true);
    controller.setMemberActive('m1', true);
    controller.setMemberActive('m2', true);
    expect(controller.status()).toEqual({ enabled: true, id: 1, activeMembers: ['m1', 'm2'] });
    expect(blocker.started.size).toBe(1);
    controller.release();
    expect(blocker.isStarted(1)).toBe(false);
  });

  it('最后一个成员空闲即释放，关开关也释放', () => {
    const blocker = fakeBlocker();
    const controller = createWakeLockController(blocker);
    controller.setEnabled(true);
    controller.setMemberActive('m1', true);
    controller.setMemberActive('m2', true);
    controller.setMemberActive('m1', false);
    expect(controller.status().id).toBe(1);
    controller.setMemberActive('m2', false);
    expect(controller.status()).toEqual({ enabled: true, id: null, activeMembers: [] });
    expect(blocker.isStarted(1)).toBe(false);

    controller.setMemberActive('m3', true);
    expect(controller.status().id).toBe(2);
    controller.setEnabled(false);
    expect(controller.status()).toEqual({ enabled: false, id: null, activeMembers: ['m3'] });
    expect(blocker.isStarted(2)).toBe(false);
  });

  it('开关关闭时成员活动信号不申请锁，退出一定释放', () => {
    const blocker = fakeBlocker();
    const stop = vi.spyOn(blocker, 'stop');
    const controller = createWakeLockController(blocker);
    controller.setMemberActive('m1', true);
    expect(controller.status().id).toBeNull();
    controller.setEnabled(true);
    expect(controller.status().id).toBe(1);
    controller.dispose();
    expect(stop).toHaveBeenCalledWith(1);
    expect(controller.status().id).toBeNull();
  });

  it('同一个成员的重复信号按最后一次覆盖', () => {
    const blocker = fakeBlocker();
    const controller = createWakeLockController(blocker);
    controller.setEnabled(true);
    controller.setMemberActive('m1', true);
    controller.setMemberActive('m1', true);
    expect(controller.status().activeMembers).toEqual(['m1']);
    controller.setMemberActive('m1', false);
    expect(controller.status().id).toBeNull();
  });
});
