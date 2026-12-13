import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { watchParentPortForShutdown } from './parent-port-shutdown';

interface FakePort {
  emitter: EventEmitter;
  on: (event: 'message', listener: (messageEvent: { data: unknown }) => void) => void;
  off: (event: 'message', listener: (messageEvent: { data: unknown }) => void) => void;
}

function createFakePort(): FakePort {
  const emitter = new EventEmitter();
  return {
    emitter,
    on: (event, listener) => {
      emitter.on(event, listener);
    },
    off: (event, listener) => {
      emitter.off(event, listener);
    },
  };
}

describe('watchParentPortForShutdown', () => {
  it('收到关停消息触发优雅关闭', () => {
    const port = createFakePort();
    const onShutdown = vi.fn();
    watchParentPortForShutdown(port, onShutdown);
    port.emitter.emit('message', { data: { type: 'shutdown' } });
    expect(onShutdown).toHaveBeenCalledTimes(1);
  });

  it('其他消息不触发', () => {
    const port = createFakePort();
    const onShutdown = vi.fn();
    watchParentPortForShutdown(port, onShutdown);
    port.emitter.emit('message', { data: { type: 'ping' } });
    port.emitter.emit('message', { data: 'shutdown' });
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it('取消监听后不再触发', () => {
    const port = createFakePort();
    const onShutdown = vi.fn();
    const stop = watchParentPortForShutdown(port, onShutdown);
    stop();
    port.emitter.emit('message', { data: { type: 'shutdown' } });
    expect(onShutdown).not.toHaveBeenCalled();
  });
});
