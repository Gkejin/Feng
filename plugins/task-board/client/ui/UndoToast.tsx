import { useEffect, useRef, useState } from 'react';
import { UNDO_MS } from './center-view';

/** 刚取消的那件：撤销时按编号重新打开，条上写标题。 */
export interface Undo {
  readonly taskId: string;
  readonly title: string;
}

/** 取消后的撤销条：停在页底 10 秒，鼠标停着不走，进度条显示还剩多久；过了期去已结束里「重新打开」。 */
export function UndoToast({
  undo,
  onUndo,
  onDone,
}: {
  readonly undo: Undo;
  readonly onUndo: () => void;
  readonly onDone: () => void;
}) {
  const left = useRef(UNDO_MS);
  const startedAt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  // 上层每次重画都会给新的 onDone：放进 ref，计时只跟着「是哪一件」走，状态推送不会把倒计时清零。
  const done = useRef(onDone);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    left.current = UNDO_MS;
    startedAt.current = Date.now();
    timer.current = window.setTimeout(() => done.current(), UNDO_MS);
    return () => window.clearTimeout(timer.current);
  }, [undo.taskId]);
  function hold(): void {
    if (paused) return;
    window.clearTimeout(timer.current);
    left.current = Math.max(0, left.current - (Date.now() - startedAt.current));
    setPaused(true);
  }
  function release(): void {
    if (!paused) return;
    startedAt.current = Date.now();
    timer.current = window.setTimeout(() => done.current(), left.current);
    setPaused(false);
  }
  return (
    <div
      className="tc-undo"
      role="status"
      onMouseEnter={hold}
      onMouseLeave={release}
      onFocus={hold}
      onBlur={release}
    >
      <span className="tc-undo-text">已取消《{undo.title}》</span>
      <button type="button" className="tc-action" onClick={onUndo}>
        撤销
      </button>
      <span
        key={undo.taskId}
        className={paused ? 'tc-undo-fuse is-paused' : 'tc-undo-fuse'}
        style={{ animationDuration: `${String(UNDO_MS)}ms` }}
        aria-hidden="true"
      />
    </div>
  );
}
