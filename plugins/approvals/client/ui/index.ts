import { definePlugin } from '@host';
import { startApprovals } from './session';
import { PendingStatus, SlipSlot } from './slots';
import { PlanCard } from './PlanCard';
import { NewApprovalNotice } from './NewApprovalNotice';
import './approvals.css';

/** 审批：时间线里的签条、右栏任务中心、顶栏待批件数；把审批队列作为服务给群插件标「N 件待批」。 */
export default definePlugin({
  id: 'approvals',
  title: '审批',
  backend: 'approvals',
  activate: startApprovals,
  contributes: [
    { slot: 'timeline.approval', component: SlipSlot },
    { slot: 'timeline.plan', component: PlanCard },
    { slot: 'app.status', component: PendingStatus, order: 10 },
    { slot: 'app.overlay', component: NewApprovalNotice },
  ],
});
