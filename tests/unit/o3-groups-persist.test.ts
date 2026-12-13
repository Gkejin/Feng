import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createGroupsStore, openStore, type Store } from '../../packages/store/src/index';

/**
 * O3：群和消息落盘。群服务装好时从 groups:store 读回群、会话、时间线；之后每次推状态、推时间线前写进去。
 * 关库再开一次，相当于重启应用：建过的群、说过的话、成员的回复和工具调用都还在。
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
  const dir = mkdtempSync(join(tmpdir(), 'o3-groups-persist-'));
  dirs.push(dir);
  return join(dir, 'settings.db');
}

type Listener = (payload: Record<string, unknown>) => unknown;

interface GroupView {
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
  readonly roles: readonly string[];
}

interface MessageView {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly memberId: string;
  readonly streaming?: boolean;
  readonly detail?: Record<string, unknown>;
}

interface StateView {
  readonly activeGroupId: string;
  readonly groups: readonly GroupView[];
  readonly sessions: readonly { id: string; groupId: string; title: string }[];
  /** 状态里只带最新一页消息，整份时间线要发 listMessages 命令去要。 */
  readonly page: { readonly messages: readonly MessageView[] };
}

/** 起一个群服务：假上下文带着真的 groups:store，事件同步分发。 */
async function startGroups(path: string | null) {
  const listeners = new Map<string, Set<Listener>>();
  const sent: { event: string; payload: Record<string, unknown> }[] = [];
  const services: Record<string, unknown> = {};
  if (path !== null) {
    const store = openStore(path, migrationsDir);
    opened.push(store);
    services['groups:store'] = createGroupsStore(store);
  }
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
    /** 时间线增量里推过的条目，按推的先后。 */
    timeline(): (MessageView & { sessionId: string })[] {
      return sent
        .filter((entry) => entry.event === 'groups/timeline')
        .flatMap((entry) => entry.payload['items'] as (MessageView & { sessionId: string })[]);
    },
    latest(): StateView {
      const state = sent.filter((entry) => entry.event === 'groups/state').at(-1)?.payload['state'];
      return state as StateView;
    },
    /** listMessages 命令回包里的整份时间线：状态里只有最新一页。 */
    messages(): MessageView[] {
      const reply = sent
        .filter(
          (entry) => entry.event === 'groups/state' && entry.payload['messages'] !== undefined,
        )
        .at(-1)?.payload['messages'];
      return (reply ?? []) as MessageView[];
    },
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('O3 群和消息落盘', () => {
  it('建群、发话、成员边回边长、工具调用、定稿；关库再开，群和整条时间线都还在，回复不再算在长', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.command({
      op: 'createGroup',
      id: 'g-doc',
      name: '文档站重构',
      members: [{ id: 'fake-member', label: '假成员（M5）' }],
    });
    first.command({ op: 'switchGroup', groupId: 'g-doc' });
    first.command({ op: 'send', groupId: 'g-doc', sessionId: 's-doc', text: '清一下构建目录' });
    await settle();
    const update = (kind: string, text: string) => {
      first.emit('member/update', {
        type: 'member/update',
        pluginId: 'acp-driver',
        memberId: 'fake-member',
        sessionId: 's-doc~fake-member',
        conversationId: 's-doc',
        round: 1,
        kind,
        text,
      });
    };
    update('message', '我先看看');
    update('message', '构建目录');
    update(
      'tool_call',
      JSON.stringify({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        title: '删除旧的构建目录 build',
        kind: 'delete',
        status: 'pending',
      }),
    );
    update(
      'tool_call',
      JSON.stringify({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        status: 'completed',
      }),
    );
    await settle();
    expect(
      first
        .timeline()
        .filter((item) => item.role === 'message')
        .at(-1),
    ).toMatchObject({
      text: '我先看看构建目录',
      streaming: true,
    });

    // 重启：同一个库再开一次，群服务从库里读回来。
    const second = await startGroups(path);
    const after = second.latest();
    expect(after.activeGroupId).toBe('g-doc');
    expect(after.groups).toEqual([
      expect.objectContaining({ id: 'g-doc', name: '文档站重构', members: ['fake-member'] }),
    ]);
    expect(after.sessions).toEqual([
      expect.objectContaining({ id: 's-doc', groupId: 'g-doc', title: '清一下构建目录' }),
    ]);
    // 群状态里的消息按会话取，界面打开会话时要这一页。
    second.command({ op: 'listMessages', sessionId: 's-doc' });
    const messages = second.messages();
    expect(messages.map((item) => [item.role, item.text])).toEqual([
      ['user', '清一下构建目录'],
      ['message', '我先看看构建目录'],
      ['tool_call', '删除旧的构建目录 build'],
    ]);
    expect(messages[0]?.detail).toEqual({ to: ['fake-member'] });
    expect(messages[1]?.streaming).toBe(false);
    expect(messages[2]?.detail).toMatchObject({ toolCallId: 'call-1', status: 'completed' });

    // 重启后接着说，新的话照样落盘。
    second.command({ op: 'send', sessionId: 's-doc', text: '再跑一遍测试' });
    await settle();
    const third = await startGroups(path);
    third.command({ op: 'listMessages', sessionId: 's-doc' });
    expect(third.messages().map((item) => item.text)).toContain('再跑一遍测试');
  });

  it('没进群的临时会话（派活等老路子）不落盘，重启后不出现', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.emit('member/update', {
      type: 'member/update',
      pluginId: 'acp-driver',
      memberId: 'fake-member',
      sessionId: 'dispatch-1',
      round: 1,
      kind: 'message',
      text: '派活回执',
    });
    await settle();
    expect(first.timeline().map((item) => item.sessionId)).toEqual(['dispatch-1']);
    const second = await startGroups(path);
    expect(second.latest()).toMatchObject({ groups: [], sessions: [], page: { messages: [] } });
  });

  it('排队等发的话、输入框草稿、分叉来源、通知和用量重启后还在；排着的话不自己发', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.command({
      op: 'createGroup',
      id: 'g-q',
      name: '排队群',
      members: [{ id: 'fake-member', label: '假成员' }],
    });
    first.command({ op: 'switchGroup', groupId: 'g-q' });
    first.command({ op: 'send', groupId: 'g-q', sessionId: 's-q', text: '先做第一件' });
    await settle();
    // 成员在回话：再说的两句排队。
    first.emit('member/update', {
      type: 'member/update',
      pluginId: 'acp-driver',
      memberId: 'fake-member',
      sessionId: 's-q~fake-member',
      conversationId: 's-q',
      round: 1,
      kind: 'message',
      text: '在做',
    });
    await settle();
    first.command({ op: 'enqueue', groupId: 'g-q', sessionId: 's-q', text: '排着的第一句' });
    first.command({ op: 'enqueue', groupId: 'g-q', sessionId: 's-q', text: '排着的第二句' });
    // 输入框里没发的草稿：这个会话一份，群里新会话一份。
    first.command({
      op: 'saveDraft',
      sessionId: 's-q',
      groupId: 'g-q',
      draft: {
        text: '还没想好怎么说',
        attachments: [{ name: 'a.txt', path: 'D:\\a.txt', size: 3 }],
      },
    });
    first.command({
      op: 'saveDraft',
      sessionId: '',
      groupId: 'g-q',
      draft: { text: '新会话里打的字' },
    });
    first.command({ op: 'forkSession', sessionId: 's-q', title: '分出去试试' });
    first.emit('usage/updated', {
      type: 'usage/updated',
      memberId: 'fake-member',
      day: '2026-11-30',
      used: 1200,
      size: 200000,
    });
    first.emit('member/attention', {
      type: 'member/attention',
      memberId: 'fake-member',
      conversationId: 's-q',
      reason: 'waiting_answer',
      body: '等你回一句',
    });
    await settle();

    const second = await startGroups(path);
    second.command({ op: 'pageMessages', sessionId: 's-q' });
    const after = second.latest() as StateView & {
      queue: { id: string; text: string }[];
      drafts: Record<string, { text: string; attachments: { name: string; path: string }[] }>;
      running: string[];
      inbox: { kind: string; message: string }[];
      usage: { byMember: Record<string, { used: number | null }> };
    };
    expect(after.queue.map((item) => item.text)).toEqual(['排着的第一句', '排着的第二句']);
    // 重启后成员那一轮断了：没人在回话，排着的话不自己发，等你点。
    expect(after.running).toEqual([]);
    expect(after.drafts['s-q']).toEqual({
      text: '还没想好怎么说',
      attachments: [{ name: 'a.txt', path: 'D:\\a.txt', size: 3 }],
    });
    expect(after.drafts['new:g-q']?.text).toBe('新会话里打的字');
    const sessions = after.sessions as unknown as { title: string; sourceSessionId?: string }[];
    expect(sessions.find((item) => item.title === '分出去试试')?.sourceSessionId).toBe('s-q');
    expect(after.inbox.map((entry) => entry.kind)).toContain('waiting_reply');
    expect(after.usage.byMember['fake-member']?.used).toBe(1200);

    // 读回来的排队接着往后编号：重启后再让成员回话、再排一句，新排的不会和旧的撞号。
    second.command({ op: 'send', groupId: 'g-q', sessionId: 's-q', text: '重启后先说一句' });
    await settle();
    second.command({ op: 'enqueue', groupId: 'g-q', sessionId: 's-q', text: '重启后排的' });
    second.command({ op: 'pageMessages', sessionId: 's-q' });
    const ids = (second.latest() as unknown as { queue: { id: string }[] }).queue.map(
      (item) => item.id,
    );
    expect(new Set(ids).size).toBe(3);

    // 发出去了草稿就清掉，再重启也不回来。
    second.command({ op: 'send', groupId: 'g-q', sessionId: 's-q', draftKey: 's-q', text: '发了' });
    await settle();
    const third = await startGroups(path);
    third.command({ op: 'pageMessages', sessionId: 's-q' });
    const drafts = (third.latest() as unknown as { drafts: Record<string, unknown> }).drafts;
    expect(drafts['s-q']).toBeUndefined();
    expect(drafts['new:g-q']).toBeDefined();
  });

  it('重启时还在等你批的那一步改成已失效，通知记一条你没回复的', async () => {
    const path = tempDb();
    const first = await startGroups(path);
    first.command({
      op: 'createGroup',
      id: 'g-a',
      name: '审批群',
      members: [{ id: 'fake-member', label: '假成员' }],
    });
    first.command({ op: 'switchGroup', groupId: 'g-a' });
    first.command({ op: 'send', groupId: 'g-a', sessionId: 's-a', text: '清掉旧文件' });
    await settle();
    first.emit('member/update', {
      type: 'member/update',
      pluginId: 'acp-driver',
      memberId: 'fake-member',
      sessionId: 's-a~fake-member',
      conversationId: 's-a',
      round: 1,
      kind: 'tool_call',
      text: JSON.stringify({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-del',
        title: '删除 old.log',
        kind: 'delete',
        status: 'pending',
        approvalId: 'acp-s-a~fake-member-call-del-1',
        approval: 'pending',
      }),
    });
    await settle();

    const second = await startGroups(path);
    second.command({ op: 'listMessages', sessionId: 's-a' });
    const after = second.latest() as StateView & { inbox: { reason: string; message: string }[] };
    const step = second.messages().find((item) => item.role === 'tool_call');
    expect(step?.detail).toMatchObject({ approval: 'expired', approvalExpiredBy: 'restart' });
    expect(after.inbox).toEqual([
      expect.objectContaining({ reason: 'missed_approval', message: '你没回复：删除 old.log' }),
    ]);
    // 改过的那一步写回库里：再重启一次照样是已失效。
    const third = await startGroups(path);
    third.command({ op: 'listMessages', sessionId: 's-a' });
    expect(third.messages().find((item) => item.role === 'tool_call')?.detail).toMatchObject({
      approval: 'expired',
    });
  });

  it('没有 groups:store 服务时照旧只在内存里', async () => {
    const memory = await startGroups(null);
    memory.command({ op: 'createGroup', id: 'g-mem', name: '只在内存', members: ['fake-member'] });
    expect(memory.latest().groups.map((group) => group.id)).toEqual(['g-mem']);
  });
});
