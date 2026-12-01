import { describe, expect, it } from 'vitest';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

type Payload = Record<string, unknown>;

const SERVERS = [{ name: 'feng-task', command: 'node', args: ['x.mjs'], env: [] }];

function harness(services: Record<string, unknown>) {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const ctx = {
    reflect: {
      get(name: string) {
        if (name in services) return services[name];
        throw new Error(`no service ${name}`);
      },
    },
    on(event: string, listener: (payload: Payload) => void): () => boolean {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const prompts = () =>
    emitted.filter((e) => e.type === 'acp/command' && e.payload['op'] === 'prompt');
  return { ctx, prompts };
}

async function send(services: Record<string, unknown>) {
  const { ctx, prompts } = harness(services);
  await groupsServer.default(ctx, {});
  ctx.emit('groups/command', {
    op: 'createGroup',
    id: 'g',
    name: '群',
    members: ['claude', 'codex'],
  });
  ctx.emit('groups/command', { op: 'createSession', id: 'c', groupId: 'g', appTitle: '会话' });
  ctx.emit('groups/command', {
    op: 'send',
    sessionId: 'c',
    memberIds: ['claude', 'codex'],
    text: '你好',
  });
  const byMember = (id: string) => prompts().find((e) => e.payload['memberId'] === id)?.payload;
  return { claude: byMember('claude'), codex: byMember('codex') };
}

describe('群插件给主会话成员带调度 MCP', () => {
  it('主会话成员带 mcpServers，别的成员不带', async () => {
    const calls: Payload[] = [];
    const { claude, codex } = await send({
      'dispatch-rules:service': { get: () => ({ mainSession: 'claude' }) },
      'dispatch:service': {
        schedulerMcpServers(payload: Payload) {
          calls.push(payload);
          return SERVERS;
        },
      },
    });
    expect(claude?.['mcpServers']).toEqual(SERVERS);
    expect(codex).toBeDefined();
    expect(codex).not.toHaveProperty('mcpServers');
    expect(calls).toEqual([{ memberId: 'claude', sessionId: 'c~claude', conversationId: 'c' }]);
  });

  it('派活服务不在时不报错也不带', async () => {
    const { claude, codex } = await send({
      'dispatch-rules:service': { get: () => ({ mainSession: 'claude' }) },
    });
    expect(claude).toBeDefined();
    expect(claude).not.toHaveProperty('mcpServers');
    expect(codex).not.toHaveProperty('mcpServers');
  });

  it('规则服务不在或服务返回空时不带', async () => {
    const noRules = await send({
      'dispatch:service': { schedulerMcpServers: () => SERVERS },
    });
    expect(noRules.claude).not.toHaveProperty('mcpServers');
    const empty = await send({
      'dispatch-rules:service': { get: () => ({ mainSession: 'claude' }) },
      'dispatch:service': { schedulerMcpServers: () => [] },
    });
    expect(empty.claude).not.toHaveProperty('mcpServers');
  });
});
