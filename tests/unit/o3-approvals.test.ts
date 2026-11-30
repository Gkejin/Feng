import { describe, expect, it } from 'vitest';
import { parseApprovalEvent } from '../../packages/contracts/src/index';

const { approveCard, createApprovalState, enqueueCard, expireCard } =
  await import('../../plugins/approvals/state.mjs');
const approvalsServer = (await import('../../plugins/approvals/server/index.mjs')) as unknown as {
  default: (ctx: unknown) => Promise<void>;
};

/** O3：成员进程退出时卡标成「已失效」；规则自动放行也发决定，右栏「最近定下的」看得到。 */

const memberCard = {
  taskId: 'c1',
  command: 'rm -rf build',
  paths: ['C:\\work\\copy\\build'],
  workCopy: 'C:\\work\\copy',
  reversible: false,
  why: 'Claude Code要删除：删除旧的构建目录',
  ifNot: '不批准就不做这一步。',
  alternative: '先不批准，在理由里写下你想要的做法。',
  category: 'delete',
  merge: false,
  memberId: 'claude',
  conversationId: 'c1',
  toolCallId: 'call-1',
  title: '删除旧的构建目录',
  toolKind: 'delete',
};

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

async function startServer(): Promise<{
  emitted: Emitted[];
  command(payload: Record<string, unknown>): void;
}> {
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
  await approvalsServer.default(ctx);
  return {
    emitted,
    command: (payload) => {
      ctx.emit('approvals/command', payload);
    },
  };
}

function latestQueue(emitted: readonly Emitted[]): { approvalId: string; status: string }[] {
  const latest = emitted.filter((event) => event.type === 'approvals/state').at(-1)?.payload;
  return (latest?.['state'] as { queue: { approvalId: string; status: string }[] }).queue;
}

describe('O3 卡片失效', () => {
  it('只有待批的卡能失效；已经定了的不动', () => {
    const state = createApprovalState('c1~claude');
    enqueueCard(state, { ...memberCard, approvalId: 'ap-1' });
    enqueueCard(state, { ...memberCard, approvalId: 'ap-2', toolCallId: 'call-2' });
    approveCard(state, 'ap-1');
    expect(expireCard(state, 'ap-1', '成员进程已退出')).toBeNull();
    expect(expireCard(state, 'ap-2', '成员进程已退出')).toMatchObject({
      status: 'expired',
      reason: '成员进程已退出',
    });
    expect(approveCard(state, 'ap-2')).toBeNull();
  });

  it('expire 命令：卡标成 expired 移出待批，审计记一条', async () => {
    const server = await startServer();
    server.command({
      op: 'enqueue',
      sessionId: 'c1~claude',
      card: { ...memberCard, approvalId: 'ap-1' },
    });
    server.command({
      op: 'expire',
      sessionId: 'c1~claude',
      approvalId: 'ap-1',
      reason: '成员进程已退出，这张卡没人等了',
    });
    expect(latestQueue(server.emitted).find((card) => card.approvalId === 'ap-1')?.status).toBe(
      'expired',
    );
    const audit = server.emitted.filter((event) => event.type === 'audit/entry').at(-1)?.payload;
    expect(audit).toMatchObject({
      approvalId: 'ap-1',
      kind: 'approval',
      payload: { status: 'expired', reason: '成员进程已退出，这张卡没人等了' },
    });
  });
});

describe('O3 自动放行也发决定', () => {
  it('只读、可撤、范围清楚的卡直接放行：发 approvals/decision（带 auto），队列里那张是 auto', async () => {
    const server = await startServer();
    server.command({
      op: 'enqueue',
      sessionId: 'c1~claude',
      card: {
        ...memberCard,
        approvalId: 'ap-read',
        toolCallId: 'call-read',
        category: 'acp-read',
        command: 'cat README.md',
        reversible: true,
        readOnly: true,
        clearScope: true,
      },
    });
    const decisions = server.emitted.filter((event) => event.type === 'approvals/decision');
    expect(decisions.map((event) => event.payload)).toEqual([
      {
        type: 'approvals/decision',
        pluginId: 'approvals',
        approvalId: 'ap-read',
        memberId: 'claude',
        sessionId: 'c1~claude',
        allowed: true,
        reason: '只读自动放行',
        auto: true,
      },
    ]);
    expect(latestQueue(server.emitted)).toEqual([
      expect.objectContaining({ approvalId: 'ap-read', status: 'auto' }),
    ]);
  });

  it('决定事件过契约时 auto 留着；人批的不带这一项', () => {
    const base = { type: 'approvals/decision', pluginId: 'approvals', approvalId: 'ap-1' };
    expect(parseApprovalEvent({ ...base, allowed: true, auto: true })).toMatchObject({
      auto: true,
    });
    expect(parseApprovalEvent({ ...base, allowed: true })).not.toHaveProperty('auto');
  });
});
