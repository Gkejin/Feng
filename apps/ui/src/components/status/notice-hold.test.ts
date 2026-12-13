// t2041：弹窗开着时提示条位置原样不动，弹窗关了当场重摆。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { holdPlacement, MODAL_OVERLAY_SELECTOR } from './notice-placement';

describe('弹窗开着时提示条不换位置', () => {
  it('有弹窗暗层时不重摆，没有时照常摆', () => {
    expect(holdPlacement(true)).toBe(true);
    expect(holdPlacement(false)).toBe(false);
  });

  it('认的暗层就是各弹窗统一用的 .dialog-overlay', () => {
    expect(MODAL_OVERLAY_SELECTOR).toBe('.dialog-overlay');
  });

  it('重摆前先看弹窗；弹窗经门户挂在 body 下，开关时盯着 body 当场重摆', () => {
    const source = readFileSync(new URL('./NoticeStack.tsx', import.meta.url), 'utf8');
    expect(source).toContain(
      'if (holdPlacement(document.querySelector(MODAL_OVERLAY_SELECTOR) !== null)) return;',
    );
    expect(source).toContain('portals.observe(document.body, { childList: true });');
  });
});
