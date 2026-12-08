/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { describe, expect, it } from 'vitest';

const corePromise = import('../../plugins/member-marvis/index.mjs');

interface Round {
  /** 最后一条正文：驱动 getReply 给的就是它，这轮常是思考段。 */
  reply: string;
  /** 最后一张卡片里 Marvis 说过的全部正文，按顺序；不给就只有 reply 一条。 */
  bodies?: string[];
  /** 这一轮留在 Marvis 上等确认的卡；给了会话就留在跑，下一轮接着用同一个会话。 */
  cards?: any[];
}

interface Event {
  event: string;
  payload: any;
}

/** 只按给定正文回话的 Marvis 驱动：真驱动给全部正文，假驱动给不了时退回最后一条。 */
function makeService(rounds: Round[], settings: any = { values: {} }) {
  return corePromise.then((coreModule) => {
    const events: Event[] = [];
    let cursor = 0;
    let lastIndex = 0;
    const roundOf = (index: number): Round => rounds[Math.min(index, rounds.length - 1)]!;
    const driver = {
      connect: () => Promise.resolve({ action: 'reuse', launched: false }),
      createConversation: () => Promise.resolve({ sessionId: 'conv_1' }),
      listConversations: () => Promise.resolve([{ sessionId: 'conv_1', status: 'completed' }]),
      getReply: () => {
        lastIndex = Math.min(cursor, rounds.length - 1);
        cursor += 1;
        return Promise.resolve(roundOf(lastIndex).reply);
      },
      listReplyBodies: () => {
        const round = roundOf(lastIndex);
        return Promise.resolve(round.bodies ?? [round.reply]);
      },
      stop: () => Promise.resolve({ stopped: true }),
      listPendingCards: () => Promise.resolve(roundOf(lastIndex).cards ?? []),
      clickCard: () => Promise.resolve({ ok: true }),
    };
    const service = (coreModule.createMarvisService as any)({
      driver,
      settings,
      emit(event: string, payload: any) {
        events.push({ event, payload });
      },
      pollMs: 0,
      pollAttempts: 2,
    });
    return { events, driver, service };
  });
}

async function promptOnce(service: any, sessionId: string, text = '整理交接记录') {
  await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId, taskId: 't1' });
  return service.handleAcpCommand({
    op: 'prompt',
    memberId: 'marvis',
    sessionId,
    taskId: 't1',
    text,
  });
}

function handbackText(events: Event[]) {
  return events.filter((item) => item.event === 'member/update').at(-1)?.payload.text;
}

describe('Marvis 交回取带「状态：」行的那条正文', () => {
  it('最后一条是思考段时，取前面带状态行的那条正文', async () => {
    const thinking = '8 张截图都在，现在派 file-agent 写 md 文档，写完再回头对一遍编号。';
    const handback = '状态：做完\n提交号：9506718\n改了：docs/交接/t545.md';
    const { events, service } = await makeService([
      { reply: thinking, bodies: [handback, thinking] },
    ]);
    const answer = await promptOnce(service, 'm1');
    expect(handbackText(events)).toBe(handback);
    expect(answer.handback).toBe(handback);
    // 原文照旧留着，交回只换成带状态行的那条
    expect(answer.reply).toBe(thinking);
    expect(events.filter((item) => item.event === 'member/update').at(-1)?.payload.rawText).toBe(
      thinking,
    );
  });

  it('一条都没有状态行时回固定说明，带上最后一条正文前 2000 字，不把思考段当交回', async () => {
    const thinking = '先看仓库结构。'.repeat(300);
    const { events, service } = await makeService([{ reply: thinking }]);
    const answer = await promptOnce(service, 'm2');
    const text = handbackText(events);
    expect(typeof text).toBe('string');
    expect(text.startsWith('没写状态行')).toBe(true);
    expect(text).toContain(thinking.slice(0, 2000));
    expect(text).not.toContain(thinking.slice(0, 2001));
    expect(text).not.toBe(thinking);
    expect(answer.handback).toBe(text);
    expect(answer.reply).toBe(thinking);
  });

  it('整张卡片只有一条正文且带状态行时，交回就是它', async () => {
    const handback = '状态：没做完：等浏览器开\n卡在：Chrome 没开';
    const { events, service } = await makeService([{ reply: handback }]);
    const answer = await promptOnce(service, 'm3');
    expect(handbackText(events)).toBe(handback);
    expect(answer.handback).toBe(handback);
  });

  it('同会话第二轮没写状态行时回固定说明，不拿第一轮的状态行顶', async () => {
    const first = '状态：第一轮做完\n提交号：aaa1111';
    const second = '这轮只跑了一遍测试，还没写交回。';
    const { events, service } = await makeService(
      [
        // 第一轮留一张待批卡：会话不结束，第二轮还是同一个会话。
        { reply: first, cards: [{ cardId: 'ask-1', text: '这条改动要现在执行吗？' }] },
        { reply: second },
      ],
      { values: { 'autoConfirm.marvis': false } },
    );
    await service.handleAcpCommand({
      op: 'start',
      memberId: 'marvis',
      sessionId: 'm5',
      taskId: 't1',
    });
    const roundOne = await service.handleAcpCommand({
      op: 'prompt',
      memberId: 'marvis',
      sessionId: 'm5',
      taskId: 't1',
      text: '第一轮',
    });
    expect(roundOne.handback).toBe(first);
    const roundTwo = await service.handleAcpCommand({
      op: 'prompt',
      memberId: 'marvis',
      sessionId: 'm5',
      taskId: 't1',
      text: '第二轮',
    });
    const text = handbackText(events);
    expect(typeof text).toBe('string');
    expect(text.startsWith('没写状态行')).toBe(true);
    expect(text).toContain(second);
    expect(text).not.toContain('第一轮做完');
    expect(roundTwo.handback).toBe(text);
    expect(roundTwo.reply).toBe(second);
  });

  it('状态行在更早的一条正文里时也取它，不取后面的思考段', async () => {
    const handback = '状态：做完\n提交号：abc1234';
    const plan = '下一步：补单测、跑验收。';
    const thinking = '单测跑过了，再核一遍数字。';
    const { events, service } = await makeService([
      { reply: thinking, bodies: [handback, plan, thinking] },
    ]);
    const answer = await promptOnce(service, 'm4');
    expect(handbackText(events)).toBe(handback);
    expect(answer.handback).toBe(handback);
  });
});
