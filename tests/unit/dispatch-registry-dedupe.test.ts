import { describe, expect, it } from 'vitest';

interface RegistryEntry {
  sessionId: string;
  memberId: string;
  taskId: string;
  status?: string;
  pid?: number;
  startedAt?: number;
}

const registryUrl = new URL('../../plugins/dispatch/session-registry.mjs', import.meta.url).href;
const mod = (await import(registryUrl)) as {
  parseSessionRegistry: (this: void, text: string) => RegistryEntry[];
  reconcileSessionRegistry: (
    this: void,
    options: {
      registry: RegistryEntry[];
      sessionAlive?: (sessionId: string, memberId: string) => boolean;
      taskStatusOf?: (taskId: string) => string;
    },
  ) => string[];
};
const { parseSessionRegistry, reconcileSessionRegistry } = mod;

function row(over: Partial<RegistryEntry> = {}): RegistryEntry {
  return {
    taskId: 'task-1',
    memberId: 'fake-member',
    sessionId: 'm9-1',
    pid: 0,
    startedAt: 1000,
    ...over,
  };
}

describe('会话登记解析去重', () => {
  it('同一会话号两条（状态不同）只留文件里最后一条', () => {
    const text = JSON.stringify({
      version: 1,
      sessions: [
        row({ status: 'closed', pid: 42, startedAt: 1000, taskId: 'task-old' }),
        row({ status: 'idle', pid: 0, startedAt: 2000, taskId: 'task-new' }),
      ],
    });

    const entries = parseSessionRegistry(text);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual(
      row({ status: 'idle', pid: 0, startedAt: 2000, taskId: 'task-new' }),
    );
  });

  it('不同会话号都保留', () => {
    const text = JSON.stringify({
      version: 1,
      sessions: [
        row({ sessionId: 'm9-a', startedAt: 1000 }),
        row({ sessionId: 'm9-b', startedAt: 2000 }),
        row({ sessionId: 'm9-a', startedAt: 3000 }),
      ],
    });

    const entries = parseSessionRegistry(text);

    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => [entry.sessionId, entry.startedAt])).toEqual([
      ['m9-a', 3000],
      ['m9-b', 2000],
    ]);
  });

  it('对账不会把同一会话处理两遍', () => {
    const text = JSON.stringify({
      version: 1,
      sessions: [row({ pid: 42, startedAt: 1000 }), row({ pid: 0, startedAt: 2000 })],
    });
    const registry = parseSessionRegistry(text);

    const closed = reconcileSessionRegistry({
      registry,
      sessionAlive: () => false,
      taskStatusOf: () => '',
    });

    expect(closed).toEqual(['m9-1']);
    expect(registry).toEqual([row({ pid: 0, startedAt: 2000, status: 'closed' })]);
  });
});
