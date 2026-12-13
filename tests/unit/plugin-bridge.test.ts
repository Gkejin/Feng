import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginBridge } from '../../apps/ui/src/bridge';
import type { BridgeReply } from '../../packages/contracts/src/index';

const SOURCE = { marker: 'iframe-content-window' };
const FRAME_ORIGIN = 'null'; // sandbox 帧发来的 event.origin 形态
const TARGET_ORIGIN = '*'; // 回包目标只能是 '*'，身份靠 nonce
const NONCE = 'nonce-123';
const REQUEST = { id: 'req-1', nonce: NONCE, method: 'ui.ready', params: { title: '示例面板' } };

function event(data: unknown, source: unknown = SOURCE, origin = FRAME_ORIGIN) {
  return { source, origin, data };
}

function harness(
  handler: (request: { method: string }) => unknown = () => ({ ok: 1 }),
  maxConcurrent = 2,
) {
  const sent: { reply: BridgeReply; targetOrigin: string }[] = [];
  const bridge = createPluginBridge({
    pluginId: 'sample-panel',
    contentWindow: SOURCE,
    handler,
    send: (reply, targetOrigin) => sent.push({ reply, targetOrigin }),
    nonce: NONCE,
    targetOrigin: TARGET_ORIGIN,
    timeoutMs: 100,
    maxConcurrent,
  });
  return { bridge, sent };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('宿主侧消息桥', () => {
  it('合法请求转发给白名单处理器，并用显式 origin 回包', async () => {
    const handler = vi.fn().mockReturnValue({ ok: 1 });
    const { bridge, sent } = harness(handler);
    await bridge.receive(event(REQUEST));
    expect(handler).toHaveBeenCalledWith(REQUEST);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.reply).toMatchObject({ id: 'req-1', ok: true, data: { ok: 1 } });
    expect(sent[0]?.targetOrigin).toBe(TARGET_ORIGIN);
  });

  it.each([
    ['伪造的 source', event(REQUEST, { marker: 'attacker' })],
    ['错的 origin', event(REQUEST, SOURCE, 'plugin://another')],
    ['错的 nonce', event({ ...REQUEST, nonce: 'wrong' })],
    ['星号 origin', event(REQUEST, SOURCE, '*')],
  ])('%s 被拒且不调用处理器', async (_name, badEvent) => {
    const handler = vi.fn();
    const { bridge, sent } = harness(handler);
    await bridge.receive(badEvent);
    expect(handler).not.toHaveBeenCalled();
    expect(sent[0]?.reply.error?.code).toBe('bridge-untrusted-source');
  });

  it('超长消息与白名单外方法被拒', async () => {
    const handler = vi.fn();
    const { bridge, sent } = harness(handler);
    await bridge.receive(event({ ...REQUEST, params: { text: 'x'.repeat(70000) } }));
    await bridge.receive(event({ ...REQUEST, method: 'controlPlugin' }));
    expect(handler).not.toHaveBeenCalled();
    expect(sent.map((item) => item.reply.error?.code)).toEqual([
      'invalid-bridge-request',
      'invalid-bridge-request',
    ]);
  });

  it('处理器超时回 AppError 错误码，不悬挂请求', async () => {
    vi.useFakeTimers();
    const { bridge, sent } = harness(() => new Promise(() => undefined));
    const pending = bridge.receive(event(REQUEST));
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(sent[0]?.reply).toMatchObject({ id: 'req-1', ok: false });
    expect(sent[0]?.reply.error?.code).toBe('bridge-timeout');
  });

  it('并发超过上限直接回 bridge-busy', async () => {
    const { bridge, sent } = harness(() => new Promise(() => undefined), 1);
    const first = bridge.receive(event(REQUEST));
    await bridge.receive(event({ ...REQUEST, id: 'req-2' }));
    expect(sent.map((item) => item.reply.error?.code)).toEqual(['bridge-busy']);
    bridge.close();
    await first;
  });
});
