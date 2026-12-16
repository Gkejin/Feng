import type { PaletteItem } from './CommandPalette';
import type { DispatchPauseActions } from './DispatchPause';

/** 规格里的四条固定命令；状态只决定能不能点，不改名字。 */
export function dispatchPaletteItems(actions: DispatchPauseActions): readonly PaletteItem[] {
  return [
    {
      id: 'dispatch.pause',
      label: '全部暂停',
      keywords: ['暂停', '急停'],
      disabled: actions.paused || actions.pending,
      run: () => void actions.pause(),
    },
    {
      id: 'dispatch.resume',
      label: '全部继续',
      keywords: ['恢复', '恢复全部'],
      disabled: !actions.paused || actions.pending,
      run: () => void actions.resume(),
    },
    {
      id: 'dispatch.readOnly',
      label: '禁止改文件',
      keywords: ['只读', '写操作', '送批'],
      disabled: actions.readOnly || actions.pending,
      run: () => void actions.setReadOnly(true),
    },
    {
      id: 'dispatch.exitReadOnly',
      label: '允许改文件',
      keywords: ['只读', '退出'],
      disabled: !actions.readOnly || actions.pending,
      run: () => void actions.setReadOnly(false),
    },
  ];
}

/**
 * 状态栏上要不要出「禁止改文件」那一组（走查 79）：总开关平时只在命令面板里开，
 * 状态栏只在它开着或排着队时出现，写明状态并给「允许改文件」；关着时不常驻一个看不出状态的字。
 * 一个会话自己不准改文件用输入框旁的「仅可查看」档。
 */
export function readOnlyControlShown(
  actions: Pick<DispatchPauseActions, 'readOnly' | 'readOnlyPending'>,
): boolean {
  return actions.readOnly || actions.readOnlyPending;
}
