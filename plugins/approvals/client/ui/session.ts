/**
 * 审批插件装上时建的那一份：审批队列仓库和批准、拒绝命令。卸下就丢掉，下次装上重新要快照。
 */
import {
  APPROVALS,
  createStore,
  EMPTY_APPROVALS,
  EMPTY_WORKSPACE_STORE,
  useMemberLook,
  useService,
  useStore,
  WORKSPACE,
  type ApprovalCard,
  type ApprovalData,
  type Disposer,
  type MemberLook,
  type PlanCardData,
  type PluginHost,
  type StoreApi,
  type WorkspaceData,
} from '@host';
import { applyApprovalEvent } from './queue';

interface Session {
  readonly store: StoreApi<ApprovalData>;
  readonly host: PluginHost;
}

let current: Session | null = null;

function live(): Session {
  if (current === null) {
    throw new Error('审批插件还没装上');
  }
  return current;
}

export function useQueue(): ApprovalData {
  return useStore(live().store);
}

/** 群工作区（群插件装着时）：群名、对话、在回话的成员；没装就是空的。 */
export function useWorkspaceData(): WorkspaceData {
  const workspace = useService(WORKSPACE);
  return useStore(workspace?.store ?? EMPTY_WORKSPACE_STORE);
}

export function useLookOf(): (memberId: string) => MemberLook {
  return useMemberLook(useService(WORKSPACE));
}

/** 批准或不批准；失败时抛出，由签条就地显示「没发出去」并给重试。 */
export async function decide(
  card: ApprovalCard,
  allowed: boolean,
  reason: string,
  answers?: Readonly<Record<string, unknown>>,
): Promise<void> {
  await live().host.backend.command({
    op: allowed ? 'approve' : 'reject',
    sessionId: card.queueId,
    approvalId: card.approvalId,
    reason: reason.trim(),
    ...(allowed && answers !== undefined ? { answers } : {}),
  });
}

/** 改一步：先把固定选项的改动写回卡，再按「没批准」收走并把理由回给成员。 */
export async function editThenResubmit(
  card: ApprovalCard,
  patch: Record<string, unknown>,
  reason: string,
): Promise<void> {
  await live().host.backend.command({
    op: 'edit',
    sessionId: card.queueId,
    approvalId: card.approvalId,
    patch,
  });
  await live().host.backend.command({
    op: 'reject',
    sessionId: card.queueId,
    approvalId: card.approvalId,
    reason,
  });
}

/** 计划卡：点「按此执行」才放行被拦下的写操作。 */
export async function executePlan(plan: PlanCardData): Promise<void> {
  await live().host.backend.command({
    op: 'executePlan',
    sessionId: plan.queueId,
    planId: plan.id,
  });
}

/** 「不做了」：计划整个不要，不放行也不让成员重拆；写了理由一并记下。 */
export async function dropPlan(plan: PlanCardData, reason: string): Promise<void> {
  await live().host.backend.command({
    op: 'dropPlan',
    sessionId: plan.queueId,
    planId: plan.id,
    reason: reason.trim(),
  });
}

/** 「接着改」：计划不放行，把理由回给成员重新规划。 */
export async function revisePlan(plan: PlanCardData, reason: string): Promise<void> {
  await live().host.backend.command({
    op: 'revisePlan',
    sessionId: plan.queueId,
    planId: plan.id,
    reason: reason.trim(),
  });
}

/** 装上：建仓库、登记审批队列服务、接审批事件，再向后端要一次快照。 */
export function startApprovals(host: PluginHost): Disposer {
  const store = createStore<ApprovalData>(() => EMPTY_APPROVALS);
  const refresh = (): void => {
    host.backend.command({ op: 'snapshot' }).catch(() => undefined);
  };
  current = { store, host };
  host.services.provide(APPROVALS, { store });
  host.events.on('approvals/state', (event) => {
    store.setState((data) => applyApprovalEvent(data, event));
  });
  host.connection.on((connected) => {
    if (connected) {
      refresh();
    }
  });
  refresh();
  return () => {
    current = null;
  };
}
