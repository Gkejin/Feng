/**
 * 起一份真的群插件界面服务（plugins/groups/client/ui/session.ts 的 startGroups），后端命令记下来、状态由测试推。
 * 输入框单测拿它验「选了交给真的工作区服务、新对话记在 pendingScope、发第一句时按序交给后端」，不靠注入的假服务。
 * 根 tsconfig 不给插件源码映射 react：照 chat-addressee.test.ts 的做法用算出来的路径运行期载入。
 */

type Listener = (event: Record<string, unknown>) => void;

/** 群工作区服务里单测用得到的那几样，形状照 apps/ui/src/host/contracts/workspace.ts。 */
export interface HarnessWorkspace {
  readonly store: { getState(): Record<string, unknown> & { pendingScope: PendingScopeLike } };
  readonly send: (body: string) => Promise<boolean>;
  readonly setPermissionTier: (sessionId: string, tier: string) => Promise<void>;
  readonly setWorkspaces: (sessionId: string, workspaces: readonly string[]) => Promise<void>;
  readonly setMode: (
    sessionId: string,
    mode: string,
    goal?: { readonly objective?: string; readonly maxRounds?: number },
  ) => Promise<void>;
}

export interface PendingScopeLike {
  readonly permissionTier: string;
  readonly mode: string;
  readonly objective: string;
  readonly maxRounds: number;
  readonly workspaces: readonly string[];
}

const sessionUrl = '../../../plugins/groups/client/ui/session';
const hostUrl = '../../../apps/ui/src/host/index';

export async function startGroupsHarness(sessions: readonly Record<string, unknown>[] = []) {
  const { startGroups } = (await import(sessionUrl)) as {
    startGroups: (host: unknown) => () => void;
  };
  const { WORKSPACE } = (await import(hostUrl)) as { WORKSPACE: { id: string } };
  const listeners = new Map<string, Listener[]>();
  const sent: Record<string, unknown>[] = [];
  const services = new Map<string, unknown>();
  const push = (type: string, event: Record<string, unknown>): void => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const host = {
    pluginId: 'groups',
    events: {
      on: (type: string, listener: Listener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
        return () => undefined;
      },
    },
    backend: {
      command: (payload: Record<string, unknown>) => {
        sent.push(payload);
        return Promise.resolve(undefined);
      },
    },
    connection: { on: () => () => undefined },
    services: {
      provide: (ref: { id: string }, impl: unknown) => {
        services.set(ref.id, impl);
        return () => services.delete(ref.id);
      },
      get: (ref: { id: string }) => services.get(ref.id),
    },
    commands: { register: () => () => undefined },
    navigation: { handle: () => () => undefined },
    log: { error: () => undefined, info: () => undefined, warn: () => undefined },
  };
  const stop = startGroups(host);
  push('groups/state', {
    type: 'groups/state',
    state: {
      groups: [{ id: 'g-a', name: '甲群', members: [] }],
      activeGroupId: 'g-a',
      sessions,
    },
  });
  return {
    sent,
    stop,
    workspace: () => services.get(WORKSPACE.id) as HarnessWorkspace,
  };
}
