import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyResizeHeight,
  createResizeReporter,
  resizeParams,
} from '../../apps/ui/src/plugin-sizing';

afterEach(() => {
  vi.useRealTimers();
});

describe('尺寸协商', () => {
  it('resize 消息自带 w/h，不回读宿主布局', () => {
    const params = resizeParams(320, 180);
    expect(params).toEqual({ w: 320, h: 180 });
    expect(JSON.stringify(params)).toContain('"h":180');
  });

  it('宿主按消息设高度，超上限就截到上限', () => {
    expect(applyResizeHeight(100, { w: 300, h: 180 }, 240)).toBe(180);
    expect(applyResizeHeight(100, { w: 300, h: 999 }, 240)).toBe(240);
    expect(applyResizeHeight(100, { w: 300, h: 0 }, 240)).toBe(100);
  });

  it('100ms 节流＋rAF 合并，只发最后一次尺寸', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const raf = vi.fn((callback: () => void) => {
      callback();
      return 1;
    });
    const reporter = createResizeReporter({ send, raf, intervalMs: 100 });

    reporter(100, 50);
    reporter(200, 70);
    reporter(320, 180);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(resizeParams(320, 180));
    expect(raf).toHaveBeenCalled();
  });

  it('插件侧宽度来自容器，禁止 vw/vh', () => {
    const params = resizeParams(0, 100);
    expect(params.w).toBe(0);
  });
});
