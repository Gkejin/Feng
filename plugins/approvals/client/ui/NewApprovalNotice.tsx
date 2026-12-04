import { useEffect, useMemo, useRef, useState } from 'react';
import { pendingCards, pendingPlans, useHost } from '@host';
import { useQueue } from './session';

/** 停手多久才出提示（规格 02 第 77 行）。 */
const QUIET_MS = 3000;

/**
 * 在忙：正在输入框里打字（框里有字），或展开着某一步的改动。
 * 光标只是停在空输入框里不算，不然对话一打开就一直算在忙，提示永远出不来。
 */
function busy(): boolean {
  const active = document.activeElement;
  const typing =
    (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
    active.value !== '';
  return typing || document.querySelector('.step-evidence') !== null;
}

/**
 * S22 不打扰：在忙时新来的卡只入账，停手 3 秒后汇总一条，不弹模态；接着打字就接着等。
 * 件数和标题按出提示那一刻还没批的算，中途批掉的不再算进去。
 */
export function NewApprovalNotice() {
  const data = useQueue();
  const host = useHost();
  const cards = pendingCards(data);
  const plans = pendingPlans(data);
  const ids = useMemo(
    () => [...cards.map((card) => card.approvalId), ...plans.map((plan) => plan.id)],
    [cards, plans],
  );
  const seen = useRef<Set<string> | null>(null);
  const timer = useRef<number | null>(null);
  const [queued, setQueued] = useState<readonly string[]>([]);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (seen.current === null) {
      seen.current = new Set(ids);
      return;
    }
    const fresh = ids.filter((id) => !seen.current?.has(id));
    seen.current = new Set(ids);
    if (fresh.length === 0 || !busy()) {
      return;
    }
    setQueued((old) => [...old.filter((id) => ids.includes(id)), ...fresh]);
    setVisible(false);
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
    }
    timer.current = window.setTimeout(() => setVisible(true), QUIET_MS);
  }, [ids]);

  // 还在等的时候每敲一下、每改一次字都从头数 3 秒，停手了才出。
  const waiting = queued.length > 0 && !visible;
  useEffect(() => {
    if (!waiting) {
      return undefined;
    }
    const restart = (): void => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
      timer.current = window.setTimeout(() => setVisible(true), QUIET_MS);
    };
    document.addEventListener('input', restart, true);
    document.addEventListener('keydown', restart, true);
    return () => {
      document.removeEventListener('input', restart, true);
      document.removeEventListener('keydown', restart, true);
    };
  }, [waiting]);

  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );

  const pending = queued.filter((id) => ids.includes(id));
  if (!visible || pending.length === 0) {
    return null;
  }
  const first = pending[0] ?? '';
  const card = cards.find((item) => item.approvalId === first);
  const plan = plans.find((item) => item.id === first);
  const title = card?.title ?? plan?.goal ?? '';
  const focus = card !== undefined ? `approval:${card.approvalId}` : `plan:${plan?.taskId ?? ''}`;

  return (
    <div className="approval-notice" role="status">
      <span>
        {pending.length > 1
          ? `有 ${pending.length} 件新的待批准`
          : title === ''
            ? '有 1 件新的待批准'
            : `有 1 件新的待批准：${title}`}
      </span>
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          host.focus.request(focus);
          host.layout.show('center');
          setVisible(false);
          setQueued([]);
        }}
      >
        去批准
      </button>
    </div>
  );
}
