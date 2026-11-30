/** 只挡系统空闲睡眠，不挡熄屏与锁屏；Electron 的 start 类型就是 prevent-app-suspension。 */
export type PowerSaveBlockerType = 'prevent-app-suspension';

export interface PowerSaveBlockerLike {
  start(type: PowerSaveBlockerType): number;
  stop(id: number): void;
  isStarted(id: number): boolean;
}

export interface WakeLockStatus {
  readonly enabled: boolean;
  readonly id: number | null;
  readonly activeMembers: readonly string[];
}

export interface WakeLockController {
  setEnabled(enabled: boolean): void;
  setMemberActive(memberId: string, active: boolean): void;
  release(): void;
  status(): WakeLockStatus;
  dispose(): void;
}

/**
 * 全程只申请一个 blocker id；重复申请先查已有，最后一个忙碌成员空闲或开关关闭即释放。
 * 注入 blocker 便于单测断言 id 生命周期，主进程传真的 powerSaveBlocker。
 */
export function createWakeLockController(blocker: PowerSaveBlockerLike): WakeLockController {
  const activeMembers = new Set<string>();
  let enabled = false;
  let id: number | null = null;

  function acquire(): void {
    if (id !== null && blocker.isStarted(id)) {
      return;
    }
    id = blocker.start('prevent-app-suspension');
  }

  function release(): void {
    if (id === null) {
      return;
    }
    blocker.stop(id);
    id = null;
  }

  function sync(): void {
    if (enabled && activeMembers.size > 0) {
      acquire();
    } else {
      release();
    }
  }

  return {
    setEnabled(value) {
      enabled = value;
      sync();
    },
    setMemberActive(memberId, active) {
      if (memberId === '') {
        return;
      }
      if (active) {
        activeMembers.add(memberId);
      } else {
        activeMembers.delete(memberId);
      }
      sync();
    },
    release,
    status() {
      return {
        enabled,
        id,
        activeMembers: [...activeMembers],
      };
    },
    dispose() {
      enabled = false;
      activeMembers.clear();
      release();
    },
  };
}
