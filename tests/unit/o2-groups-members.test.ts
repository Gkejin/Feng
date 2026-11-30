import { describe, expect, it } from 'vitest';

/**
 * O2 建群界面要列出能拉进群的成员：成员注册表插件经 `member-registry/state` 报名单，
 * 群服务记下最新一份（显示名相同的只留第一个）放进群状态。两边只经消息联动，不直接取对方的服务，
 * 谁先装好都能拿到名单。
 */
type Listener = (payload: Record<string, unknown>) => void;

interface Bus {
  readonly ctx: {
    on(event: string, listener: Listener): () => void;
    emit(event: string, payload: Record<string, unknown>): void;
    effect(callback: () => (() => void) | void): () => void;
  };
  readonly sent: { readonly event: string; readonly payload: Record<string, unknown> }[];
}

function createBus(): Bus {
  const listeners = new Map<string, Set<Listener>>();
  const sent: Bus['sent'] = [];
  const ctx: Bus['ctx'] = {
    on(event, listener) {
      const current = listeners.get(event) ?? new Set<Listener>();
      current.add(listener);
      listeners.set(event, current);
      return () => {
        current.delete(listener);
      };
    },
    emit(event, payload) {
      sent.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(payload);
      }
    },
    effect(callback) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  return { ctx, sent };
}

type Apply = (ctx: Bus['ctx'], resources: Record<string, unknown>) => Promise<unknown>;

async function applyGroups(bus: Bus): Promise<void> {
  const groups = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
    default: Apply;
  };
  await groups.default(bus.ctx, {});
}

async function applyRegistry(bus: Bus): Promise<void> {
  const registry = (await import('../../plugins/member-registry/server/index.mjs')) as unknown as {
    default: Apply;
  };
  await registry.default(bus.ctx, { provide: () => ({ dispose: () => undefined }) });
}

function latestMembers(bus: Bus): readonly { id: string; label: string }[] {
  const states = bus.sent.filter((entry) => entry.event === 'groups/state');
  const latest = states.at(-1)?.payload as
    { state?: { availableMembers?: readonly { id: string; label: string }[] } } | undefined;
  return latest?.state?.availableMembers ?? [];
}

describe('群状态里的可选成员', () => {
  it('群服务装好就要名单；收到名单后放进群状态，显示名相同的只留第一个', async () => {
    const bus = createBus();
    await applyGroups(bus);
    expect(
      bus.sent.some(
        (entry) => entry.event === 'member-registry/command' && entry.payload['op'] === 'list',
      ),
    ).toBe(true);
    expect(latestMembers(bus)).toEqual([]);

    bus.ctx.emit('member-registry/state', {
      type: 'member-registry/state',
      pluginId: 'member-registry',
      members: [
        { id: 'claude', label: 'Claude Code' },
        { id: 'codex', label: 'Codex' },
        { id: 'fake', label: '假成员（M5）' },
        { id: 'fake-member', label: '假成员（M5）' },
      ],
    });
    expect(latestMembers(bus)).toEqual([
      { id: 'claude', label: 'Claude Code' },
      { id: 'codex', label: 'Codex' },
      { id: 'fake', label: '假成员（M5）' },
    ]);
  });

  it('注册表后装好：它装好那一刻自己报一次，之后有人登记再报一次；假成员正式用时不报', async () => {
    const bus = createBus();
    await applyGroups(bus);
    await applyRegistry(bus);
    const ids = latestMembers(bus).map((member) => member.id);
    expect(ids).toEqual(expect.arrayContaining(['claude', 'codex']));
    expect(ids).not.toContain('fake');
    expect(ids).not.toContain('fake-member');

    bus.ctx.emit('member-registry/command', {
      op: 'register',
      memberId: 'o2-extra',
      definition: { label: 'O2 加的成员' },
    });
    expect(latestMembers(bus)).toContainEqual({ id: 'o2-extra', label: 'O2 加的成员' });
  });

  it('端到端换成假成员时名单里才有假成员，显示名相同的只留一个', async () => {
    const previous = process.env['FENG_E2E_FAKE_MEMBERS'];
    process.env['FENG_E2E_FAKE_MEMBERS'] = '1';
    try {
      const bus = createBus();
      await applyGroups(bus);
      await applyRegistry(bus);
      const ids = latestMembers(bus).map((member) => member.id);
      expect(ids).toContain('fake');
      expect(ids).not.toContain('fake-member');
    } finally {
      if (previous === undefined) delete process.env['FENG_E2E_FAKE_MEMBERS'];
      else process.env['FENG_E2E_FAKE_MEMBERS'] = previous;
    }
  });

  it('注册表先装好：群服务装好时发的 list 有回音', async () => {
    const bus = createBus();
    await applyRegistry(bus);
    await applyGroups(bus);
    expect(latestMembers(bus).map((member) => member.id)).toContain('claude');
  });
});
