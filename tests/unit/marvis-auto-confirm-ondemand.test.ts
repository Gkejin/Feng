/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
import { afterEach, describe, expect, it, vi } from 'vitest';

const driverPromise = import('../../plugins/member-marvis/fake-driver.mjs');
const corePromise = import('../../plugins/member-marvis/index.mjs');

/** 定时查看的间隔：假定时器下按它推进时间。 */
const WATCH_MS = 1000;

async function harness(values: Record<string, unknown> = {}) {
  const [driverModule, coreModule] = await Promise.all([driverPromise, corePromise]);
  const driver = (driverModule.createFakeMarvisDriver as any)();
  const badges: boolean[] = [];
  driver.showBadge = (on: boolean) => {
    badges.push(on);
    return Promise.resolve(on);
  };
  const events: { event: string; payload: any }[] = [];
  const service = (coreModule.createMarvisService as any)({
    driver,
    settings: { values },
    emit(event: string, payload: any) {
      events.push({ event, payload });
    },
    autoConfirmMs: 500,
    watchMs: WATCH_MS,
    maxAutoRetries: 2,
    maxConnectRetries: 2,
  });
  return { driver, service, events, badges };
}

/** 派一件活：start 之后接上一个一直在跑的对话（跑完由测试自己收口）。 */
async function startTask(driver: any, service: any, sessionId: string) {
  await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId });
  const created = await driver.createConversation('干活');
  const conversation = driver.conversations.get(created.sessionId);
  conversation.cards = [];
  conversation.status = 'running';
  service.sessions.get(sessionId).conversationId = created.sessionId;
  return created.sessionId as string;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Marvis 自动确认按需开启', () => {
  it('空闲时不启动：不轮询、不查卡、不留定时器', async () => {
    vi.useFakeTimers();
    const { driver, service } = await harness();
    const peek = vi.spyOn(driver, 'peek');
    const list = vi.spyOn(driver, 'listPendingCards');
    try {
      await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
      expect(service.autoConfirmActive()).toBe(false);
      expect(peek).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await service.dispose();
    }
  });

  it('一件活：开始时开起来，结束时立刻停掉并摘掉小标', async () => {
    vi.useFakeTimers();
    const { driver, service, badges } = await harness();
    const peek = vi.spyOn(driver, 'peek');
    try {
      await startTask(driver, service, 'mine');
      expect(service.autoConfirmActive()).toBe(true);
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      expect(peek).toHaveBeenCalledTimes(1);
      expect(badges.at(-1)).toBe(true);

      await service.handleAcpCommand({ op: 'close', memberId: 'marvis', sessionId: 'mine' });
      expect(service.autoConfirmActive()).toBe(false);
      expect(badges.at(-1)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      const after = peek.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
      expect(peek.mock.calls.length).toBe(after);
    } finally {
      await service.dispose();
    }
  });

  it('多件并行：前面结束不停，最后一件结束才停', async () => {
    vi.useFakeTimers();
    const { driver, service, badges } = await harness();
    const peek = vi.spyOn(driver, 'peek');
    try {
      await startTask(driver, service, 'a');
      await startTask(driver, service, 'b');
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      expect(peek).toHaveBeenCalledTimes(1);

      await service.handleAcpCommand({ op: 'cancel', memberId: 'marvis', sessionId: 'a' });
      expect(service.autoConfirmActive()).toBe(true);
      expect(badges).not.toContain(false);
      const before = peek.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      expect(peek.mock.calls.length).toBe(before + 1);

      await service.handleAcpCommand({ op: 'cancel', memberId: 'marvis', sessionId: 'b' });
      expect(service.autoConfirmActive()).toBe(false);
      expect(badges.at(-1)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      const after = peek.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
      expect(peek.mock.calls.length).toBe(after);
    } finally {
      await service.dispose();
    }
  });

  it('派活失败：这一轮出错后也立刻停掉，不留定时器', async () => {
    vi.useFakeTimers();
    const { driver, service } = await harness();
    const peek = vi.spyOn(driver, 'peek');
    try {
      await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 'mine' });
      driver.createConversation = () => Promise.reject(new Error('Marvis 没开'));
      await expect(
        service.handleAcpCommand({
          op: 'prompt',
          memberId: 'marvis',
          sessionId: 'mine',
          text: '干活',
        }),
      ).rejects.toThrow('Marvis 没开');
      expect(service.autoConfirmActive()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
      expect(peek).not.toHaveBeenCalled();
    } finally {
      await service.dispose();
    }
  });

  it('插件停用：定时器和调试页面句柄全释放，之后不再轮询', async () => {
    vi.useFakeTimers();
    const { driver, service } = await harness();
    const peek = vi.spyOn(driver, 'peek');
    try {
      await startTask(driver, service, 'mine');
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      expect(peek).toHaveBeenCalledTimes(1);
      await service.dispose();
      expect(service.autoConfirmActive()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      const after = peek.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
      expect(peek.mock.calls.length).toBe(after);
      expect(driver.conversations.size).toBe(0);
    } finally {
      await service.dispose();
    }
  });

  it('Marvis 上线：没派活也开自动确认和查看定时器，下线后立刻停', async () => {
    vi.useFakeTimers();
    const { driver, service, badges } = await harness();
    driver.conversations.set('own', {
      sessionId: 'own',
      status: 'requires_action',
      prompt: '',
      reply: '',
      cards: [
        {
          cardId: 'online1',
          fingerprint: 'confirm|0|online1',
          type: 'confirm',
          text: '确认吗？',
          raw: '确认吗？',
          options: [],
        },
      ],
    });
    driver.peek = () =>
      Promise.resolve({
        activeId: 'other',
        focused: false,
        rows: [{ sessionId: 'own', status: 'requires_action' }],
      });
    const peek = vi.spyOn(driver, 'peek');
    try {
      await service.setMarvisOnline(true);
      expect(service.autoConfirmActive()).toBe(true);
      expect(service.autoConfirmHolderCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      // 先看侧栏，点完再复查一眼确认本人还看着原会话，共两次。
      expect(peek).toHaveBeenCalledTimes(2);
      expect(driver.clicks.map((item: { cardId: string }) => item.cardId)).toEqual(['online1']);
      expect(badges.at(-1)).toBe(true);

      await service.setMarvisOnline(false);
      expect(service.autoConfirmActive()).toBe(false);
      expect(service.autoConfirmHolderCount()).toBe(0);
      expect(badges.at(-1)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      const after = peek.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
      expect(peek.mock.calls.length).toBe(after);
    } finally {
      await service.dispose();
    }
  });

  it('设置关：Marvis 上线也不加在线持有者', async () => {
    vi.useFakeTimers();
    const { driver, service } = await harness({ 'autoConfirm.marvis': false });
    const peek = vi.spyOn(driver, 'peek');
    try {
      await service.setMarvisOnline(true);
      expect(service.autoConfirmActive()).toBe(false);
      expect(service.autoConfirmHolderCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
      expect(peek).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await service.dispose();
    }
  });

  it('上线又有派活：先来的在线持有者不被结束的活重复扣掉', async () => {
    vi.useFakeTimers();
    const { driver, service } = await harness();
    try {
      await service.setMarvisOnline(true);
      await startTask(driver, service, 'mine');
      expect(service.autoConfirmHolderCount()).toBe(2);
      await service.handleAcpCommand({ op: 'close', memberId: 'marvis', sessionId: 'mine' });
      expect(service.autoConfirmActive()).toBe(true);
      expect(service.autoConfirmHolderCount()).toBe(1);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      await service.setMarvisOnline(false);
      expect(service.autoConfirmActive()).toBe(false);
      expect(service.autoConfirmHolderCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await service.dispose();
    }
  });
});
