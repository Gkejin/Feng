import { describe, expect, it } from 'vitest';

interface RegistryEntry {
  sessionId: string;
  memberId: string;
  taskId: string;
  status?: string;
  pid?: number;
  startedAt?: number;
}

interface DispatchState {
  runningSessions: { sessionId: string; memberId: string; status?: string }[];
}

const registryUrl = new URL('../../plugins/dispatch/session-registry.mjs', import.meta.url).href;
const stateUrl = new URL('../../plugins/dispatch/state.mjs', import.meta.url).href;

const mod = (await import(registryUrl)) as {
  closeSessionRegistry: (this: void, registry: RegistryEntry[], sessionId: string) => boolean;
  normalizeSessionEntry: (this: void, entry: unknown) => RegistryEntry | null;
  parseSessionRegistry: (this: void, text: string) => RegistryEntry[];
  reconcileSessionRegistry: (
    this: void,
    options: {
      registry: RegistryEntry[];
      state?: DispatchState;
      sessionAlive?: (sessionId: string, memberId: string) => boolean;
      taskStatusOf?: (taskId: string) => string;
    },
  ) => string[];
  removeSessionRegistry: (this: void, registry: RegistryEntry[], sessionId: string) => boolean;
  serializeSessionRegistry: (this: void, registry: RegistryEntry[]) => string;
  sessionsToProbe: (this: void, registry: RegistryEntry[]) => RegistryEntry[];
  upsertSessionRegistry: (
    this: void,
    registry: RegistryEntry[],
    entry: RegistryEntry,
  ) => RegistryEntry | null;
};
const stateMod = (await import(stateUrl)) as {
  createDispatchState: (this: void) => DispatchState;
  reclaimLiveSessions: (
    this: void,
    state: DispatchState,
    registry: RegistryEntry[],
    isPidAlive: (pid: number) => boolean,
  ) => unknown;
  upsertRunningSession: (
    this: void,
    state: DispatchState,
    session: { sessionId: string; memberId: string; status?: string },
  ) => unknown;
};

const {
  closeSessionRegistry,
  normalizeSessionEntry,
  parseSessionRegistry,
  reconcileSessionRegistry,
  removeSessionRegistry,
  serializeSessionRegistry,
  sessionsToProbe,
  upsertSessionRegistry,
} = mod;
const { createDispatchState, reclaimLiveSessions, upsertRunningSession } = stateMod;

function row(over: Partial<RegistryEntry> = {}): RegistryEntry {
  return {
    taskId: 'task-1',
    memberId: 'marvis',
    sessionId: 'marvis-1',
    pid: 0,
    startedAt: 1000,
    ...over,
  };
}

describe('派活会话登记收口', () => {
  it('会话结束把在跑表改 closed，不再算在跑', () => {
    const state = createDispatchState();
    upsertRunningSession(state, { sessionId: 'marvis-1', memberId: 'marvis', status: 'running' });
    expect(state.runningSessions[0]?.status).toBeUndefined();

    upsertRunningSession(state, { sessionId: 'marvis-1', memberId: 'marvis', status: 'closed' });
    expect(state.runningSessions).toHaveLength(1);
    expect(state.runningSessions[0]?.status).toBe('closed');
  });

  it('Marvis 会话结束/出错时登记落 closed 而不是消失，重读也保持 closed', () => {
    const registry = [row()];
    expect(removeSessionRegistry(registry, 'marvis-1')).toBe(true);
    expect(registry).toHaveLength(1);
    expect(registry[0]?.status).toBe('closed');

    const reread = parseSessionRegistry(serializeSessionRegistry(registry));
    expect(reread[0]).toMatchObject({ sessionId: 'marvis-1', status: 'closed' });
    expect(closeSessionRegistry(registry, 'missing')).toBe(false);
  });

  it('已 closed 的条目不会被后来的 running 帧复活', () => {
    const registry = [row({ status: 'closed' })];
    upsertSessionRegistry(registry, row());
    expect(registry[0]?.status).toBe('closed');
    expect(normalizeSessionEntry(row({ status: 'closed' }))?.status).toBe('closed');
  });

  it('对账：成员插件说会话不在了，登记和 runningSessions 都收 closed', () => {
    const registry = [row()];
    const state = createDispatchState();
    upsertRunningSession(state, { sessionId: 'marvis-1', memberId: 'marvis', status: 'running' });

    const closed = reconcileSessionRegistry({
      registry,
      state,
      sessionAlive: () => false,
      taskStatusOf: () => 'claimed',
    });

    expect(closed).toEqual(['marvis-1']);
    expect(registry[0]?.status).toBe('closed');
    expect(state.runningSessions[0]?.status).toBe('closed');
  });

  it('对账：任务已验收或作废，即使成员没关会话也收 closed', () => {
    for (const status of ['accepted', 'submitted', 'cancelled', 'replan']) {
      const registry = [row({ sessionId: 's-' + status })];
      const state = createDispatchState();
      upsertRunningSession(state, {
        sessionId: 's-' + status,
        memberId: 'marvis',
        status: 'running',
      });
      reconcileSessionRegistry({
        registry,
        state,
        sessionAlive: () => true,
        taskStatusOf: () => status,
      });
      expect(registry[0]?.status).toBe('closed');
      expect(state.runningSessions[0]?.status).toBe('closed');
    }
  });

  it('对账不误伤还在跑且任务没交回的会话', () => {
    const registry = [row()];
    reconcileSessionRegistry({
      registry,
      sessionAlive: () => true,
      taskStatusOf: () => 'claimed',
    });
    expect(registry[0]?.status).toBeUndefined();
  });

  it('启动对账：pid 认不出的登记不判死，留着等成员回话', () => {
    const registry = [row()];
    const state = createDispatchState();
    reclaimLiveSessions(state, registry, () => false);
    expect(registry.map((item) => item.sessionId)).toEqual(['marvis-1']);
    expect(registry[0]?.status).toBeUndefined();
    // 没问过成员前不算在跑，也不当死了从登记里删掉。
    expect(state.runningSessions).toEqual([]);
  });

  it('问活候选只挑没有 pid 又没收口的登记', () => {
    const registry = [
      row(),
      row({ sessionId: 'closed-1', status: 'closed' }),
      row({ sessionId: 'pid-1', pid: 42 }),
    ];
    expect(sessionsToProbe(registry).map((item) => item.sessionId)).toEqual(['marvis-1']);
  });

  it('启动对账：已 closed 的登记不再认领成在跑', () => {
    const registry = [row({ status: 'closed' }), row({ sessionId: 'live-1', pid: 42 })];
    const state = createDispatchState();
    reclaimLiveSessions(state, registry, (pid) => pid === 42);
    expect(state.runningSessions).toEqual([expect.objectContaining({ sessionId: 'live-1' })]);
    expect(state.runningSessions.some((item) => item.sessionId === 'marvis-1')).toBe(false);
  });
});
