// 覆盖：派活插件（主会话用的任务中心 MCP 配置服务）
import { describe, expect, it } from 'vitest';
import { DISPATCH_SERVICE } from '../../packages/contracts/src/index.js';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;
interface Server {
  name: string;
  env: Record<string, string>;
}
interface Service {
  schedulerMcpServers: (payload: Record<string, unknown>) => Server[];
}

async function harness() {
  const listeners = new Map<string, Listener[]>();
  const states: Record<string, unknown>[] = [];
  const provided: unknown[] = [];
  let stopped = 0;
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'dispatch/state') states.push(payload['state'] as Record<string, unknown>);
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return () => undefined;
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} }) },
  };
  await applyDispatch(ctx, {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
    provide(name: string, service: unknown) {
      expect(name).toBe('service');
      provided.push(service);
      return () => {
        stopped += 1;
      };
    },
  });
  return {
    service: provided[0] as Service,
    stopped: () => stopped,
    state: () => states[states.length - 1] ?? {},
    async command(payload: Record<string, unknown>) {
      for (const handler of listeners.get('dispatch/command') ?? []) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

describe('派活插件对外提供主会话的任务中心 MCP 配置', () => {
  it('契约里有服务名常量', () => {
    expect(DISPATCH_SERVICE).toBe('dispatch:service');
  });

  it('scheduler 角色写对环境变量，不改状态里亮出来的 mcpServers', async () => {
    const h = await harness();
    expect(h.service).toBeDefined();
    await h.command({ op: 'mcpConfig', basePort: '1111', baseToken: 'main-token' });
    const before = JSON.stringify(h.state()['mcpServers']);
    expect(before).toContain('FENG_BASE_TOKEN');
    expect(before).not.toContain('FENG_TASK_ROLE');

    const servers = h.service.schedulerMcpServers({
      memberId: 'claude',
      sessionId: 'g1:claude',
      basePort: '2222',
      baseToken: 'sched-token',
    });
    expect(servers).toHaveLength(1);
    expect(servers[0]?.env).toMatchObject({
      FENG_BASE_PORT: '2222',
      FENG_BASE_TOKEN: 'sched-token',
      FENG_TASK_ROLE: 'scheduler',
      FENG_MEMBER_ID: 'claude',
      FENG_SESSION_ID: 'g1:claude',
    });
    expect(JSON.stringify(h.state()['mcpServers'])).toBe(before);
  });
});
