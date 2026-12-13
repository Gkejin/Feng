// 队列见底提醒的接线：派活接线不再另建一份缺任务中心镜像的通知块，提醒交给本体传进来的 notifyQueueLow。
// 2026-12-09 端到端查出：另建的那份一调就抛「Cannot read properties of undefined (reading
// 'recentRequesterConversationOf')」，弹出的「任务中心派活出错」提示条盖住对话页的按钮。
import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';

const GB = 1024 ** 3;

function wire(notifyQueueLow?: (text: string) => void) {
  const logs: string[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const dispatcher = wireCenterDispatcher({
    ctx: {
      'worktrees:store': { getByTask: () => null, list: () => [] },
      on: () => () => undefined,
      emit: () => undefined,
      reflect: { get: (name: string) => (name === 'task-board:center' ? center : undefined) },
    },
    resources: { exec: { run: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }) } },
    dispatchRulesService: () => ({ get: () => ({ members: [{ memberId: 'm' }] }) }),
    runningCountsByMember: () => ({}),
    limitOf: () => 2,
    freemem: () => 64 * GB,
    labelOf: (memberId: string) => memberId,
    duty: () => ({}),
    resting: () => false,
    paused: () => false,
    emitAcp: () => undefined,
    emitWorktree: () => undefined,
    log: (text: string) => logs.push(text),
    ...(notifyQueueLow === undefined ? {} : { notifyQueueLow }),
  });
  return { dispatcher, logs };
}

describe('队列见底提醒的接线', () => {
  it('有空位却没有排着的活：提醒原样交给本体传进来的 notifyQueueLow', async () => {
    const notices: string[] = [];
    const { dispatcher } = wire((text) => notices.push(text));
    await dispatcher.tick();
    expect(notices).toEqual(['队列见底：空 2 个位，能派 0 件，卡在：没有排着的活']);
  });

  it('没传 notifyQueueLow：这一拍照常跑完，不抛错', async () => {
    const { dispatcher, logs } = wire();
    await expect(dispatcher.tick()).resolves.toBeUndefined();
    expect(logs.join('\n')).not.toContain('recentRequesterConversationOf');
  });
});
