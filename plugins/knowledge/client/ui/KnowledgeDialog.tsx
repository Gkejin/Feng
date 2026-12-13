import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogCloseX, NoticeBar } from '@host';
import { KnowledgeCenter } from './KnowledgeCenter';
import { BUTLER_FILLED, useButlerHint, useKnowledgeUi } from './session';

/** 交给风回答以后那条轻提示露多久；鼠标停在上面时不走。 */
const HINT_MS = 4000;

/**
 * 交给风回答以后的轻提示：资料库已经关了，这层还挂着，在提示条的位置说一句「已填进输入框，核对后点发送」，
 * 读屏读得到；约 4 秒后自己收起，鼠标停在上面时不收，移开再等 4 秒。
 */
function ButlerFilledHint() {
  const seq = useButlerHint();
  const [shown, setShown] = useState(0);
  const [hover, setHover] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visible = seq > 0 && shown === seq;
  useEffect(() => {
    if (seq > 0) setShown(seq);
  }, [seq]);
  useEffect(() => {
    if (!visible || hover) return undefined;
    timer.current = setTimeout(() => setShown(0), HINT_MS);
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [visible, hover, shown]);
  if (!visible) return null;
  // 提示条经门户放进提示栈；指针事件沿 React 树冒上来，停在上面就不收。
  return (
    <div onPointerOver={() => setHover(true)} onPointerOut={() => setHover(false)}>
      <NoticeBar
        className="knowledge-butler-hint"
        text={BUTLER_FILLED}
        role="status"
        onClose={() => setShown(0)}
      />
    </div>
  );
}

/** 资料库对话框：外壳原来在 App 里画的那层挪到插件自己的 app.overlay 贡献里。 */
export function KnowledgeDialog() {
  const open = useKnowledgeUi((state) => state.open);
  const setOpen = useKnowledgeUi((state) => state.setOpen);
  return (
    <>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-wide" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">资料库</Dialog.Title>
          <DialogCloseX />
          <KnowledgeCenter onNavigate={() => setOpen(false)} />
        </Dialog.Content>
      </Dialog.Root>
      <ButlerFilledHint />
    </>
  );
}
