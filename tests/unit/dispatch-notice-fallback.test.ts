import { describe, expect, it, vi } from 'vitest';

type Rpc = Record<string, unknown>;

const mirrorUrl = new URL('../../plugins/dispatch/server/mirror.mjs', import.meta.url).href;
const noticesUrl = new URL('../../plugins/dispatch/server/notices.mjs', import.meta.url).href;

interface MirrorBlock {
  attachToCenter(
    center: Rpc,
    record: Rpc,
    taskId: string,
    sessionId: string,
    memberId: string,
    title: string,
  ): Rpc;
  notifyRequester(mirror: Rpc, text: string): void;
  requesterConversationOf(taskId: string, sessionId?: string): string;
  recentRequesterConversationOf(now?: number): string;
}

interface NoticesBlock {
  claimedSnapshot(): Map<string, { title: string; memberId: string }>;
  notifySlotFilled(before: Map<string, unknown>): void;
  notifyQueueLow(text: string): void;
  notifyBoardEvents(centerView: Rpc): void;
}

const { createMirror } = (await import(mirrorUrl)) as {
  createMirror: (shared: Rpc) => MirrorBlock;
};
const { createNotices } = (await import(noticesUrl)) as {
  createNotices: (shared: Rpc) => NoticesBlock;
};

const GROUPS_COMMAND_EVENT = 'groups/command';
const NOTICE_EVENT = 'dispatch/notice';
const DAY_MS = 24 * 60 * 60_000;
const BASE_NOW = 1_700_000_000_000;

/** 镜像块和通知块装在最小的一套 shared 上：发出的事件都记下来，任务中心那份状态用假的。 */
function makeHarness() {
  const emitted: { event: string; payload: Rpc }[] = [];
  const claimed = new Map<string, { title: string; memberId: string }>();
  const dispatchRecords: Rpc[] = [];
  const shared: Rpc = {
    ctx: {
      emit(event: string, payload: Rpc): void {
        emitted.push({ event, payload });
      },
    },
    GROUPS_COMMAND_EVENT,
    DISPATCH_NOTICE_EVENT: NOTICE_EVENT,
    PLUGIN_ID: 'dispatch',
    DISPATCHER_ACTOR: { role: 'dispatcher' },
    centerMirror: new Map(),
    state: { dispatchRecords },
    memberLabel: (memberId: string) => memberId,
    sessions: { rememberCenterSession: () => undefined },
    centerOf: () => ({
      view: () => ({
        tasks: [...claimed].map(([id, row]) => ({
          id,
          status: 'claimed',
          title: row.title,
          claim: { memberId: row.memberId },
        })),
      }),
    }),
  };
  const mirror = createMirror(shared);
  const notices = createNotices(shared);
  shared['mirror'] = mirror;
  shared['notices'] = notices;

  /** 登记一次派活方：走镜像块真登记镜像的那条路。 */
  function dispatchWithRequester(conversationId: string, taskId: string, sessionId: string): void {
    const center = {
      claim: () => ({ ok: true, task: { id: taskId, title: '先派的活' } }),
      startBySelf: () => ({ ok: true, task: { id: taskId, title: '先派的活' } }),
    };
    mirror.attachToCenter(
      center,
      { title: '先派的活', requesterConversationId: conversationId },
      taskId,
      sessionId,
      'marvis',
      '先派的活',
    );
  }

  return {
    mirror,
    notices,
    claimed,
    dispatchRecords,
    dispatchWithRequester,
    emitted,
    /** 发进对话的消息。 */
    messages() {
      return emitted.filter(
        (item) => item.event === GROUPS_COMMAND_EVENT && item.payload['op'] === 'message',
      );
    },
    /** 某种通知发了几条。 */
    noticesOfKind(kind: string) {
      return emitted.filter((item) => item.event === NOTICE_EVENT && item.payload['kind'] === kind);
    },
  };
}

describe('不带任务编号的派活通知：退到最近 24 小时派过活的那段对话', () => {
  it('空位补位查不到那件的派活方：发给最近派过活的那段对话，不再单发一条通知', () => {
    const h = makeHarness();
    h.dispatchWithRequester('conv-main-1', 't-earlier', 'm-earlier');
    h.claimed.set('t-slot-new', { title: '把队列补上', memberId: 'marvis' });

    h.notices.notifySlotFilled(new Map());

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toMatchObject({
      op: 'message',
      sessionId: 'conv-main-1',
      memberId: 'app',
      text: '空位补位：marvis接下了「把队列补上」',
    });
    expect(h.noticesOfKind('slot_filled')).toHaveLength(0);
  });

  it('队列见底：发给最近派过活的那段对话，不再单发一条通知', () => {
    const h = makeHarness();
    h.dispatchWithRequester('conv-main-1', 't-earlier', 'm-earlier');

    h.notices.notifyQueueLow('队列见底：空 2 个位，能派 0 件，卡在：没有排着的活');

    const messages = h.messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.payload).toMatchObject({
      op: 'message',
      sessionId: 'conv-main-1',
      memberId: 'app',
      text: '队列见底：空 2 个位，能派 0 件，卡在：没有排着的活',
    });
    expect(h.noticesOfKind('queue_low')).toHaveLength(0);
  });

  it('没派过活：不发消息、不报错', () => {
    const h = makeHarness();
    h.claimed.set('t-slot-new', { title: '把队列补上', memberId: 'marvis' });

    expect(() => {
      h.notices.notifySlotFilled(new Map());
      h.notices.notifyQueueLow('队列见底：空 2 个位，能派 0 件');
    }).not.toThrow();

    expect(h.messages()).toEqual([]);
  });

  it('正好 24 小时的还算最近派活方，超过 24 小时的不发也不报错', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(BASE_NOW);
    try {
      const h = makeHarness();
      h.dispatchWithRequester('conv-main-1', 't-earlier', 'm-earlier');
      h.claimed.set('t-slot-new', { title: '把队列补上', memberId: 'marvis' });

      nowSpy.mockReturnValue(BASE_NOW + DAY_MS);
      h.notices.notifyQueueLow('队列见底：空 2 个位，能派 0 件');
      expect(h.messages().map((item) => item.payload['sessionId'])).toEqual(['conv-main-1']);

      h.emitted.length = 0;
      nowSpy.mockReturnValue(BASE_NOW + DAY_MS + 1);
      expect(() => {
        h.notices.notifySlotFilled(new Map());
        h.notices.notifyQueueLow('队列见底：空 2 个位，能派 0 件');
      }).not.toThrow();
      expect(h.messages()).toEqual([]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('带任务编号的通知照旧只发给那件的派活方，不退到最近的对话', () => {
    const h = makeHarness();
    h.dispatchWithRequester('conv-main-1', 't-earlier', 'm-earlier');
    h.dispatchRecords.push({ taskId: 't-board', requesterConversationId: 'conv-owner-2' });

    h.notices.notifyBoardEvents({
      events: [
        { taskId: 't-board', kind: 'lost', at: 2_000, text: '5 分钟没动静' },
        { taskId: 't-unknown', kind: 'lost', at: 3_000, text: '没人派的活也没动静' },
      ],
      tasks: [
        { id: 't-board', title: '另一件' },
        { id: 't-unknown', title: '没人派的活' },
      ],
    });

    expect(h.messages().map((item) => item.payload['sessionId'])).toEqual(['conv-owner-2']);
    expect(h.messages()[0]!.payload['text']).toBe('「另一件」失联了：5 分钟没动静');
    // 查不到派活方的带编号通知照旧发一条通知，不改发到最近的对话。
    expect(h.noticesOfKind('center_lost').map((item) => item.payload['taskId'])).toEqual([
      't-unknown',
    ]);
  });

  it('镜像里那件没记派活方，照派活记录发给真正的派活方', () => {
    const h = makeHarness();
    // 先挂一条 t1 的镜像，派活方是空串；真正的派活方只在派活记录里。
    h.dispatchWithRequester('', 't1', 'm-t1');
    h.dispatchRecords.push({ taskId: 't1', requesterConversationId: 'conv-correct' });

    h.notices.notifyBoardEvents({
      events: [{ taskId: 't1', kind: 'lost', at: 100, text: '没动静' }],
      tasks: [{ id: 't1', title: '这件' }],
    });

    expect(h.messages().map((item) => item.payload['sessionId'])).toEqual(['conv-correct']);
    expect(h.messages()[0]!.payload['text']).toBe('「这件」失联了：没动静');
    expect(h.noticesOfKind('center_lost')).toHaveLength(0);
  });

  it('同一任务两条都缺 at 的失联事件各发一条，不被去重成一条', () => {
    const h = makeHarness();
    h.notices.notifyBoardEvents({
      events: [
        { taskId: 't-no-at', kind: 'lost', text: '第一条' },
        { taskId: 't-no-at', kind: 'lost', text: '第二条' },
      ],
      tasks: [{ id: 't-no-at', title: '没时间那件' }],
    });

    const notices = h.noticesOfKind('center_lost');
    expect(notices).toHaveLength(2);
    expect(notices.map((item) => item.payload['message'])).toEqual([
      '「没时间那件」失联了：第一条',
      '「没时间那件」失联了：第二条',
    ]);
  });
});
