// 群聊停滞窄条的选择器（t1978）：对话没在跑时每次都要返回同一个引用，不然 zustand 当成状态一直在变，React 更新死循环（#185）。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 根目录没装 React 的类型：组件文件按变量路径动态载入，根目录类型检查不跟进去（vitest 照常能载）。
type RunningIn = (
  running: Readonly<Record<string, readonly string[]>>,
  sessionId: string,
) => readonly string[];
const STALE_BAR = '../../plugins/groups/client/ui/StaleBar';
const { runningIn } = (await import(/* @vite-ignore */ STALE_BAR)) as { runningIn: RunningIn };

const source = readFileSync(
  new URL('../../plugins/groups/client/ui/StaleBar.tsx', import.meta.url),
  'utf8',
);

describe('StaleBar 选择器', () => {
  it('对话没在跑时连续两次取到的是同一个空数组', () => {
    const running: Record<string, readonly string[]> = {};
    const first = runningIn(running, 's-1');
    const second = runningIn(running, 's-1');
    expect(first).toEqual([]);
    expect(Object.is(first, second)).toBe(true);
    // 换个对话、换份状态也还是那一个，不随每次画新建
    expect(runningIn({ 's-2': ['claude'] }, 's-1')).toBe(first);
    expect(runningIn(running, '')).toBe(first);
  });

  it('在跑时原样给这个对话的成员，引用不变', () => {
    const members = ['claude', 'codex'];
    const running = { 's-1': members };
    expect(runningIn(running, 's-1')).toBe(members);
    expect(runningIn(running, 's-1')).toBe(runningIn(running, 's-1'));
  });

  it('组件里的选择器走这个函数，不在选择器里现写 ?? []', () => {
    expect(source).toContain('useWorkspace((data) => runningIn(data.running, sessionId))');
    expect(source).not.toMatch(/useWorkspace\([^)]*\?\? \[\]/);
  });
});
