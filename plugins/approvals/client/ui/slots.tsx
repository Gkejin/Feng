import { cardFor, pendingCards, pendingPlans, type Badge } from '@host';
import { ApprovalSlip } from './ApprovalSlip';
import { useQueue } from './session';

/** 时间线里等你批准的那一步：按编号找到卡，画签条。 */
export function SlipSlot({
  approvalId,
  title,
  status = '',
  expiredBy = '',
}: {
  readonly approvalId: string;
  readonly title: string;
  readonly status?: string;
  readonly expiredBy?: string;
}) {
  const card = cardFor(useQueue(), approvalId);
  return <ApprovalSlip card={card} title={title} status={status} expiredBy={expiredBy} />;
}

/** 顶栏那句里关于审批的一段。 */
export function PendingStatus() {
  const data = useQueue();
  const pending = pendingCards(data).length + pendingPlans(data).length;
  return pending > 0 ? <b>待批准 {pending} 件</b> : '没有待批准的事';
}

/** 右栏的件数：窄屏页签和中宽时的抽屉条上显示。 */
export function usePendingBadge(): Badge {
  const data = useQueue();
  const pending = pendingCards(data).length + pendingPlans(data).length;
  return { count: pending, label: `待批准，${pending} 件` };
}
