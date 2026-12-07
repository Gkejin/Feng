/**
 * 审批卡记下谁批的：用户批、用户拒写「你」，管家代批写「管家」，只读自动放行写「自动放行」；
 * 撤回、失效的不写；落盘重启读回来还在。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createApprovalsStore, openStore, type Store } from '../../packages/store/src/index';

interface Card {
  approvalId: string;
  status: string;
  decidedBy?: string;
}

interface ApprovalSession {
  queue: Card[];
}

const state = (await import('../../plugins/approvals/state.mjs')) as unknown as {
  approveCard: (
    session: ApprovalSession,
    id: string,
    reason?: string,
    approver?: string,
  ) => Card | null;
  rejectCard: (
    session: ApprovalSession,
    id: string,
    reason?: string,
    approver?: string,
  ) => Card | null;
  autoApprove: (session: ApprovalSession, input: unknown) => Card;
  enqueueCard: (session: ApprovalSession, input: unknown) => { card: Card; merged: boolean };
  withdrawCard: (session: ApprovalSession, id: string, reason?: string) => Card | null;
  expireCard: (session: ApprovalSession, id: string, reason?: string) => Card | null;
  createApprovalState: (sessionId?: string) => ApprovalSession;
  viewState: (session: ApprovalSession) => { queue: Card[] };
};

const approvalsServer = (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

const baseCard = {
  taskId: 'c1',
  command: 'rm old.log',
  paths: ['C:\\work\\old.log'],
  workCopy: 'C:\\work',
  reversible: false,
  why: '成员要删除 old.log',
  ifNot: '不批准就不做这一步。',
  alternative: '先不批准，在理由里写下你想要的做法。',
  category: 'delete',
  merge: false,
  memberId: 'claude',
  conversationId: 'c1',
  title: '删除 old.log',
  toolKind: 'delete',
};

type Payload = Record<string, unknown>;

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

function pending(approvalId: string) {
  const session = state.createApprovalState('s1');
  const { card: queued } = state.enqueueCard(session, {
    ...baseCard,
    approvalId,
    id: approvalId,
  });
  return { session, queued };
}

describe('审批卡记下谁批的（纯状态）', () => {
  it('用户批：卡上写「你」，通过界面传上来的批准人照样记', () => {
    const byUser = pending('ap-user');
    expect(state.approveCard(byUser.session, 'ap-user')!.decidedBy).toBe('你');
    // 界面点批准时带「用户」，卡上也写「你」。
    const viaUi = pending('ap-ui');
    expect(state.approveCard(viaUi.session, 'ap-ui', '', '你')!.decidedBy).toBe('你');
  });

  it('用户拒：卡上写「你」', () => {
    const { session } = pending('ap-reject');
    expect(state.rejectCard(session, 'ap-reject', '不行')!.decidedBy).toBe('你');
  });

  it('管家代批：卡上写「管家」', () => {
    const { session } = pending('ap-butler');
    expect(state.approveCard(session, 'ap-butler', '', '管家')!.decidedBy).toBe('管家');
  });

  it('自动放行：卡上写「自动放行」', () => {
    const session = state.createApprovalState('s1');
    const auto = state.autoApprove(session, {
      ...baseCard,
      approvalId: 'ap-auto',
      id: 'ap-auto',
      readOnly: true,
    });
    expect(auto.status).toBe('auto');
    expect(auto.decidedBy).toBe('自动放行');
    expect(state.viewState(session).queue[0]!.decidedBy).toBe('自动放行');
  });

  it('撤回、失效不写', () => {
    const withdrawn = pending('ap-withdraw');
    expect(state.withdrawCard(withdrawn.session, 'ap-withdraw', '成员不等了')!.decidedBy).toBe(
      undefined,
    );
    const expired = pending('ap-expire');
    expect(state.expireCard(expired.session, 'ap-expire', '成员退出了')!.decidedBy).toBe(undefined);
    // 已经批过的卡不会再被撤回、失效（closePending 只动待批的），记下的批准人也就留着。
    const decided = pending('ap-then-close');
    state.approveCard(decided.session, 'ap-then-close', '', '管家');
    expect(state.withdrawCard(decided.session, 'ap-then-close')).toBe(null);
    expect(state.viewState(decided.session).queue[0]!.decidedBy).toBe('管家');
  });
});

describe('审批服务：界面传批准人', () => {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const ctx = {
    on(event: string, listener: (payload: Payload) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Payload) {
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

  function send(payload: Payload) {
    for (const listener of [...(listeners.get('approvals/command') ?? [])]) {
      listener(payload);
    }
  }

  function cardsOf(sessionId: string): Payload[] {
    const latest = [...emitted]
      .reverse()
      .find(
        (entry) =>
          entry.type === 'approvals/state' &&
          (entry.payload['state'] as Payload)['sessionId'] === sessionId,
      );
    return ((latest?.payload['state'] as Payload)?.['queue'] as Payload[]) ?? [];
  }

  it('界面点批准、管家代批、自动放行各自写对，落盘重启读回来还在', async () => {
    await approvalsServer.default(ctx);
    const sessionId = 's1';
    send({ sessionId, op: 'enqueue', card: { ...baseCard, approvalId: 'ap-ui', id: 'ap-ui' } });
    send({
      sessionId,
      op: 'enqueue',
      card: { ...baseCard, approvalId: 'ap-butler', id: 'ap-butler' },
    });
    send({
      sessionId,
      op: 'enqueue',
      card: {
        ...baseCard,
        approvalId: 'ap-auto',
        id: 'ap-auto',
        readOnly: true,
        reversible: true,
        clearScope: true,
      },
    });
    send({ sessionId, op: 'approve', approvalId: 'ap-ui', decidedBy: '你' });
    send({ sessionId, op: 'approve', approvalId: 'ap-butler', approver: '管家' });

    const byId = new Map(cardsOf(sessionId).map((entry) => [entry['approvalId'] as string, entry]));
    expect(byId.get('ap-ui')?.['decidedBy']).toBe('你');
    expect(byId.get('ap-butler')?.['decidedBy']).toBe('管家');
    expect(byId.get('ap-auto')?.['decidedBy']).toBe('自动放行');

    // 落盘：换个库重新装一遍，定下的卡读回来批准人还在。
    const dir = mkdtempSync(join(tmpdir(), 'approvals-decided-by-'));
    dirs.push(dir);
    const store = openStore(join(dir, 'settings.db'), migrationsDir);
    opened.push(store);
    const persistence = createApprovalsStore(store);
    for (const card of cardsOf(sessionId)) {
      persistence.putCard(sessionId, card);
    }
    const restoredListeners = new Map<string, Set<(payload: Payload) => void>>();
    const restoredEmitted: { type: string; payload: Payload }[] = [];
    const restoredCtx = {
      'approvals:store': persistence,
      on(event: string, listener: (payload: Payload) => void) {
        const set = restoredListeners.get(event) ?? new Set();
        set.add(listener);
        restoredListeners.set(event, set);
        return () => set.delete(listener);
      },
      emit(event: string, payload: Payload) {
        restoredEmitted.push({ type: event, payload });
        for (const listener of [...(restoredListeners.get(event) ?? [])]) {
          listener(payload);
        }
      },
      effect(callback: () => (() => void) | void) {
        const dispose = callback();
        return typeof dispose === 'function' ? dispose : () => undefined;
      },
    };
    await approvalsServer.default(restoredCtx);
    for (const listener of [...(restoredListeners.get('approvals/command') ?? [])]) {
      listener({ sessionId, op: 'snapshot' });
    }
    const restored = new Map(
      (
        (
          [...restoredEmitted]
            .reverse()
            .find(
              (entry) =>
                entry.type === 'approvals/state' &&
                (entry.payload['state'] as Payload)['sessionId'] === sessionId,
            )?.payload['state'] as Payload
        )?.['queue'] as Payload[]
      ).map((entry) => [entry['approvalId'] as string, entry]),
    );
    expect(restored.get('ap-ui')?.['decidedBy']).toBe('你');
    expect(restored.get('ap-butler')?.['decidedBy']).toBe('管家');
    expect(restored.get('ap-auto')?.['decidedBy']).toBe('自动放行');
  });
});
