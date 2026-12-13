/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { describe, expect, it } from 'vitest';

const corePromise = import('../../plugins/member-marvis/index.mjs');

interface Event {
  event: string;
  payload: any;
}

/** 连得上、建得了对话，但取回答时抛错：模拟这一轮 Marvis 没开或连不上。 */
function makeService(values: Record<string, unknown> = {}) {
  return corePromise.then((coreModule) => {
    const events: Event[] = [];
    const driver = {
      connect: () => Promise.resolve({ action: 'reuse', launched: false }),
      createConversation: () => Promise.resolve({ sessionId: 'conv_1' }),
      listConversations: () => Promise.resolve([{ sessionId: 'conv_1', status: 'completed' }]),
      getReply: () => Promise.reject(new Error('Marvis 界面连不上')),
      stop: () => Promise.resolve({ stopped: true }),
      listPendingCards: () => Promise.resolve([]),
      clickCard: () => Promise.resolve({ ok: true }),
      dispose: () => Promise.resolve(),
    };
    const service = (coreModule.createMarvisService as any)({
      driver,
      settings: { values: { 'concurrency.marvis': 1, ...values } },
      emit(event: string, payload: any) {
        events.push({ event, payload });
      },
      pollMs: 0,
      pollAttempts: 2,
    });
    return { events, driver, service };
  });
}

function stateFrames(events: Event[], sessionId: string) {
  return events.filter(
    (item) => item.event === 'acp/state' && item.payload.sessionId === sessionId,
  );
}

function promptRound(service: any, sessionId: string) {
  return service.handleAcpCommand({
    op: 'prompt',
    memberId: 'marvis',
    sessionId,
    taskId: 't1',
    text: '整理交接记录',
  });
}

describe('member-marvis 一轮出错时收口', () => {
  it('prompt 抛错后会话变 closed、在跑数减一、派活收到 closed 帧，原因照旧抛回', async () => {
    const { events, service } = await makeService();
    try {
      await service.handleAcpCommand({
        op: 'start',
        memberId: 'marvis',
        sessionId: 'm1',
        taskId: 't1',
      });
      expect(service.activeCount()).toBe(1);

      await expect(promptRound(service, 'm1')).rejects.toThrow('Marvis 界面连不上');

      // 会话置 closed 并从在跑表里去掉，在跑数跟着减一。
      expect(service.sessions.has('m1')).toBe(false);
      expect(service.activeCount()).toBe(0);
      // 派活收到这条会话的 closed 帧，不会一直当它还挂着。
      const frames = stateFrames(events, 'm1');
      expect(frames.length).toBeGreaterThan(0);
      expect(frames.at(-1)?.payload.status).toBe('closed');
    } finally {
      await service.dispose();
    }
  });

  it('收口后名额空出来：上限 1 时还能再派一条', async () => {
    const { service } = await makeService();
    try {
      await service.handleAcpCommand({
        op: 'start',
        memberId: 'marvis',
        sessionId: 'm1',
        taskId: 't1',
      });
      await expect(
        service.handleAcpCommand({
          op: 'start',
          memberId: 'marvis',
          sessionId: 'm2',
          taskId: 't2',
        }),
      ).rejects.toThrow('已经有 1 个对话在跑');

      await expect(promptRound(service, 'm1')).rejects.toThrow('Marvis 界面连不上');

      const started = await service.handleAcpCommand({
        op: 'start',
        memberId: 'marvis',
        sessionId: 'm2',
        taskId: 't2',
      });
      expect(started.ok).toBe(true);
      expect(service.sessions.has('m2')).toBe(true);
      expect(service.activeCount()).toBe(1);
    } finally {
      await service.dispose();
    }
  });
});
