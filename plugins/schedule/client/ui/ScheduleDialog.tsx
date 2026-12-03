import { createStore, Dialog, DialogCloseX, useStore } from '@host';
import { ScheduleCenter } from './ScheduleCenter';

/** 对话框开没开：命令面板和左栏入口调这里；卸下插件时收回去。 */
interface UiState {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

const ui = createStore<UiState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function openSchedule(): void {
  ui.getState().setOpen(true);
}

export function closeSchedule(): void {
  ui.getState().setOpen(false);
}

/** 外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 */
export function ScheduleDialog() {
  const open = useStore(ui, (state) => state.open);
  const setOpen = useStore(ui, (state) => state.setOpen);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className="dialog dialog-wide" aria-describedby={undefined}>
        <Dialog.Title className="dialog-title">定时任务</Dialog.Title>
        <DialogCloseX />
        <ScheduleCenter />
      </Dialog.Content>
    </Dialog.Root>
  );
}
