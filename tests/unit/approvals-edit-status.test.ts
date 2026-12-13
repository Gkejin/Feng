/**
 * 覆盖：审批插件审批卡编辑状态门。批准、执行、拒绝、失效后的卡不能被编辑改回待批，也不能再执行；待批卡照常能改。
 */
import { describe, expect, it } from 'vitest';
import { computeCommandHash } from '../../plugins/approvals/binding.mjs';
import {
  approveCard,
  autoApprove,
  checkBeforeExecute,
  createApprovalState,
  editCard,
  enqueueCard,
  expireCard,
  rejectCard,
  withdrawCard,
} from '../../plugins/approvals/state.mjs';

const approvalsServer = (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

const card = {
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
  toolCallId: 't1',
};

type Payload = Record<string, unknown>;
interface ApprovalStateView {
  queue: Payload[];
}

async function startApprovals() {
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
  await approvalsServer.default(ctx);
  const stateOf = (sessionId: string) =>
    emitted
      .filter(
        (event) =>
          event.type === 'approvals/state' &&
          (event.payload['state'] as Payload)['sessionId'] === sessionId,
      )
      .at(-1)?.payload['state'] as ApprovalStateView | undefined;
  return {
    emitted,
    stateOf,
    command: (payload: Payload) => ctx.emit('approvals/command', payload),
  };
}

describe('审批卡编辑只待批生效', () => {
  it('批准并执行后，编辑、再批、再执行都不生效，决定只有两条', () => {
    const state = createApprovalState();
    enqueueCard(state, { ...card, approvalId: 'ap-exec' });

    expect(approveCard(state, 'ap-exec')?.status).toBe('approved');
    const request = { command: card.command, paths: card.paths, workCopy: card.workCopy };
    expect(checkBeforeExecute(state, 'ap-exec', request)?.allowed).toBe(true);
    expect(state.queue[0]?.status).toBe('executed');
    const frozen = { ...state.queue[0] };

    expect(editCard(state, 'ap-exec', { command: 'rm other.log', option: '改参数' })).toBeNull();
    expect(state.queue[0]).toMatchObject({
      status: 'executed',
      command: card.command,
      paths: card.paths,
    });
    expect(state.queue[0]?.edit).toBeUndefined();
    expect(state.queue[0]?.updatedAt).toBe(frozen.updatedAt);

    expect(approveCard(state, 'ap-exec', '再批一次')).toBeNull();
    expect(checkBeforeExecute(state, 'ap-exec', request)).toBeNull();
    expect(state.decisions).toHaveLength(2);
    expect(state.decisions).toEqual([
      { approvalId: 'ap-exec', allowed: true },
      { approvalId: 'ap-exec', allowed: true, reason: '哈希一致' },
    ]);
  });

  it('已拒绝、已失效的卡编辑不动', () => {
    const rejected = createApprovalState();
    enqueueCard(rejected, { ...card, approvalId: 'ap-rejected' });
    expect(rejectCard(rejected, 'ap-rejected', '不行')?.status).toBe('rejected');
    const rejectedBefore = { ...rejected.queue[0] };
    expect(
      editCard(rejected, 'ap-rejected', { command: 'rm other.log', option: '改参数' }),
    ).toBeNull();
    expect(rejected.queue[0]).toMatchObject({
      status: 'rejected',
      command: card.command,
      paths: card.paths,
    });
    expect(rejected.queue[0]?.edit).toBeUndefined();
    expect(rejected.queue[0]?.updatedAt).toBe(rejectedBefore.updatedAt);
    expect(approveCard(rejected, 'ap-rejected')).toBeNull();
    expect(
      checkBeforeExecute(rejected, 'ap-rejected', {
        command: card.command,
        paths: card.paths,
        workCopy: card.workCopy,
      }),
    ).toBeNull();

    const expired = createApprovalState();
    enqueueCard(expired, { ...card, approvalId: 'ap-expired' });
    expect(expireCard(expired, 'ap-expired', '成员退出')?.status).toBe('expired');
    const expiredBefore = { ...expired.queue[0] };
    expect(
      editCard(expired, 'ap-expired', { command: 'rm other.log', option: '改路径' }),
    ).toBeNull();
    expect(expired.queue[0]).toMatchObject({
      status: 'expired',
      command: card.command,
      paths: card.paths,
    });
    expect(expired.queue[0]?.edit).toBeUndefined();
    expect(expired.queue[0]?.updatedAt).toBe(expiredBefore.updatedAt);
    expect(approveCard(expired, 'ap-expired')).toBeNull();
  });

  it('已撤回的卡编辑不动', () => {
    const state = createApprovalState();
    enqueueCard(state, { ...card, approvalId: 'ap-withdrawn' });
    expect(withdrawCard(state, 'ap-withdrawn', '成员不再等了')?.status).toBe('withdrawn');
    const before = { ...state.queue[0] };
    expect(
      editCard(state, 'ap-withdrawn', { command: 'rm other.log', option: '改参数' }),
    ).toBeNull();
    expect(state.queue[0]).toMatchObject({
      status: 'withdrawn',
      command: card.command,
      paths: card.paths,
    });
    expect(state.queue[0]?.edit).toBeUndefined();
    expect(state.queue[0]?.updatedAt).toBe(before.updatedAt);
    expect(approveCard(state, 'ap-withdrawn')).toBeNull();
    expect(
      checkBeforeExecute(state, 'ap-withdrawn', {
        command: card.command,
        paths: card.paths,
        workCopy: card.workCopy,
      }),
    ).toBeNull();
  });

  it('待批的卡编辑照常写回并重新算哈希', () => {
    const state = createApprovalState();
    enqueueCard(state, { ...card, approvalId: 'ap-edit' });
    const nextCommand = 'rm new.log';
    const nextPaths = ['C:\\work\\new.log'];

    const edited = editCard(state, 'ap-edit', {
      command: nextCommand,
      paths: nextPaths,
      option: '改路径',
    });

    expect(edited).toMatchObject({
      approvalId: 'ap-edit',
      status: 'pending',
      command: nextCommand,
      paths: nextPaths,
      edit: { option: '改路径' },
    });
    expect(state.queue[0]).toEqual(edited);
    expect(state.queue[0]?.commandHash).toBe(
      computeCommandHash({ command: nextCommand, paths: nextPaths, workCopy: card.workCopy }),
    );
  });

  it('已批准未执行的卡编辑回待批，之后不再放行，要重新批准', () => {
    const state = createApprovalState();
    enqueueCard(state, { ...card, approvalId: 'ap-approved' });
    expect(approveCard(state, 'ap-approved')?.status).toBe('approved');

    const edited = editCard(state, 'ap-approved', {
      command: 'rm new.log',
      paths: ['C:\\work\\new.log'],
      option: '改参数',
    });

    expect(edited).toMatchObject({ approvalId: 'ap-approved', status: 'pending' });
    expect(state.queue[0]?.edit).toEqual({ option: '改参数' });
    expect(
      checkBeforeExecute(state, 'ap-approved', {
        command: card.command,
        paths: card.paths,
        workCopy: card.workCopy,
      }),
    ).toBeNull();
    expect(approveCard(state, 'ap-approved', '重批')?.status).toBe('approved');
    expect(
      checkBeforeExecute(state, 'ap-approved', {
        command: 'rm new.log',
        paths: ['C:\\work\\new.log'],
        workCopy: card.workCopy,
      })?.allowed,
    ).toBe(true);
  });

  it('自动放行未执行的卡编辑回待批，之后不再放行', () => {
    const state = createApprovalState();
    autoApprove(state, {
      ...card,
      approvalId: 'ap-auto',
      readOnly: true,
      reversible: true,
      clearScope: true,
    });
    expect(state.queue[0]?.status).toBe('auto');

    const edited = editCard(state, 'ap-auto', {
      command: 'rm new.log',
      paths: ['C:\\work\\new.log'],
      option: '改路径',
    });

    expect(edited).toMatchObject({ approvalId: 'ap-auto', status: 'pending' });
    expect(
      checkBeforeExecute(state, 'ap-auto', {
        command: card.command,
        paths: card.paths,
        workCopy: card.workCopy,
      }),
    ).toBeNull();
  });

  it('服务端对已执行卡的编辑回原因，不发命令审计也不改状态', async () => {
    const server = await startApprovals();
    const session = 'c1~claude';
    server.command({ op: 'enqueue', sessionId: session, card: { ...card, approvalId: 'ap-done' } });
    server.command({ op: 'approve', sessionId: session, approvalId: 'ap-done' });
    server.command({
      op: 'execute',
      sessionId: session,
      approvalId: 'ap-done',
      command: card.command,
      paths: card.paths,
      workCopy: card.workCopy,
    });

    server.command({
      op: 'edit',
      sessionId: session,
      approvalId: 'ap-done',
      patch: { command: 'rm other.log', option: '改参数' },
    });

    const notice = server.emitted
      .filter((event) => event.type === 'approvals/notice')
      .at(-1)?.payload;
    expect(notice).toMatchObject({
      message: '这张卡已经处理过，不能再改',
      category: 'approval',
    });
    const latest = server.stateOf(session);
    expect(latest?.queue[0]).toMatchObject({
      approvalId: 'ap-done',
      status: 'executed',
      command: card.command,
      paths: card.paths,
    });
    expect(
      server.emitted.filter(
        (event) =>
          event.type === 'audit/entry' &&
          event.payload['kind'] === 'command' &&
          event.payload['approvalId'] === 'ap-done',
      ),
    ).toHaveLength(1);
  });

  it('服务端待批卡编辑照常生效', async () => {
    const server = await startApprovals();
    const session = 'c1~claude';
    server.command({ op: 'enqueue', sessionId: session, card: { ...card, approvalId: 'ap-wait' } });

    server.command({
      op: 'edit',
      sessionId: session,
      approvalId: 'ap-wait',
      patch: { command: 'rm new.log', paths: ['C:\\work\\new.log'], option: '改路径' },
    });

    const latest = server.stateOf(session);
    expect(latest?.queue[0]).toMatchObject({
      approvalId: 'ap-wait',
      status: 'pending',
      command: 'rm new.log',
      paths: ['C:\\work\\new.log'],
      edit: { option: '改路径' },
    });
    expect(
      server.emitted.some(
        (event) =>
          event.type === 'audit/entry' &&
          event.payload['approvalId'] === 'ap-wait' &&
          event.payload['kind'] === 'command' &&
          (event.payload['payload'] as Payload | undefined)?.['edited'] === true,
      ),
    ).toBe(true);
  });
});
