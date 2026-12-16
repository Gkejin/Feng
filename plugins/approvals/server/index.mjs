/** M7 审批服务插件：队列数据、批准/拒绝回传、只读自动放行、计划先行与打扰节流。 */
import {
  approveCard,
  approvePlan,
  autoApprove,
  checkBeforeExecute,
  createApprovalState,
  dropPlan,
  editCard,
  enqueueCard,
  enqueuePlan,
  holdPlanWrite,
  isAutoApprovable,
  markReadOnlyExited,
  notify,
  rejectCard,
  revisePlan,
  setInterrupt,
  viewState,
  withdrawCard,
  expireCard,
} from '../state.mjs';
import { APPROVALS_STORE_SERVICE, createApprovalsPersistence } from '../persist.mjs';

const APPROVAL_COMMAND_EVENT = 'approvals/command';
const APPROVAL_STATE_EVENT = 'approvals/state';
const APPROVAL_DECISION_EVENT = 'approvals/decision';
const APPROVAL_NOTICE_EVENT = 'approvals/notice';
const APPROVAL_READ_ONLY_EXITED_EVENT = 'approvals/read-only-exited';
const AUDIT_ENTRY_EVENT = 'audit/entry';
const PLUGIN_ID = 'approvals';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function emitAudit(ctx, entry) {
  ctx.emit(AUDIT_ENTRY_EVENT, {
    type: AUDIT_ENTRY_EVENT,
    pluginId: PLUGIN_ID,
    taskId: entry.taskId,
    approvalId: entry.approvalId,
    kind: entry.kind,
    actor: entry.actor ?? 'approvals',
    payload: entry.payload,
    at: Date.now(),
  });
}

export default async function apply(ctx) {
  const sessions = new Map();
  // 卡和计划落盘：清单 requires 写了 approvals:store，基座先提供好才装本插件；单测的假上下文没有它，只在内存里。
  const persistence = createApprovalsPersistence(ctx[APPROVALS_STORE_SERVICE]);

  function sessionFor(payload) {
    const record = isRecord(payload) ? payload : {};
    const id = str(record['sessionId'], 'idle');
    let session = sessions.get(id);
    if (session === undefined) {
      session = createApprovalState(id);
      sessions.set(id, session);
    }
    return session;
  }

  function emitState(session) {
    try {
      persistence.save(session);
    } catch (error) {
      const notice = notify(session, {
        category: 'system',
        message: `审批状态写库失败：${error instanceof Error ? error.message : String(error)}`,
      });
      ctx.emit(APPROVAL_NOTICE_EVENT, {
        type: APPROVAL_NOTICE_EVENT,
        pluginId: PLUGIN_ID,
        taskId: notice.taskId,
        category: notice.category,
        delayed: notice.delayed,
        message: notice.message,
      });
    }
    ctx.emit(APPROVAL_STATE_EVENT, {
      type: APPROVAL_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: viewState(session),
    });
  }

  // 上次的卡和计划读回来：还没定的已经标成已失效（成员那一轮跟着应用一起断了），各会话推一份状态。
  const restored = persistence.restore(sessionFor);

  ctx.effect(() => {
    const stopCommand = ctx.on(APPROVAL_COMMAND_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const op = str(record['op']);
      const session = sessionFor(record);

      if (op === 'state') {
        // 只读快照。
      } else if (op === 'mark-read-only-exited') {
        let remaining = 0;
        for (const item of sessions.values()) {
          remaining += markReadOnlyExited(item);
          emitState(item);
        }
        ctx.emit(APPROVAL_READ_ONLY_EXITED_EVENT, {
          type: APPROVAL_READ_ONLY_EXITED_EVENT,
          pluginId: PLUGIN_ID,
          remaining,
        });
      } else if (op === 'snapshot') {
        // 右栏队列要看全部会话：每个会话各发一份状态，界面按 sessionId 合并。
        for (const each of sessions.values()) {
          emitState(each);
        }
        return;
      } else if (op === 'withdraw' || op === 'expire') {
        const close = op === 'withdraw' ? withdrawCard : expireCard;
        const card = close(session, str(record['approvalId']), str(record['reason']));
        if (card === null) {
          return;
        }
        emitAudit(ctx, {
          taskId: card.taskId,
          approvalId: card.approvalId,
          kind: 'approval',
          actor: str(record['actor'], 'acp-driver'),
          payload: { status: card.status, reason: card.reason ?? '' },
        });
      } else if (op === 'dispatch') {
        const taskId = str(record['taskId'], 'task-unknown');
        emitAudit(ctx, {
          taskId,
          approvalId: '',
          kind: 'dispatch',
          payload: { memberId: str(record['memberId'], 'fake-member') },
        });
        emitAudit(ctx, {
          taskId,
          approvalId: '',
          kind: 'task_card',
          payload: { card: record['card'] ?? {} },
        });
      } else if (op === 'enqueue') {
        const card = record['card'] ?? record;
        if (isAutoApprovable(card)) {
          const auto = autoApprove(session, card);
          const approver = '自动放行：只读';
          emitAudit(ctx, {
            taskId: auto.taskId,
            approvalId: auto.approvalId,
            kind: 'approval',
            actor: approver,
            payload: { status: 'auto', command: auto.command, approver },
          });
          // 和人批的一样发决定：发起方（成员的权限请求）靠它接着走，界面「最近定下的」也看得到这一条。
          ctx.emit(APPROVAL_DECISION_EVENT, {
            type: APPROVAL_DECISION_EVENT,
            pluginId: PLUGIN_ID,
            approvalId: auto.approvalId,
            memberId: str(card['memberId']),
            sessionId: session.sessionId,
            allowed: true,
            reason: '只读自动放行',
            auto: true,
          });
        } else {
          const result = enqueueCard(session, card);
          // 同一编号的卡已经在待批：不重复记审计、不重复提醒，状态照常发一份。
          if (result.duplicate === true) {
            emitState(session);
            return;
          }
          emitAudit(ctx, {
            taskId: result.card.taskId,
            approvalId: result.card.approvalId,
            kind: 'command',
            payload: { command: result.card.command, merged: result.merged },
          });
          emitAudit(ctx, {
            taskId: result.card.taskId,
            approvalId: result.card.approvalId,
            kind: 'path',
            payload: { paths: result.card.paths },
          });
          const notice = notify(session, {
            taskId: result.card.taskId,
            category: result.card.category,
            message: `有一项审批卡（类型：${result.card.category}）需要你处理`,
          });
          ctx.emit(APPROVAL_NOTICE_EVENT, {
            type: APPROVAL_NOTICE_EVENT,
            pluginId: PLUGIN_ID,
            taskId: notice.taskId,
            category: notice.category,
            delayed: notice.delayed,
            message: notice.message,
          });
        }
      } else if (op === 'approve' || op === 'reject') {
        // 用户在界面点的批准/拒绝记「用户」（卡上写「你」）；以后管家代批传「管家」。
        const approver = str(record['approver'], '用户');
        const decidedBy = str(record['decidedBy']) || approver;
        const card =
          op === 'approve'
            ? approveCard(session, str(record['approvalId']), str(record['reason']), decidedBy)
            : rejectCard(session, str(record['approvalId']), str(record['reason']), decidedBy);
        if (card !== null) {
          emitAudit(ctx, {
            taskId: card.taskId,
            approvalId: card.approvalId,
            kind: 'approval',
            actor: approver,
            payload: {
              status: card.status,
              reason: card.reason ?? '',
              approver,
              decidedBy: card.decidedBy ?? '',
            },
          });
          const decision = session.decisions.at(-1);
          ctx.emit(APPROVAL_DECISION_EVENT, {
            type: APPROVAL_DECISION_EVENT,
            pluginId: PLUGIN_ID,
            approvalId: card.approvalId,
            memberId: str(card['memberId']),
            sessionId: session.sessionId,
            allowed: card.status === 'approved',
            ...(card.reason === undefined ? {} : { reason: card.reason }),
            // 标题让成员知道是哪一次申请；改过再拒时把改后的命令和路径也交出去，
            // 驱动按它们写「照这个重新申请」的话。批准时多带这两项也不影响成员。
            ...(card['title'] === undefined ? {} : { title: card['title'] }),
            ...(card['edit'] === undefined
              ? {}
              : { command: card.command, paths: [...card.paths] }),
            // 回答成员的问题时填的、选的：原样交给驱动，驱动按表单核过再交给成员。
            ...(op === 'approve' && isRecord(record['answers'])
              ? { answers: record['answers'] }
              : {}),
          });
          void decision;
        }
      } else if (op === 'edit') {
        const card = editCard(session, str(record['approvalId']), record['patch'] ?? {});
        if (card !== null) {
          emitAudit(ctx, {
            taskId: card.taskId,
            approvalId: card.approvalId,
            kind: 'command',
            payload: { command: card.command, paths: card.paths, edited: true },
          });
        } else {
          const notice = notify(session, {
            taskId: str(record['taskId'], 'task-unknown'),
            category: 'approval',
            message: '这张卡已经处理过，不能再改',
          });
          ctx.emit(APPROVAL_NOTICE_EVENT, {
            type: APPROVAL_NOTICE_EVENT,
            pluginId: PLUGIN_ID,
            taskId: notice.taskId,
            category: notice.category,
            delayed: notice.delayed,
            message: notice.message,
          });
          return;
        }
      } else if (op === 'execute') {
        const result = checkBeforeExecute(session, str(record['approvalId']), {
          command: str(record['command']),
          paths: Array.isArray(record['paths']) ? record['paths'] : [],
          workCopy: str(record['workCopy']),
        });
        if (result === null) {
          return;
        }
        const card = result.card;
        if (card !== null) {
          emitAudit(ctx, {
            taskId: card.taskId,
            approvalId: card.approvalId,
            kind: result.allowed ? 'result' : 'binding_mismatch',
            payload: {
              allowed: result.allowed,
              expected: result.expected,
              actual: result.actual,
              command: str(record['command']),
            },
          });
          if (!result.allowed) {
            const notice = notify(session, {
              taskId: card.taskId,
              category: card.category,
              message: '批准对象已变化，已打回待批',
            });
            ctx.emit(APPROVAL_NOTICE_EVENT, {
              type: APPROVAL_NOTICE_EVENT,
              pluginId: PLUGIN_ID,
              taskId: notice.taskId,
              category: notice.category,
              delayed: notice.delayed,
              message: notice.message,
            });
          }
          ctx.emit(APPROVAL_DECISION_EVENT, {
            type: APPROVAL_DECISION_EVENT,
            pluginId: PLUGIN_ID,
            approvalId: card.approvalId,
            memberId: str(card['memberId']),
            sessionId: session.sessionId,
            allowed: result.allowed,
            reason: result.reason,
          });
        }
      } else if (op === 'plan') {
        const plan = enqueuePlan(session, record);
        emitAudit(ctx, {
          taskId: plan.taskId,
          approvalId: plan.id,
          kind: 'task_card',
          payload: { steps: plan.steps, plan: true },
        });
      } else if (op === 'planWrite') {
        const result = holdPlanWrite(session, str(record['planId']), record['write'] ?? {});
        if (result.held) {
          const notice = notify(session, {
            taskId: result.plan?.taskId ?? 'task-unknown',
            category: 'plan',
            message: '计划未批准前的写操作已暂缓',
          });
          ctx.emit(APPROVAL_NOTICE_EVENT, {
            type: APPROVAL_NOTICE_EVENT,
            pluginId: PLUGIN_ID,
            taskId: notice.taskId,
            category: notice.category,
            delayed: notice.delayed,
            message: notice.message,
          });
        } else {
          const plan = result.plan;
          if (plan !== null && plan.approved) {
            emitAudit(ctx, {
              taskId: plan.taskId,
              approvalId: plan.id,
              kind: 'result',
              payload: { executed: true, command: str(record['command']), afterPlan: true },
            });
          }
        }
      } else if (op === 'revisePlan' || op === 'dropPlan') {
        // 「接着改」让成员按意见重拆；「不做了」整个不要，决定里带 dropped，群服务不再叫成员重拆。
        const dropped = op === 'dropPlan';
        const plan = (dropped ? dropPlan : revisePlan)(
          session,
          str(record['planId']),
          str(record['reason']),
        );
        if (plan !== null) {
          emitAudit(ctx, {
            taskId: plan.taskId,
            approvalId: plan.id,
            kind: 'approval',
            actor: '用户',
            payload: {
              plan: true,
              approved: false,
              reason: str(record['reason']),
              ...(dropped ? { dropped: true } : {}),
            },
          });
          ctx.emit(APPROVAL_DECISION_EVENT, {
            type: APPROVAL_DECISION_EVENT,
            pluginId: PLUGIN_ID,
            approvalId: plan.id,
            memberId: '',
            sessionId: session.sessionId,
            allowed: false,
            reason: str(record['reason']),
            ...(dropped ? { dropped: true } : {}),
          });
        }
      } else if (op === 'executePlan') {
        const plan = approvePlan(session, str(record['planId']));
        if (plan !== null) {
          const approver = str(record['approver'], '用户');
          emitAudit(ctx, {
            taskId: plan.taskId,
            approvalId: plan.id,
            kind: 'approval',
            actor: approver,
            payload: { plan: true, approved: true, approver },
          });
          ctx.emit(APPROVAL_DECISION_EVENT, {
            type: APPROVAL_DECISION_EVENT,
            pluginId: PLUGIN_ID,
            approvalId: plan.id,
            memberId: '',
            sessionId: session.sessionId,
            allowed: true,
            reason: '按此执行',
          });
        }
      } else if (op === 'interrupt') {
        setInterrupt(session, str(record['kind']), record['value'] === true);
      } else {
        return;
      }
      emitState(session);
    });
    const stopMember = ctx.on('member/update', (payload) => {
      const record = isRecord(payload) ? payload : {};
      const kind = str(record['kind']);
      const text = str(record['text']);
      if (kind !== 'plan' && kind !== 'tool_call') {
        return;
      }
      let detail = {};
      try {
        const parsed = JSON.parse(text);
        if (isRecord(parsed)) {
          detail = parsed;
        }
      } catch {
        return;
      }
      const session = sessionFor(record);
      const taskId = str(detail['taskId'], 'task-unknown');
      if (kind === 'plan') {
        if (detail['planMode'] !== true || !Array.isArray(detail['plan'])) {
          return;
        }
        const plan = enqueuePlan(session, {
          taskId,
          goal: str(detail['goal']),
          memberId: str(record['memberId']),
          steps: detail['plan'],
        });
        emitAudit(ctx, {
          taskId: plan.taskId,
          approvalId: plan.id,
          kind: 'task_card',
          payload: { steps: plan.steps, plan: true },
        });
        emitState(session);
        return;
      }
      const plan = session.plans.find((item) => item.taskId === taskId && item.expired !== true);
      if (plan === undefined || !str(detail['command']).toLowerCase().startsWith('write')) {
        return;
      }
      if (!plan.approved) {
        const result = holdPlanWrite(session, plan.id, detail);
        if (result.held) {
          const notice = notify(session, {
            taskId: plan.taskId,
            category: 'plan',
            message: '计划未批准前的写操作已暂缓',
          });
          ctx.emit(APPROVAL_NOTICE_EVENT, {
            type: APPROVAL_NOTICE_EVENT,
            pluginId: PLUGIN_ID,
            taskId: notice.taskId,
            category: notice.category,
            delayed: notice.delayed,
            message: notice.message,
          });
          emitState(session);
        }
        return;
      }
      emitAudit(ctx, {
        taskId: plan.taskId,
        approvalId: plan.id,
        kind: 'result',
        payload: { executed: true, command: str(detail['command']), afterPlan: true },
      });
      emitState(session);
    });

    return () => {
      stopCommand?.();
      stopMember?.();
    };
  }, 'approvals:commands');

  for (const session of restored) {
    emitState(session);
  }
  emitState(sessionFor({}));
  return undefined;
}
