import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildHandshakeMessage, sendHandshake } from './handshake';
import { BASE_VERSION } from './version';

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(process, 'parentPort');
});

describe('握手消息', () => {
  it('token 只在给主进程的消息里', () => {
    expect(buildHandshakeMessage(52134, 'abc123')).toEqual({
      type: 'handshake',
      version: BASE_VERSION,
      port: 52134,
      token: 'abc123',
      startMode: 'normal',
      skippedPlugins: [],
      startModeReason: '',
      lastGoodAt: '',
    });
  });

  it('sendHandshake 只走 parentPort，不写 stdout', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const post = vi.fn();
    Object.defineProperty(process, 'parentPort', {
      value: { postMessage: post },
      configurable: true,
    });

    sendHandshake(52134, 'abc123');
    expect(write).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(buildHandshakeMessage(52134, 'abc123'));
  });
});
