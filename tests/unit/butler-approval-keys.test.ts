/**
 * 管家审批键与群消息的三件事：确认卡编号全局唯一、界面直接确认/取消后审批挂账清干净、
 * 群里回话写进会话实际所属群（查不到就不写、回失败）。
 */
import { describe, expect, it } from 'vitest';
import { createButlerRuntime } from '../../plugins/butler/server/index.mjs';

type Payload = Record<string, unknown>;
interface Emitted {
  event: string;
  payload: Payload;
}

function harness() {
  const values: Payload = { theme: 'light' };
  const settings = {
    get: (key: string) => values[key],
    set: (key: string, value: unknown) => {
      values[key] = value;
      return { applied: true };
    },
  };
  const emitted: Emitted[] = [];
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const ctx: Payload = {
    'settings:service': settings,
    emit: (event: string, payload: Payload) => emitted.push({ event, payload }),
    on: (event: string, listener: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () =>
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== listener),
        );
    },
  };
  const runtime = createButlerRuntime(ctx);
  const fire = (event: string, payload: Payload) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
  };
  const of = (event: string) =>
    emitted.filter((item) => item.event === event).map((item) => item.payload);
  return { runtime, values, emitted, fire, of };
}

/** 群里报告某段会话属于哪个群；没报告就等于查不到。 */
function announceSessions(h: ReturnType<typeof harness>, sessions: Payload[]) {
  h.fire('groups/state', {
    type: 'groups/state',
    pluginId: 'groups',
    state: { sessions },
  });
}

/** 经 MCP 调一次写设置工具，拿到进审批队列那张卡的审批编号。 */
async function enqueue(
  h: ReturnType<typeof harness>,
  requestId: string,
  conversationId = 'c-butler',
): Promise<string> {
  await h.runtime.handleCommand({
    op: 'tool',
    tool: 'BUTLER-005',
    params: { key: 'theme', value: 'dark' },
    requestId,
    sessionId: 's-butler-feng',
    conversationId,
  });
  const cards = h.of('approvals/command');
  const card = cards.at(-1)?.['card'] as Payload | undefined;
  expect(card).toBeDefined();
  return String(card?.['approvalId']);
}

describe('管家确认卡审批键与群消息', () => {
  it('审批编号全局唯一：两次装载（热重载）不会拿到同一个号', async () => {
    const first = harness();
    const id1 = await enqueue(first, 'r1');
    const second = harness(); // 新实例，state.seq 从 0 重新起
    const id2 = await enqueue(second, 'r2');
    const uuid = /^butler-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(id1).toMatch(uuid);
    expect(id2).toMatch(uuid);
    expect(id1).not.toBe(id2);
    // 旧号按 seq 编成 butler-butler-confirm-1，热重载必然撞号，绝不能退回。
    expect(id1).not.toBe('butler-butler-confirm-1');
    expect(id2).not.toBe('butler-butler-confirm-1');
    first.runtime.dispose();
    second.runtime.dispose();
  });

  it('界面直接确认后 pendingApprovals 没有残留', async () => {
    const h = harness();
    announceSessions(h, [{ id: 'c-butler', groupId: 'group-butler' }]);
    const id = await enqueue(h, 'r1');
    await h.runtime.handleCommand({ op: 'confirm' });
    expect(h.values['theme']).toBe('dark');
    expect(h.runtime.state['lastError']).toBe('');
    const before = h.of('groups/command').length;
    // 旧决定再回来：挂账已清，应当被无视，不再写群消息、也不报错。
    await h.runtime.onDecision({ approvalId: id, allowed: true });
    expect(h.of('groups/command').length).toBe(before);
    expect(h.runtime.state['lastError']).toBe('');
    h.runtime.dispose();
  });

  it('界面直接取消后 pendingApprovals 没有残留', async () => {
    const h = harness();
    announceSessions(h, [{ id: 'c-butler', groupId: 'group-butler' }]);
    const id = await enqueue(h, 'r2');
    await h.runtime.handleCommand({ op: 'cancel' });
    expect(h.values['theme']).toBe('light');
    const before = h.of('groups/command').length;
    await h.runtime.onDecision({ approvalId: id, allowed: false });
    expect(h.of('groups/command').length).toBe(before);
    h.runtime.dispose();
  });

  it('群里回话写进会话实际所属群，不是写死管家群', async () => {
    const h = harness();
    announceSessions(h, [{ id: 'c-butler', groupId: 'group-actual-7' }]);
    const id = await enqueue(h, 'r3');
    await h.runtime.onDecision({ approvalId: id, allowed: true });
    expect(h.values['theme']).toBe('dark');
    const said = h.of('groups/command').at(-1);
    expect(said).toMatchObject({
      op: 'message',
      sessionId: 'c-butler',
      groupId: 'group-actual-7',
      memberId: 'app',
    });
    h.runtime.dispose();
  });

  it('会话不在任何群里就不写群消息并回失败', async () => {
    const h = harness();
    // 只知道别的会话，没有 c-butler：查不到所属群。
    announceSessions(h, [{ id: 'c-other', groupId: 'group-other' }]);
    const id = await enqueue(h, 'r4');
    await h.runtime.onDecision({ approvalId: id, allowed: true });
    expect(h.values['theme']).toBe('dark');
    expect(h.of('groups/command')).toHaveLength(0);
    expect(String(h.runtime.state['lastError'])).toContain('不在任何群里');
    h.runtime.dispose();
  });
});
