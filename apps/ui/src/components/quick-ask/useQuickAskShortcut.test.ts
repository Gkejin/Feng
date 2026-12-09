import { afterEach, describe, expect, it, vi } from 'vitest';
import { useQuickAskShortcut } from './useQuickAskShortcut';

interface ShortcutStatus {
  readonly accelerator: string;
  readonly ok: boolean;
}

/**
 * 单测跑在 node 环境，没有 DOM 也没有 React 渲染器：把 React 的 useState / useEffect 换成一份
 * 只够跑这个 hook 的最小实现，每渲染一次就从头重放一遍 hook，状态和副作用照 React 的顺序记账。
 */
const react = vi.hoisted(() => {
  const states: unknown[] = [];
  const effectSlots: {
    deps: readonly unknown[] | undefined;
    cleanup: (() => void) | undefined;
  }[] = [];
  let stateCursor = 0;
  let effectCursor = 0;
  let rerender: () => void = () => undefined;

  function useState<T>(initial: T): [T, (next: T | ((prev: T) => T)) => void] {
    const index = stateCursor++;
    if (!(index in states)) states[index] = initial;
    const set = (next: T | ((prev: T) => T)): void => {
      const value =
        typeof next === 'function' ? (next as (prev: T) => T)(states[index] as T) : next;
      if (Object.is(states[index], value)) return;
      states[index] = value;
      rerender();
    };
    return [states[index] as T, set];
  }

  function sameDeps(
    before: readonly unknown[] | undefined,
    after: readonly unknown[] | undefined,
  ): boolean {
    if (before === undefined || after === undefined) return before === after;
    return before.length === after.length && before.every((item, i) => Object.is(item, after[i]));
  }

  function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
    const index = effectCursor++;
    const slot = effectSlots[index];
    if (slot !== undefined && sameDeps(slot.deps, deps)) return;
    slot?.cleanup?.();
    const cleanup = effect();
    effectSlots[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
  }

  return {
    useState,
    useEffect,
    beginRender(): void {
      stateCursor = 0;
      effectCursor = 0;
    },
    setRerender(next: () => void): void {
      rerender = next;
    },
    unmount(): void {
      for (const slot of effectSlots.splice(0)) slot.cleanup?.();
    },
    reset(): void {
      states.length = 0;
      effectSlots.length = 0;
      stateCursor = 0;
      effectCursor = 0;
      rerender = () => undefined;
    },
  };
});

vi.mock('react', () => ({ useEffect: react.useEffect, useState: react.useState }));

interface FakeApp {
  readonly app: {
    getShortcutStatus: () => Promise<ShortcutStatus | null>;
    onShortcutStatus: (callback: (status: ShortcutStatus) => void) => () => void;
    onFocusComposer: (callback: () => void) => () => void;
  };
  readonly subscribed: string[];
  readonly unsubscribed: string[];
  pushStatus(status: ShortcutStatus): void;
  pressShortcut(): void;
}

function fakeApp(status: ShortcutStatus | null): FakeApp {
  const statusListeners = new Set<(status: ShortcutStatus) => void>();
  const focusListeners = new Set<() => void>();
  const subscribed: string[] = [];
  const unsubscribed: string[] = [];
  return {
    app: {
      getShortcutStatus: () => Promise.resolve(status),
      onShortcutStatus: (callback) => {
        statusListeners.add(callback);
        subscribed.push('onShortcutStatus');
        return () => {
          statusListeners.delete(callback);
          unsubscribed.push('onShortcutStatus');
        };
      },
      onFocusComposer: (callback) => {
        focusListeners.add(callback);
        subscribed.push('onFocusComposer');
        return () => {
          focusListeners.delete(callback);
          unsubscribed.push('onFocusComposer');
        };
      },
    },
    subscribed,
    unsubscribed,
    pushStatus(next): void {
      for (const listener of statusListeners) listener(next);
    },
    pressShortcut(): void {
      for (const listener of focusListeners) listener();
    },
  };
}

interface QuickAskView {
  readonly notice: string;
  readonly dismiss: () => void;
}

let view: QuickAskView | null = null;

function currentView(): QuickAskView {
  if (view === null) throw new Error('还没渲染过');
  return view;
}

function render(): void {
  react.beginRender();
  // eslint-disable-next-line react-hooks/rules-of-hooks -- 单测用手写的 hook 运行器，外面没有组件可挂。
  view = useQuickAskShortcut();
}

interface Mounted {
  readonly querySelector: ReturnType<typeof vi.fn>;
  readonly focus: ReturnType<typeof vi.fn>;
  /** 走一帧 requestAnimationFrame。 */
  flushFrame(): void;
  unmount(): void;
}

function mount(fake: FakeApp): Mounted {
  const frames: FrameRequestCallback[] = [];
  const focus = vi.fn();
  const querySelector = vi.fn(() => ({ focus }));
  vi.stubGlobal('window', { fengApp: fake.app });
  vi.stubGlobal('document', { querySelector });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
    frames.push(callback);
    return frames.length;
  });
  react.setRerender(render);
  render();
  return {
    querySelector,
    focus,
    flushFrame(): void {
      for (const callback of frames.splice(0)) callback(0);
    },
    unmount(): void {
      react.unmount();
    },
  };
}

/** 等 getShortcutStatus 的 then 跑完。 */
function settle(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  react.reset();
  view = null;
});

describe('随手问快捷键', () => {
  it('快捷键被别的软件占了，提示里带出快捷键文字', async () => {
    const fake = fakeApp({ accelerator: 'Ctrl+Shift+Space', ok: false });
    mount(fake);
    await settle();
    expect(currentView().notice).toContain('Ctrl + Shift + Space');
    expect(currentView().notice).toContain('被别的软件占用');
  });

  it('Electron 写法 CommandOrControl 在 Windows 上念成 Ctrl，不露原样', async () => {
    mount(fakeApp({ accelerator: 'CommandOrControl+Shift+Space', ok: false }));
    await settle();
    expect(currentView().notice).toContain('Ctrl + Shift + Space');
    expect(currentView().notice).not.toContain('CommandOrControl');
  });

  it('外壳推来注册成功的结果后提示变空', async () => {
    const fake = fakeApp({ accelerator: 'Ctrl+Shift+Space', ok: false });
    mount(fake);
    await settle();
    expect(currentView().notice).not.toBe('');
    fake.pushStatus({ accelerator: 'Ctrl+Shift+Space', ok: true });
    expect(currentView().notice).toBe('');
  });

  it('点关闭之后提示变空', async () => {
    const fake = fakeApp({ accelerator: 'Ctrl+Shift+Space', ok: false });
    mount(fake);
    await settle();
    expect(currentView().notice).not.toBe('');
    currentView().dismiss();
    expect(currentView().notice).toBe('');
  });

  it('按下快捷键后两帧内把光标放进输入框', () => {
    const fake = fakeApp({ accelerator: 'Ctrl+Shift+Space', ok: true });
    const mounted = mount(fake);
    fake.pressShortcut();
    expect(mounted.querySelector).not.toHaveBeenCalled();
    mounted.flushFrame();
    expect(mounted.focus).not.toHaveBeenCalled();
    mounted.flushFrame();
    expect(mounted.querySelector).toHaveBeenCalledWith('.aui-composer-input');
    expect(mounted.focus).toHaveBeenCalledTimes(1);
  });

  it('卸载时把注册过的取消订阅都调一遍', () => {
    const fake = fakeApp({ accelerator: 'Ctrl+Shift+Space', ok: false });
    const mounted = mount(fake);
    expect(fake.subscribed).toEqual(['onShortcutStatus', 'onFocusComposer']);
    expect(fake.unsubscribed).toEqual([]);
    mounted.unmount();
    expect(fake.unsubscribed).toEqual(fake.subscribed);
  });
});
