import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ShellCommand } from '../../apps/shell/src/base-events';
import { createKnowledgeForward } from '../../apps/shell/src/knowledge-ipc-forward';

const KB = 'C:/临时/知识';
const NOTE = 'C:/临时/知识/笔记.md';
const TIMED_OUT = '资料库这次等得太久，没等到结果';
const NOT_ENABLED = '资料库插件没开：在左栏的「插件中心」打开它';

function payloadOf(command: ShellCommand | undefined): Record<string, unknown> {
  return (command as unknown as { payload: Record<string, unknown> }).payload;
}

/**
 * send 只记命令、回一个空的插件列表，回执由 acceptEvent 过后送进来；
 * timeoutMs 不传就走 createKnowledgeForward 自己的默认等待。
 */
function harness(timeoutMs?: number) {
  const sent: ShellCommand[] = [];
  const forward = createKnowledgeForward((command) => {
    sent.push(command);
    return Promise.resolve({ plugins: [] });
  }, timeoutMs);
  const requestId = () => String(payloadOf(sent[0])['requestId']);
  return { forward, sent, requestId };
}

const receipt = (requestId: string, fields: Record<string, unknown>) => ({
  type: 'knowledge/state',
  pluginId: 'knowledge',
  requestId,
  ...fields,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('外壳等资料库回执等得比整次搜索预算长', () => {
  it('默认等待下，60 秒才到的回执照样收得到，拿回插件的结果', async () => {
    vi.useFakeTimers();
    const h = harness();
    const result0 = { passages: [{ path: NOTE, text: '按钮左对齐' }], semantic: { state: 'off' } };
    const done = h.forward.forward('passages', { directory: KB, question: '按钮怎么对齐' });
    // 插件里整次搜索的模型预算就是 60 秒：走到这里外壳还不能到点。
    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      h.forward.acceptEvent(receipt(h.requestId(), { op: 'passages', ok: true, result: result0 })),
    ).toBe(true);
    await expect(done).resolves.toEqual(result0);
  });

  it('旧的 30 秒到点不再先响：30 秒时回执还认领得到', async () => {
    vi.useFakeTimers();
    const h = harness();
    let outcome = 'pending';
    const done = h.forward.forward('recommend', { directory: KB, path: NOTE });
    done.then(
      () => {
        outcome = 'resolved';
      },
      () => {
        outcome = 'rejected';
      },
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(outcome).toBe('pending');
    const result0 = [{ path: NOTE, title: '笔记' }];
    expect(
      h.forward.acceptEvent(receipt(h.requestId(), { op: 'recommend', ok: true, result: result0 })),
    ).toBe(true);
    await expect(done).resolves.toEqual(result0);
  });

  it('等到 75 秒还没有回执时报搜得太久，不报插件没开', async () => {
    vi.useFakeTimers();
    const h = harness();
    let outcome = 'pending';
    const done = h.forward.forward('graph', { directory: KB });
    done.then(
      () => {
        outcome = 'resolved';
      },
      () => {
        outcome = 'rejected';
      },
    );
    await vi.advanceTimersByTimeAsync(74_999);
    expect(outcome).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toBe('rejected');
    const error = await done.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(TIMED_OUT);
    expect((error as Error).message).not.toContain('插件没开');
    expect((error as Error).message).not.toBe(NOT_ENABLED);
  });
});
