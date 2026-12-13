import type { Store } from './db.js';

/**
 * 审批卡和计划落盘：基座按 002、016 两个迁移的表存，审批插件经这个服务读写。
 * 重启后未决卡全部读回，已决卡只读最近 50 张；更早的已决卡留在库里备查，不读进内存。
 */
export const APPROVALS_STORE_SERVICE = 'approvals:store';

/**
 * 一张卡或一份计划，连同它所在的成员会话；卡和计划的形状由审批插件定，原样存、原样读回。
 * 「最近」按最后写入的时刻算：没变的卡不要重写，不然会排到前面去。
 */
export interface StoredApprovalCard {
  readonly sessionId: string;
  readonly card: Readonly<Record<string, unknown>>;
}

export interface StoredApprovalPlan {
  readonly sessionId: string;
  readonly plan: Readonly<Record<string, unknown>>;
}

export interface ApprovalsSnapshot {
  /** 按最初写进去的先后排。 */
  readonly cards: readonly StoredApprovalCard[];
  readonly plans: readonly StoredApprovalPlan[];
}

export interface ApprovalsLoadOptions {
  /** 最多读回几张已决卡、几份计划；默认 50 张已决、50 份。未决卡不受这个上限影响。 */
  readonly cards?: number;
  readonly plans?: number;
}

export interface ApprovalsStore {
  /** 读回最近的已决卡（不含未决）和计划；未决卡用 loadPending 全量读回。 */
  readonly load: (options?: ApprovalsLoadOptions) => ApprovalsSnapshot;
  /** 全部未决卡，张数不限：重启后一张都不落，不会被张数上限挤掉。 */
  readonly loadPending: () => readonly StoredApprovalCard[];
  /** 按审批编号覆盖；卡上没有审批编号就不写，返回 false。 */
  readonly putCard: (sessionId: string, card: Readonly<Record<string, unknown>>) => boolean;
  /** 按计划编号覆盖；没有编号就不写，返回 false。 */
  readonly putPlan: (sessionId: string, plan: Readonly<Record<string, unknown>>) => boolean;
}

const DEFAULT_CARD_LIMIT = 50;
const DEFAULT_PLAN_LIMIT = 50;

interface CardRow {
  readonly session_id: string;
  readonly card: string;
}

interface PlanRow {
  readonly session_id: string;
  readonly plan: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRecord(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function time(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : Date.now();
}

function limitOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

export function createApprovalsStore(store: Store): ApprovalsStore {
  const db = store.db;
  // 取最近写过的若干张，再按最初写进去的先后排回来（覆盖写不改 rowid），和重启前内存里的顺序一样。
  const selectCards = db.prepare(
    "SELECT session_id, card FROM (SELECT rowid AS r, session_id, card FROM approvals WHERE card != '{}' AND status != 'pending' ORDER BY updated_at DESC, id DESC LIMIT ?) ORDER BY r",
  );
  const selectPendingCards = db.prepare(
    "SELECT session_id, card FROM approvals WHERE card != '{}' AND status = 'pending' ORDER BY rowid",
  );
  const selectPlans = db.prepare(
    'SELECT session_id, plan FROM (SELECT rowid AS r, session_id, plan FROM approval_plans ORDER BY updated_at DESC, id DESC LIMIT ?) ORDER BY r',
  );
  const upsertCard = db.prepare(`
    INSERT INTO approvals (id, task_id, command, paths, work_copy, command_hash, status,
      created_at, updated_at, session_id, card)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      task_id = excluded.task_id,
      command = excluded.command,
      paths = excluded.paths,
      work_copy = excluded.work_copy,
      command_hash = excluded.command_hash,
      status = excluded.status,
      updated_at = excluded.updated_at,
      session_id = excluded.session_id,
      card = excluded.card
  `);
  const upsertPlan = db.prepare(`
    INSERT INTO approval_plans (id, session_id, task_id, plan, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      session_id = excluded.session_id,
      task_id = excluded.task_id,
      plan = excluded.plan,
      updated_at = excluded.updated_at
  `);

  return {
    load(options = {}) {
      const cards = (
        selectCards.all(limitOf(options.cards, DEFAULT_CARD_LIMIT)) as unknown as CardRow[]
      )
        .map((row) => ({ sessionId: row.session_id, card: parseRecord(row.card) }))
        .filter((row): row is StoredApprovalCard => row.card !== null);
      const plans = (
        selectPlans.all(limitOf(options.plans, DEFAULT_PLAN_LIMIT)) as unknown as PlanRow[]
      )
        .map((row) => ({ sessionId: row.session_id, plan: parseRecord(row.plan) }))
        .filter((row): row is StoredApprovalPlan => row.plan !== null);
      return { cards, plans };
    },
    loadPending() {
      return (selectPendingCards.all() as unknown as CardRow[])
        .map((row) => ({ sessionId: row.session_id, card: parseRecord(row.card) }))
        .filter((row): row is StoredApprovalCard => row.card !== null);
    },
    putCard(sessionId, card) {
      const approvalId = text(card['approvalId']);
      if (approvalId === '') {
        return false;
      }
      const paths = Array.isArray(card['paths'])
        ? card['paths'].filter((item): item is string => typeof item === 'string')
        : [];
      upsertCard.run(
        approvalId,
        text(card['taskId'], 'task-unknown'),
        text(card['command']),
        JSON.stringify(paths),
        text(card['workCopy']),
        text(card['commandHash']),
        text(card['status'], 'pending'),
        time(card['createdAt']),
        Date.now(),
        sessionId,
        JSON.stringify(card),
      );
      return true;
    },
    putPlan(sessionId, plan) {
      const id = text(plan['id']);
      if (id === '') {
        return false;
      }
      upsertPlan.run(
        id,
        sessionId,
        text(plan['taskId'], 'task-unknown'),
        JSON.stringify(plan),
        Date.now(),
      );
      return true;
    },
  };
}
