import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestMemoryDraft } from './index';

// 界面单测跑在 node 环境，没有 DOM：照同目录 dispatch.test.ts，把 window 换成一份最小的假件，
// 只实现 requestMemoryDraft 用到的派发那一半，行为与浏览器一致（有人 preventDefault 就回 false）。
function stubWindow() {
  const listeners = new Set<(event: Event) => void>();
  return {
    addEventListener(_type: string, listener: (event: Event) => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: string, listener: (event: Event) => void) {
      listeners.delete(listener);
    },
    dispatchEvent(event: Event) {
      for (const listener of [...listeners]) listener(event);
      return !event.defaultPrevented;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('requestMemoryDraft 送记忆草稿', () => {
  it('有人接住并 preventDefault 时回 true，事件带上 text 和 label', () => {
    const window = stubWindow();
    vi.stubGlobal('window', window);
    const draft = vi.fn((event: Event) => {
      const detail = (event as CustomEvent<{ text: string; label: string }>).detail;
      expect(detail.text).toBe('今晚要记的三件事');
      expect(detail.label).toBe('从对话存的');
      event.preventDefault();
    });
    window.addEventListener('feng-memory-draft', draft);
    expect(requestMemoryDraft('今晚要记的三件事', '从对话存的')).toBe(true);
    expect(draft).toHaveBeenCalledTimes(1);
    window.removeEventListener('feng-memory-draft', draft);
  });

  it('没人接时回 false', () => {
    vi.stubGlobal('window', stubWindow());
    expect(requestMemoryDraft('没人收的一段', '手动加的')).toBe(false);
  });

  it('有人接但不 preventDefault 时也回 false', () => {
    const window = stubWindow();
    vi.stubGlobal('window', window);
    const draft = vi.fn(() => undefined);
    window.addEventListener('feng-memory-draft', draft);
    expect(requestMemoryDraft('接了但不拦', '手动加的')).toBe(false);
    expect(draft).toHaveBeenCalledTimes(1);
    window.removeEventListener('feng-memory-draft', draft);
  });
});
