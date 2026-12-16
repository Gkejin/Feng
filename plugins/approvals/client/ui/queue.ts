/** 审批队列的数据层（纯函数）：收审批插件推来的队列，按对话存卡。 */
import {
  type ApprovalCard,
  type ApprovalData,
  type ApprovalStatus,
  type PlanCardData,
  asDict,
  count,
  type Dict,
  list,
  text,
} from '@host';
import { parseQuestionFields } from './question-parse';

const APPROVAL_STATUSES: readonly ApprovalStatus[] = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'auto',
  'expired',
];

export function parseCard(value: unknown, queueId: string): ApprovalCard | null {
  const record = asDict(value);
  const approvalId = text(record['approvalId']) || text(record['id']);
  if (approvalId === '') {
    return null;
  }
  const status = text(record['status'], 'pending');
  return {
    approvalId,
    queueId,
    status: APPROVAL_STATUSES.includes(status as ApprovalStatus)
      ? (status as ApprovalStatus)
      : 'pending',
    category: text(record['category']),
    command: text(record['command']),
    paths: list(record['paths']).filter((path): path is string => typeof path === 'string'),
    ...(list(record['mergedItems']).length > 0
      ? {
          mergedItems: list(record['mergedItems']).map((item) => {
            const entry = asDict(item);
            return {
              command: text(entry['command']),
              paths: list(entry['paths']).filter(
                (path): path is string => typeof path === 'string',
              ),
            };
          }),
        }
      : {}),
    workCopy: text(record['workCopy']),
    reversible: record['reversible'] === true,
    why: text(record['why']),
    ifNot: text(record['ifNot']),
    alternative: text(record['alternative']),
    memberId: text(record['memberId']),
    conversationId: text(record['conversationId']),
    toolCallId: text(record['toolCallId']),
    ...(record['readOnly'] === true ? { readOnly: true } : {}),
    ...(record['readOnlyExited'] === true ? { readOnlyExited: true } : {}),
    ...(record['restarted'] === true ? { restarted: true } : {}),
    title: text(record['title']) || text(record['command']),
    reason: text(record['reason']),
    ...(count(record['merged'], 0) > 1 ? { merged: count(record['merged'], 0) } : {}),
    ...questionPart(record),
    createdAt: count(record['createdAt']),
    updatedAt: count(record['updatedAt'], count(record['createdAt'])),
  };
}

/** 问答卡的几栏和到点跳过的时刻；不是问答卡、或卡上没有的就不带。 */
function questionPart(record: Dict): Pick<ApprovalCard, 'questionFields' | 'skipAt'> {
  const fields = parseQuestionFields(record['questionFields']);
  const skipAt = count(record['skipAt'], 0);
  return {
    ...(fields.length > 0 ? { questionFields: fields } : {}),
    ...(skipAt > 0 ? { skipAt } : {}),
  };
}

function parsePlan(value: unknown, queueId: string): PlanCardData | null {
  const record = asDict(value);
  const id = text(record['id']);
  if (id === '') {
    return null;
  }
  return {
    id,
    queueId,
    taskId: text(record['taskId']),
    goal: text(record['goal']),
    memberId: text(record['memberId']),
    steps: list(record['steps']).filter((step): step is string => typeof step === 'string'),
    held: list(record['held']),
    approved: record['approved'] === true,
    revised: record['revised'] === true,
    ...(record['dropped'] === true ? { dropped: true } : {}),
    ...(record['expired'] === true ? { expired: true } : {}),
    at: count(record['at']),
    approvedAt: count(record['approvedAt']),
  };
}

/** 收一条审批事件，返回新状态；别的事件原样返回。 */
export function applyApprovalEvent(data: ApprovalData, event: Dict): ApprovalData {
  if (text(event['type']) !== 'approvals/state') {
    return data;
  }
  const state = asDict(event['state']);
  const queueId = text(state['sessionId']);
  if (queueId === '') {
    return data;
  }
  const cards = list(state['queue'])
    .map((card) => parseCard(card, queueId))
    .filter((card): card is ApprovalCard => card !== null);
  const plans = list(state['plans'])
    .map((plan) => parsePlan(plan, queueId))
    .filter((plan): plan is PlanCardData => plan !== null);
  return {
    approvals: { ...data.approvals, [queueId]: cards },
    plans: { ...(data.plans ?? {}), [queueId]: plans },
  };
}
