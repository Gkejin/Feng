import { describe, expect, it, vi } from 'vitest';
import type { DispatchPauseActions } from './DispatchPause';
import { dispatchPaletteItems } from './dispatch-commands';

function actions(paused: boolean, readOnly: boolean, pending = false): DispatchPauseActions {
  return {
    paused,
    readOnly,
    readOnlyPending: false,
    pending,
    startedAt: null,
    runningCount: 0,
    queuedCount: 0,
    durationText: '已暂停不到 1 分钟',
    readOnlyStoppedMembers: [],
    pause: vi.fn(() => Promise.resolve()),
    resume: vi.fn(() => Promise.resolve()),
    setReadOnly: vi.fn(() => Promise.resolve()),
  };
}

describe('暂停只读命令表', () => {
  it('四条名字固定，按状态禁用而不是改名', () => {
    expect(dispatchPaletteItems(actions(false, false)).map((item) => item.label)).toEqual([
      '全部暂停',
      '恢复全部',
      '禁止改文件',
      '允许改文件',
    ]);
    expect(dispatchPaletteItems(actions(false, false)).map((item) => item.disabled)).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(dispatchPaletteItems(actions(true, true)).map((item) => item.disabled)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(
      dispatchPaletteItems(actions(false, false, true)).every((item) => item.disabled === true),
    ).toBe(true);
  });

  it('四条命令各调自己的动作和目标值', () => {
    const dispatch = actions(false, false);
    const items = dispatchPaletteItems(dispatch);
    items[0]?.run?.();
    items[1]?.run?.();
    items[2]?.run?.();
    items[3]?.run?.();
    expect(dispatch.pause).toHaveBeenCalledTimes(1);
    expect(dispatch.resume).toHaveBeenCalledTimes(1);
    expect(dispatch.setReadOnly).toHaveBeenNthCalledWith(1, true);
    expect(dispatch.setReadOnly).toHaveBeenNthCalledWith(2, false);
  });
});
