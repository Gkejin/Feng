import { useEffect, useRef, useState } from 'react';
import { NoticeBar, useHost } from '@host';
import { KnowledgeCenter } from './KnowledgeCenter';
import { BUTLER_FILLED, useButlerHint } from './session';

/** 交给风回答以后那条轻提示露多久；鼠标停在上面时不走。 */
const HINT_MS = 4000;

/**
 * 交给风回答以后的轻提示：资料库整页已经收起，这层挂在 app.overlay 里，在提示条的位置说一句
 * 「已填进输入框，核对后点发送」，读屏读得到；约 4 秒后自己收起，鼠标停在上面时不收，移开再等 4 秒。
 */
export function ButlerFilledHint() {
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

/**
 * 资料库整页：落在中栏，页头（页名、关闭）由宿主外框给，内容列和别的整页同一条宽度（.page-content）。
 * 跳去对话、设置、记忆前先收起整页（layout.show 会先收整页），不然整页盖着看不见跳去的地方。
 */
export function KnowledgePage() {
  const host = useHost();
  return (
    <div className="knowledge-page">
      <div className="page-content knowledge-page-inner">
        <KnowledgeCenter onNavigate={() => host.layout.show('center')} />
      </div>
    </div>
  );
}
