import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AWAITING_INPUT_LABEL,
  isQuestionCard,
  NoticeFrame,
  pendingCards,
  pendingPlans,
  serviceRef,
  useHost,
  useService,
} from '@host';
import type { PendingTarget } from './pending-target';
import { useQueue } from './session';

/** 停手多久才出提示（规格 02 第 77 行）。 */
const QUIET_MS = 3000;

/** 任务中心对外的口子（名字和形状见任务中心 open-approval.ts 开头）；没装时是 undefined。 */
const OPEN_APPROVAL = serviceRef<{ readonly open: (approvalId: string) => boolean }>(
  'task-board.open-approval',
);

interface GoApproveDeps {
  /** 任务中心的口子：有对话号的卡跳到那段对话，没有的在任务中心就地展开；办到了回 true。 */
  readonly openApproval: ((approvalId: string) => boolean) | undefined;
  readonly request: (focus: string) => void;
  readonly show: () => void;
  /** 签条已经在眼前时当场把焦点给它的安全按钮，不等时间线滚过去，焦点不掉到页面上。 */
  readonly focusSlip: (approvalId: string) => void;
}

/**
 * 「去批准」：和顶栏「待批准 N 件」同一个走法——卡先交任务中心（别的对话里的卡也跳得过去），
 * 计划或任务中心没装时在时间线里定位；时间线定位后把焦点落在签条的安全按钮（不允许）上。
 */
export function goApprove(target: PendingTarget, deps: GoApproveDeps): void {
  if (target.kind === 'card') deps.focusSlip(target.approvalId);
  if (target.kind === 'card' && deps.openApproval?.(target.approvalId) === true) return;
  deps.request(target.kind === 'card' ? `approval:${target.approvalId}` : `plan:${target.taskId}`);
  deps.show();
}

function focusSlipSafeAction(approvalId: string): void {
  // 问答卡落在第一道题的第一个选项（或输入框）上，好接着答；别的签条落在安全按钮上。
  const slip = document.getElementById(`slip-${approvalId}`);
  (
    slip?.querySelector<HTMLElement>('.question-input, .question-answer') ??
    slip?.querySelector<HTMLElement>('[data-safe-action]')
  )?.focus();
}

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
  const openApproval = useService(OPEN_APPROVAL);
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
  // 只有一件、又是成员问你问题时说「需要您的输入」，按钮叫「去回答」。
  const asking = pending.length === 1 && card !== undefined && isQuestionCard(card);
  const target: PendingTarget =
    card !== undefined
      ? { kind: 'card', approvalId: card.approvalId }
      : { kind: 'plan', taskId: plan?.taskId ?? '' };

  // 进提示条栈和别的提示上下排开（t1977）：栈里有别的提示时「去批准」也不被盖住。
  return (
    <NoticeFrame className="approval-notice" role="status">
      <span>
        {pending.length > 1
          ? `有 ${pending.length} 件新的待批准`
          : asking
            ? `${AWAITING_INPUT_LABEL}：${title}`
            : title === ''
              ? '有 1 件新的待批准'
              : `有 1 件新的待批准：${title}`}
      </span>
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          goApprove(target, {
            openApproval: openApproval === undefined ? undefined : (id) => openApproval.open(id),
            request: (focus) => host.focus.request(focus),
            show: () => host.layout.show('center'),
            focusSlip: focusSlipSafeAction,
          });
          setVisible(false);
          setQueued([]);
        }}
      >
        {asking ? '去回答' : '去批准'}
      </button>
    </NoticeFrame>
  );
}
