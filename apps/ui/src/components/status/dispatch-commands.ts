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
      label: '恢复全部',
      keywords: ['恢复', '全部继续'],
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
