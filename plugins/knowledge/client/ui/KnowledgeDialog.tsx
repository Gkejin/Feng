import { Dialog, DialogCloseX } from '@host';
import { KnowledgeCenter } from './KnowledgeCenter';
import { useKnowledgeUi } from './session';

/** 资料库对话框：外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 */
export function KnowledgeDialog() {
  const open = useKnowledgeUi((state) => state.open);
  const setOpen = useKnowledgeUi((state) => state.setOpen);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className="dialog dialog-wide" aria-describedby={undefined}>
        <Dialog.Title className="dialog-title">资料库</Dialog.Title>
        <DialogCloseX />
        <KnowledgeCenter onNavigate={() => setOpen(false)} />
      </Dialog.Content>
    </Dialog.Root>
  );
}
