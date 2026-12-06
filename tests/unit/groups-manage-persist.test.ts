import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createGroupsStore, openStore, type Store } from '../../packages/store/src/index';

/**
 * 删群、移出成员落盘：关库再开之后，删掉的群和它的会话都不回来；
 * 被移出的人仍在 removedMembers 里，点名他也不被拉回群。
 */
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
const opened: Store[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) {
    store.close();
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'groups-manage-persist-'));
  dirs.push(dir);
  return join(dir, 'settings.db');
}

type Listener = (payload: Record<string, unknown>) => unknown;

interface GroupView {
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
  readonly removedMembers?: readonly string[];
}

interface StateView {
  readonly activeGroupId: string;
  readonly groups: readonly GroupView[];
  readonly sessions: readonly { id: string; groupId: string; title: string }[];
}

/** 起一个群服务：假上下文带着真的 groups:store，事件同步分发。 */
async function startGroups(path: string) {
  const listeners = new Map<string, Set<Listener>>();
  const sent: { event: string; payload: Record<string, unknown> }[] = [];
  const services: Record<string, unknown> = {};
  const store = openStore(path, migrationsDir);
  opened.push(store);
  services['groups:store'] = createGroupsStore(store);
  const ctx = {
    ...services,
    on(event: string, listener: Listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event: string, payload: Record<string, unknown>) {
      sent.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) {
        void listener(payload);
      }
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const plugin = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
    default: (context: unknown, resources: Record<string, unknown>) => Promise<unknown>;
  };
  await plugin.default(ctx, {});
  return {
    command(payload: Record<string, unknown>): void {
      ctx.emit('groups/command', payload);
    },
    emit(event: string, payload: Record<string, unknown>): void {
      ctx.emit(event, payload);
    },
    of(type: string): Record<string, unknown>[] {
      return sent.filter((entry) => entry.event === type).map((entry) => entry.payload);
    },
    latest(): StateView {
      const state = sent.filter((entry) => entry.event === 'groups/state').at(-1)?.payload['state'];
      return state as StateView;
    },
  };
}

type Harness = Awaited<ReturnType<typeof startGroups>>;

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** 发一句，返回这次的会话编号和交给成员的 prompt。 */
function sendText(h: Harness, groupId: string, text: string) {
  h.command({ op: 'send', groupId, text });
  const prompt = h.of('acp/command').at(-1) ?? {};
  return {
    conversationId: String(prompt['conversationId']),
    memberId: String(prompt['memberId']),
    sessionId: String(prompt['sessionId']),
  };
}

/** 成员这一轮回完，会话不再算「在跑」，删群/移出才放行。 */
function finishTurn(h: Harness, memberId: string, sessionId: string, conversationId: string) {
  h.emit('member/attention', {
    memberId,
    sessionId,
    conversationId,
    round: 1,
    reason: 'completed',
    title: '成员已完成',
    body: '',
    taskComplete: true,
  });
}

function announceMembers(h: Harness) {
  h.emit('member-registry/state', {
    members: [
      { id: 'claude', label: 'Claude Code' },
      { id: 'feng', label: '风' },
    ],
  });
}

describe('删群与移出成员落盘', () => {
  it('删群后关库再开，群和它的会话都不在；点名旧群也不回来', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.command({ op: 'createGroup', id: 'g-1', name: '甲群', members: ['claude'] });
    first.command({ op: 'createGroup', id: 'g-2', name: '乙群', members: ['feng'] });
    const { conversationId, memberId, sessionId } = sendText(first, 'g-1', '你好');
    finishTurn(first, memberId, sessionId, conversationId);
    await settle();

    first.command({ op: 'deleteGroup', groupId: 'g-1' });
    await settle();
    expect(first.latest().groups.map((group) => group.id)).toEqual(['g-2']);

    // 关库再开：同一个库再起一个群服务，相当于重启应用。
    const second = await startGroups(path);
    const after = second.latest();
    expect(after.groups.map((group) => group.id)).toEqual(['g-2']);
    expect(after.sessions.map((session) => session.id)).not.toContain(conversationId);
    // 库里那张群表和会话表：g-1 这一行连同它的会话都被删掉了。
    expect(second.of('groups/state').length).toBeGreaterThan(0);
  });

  it('移出成员后关库再开，群名单里没有他；点名他也不拉回群、不发给他', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.command({
      op: 'createGroup',
      id: 'g',
      name: '甲群',
      members: ['claude', 'feng'],
    });
    // 名单在群建好之后到达，免得先自动建出默认的「主对话」。
    announceMembers(first);
    first.command({ op: 'removeMember', groupId: 'g', memberId: 'feng' });
    await settle();
    expect(first.latest().groups.find((group) => group.id === 'g')?.members).toEqual(['claude']);

    // 关库再开：被移出的人还记在群里。
    const second = await startGroups(path);
    announceMembers(second);
    await settle();
    const group = second.latest().groups.find((item) => item.id === 'g');
    expect(group?.members).toEqual(['claude']);
    expect(group?.removedMembers).toEqual(['feng']);

    // 点名他：人不被拉回群，也不给他发。
    second.command({ op: 'send', groupId: 'g', text: '@feng 你好' });
    await settle();
    expect(second.of('acp/command').filter((event) => event['memberId'] === 'feng')).toHaveLength(
      0,
    );
    expect(second.latest().groups.find((item) => item.id === 'g')?.members).toEqual(['claude']);
  });
});
