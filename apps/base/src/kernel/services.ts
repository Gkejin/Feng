import type { Disposable } from '@feng/contracts';

/** Cordis 上下文自带的属性：直接读即可，写进 inject 会让插件永远处于等待状态。 */
export const CONTEXT_BUILTIN_SERVICES: readonly string[] = [
  'fiber',
  'reflect',
  'registry',
  'events',
  'logger',
];

export interface SlotService {
  inject(slot: string, owner: string, render: () => void): Disposable;
  owners(slot: string): readonly string[];
  count(): number;
}

interface SlotEntry {
  readonly slot: string;
  readonly owner: string;
  readonly render: () => void;
}

export function createSlotService(): SlotService {
  const entries: SlotEntry[] = [];
  return {
    inject(slot: string, owner: string, render: () => void): Disposable {
      const entry: SlotEntry = { slot, owner, render };
      entries.push(entry);
      let disposed = false;
      return {
        dispose: () => {
          if (disposed) {
            return;
          }
          disposed = true;
          const index = entries.indexOf(entry);
          if (index >= 0) {
            entries.splice(index, 1);
          }
        },
      };
    },
    owners(slot: string): readonly string[] {
      return entries.filter((entry) => entry.slot === slot).map((entry) => entry.owner);
    },
    count(): number {
      return entries.length;
    },
  };
}

export interface KernelServices {
  readonly slots: SlotService;
}

/**
 * 内核服务只在内核内部传递，不再作为 ctx 服务暴露给插件：
 * 插件只能通过内核下发的 resources 入口拿界面元素，归属由内核注入，冒充不了别家。
 */
export function createKernelServices(): KernelServices {
  return { slots: createSlotService() };
}
