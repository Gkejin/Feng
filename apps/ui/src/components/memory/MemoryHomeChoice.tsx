import { useEffect, useState } from 'react';
import type { MemoryHomeChoice } from '@feng/contracts';
import { Dialog } from '../../host';
import { DialogCloseX } from '../DialogCloseX';

/**
 * 第一次打开「我的」是空的、规则路径也没设过：问用户怎么接上记忆。
 * 选自己已有的记忆文件夹，或在「我的」建一份空白的；关掉就下次打开再问。
 */
export function MemoryHomeChoiceDialog({ connected }: { readonly connected: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<MemoryHomeChoice | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!connected) return;
    let alive = true;
    window.fengApp
      .getMemoryHomeState()
      .then((state) => {
        if (alive && state.needsChoice) setOpen(true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [connected]);

  async function choose(choice: MemoryHomeChoice): Promise<void> {
    setBusy(choice);
    setProblem('');
    try {
      const result = await window.fengApp.chooseMemoryHome(choice);
      if (result.ok) setOpen(false);
      else if (result.canceled !== true) setProblem(result.reason ?? '没接上，再试一次');
    } catch (error: unknown) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy === null) setOpen(next);
      }}
    >
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className="dialog" data-testid="memory-home-choice">
        <Dialog.Title className="dialog-title">接上你的记忆</Dialog.Title>
        <DialogCloseX />
        <Dialog.Description className="dialog-text">
          风把你的规则、经验和技能当成记忆：记忆页里能看，知识问答能搜到，干活时成员照着做。你已经有自己的记忆文件夹了吗？选错了也不要紧，设置里随时能换。
        </Dialog.Description>
        {problem !== '' ? (
          <p className="field-error" role="alert" data-testid="memory-home-problem">
            {problem}
          </p>
        ) : null}
        <div className="dialog-actions">
          {/* 新用户多数还没有自己的记忆：直接开始是主按钮，已有记忆的走次按钮（挑刺第二轮第 7 条） */}
          <button
            className="btn"
            type="button"
            data-testid="memory-home-pick"
            disabled={busy !== null}
            onClick={() => void choose('existing')}
          >
            {busy === 'existing' ? '等你选…' : '我已经有记忆文件夹'}
          </button>
          <button
            className="btn btn-primary"
            type="button"
            data-testid="memory-home-blank"
            disabled={busy !== null}
            onClick={() => void choose('blank')}
          >
            {busy === 'blank' ? '正在建…' : '直接开始，新建一份'}
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
