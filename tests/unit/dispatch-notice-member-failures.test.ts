import { describe, expect, it } from 'vitest';

type Rpc = Record<string, unknown>;

const NOTICE_EVENT = 'dispatch/notice';
const GROUPS_COMMAND_EVENT = 'groups/command';
const noticesUrl = new URL('../../plugins/dispatch/server/notices.mjs', import.meta.url).href;

interface NoticesBlock {
  notifyMemberFailures(centerView: Rpc): void;
}

const { createNotices } = (await import(noticesUrl)) as {
  createNotices: (shared: Rpc) => NoticesBlock;
};

/** 通知块装在最小一套 shared 上：派活方查不到，失败都走 emitNotice 的 member_failed。 */
function makeHarness() {
  const emitted: { event: string; payload: Rpc }[] = [];
  const shared: Rpc = {
    ctx: {
      emit(event: string, payload: Rpc): void {
        emitted.push({ event, payload });
      },
    },
    DISPATCH_NOTICE_EVENT: NOTICE_EVENT,
    PLUGIN_ID: 'dispatch',
    state: { dispatchRecords: [], runningSessions: [] },
    centerMirror: new Map(),
    memberLabel: (memberId: string) => memberId,
    mirror: {
      requesterConversationOf: () => '',
      notifyRequester: (mirror: Rpc, text: string) => {
        emitted.push({
          event: GROUPS_COMMAND_EVENT,
          payload: {
            op: 'message',
            sessionId: mirror['requesterConversationId'],
            memberId: 'app',
            text,
          },
        });
      },
    },
    recordQuotaFailure: () => undefined,
  };
  const notices = createNotices(shared);
  return {
    notices,
    memberFailures() {
      return emitted.filter(
        (item) => item.event === NOTICE_EVENT && item.payload['kind'] === 'member_failed',
      );
    },
  };
}

function failure(message: string) {
  return { at: 2_000, memberId: 'marvis', kind: 'cannot_start', message, final: false };
}

describe('任务暂时不在广播里再回来，新增的失败照常推', () => {
  it('三帧：t1 一条失败 → t1 不在只有 t2 → t1 回来两条失败，第三帧推一条 member_failed', () => {
    const h = makeHarness();

    // 第一帧：头一回见 t1，1 条失败，只立基线不推。
    h.notices.notifyMemberFailures({
      tasks: [{ id: 't1', title: '第一件', failures: [failure('起不来')] }],
    });
    expect(h.memberFailures()).toHaveLength(0);

    // 第二帧：t1 不在广播里，只有 t2。
    h.notices.notifyMemberFailures({
      tasks: [{ id: 't2', title: '第二件', failures: [] }],
    });
    expect(h.memberFailures()).toHaveLength(0);

    // 第三帧：t1 回来，失败涨到 2 条，只推新多的那一条。
    h.notices.notifyMemberFailures({
      tasks: [{ id: 't1', title: '第一件', failures: [failure('起不来'), failure('又崩了')] }],
    });
    const pushed = h.memberFailures();
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.payload['taskId']).toBe('t1');
    expect(pushed[0]!.payload['message']).toContain('又崩了');
  });
});
