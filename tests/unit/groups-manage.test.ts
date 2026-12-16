import { describe, expect, it } from 'vitest';
import { GROUPS_SESSION_DELETED_EVENT } from '@feng/contracts';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

/** 群管理三条命令：删群、改群名、移出成员；群里有在跑的会话时删群、移出正在跑的那位被拒。 */

interface Emitted {
  type: string;
  payload: Record<string, unknown>;
}

interface ManageView {
  groups: { id: string; name: string; members: string[]; removedMembers?: string[] }[];
  sessions: { id: string }[];
  groupError?: string;
  sendError?: string;
}

function harness() {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: Emitted[] = [];
  const ctx = {
    on(event: string, listener: (payload: Record<string, unknown>) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(payload);
      }
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  return { ctx, of: (type: string) => emitted.filter((event) => event.type === type) };
}

type Harness = ReturnType<typeof harness>;

/** 界面最后拿到的群状态：群、会话、出错时给人看的那句话都从这里读。 */
function lastState(of: Harness['of']): ManageView | undefined {
  return of('groups/state').at(-1)?.payload['state'] as ManageView | undefined;
}

/** 状态里按编号找群：默认的「主对话」也可能在列表里，不能按下标取。 */
function groupIn(of: Harness['of'], groupId: string): ManageView['groups'][number] | undefined {
  return lastState(of)?.groups.find((group) => group.id === groupId);
}

/** 成员名单到达：点名才认得出注册表里的成员。 */
function announceMembers(ctx: Harness['ctx']) {
  ctx.emit('member-registry/state', {
    members: [
      { id: 'claude', label: 'Claude Code' },
      { id: 'feng', label: '风' },
    ],
  });
}

/** 成员这一轮回完：会话不再算「在跑」。 */
function finishTurn(ctx: Harness['ctx'], prompt: Record<string, unknown>, conversationId: string) {
  ctx.emit('member/attention', {
    memberId: String(prompt['memberId']),
    sessionId: String(prompt['sessionId']),
    conversationId,
    round: 1,
    reason: 'completed',
    title: '成员已完成',
    body: '',
    taskComplete: true,
  });
}

/** 发一句，返回这次发话的会话编号和交给成员的 prompt。 */
function sendText(
  harnessed: Harness,
  record: Record<string, unknown>,
): { conversationId: string; prompt: Record<string, unknown> } {
  harnessed.ctx.emit('groups/command', { op: 'send', ...record });
  const prompt = harnessed.of('acp/command').at(-1)?.payload ?? {};
  return { conversationId: String(prompt['conversationId']), prompt };
}

describe('删群', () => {
  it('群和群里的会话一起删掉，并给别的插件发一次会话已删', async () => {
    const harnessed = harness();
    const { ctx, of } = harnessed;
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', { op: 'createGroup', id: 'g-1', name: '甲群', members: ['claude'] });
    ctx.emit('groups/command', { op: 'createGroup', id: 'g-2', name: '乙群', members: ['feng'] });
    const { conversationId, prompt } = sendText(harnessed, { groupId: 'g-1', text: '你好' });
    finishTurn(ctx, prompt, conversationId);

    ctx.emit('groups/command', { op: 'deleteGroup', groupId: 'g-1' });

    const state = lastState(of);
    expect(state?.groups.map((group) => group.id)).toEqual(['g-2']);
    expect(state?.sessions.map((session) => session.id)).not.toContain(conversationId);
    expect(of(GROUPS_SESSION_DELETED_EVENT).map((event) => event.payload['sessionId'])).toEqual([
      conversationId,
    ]);
  });

  it('群里有在跑的会话：拒绝删群，群和会话都还在，说明群里还有在跑的会话', async () => {
    const harnessed = harness();
    const { ctx, of } = harnessed;
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', { op: 'createGroup', id: 'g-1', name: '甲群', members: ['claude'] });
    ctx.emit('groups/command', { op: 'createGroup', id: 'g-2', name: '乙群', members: ['feng'] });
    const { conversationId } = sendText(harnessed, { groupId: 'g-1', text: '你好' });

    ctx.emit('groups/command', { op: 'deleteGroup', groupId: 'g-1' });

    const state = lastState(of);
    expect(state?.groupError).toBe('群里还有在跑的会话');
    expect(state?.groups.map((group) => group.id)).toEqual(['g-1', 'g-2']);
    expect(state?.sessions.map((session) => session.id)).toContain(conversationId);
    expect(of(GROUPS_SESSION_DELETED_EVENT)).toHaveLength(0);
  });

  it('管家群不让删', async () => {
    const harnessed = harness();
    const { ctx, of } = harnessed;
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', {
      op: 'createGroup',
      id: 'group-butler',
      name: '管家群',
      members: ['feng'],
    });

    ctx.emit('groups/command', { op: 'deleteGroup', groupId: 'group-butler' });

    const state = lastState(of);
    expect(state?.groupError).toBe('主会话所在的小组不能删');
    expect(state?.groups.map((group) => group.id)).toEqual(['group-butler']);
  });
});

describe('改群名', () => {
  it('名字两头空白去掉，改完状态里就是新名字', async () => {
    const { ctx, of } = harness();
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '甲群', members: ['claude'] });

    ctx.emit('groups/command', { op: 'updateGroup', groupId: 'g', name: '  新群名  ' });

    expect(lastState(of)?.groups.map((group) => group.name)).toEqual(['新群名']);
    expect(lastState(of)?.groupError).toBeUndefined();
  });

  it('空名字拒绝，名字不动', async () => {
    const { ctx, of } = harness();
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '甲群', members: ['claude'] });

    ctx.emit('groups/command', { op: 'updateGroup', groupId: 'g', name: '   ' });

    expect(lastState(of)?.groupError).toBe('群名不能为空');
    expect(lastState(of)?.groups.map((group) => group.name)).toEqual(['甲群']);
  });
});

describe('移出成员', () => {
  it('移出后群名单里没有他，点名或指定名单都不再发给他', async () => {
    const harnessed = harness();
    const { ctx, of } = harnessed;
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', {
      op: 'createGroup',
      id: 'g',
      name: '甲群',
      members: ['claude', 'feng'],
    });
    // 名单在群建好之后到达：不然会先自动建出默认的「主对话」。
    announceMembers(ctx);

    ctx.emit('groups/command', { op: 'removeMember', groupId: 'g', memberId: 'feng' });

    expect(groupIn(of, 'g')?.members).toEqual(['claude']);
    expect(lastState(of)?.groupError).toBeUndefined();

    // 点名点他：认得出这个成员，但不再发给他，这句话没有收件人。
    ctx.emit('groups/command', { op: 'send', groupId: 'g', text: '@feng 你好' });
    expect(of('acp/command').filter((event) => event.payload['memberId'] === 'feng')).toHaveLength(
      0,
    );
    expect(lastState(of)?.sendError).toBe('没有可发的内容，或这个群里还没有成员');

    // 调用方直接点名单也不行。
    ctx.emit('groups/command', {
      op: 'send',
      groupId: 'g',
      memberIds: ['feng'],
      text: '这句也不该给他',
    });
    expect(of('acp/command').filter((event) => event.payload['memberId'] === 'feng')).toHaveLength(
      0,
    );

    // 没点名照旧发给还在群里的人。
    const { prompt } = sendText(harnessed, { groupId: 'g', text: '接着说' });
    expect(prompt['memberId']).toBe('claude');
  });

  it('这位成员正在回话：拒绝移出，群名单不动，说明群里还有在跑的会话', async () => {
    const harnessed = harness();
    const { ctx, of } = harnessed;
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', {
      op: 'createGroup',
      id: 'g',
      name: '甲群',
      members: ['claude', 'feng'],
    });
    const { conversationId, prompt } = sendText(harnessed, { groupId: 'g', text: '你好' });
    expect(prompt['memberId']).toBe('claude');

    ctx.emit('groups/command', { op: 'removeMember', groupId: 'g', memberId: 'claude' });

    expect(lastState(of)?.groupError).toBe('群里还有在跑的会话');
    expect(groupIn(of, 'g')?.members).toEqual(['claude', 'feng']);

    // 等它这一轮说完就能移走。
    finishTurn(ctx, prompt, conversationId);
    ctx.emit('groups/command', { op: 'removeMember', groupId: 'g', memberId: 'claude' });
    expect(lastState(of)?.groupError).toBeUndefined();
    expect(groupIn(of, 'g')?.members).toEqual(['feng']);
  });
});
