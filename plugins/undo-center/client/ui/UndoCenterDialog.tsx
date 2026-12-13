import { createStore, Dialog, DialogCloseX, useStore } from '@host';
import { UndoCenter } from './UndoCenter';

/** 撤回中心的开关：命令面板和右栏「改动文件」都调这里，卸下插件时收回去。 */
interface UiState {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

const ui = createStore<UiState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function openUndoCenter(): void {
  ui.getState().setOpen(true);
}

/** 卸下插件时收回对话框，免得下次装上还开着。 */
export function closeUndoCenter(): void {
  ui.getState().setOpen(false);
}

/** 撤回中心对话框：外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 */
export function UndoCenterDialog() {
  const open = useStore(ui, (state) => state.open);
  const setOpen = useStore(ui, (state) => state.setOpen);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className="dialog dialog-wide" aria-describedby={undefined}>
        <Dialog.Title className="dialog-title">撤回中心</Dialog.Title>
        <DialogCloseX />
        <UndoCenter />
      </Dialog.Content>
    </Dialog.Root>
  );
}
