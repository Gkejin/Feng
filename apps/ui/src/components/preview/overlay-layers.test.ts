import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isOverlayOpen,
  overlayLayers,
  popOverlayLayer,
  pushOverlayLayer,
  resetOverlayLayers,
  subscribeOverlayLayers,
} from './overlay-layers';

describe('浮层记账：预览让位的依据', () => {
  beforeEach(() => {
    resetOverlayLayers();
  });

  it('没有浮层时预览照常显示', () => {
    expect(isOverlayOpen()).toBe(false);
    expect(overlayLayers()).toBe(0);
  });

  it('开一层就压着，关掉才回来', () => {
    const seen: boolean[] = [];
    subscribeOverlayLayers((open) => seen.push(open));
    pushOverlayLayer();
    expect(isOverlayOpen()).toBe(true);
    popOverlayLayer();
    expect(isOverlayOpen()).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('两层叠着时，先关一层仍然压着，全关才回来', () => {
    pushOverlayLayer();
    pushOverlayLayer();
    expect(overlayLayers()).toBe(2);
    popOverlayLayer();
    expect(isOverlayOpen()).toBe(true);
    popOverlayLayer();
    expect(isOverlayOpen()).toBe(false);
  });

  it('多退一层不会变成负数，免得关早了把预览又盖回去', () => {
    pushOverlayLayer();
    popOverlayLayer();
    popOverlayLayer();
    expect(overlayLayers()).toBe(0);
    pushOverlayLayer();
    expect(isOverlayOpen()).toBe(true);
  });

  it('退订之后不再收到通知', () => {
    const listener = vi.fn();
    const off = subscribeOverlayLayers(listener);
    off();
    pushOverlayLayer();
    expect(listener).not.toHaveBeenCalled();
  });
});
