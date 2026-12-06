/**
 * 审批卡和计划落盘：基座提供的 approvals:store 服务（存储包里 002、016 两个迁移的表）。
 * 装好时未决卡全部读回、已决卡只读最近 50 张；还挂着没定的一律标成已失效：提它的成员那一轮跟着应用一起断了，批了也没人接。
 * 之后每次推审批状态之前，把这个会话里变了的卡和计划写进去。
 * 没有这个服务（单测里的假上下文）就只在内存里，跟落盘之前一样。
 */

/** 和存储包的 APPROVALS_STORE_SERVICE 同值；审批插件的清单 requires 里写了它。 */
export const APPROVALS_STORE_SERVICE = 'approvals:store';

/** 重启时还没定的卡和计划：写进卡上的原因，签条照它说。 */
export const RESTART_REASON = '风重启过，成员那一轮断了，这一步没做';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isApprovalsStore(value) {
  return (
    isRecord(value) &&
    typeof value['load'] === 'function' &&
    typeof value['putCard'] === 'function' &&
    typeof value['putPlan'] === 'function'
  );
}

/** 读回来的卡：形状对得上才收，路径一定是数组。 */
function cardOf(value) {
  if (!isRecord(value) || typeof value['approvalId'] !== 'string' || value['approvalId'] === '') {
    return null;
  }
  return {
    ...value,
    paths: Array.isArray(value['paths'])
      ? value['paths'].filter((item) => typeof item === 'string')
      : [],
  };
}

function planOf(value) {
  if (!isRecord(value) || typeof value['id'] !== 'string' || value['id'] === '') {
    return null;
  }
  return {
    ...value,
    steps: Array.isArray(value['steps'])
      ? value['steps'].filter((item) => typeof item === 'string')
      : [],
  };
}

/** 计划还在等你点头：没批、没退回、也没失效。 */
export function planIsOpen(plan) {
  return plan.approved !== true && plan.revised !== true && plan.expired !== true;
}

const IN_MEMORY = Object.freeze({
  restore() {
    return [];
  },
  save() {},
});

export function createApprovalsPersistence(store, now = () => Date.now()) {
  if (!isApprovalsStore(store)) {
    return IN_MEMORY;
  }
  /** 上次写进去的那份：没变就不再写（「最近」按写入时刻排，重写会把旧卡排到前面）。 */
  const written = new Map();

  function put(kind, sessionId, item) {
    const key = `${kind}:${kind === 'card' ? item.approvalId : item.id}`;
    const json = JSON.stringify(item);
    if (written.get(key) === json) {
      return;
    }
    if (kind === 'card') {
      store.putCard(sessionId, item);
    } else {
      store.putPlan(sessionId, item);
    }
    written.set(key, json);
  }

  /** 推这个会话的审批状态前：变了的卡和计划写进去。 */
  function save(session) {
    for (const card of session.queue) {
      put('card', session.sessionId, card);
    }
    for (const plan of session.plans) {
      put('plan', session.sessionId, plan);
    }
  }

  return {
    /**
     * 装好时调一次：卡和计划放回各自的会话（sessionFor 按会话号取或建），还没定的改成已失效并写回库里。
     * 返回放了东西的会话，好各推一份状态。
     */
    restore(sessionFor) {
      // 已决卡只放回最近 50 张；未决卡由 loadPending 全量读回，一张都不被上限挤掉。
      const snapshot = store.load({ cards: 50 });
      const pendingCards = typeof store.loadPending === 'function' ? store.loadPending() : [];
      const touched = new Map();

      function restoreCard(stored, markPending) {
        const card = cardOf(stored.card);
        if (card === null) return;
        const session = sessionFor({ sessionId: stored.sessionId });
        written.set(`card:${card.approvalId}`, JSON.stringify(card));
        if (markPending && card.status === 'pending') {
          card.status = 'expired';
          card.reason = RESTART_REASON;
          card.restarted = true;
          card.updatedAt = now();
        }
        session.queue.push(card);
        touched.set(session.sessionId, session);
      }

      for (const stored of snapshot.cards) {
        restoreCard(stored, false);
      }
      for (const stored of pendingCards) {
        restoreCard(stored, true);
      }
      for (const stored of snapshot.plans) {
        const plan = planOf(stored.plan);
        if (plan === null) continue;
        const session = sessionFor({ sessionId: stored.sessionId });
        written.set(`plan:${plan.id}`, JSON.stringify(plan));
        if (planIsOpen(plan)) {
          plan.expired = true;
          plan.reason = RESTART_REASON;
          plan.updatedAt = now();
        }
        session.plans.push(plan);
        touched.set(session.sessionId, session);
      }
      for (const session of touched.values()) {
        save(session);
      }
      return [...touched.values()];
    },
    save,
  };
}
