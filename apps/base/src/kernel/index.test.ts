import { describe, expect, it, vi } from 'vitest';
import { createKernel } from './index';

declare module '@deepseek-ai/cordis' {
  interface Events {
    probe(): void;
  }
}

describe('createKernel', () => {
  it('建出 Cordis 根上下文，dispose 后效果账本归零', async () => {
    const kernel = await createKernel();
    expect(kernel.ctx.fiber.getEffects()).toEqual([]);

    const disposed = vi.fn();
    kernel.ctx.effect(() => disposed, 'probe');
    expect(kernel.ctx.fiber.getEffects()).toEqual([{ label: 'probe', children: [] }]);

    await kernel.dispose();

    expect(disposed).toHaveBeenCalledTimes(1);
    expect(kernel.ctx.fiber.getEffects()).toEqual([]);
  });

  it('事件监听器随内核卸载一起释放', async () => {
    const kernel = await createKernel();
    const handler = vi.fn();
    kernel.ctx.on('probe', handler);
    kernel.ctx.emit('probe');
    expect(handler).toHaveBeenCalledTimes(1);

    await kernel.dispose();
    expect(kernel.ctx.fiber.getEffects()).toEqual([]);
  });

  it('dispose 重复调用不重复释放', async () => {
    const kernel = await createKernel();
    const disposed = vi.fn();
    kernel.ctx.effect(() => disposed, 'probe');

    await kernel.dispose();
    await kernel.dispose();

    expect(disposed).toHaveBeenCalledTimes(1);
  });
});
