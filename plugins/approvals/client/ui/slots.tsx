import {
  cardFor,
  pendingCards,
  pendingPlans,
  serviceRef,
  useHost,
  useService,
  type Badge,
} from '@host';
import { ApprovalSlip } from './ApprovalSlip';
import { pendingLabel, pendingTarget } from './pending-target';
import { useQueue } from './session';

/** 时间线里等你批准的那一步：按编号找到卡，画签条。 */
export function SlipSlot({
  approvalId,
  title,
  status = '',
  expiredBy = '',
  kind = '',
}: {
  readonly approvalId: string;
  readonly title: string;
  readonly status?: string;
  readonly expiredBy?: string;
  readonly kind?: string;
}) {
  const card = cardFor(useQueue(), approvalId);
  return (
    <ApprovalSlip card={card} title={title} status={status} expiredBy={expiredBy} kind={kind} />
  );
}

/**
 * 任务中心对外的口子：按名字取，不引任务中心的代码；任务中心没装时是 undefined。
 * 名字和形状见任务中心 open-approval.ts 开头。
 */
const OPEN_APPROVAL = serviceRef<{ readonly open: (approvalId: string) => boolean }>(
  'task-board.open-approval',
);

/**
 * 顶栏里关于审批的一段：有要你批的才出现，没有就不占地方（挑刺 2026-12-01：同一状态别说三遍）。
 * 点了定位最新的那一件：卡交给任务中心（有对话号的跳过去，没有的在任务中心就地展开），计划在时间线里定位。
 */
export function PendingStatus() {
  const data = useQueue();
  const host = useHost();
  const openApproval = useService(OPEN_APPROVAL);
  const cards = pendingCards(data);
  const plans = pendingPlans(data);
  const target = pendingTarget(cards, plans);
  if (target === null) return null;
  const pending = cards.length + plans.length;
  const open = (): void => {
    if (target.kind === 'card' && openApproval?.open(target.approvalId) === true) return;
    // 计划、或任务中心没装上：照「有新的待批准」提示的做法，在时间线里定位。
    host.focus.request(
      target.kind === 'card' ? `approval:${target.approvalId}` : `plan:${target.taskId}`,
    );
    host.layout.show('center');
  };
  return (
    <button
      type="button"
      className="link-btn"
      aria-label={pendingLabel(pending)}
      title="打开最新一张"
      onClick={open}
    >
      <b>待批准 {pending} 件</b>
    </button>
  );
}

/** 右栏的件数：窄屏页签和中宽时的抽屉条上显示。 */
export function usePendingBadge(): Badge {
  const data = useQueue();
  const pending = pendingCards(data).length + pendingPlans(data).length;
  return { count: pending, label: `待批准，${pending} 件` };
}
