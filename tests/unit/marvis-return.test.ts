/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { describe, expect, it } from 'vitest';

const corePromise = import('../../plugins/member-marvis/index.mjs');

type Any = any;

interface FakeState {
  status: string;
  reply: string;
}

/** 用注入时钟的假驱动；prompt 只走一轮，不真等，测试直接推动状态和时钟。 */
async function makeService(initialClock: number, state: FakeState) {
  const core = await corePromise;
  let service: Any = undefined as Any;
  let capturedSession: Any = undefined as Any;
  let clock = initialClock;
  const driver = {
    connect: () => Promise.resolve({ action: 'reuse', launched: false }),
    createConversation: () => Promise.resolve({ sessionId: 'conv_1' }),
    listConversations: () => Promise.resolve([{ sessionId: 'conv_1', status: state.status }]),
    getReply: () => {
      // 会话在 prompt 结束时会关掉；趁取回答时留下原对象，后面按真实 sentAt 再看状态。
      capturedSession = service.sessions.get('s1');
      return Promise.resolve(state.reply);
    },
    listReplyBodies: () => Promise.resolve([state.reply]),
    stop: () => Promise.resolve({ stopped: true }),
    listPendingCards: () => Promise.resolve([]),
    clickCard: () => Promise.resolve({ ok: true }),
    dispose: () => Promise.resolve(),
  };
  service = (core.createMarvisService as Any)({
    driver,
    settings: { values: {} },
    emit: () => undefined,
    sleep: () => Promise.resolve(),
    now: () => clock,
    pollMs: 0,
    pollAttempts: 0,
    autoConfirmMs: 1_000_000,
    watchMs: 0,
  });
  return {
    service,
    setStatus: (status: string) => {
      state.status = status;
    },
    setClock: (ms: number) => {
      clock = ms;
    },
    capturedSession: () => capturedSession,
  };
}

async function sendPrompt(service: Any) {
  await service.handleAcpCommand({
    op: 'start',
    memberId: 'marvis',
    sessionId: 's1',
    taskId: 't1',
  });
  return service.handleAcpCommand({
    op: 'prompt',
    memberId: 'marvis',
    sessionId: 's1',
    taskId: 't1',
    text: '整理交接记录',
  });
}

/** 把 prompt 留下的会话对象重新放进在跑表，用真实发出的时刻继续看侧栏状态。 */
function reviveSession(helper: Any) {
  const session = helper.capturedSession();
  expect(session).toBeTypeOf('object');
  session.status = 'running';
  helper.service.sessions.set('s1', session);
  return session;
}

describe('Marvis 交回和跑完判定', () => {
  it('没有状态行时带回最后一段原文前 2000 字，说明句不变', async () => {
    const longText = '原文'.repeat(1500);
    const helper = await makeService(10_000, { status: 'none', reply: longText });
    const answer = await sendPrompt(helper.service);
    expect(typeof answer.handback).toBe('string');
    expect(answer.handback.startsWith('没写状态行')).toBe(true);
    expect(answer.handback).toContain('最后一条正文前 2000 字：');
    expect(answer.handback).toContain(longText.slice(0, 2000));
    expect(answer.handback).not.toContain(longText.slice(0, 2001));
    expect(answer.reply).toBe(longText);
    await helper.service.dispose();
  });

  it('没看到在跑：刚发出 10 秒，连着 4 次空闲还不算跑完', async () => {
    const helper = await makeService(10_000, { status: 'none', reply: '状态：做完' });
    await sendPrompt(helper.service);
    const session = reviveSession(helper);
    expect(session.sentAt).toBe(10_000);
    for (let i = 0; i < 4; i += 1) {
      await helper.service.runAutoConfirm();
      expect(helper.service.sessions.has('s1')).toBe(true);
    }
    expect(session.idleChecks).toBe(4);
    await helper.service.dispose();
  });

  it('没看到在跑：过了 60 秒再空闲就算跑完', async () => {
    const helper = await makeService(10_000, { status: 'none', reply: '状态：做完' });
    await sendPrompt(helper.service);
    reviveSession(helper);
    for (let i = 0; i < 4; i += 1) await helper.service.runAutoConfirm();
    expect(helper.service.sessions.has('s1')).toBe(true);
    helper.setClock(70_001);
    await helper.service.runAutoConfirm();
    expect(helper.service.sessions.has('s1')).toBe(false);
    await helper.service.dispose();
  });

  it('看到过在跑：两次空闲就算跑完，不等 60 秒', async () => {
    const helper = await makeService(10_000, { status: 'none', reply: '状态：做完' });
    await sendPrompt(helper.service);
    reviveSession(helper);
    helper.setStatus('in_progress');
    await helper.service.runAutoConfirm();
    expect(helper.service.sessions.has('s1')).toBe(true);
    helper.setStatus('none');
    await helper.service.runAutoConfirm();
    expect(helper.service.sessions.has('s1')).toBe(true);
    await helper.service.runAutoConfirm();
    expect(helper.service.sessions.has('s1')).toBe(false);
    await helper.service.dispose();
  });
});
