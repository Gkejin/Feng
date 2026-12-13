// 设置页焦点围栏被别的层盖住时不往回拉（t1980）：记忆页、命令面板叠在设置页上，焦点留在上面那层。
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

// 根目录没装 React 的类型：组件文件按变量路径动态载入，根目录类型检查不跟进去（vitest 照常能载）。
interface Root {
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}
const OVERLAY = '../../apps/ui/src/components/preview/overlay';
const { isCovered } = (await import(/* @vite-ignore */ OVERLAY)) as {
  isCovered: (root: Root & { contains(node: unknown): boolean }) => boolean;
};

const source = readFileSync(
  new URL('../../apps/ui/src/components/preview/overlay.tsx', import.meta.url),
  'utf8',
);

/** 一层界面：只实现 isCovered 用到的位置和 contains。 */
function layer(name: string, children: readonly string[]) {
  return {
    name,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600 }),
    contains: (node: unknown) =>
      node !== null &&
      typeof node === 'object' &&
      'name' in node &&
      (node.name === name || children.includes(String(node.name))),
  };
}

const realDocument = (globalThis as { document?: unknown }).document;

/** 让正中那一点最上面的元素是 top，并记下问了几次。 */
function topAtCenter(top: { name: string } | null): { asked: number } {
  const counter = { asked: 0 };
  (globalThis as { document?: unknown }).document = {
    elementFromPoint: (x: number, y: number) => {
      counter.asked += 1;
      expect([x, y]).toEqual([500, 300]);
      return top;
    },
  };
  return counter;
}

afterEach(() => {
  (globalThis as { document?: unknown }).document = realDocument;
});

describe('焦点围栏：设置页被盖住时不拉回焦点', () => {
  const settings = layer('settings', ['settings-close', 'settings-body']);

  it('设置页单独开着：正中是设置页自己，算没盖住，围栏照常拦', () => {
    topAtCenter({ name: 'settings-body' });
    expect(isCovered(settings)).toBe(false);
  });

  it('记忆页盖在上面：正中是记忆页，算盖住，焦点留在记忆页', () => {
    topAtCenter({ name: 'memory-editor' });
    expect(isCovered(settings)).toBe(true);
  });

  it('命令面板盖在设置页上：正中是面板，算盖住，焦点留在面板', () => {
    topAtCenter({ name: 'command-palette' });
    expect(isCovered(settings)).toBe(true);
  });

  it('每次焦点移出时现算，不缓存：上层关掉后再问就回到没盖住', () => {
    const first = topAtCenter({ name: 'memory-editor' });
    expect(isCovered(settings)).toBe(true);
    expect(first.asked).toBe(1);
    topAtCenter({ name: 'settings-body' });
    expect(isCovered(settings)).toBe(false);
    const handler = source.slice(
      source.indexOf('const onFocusIn'),
      source.indexOf("addEventListener('focusin'"),
    );
    expect(handler).toContain('isCovered(root)');
  });
});
