import type { DatabaseSync } from 'node:sqlite';
import type { Store } from '@feng/store';
import { AppError, type AuditEntryEvent, type AuditKind } from '@feng/contracts';
import { GENESIS_PREV_HASH, auditRowHash } from '../../../packages/store/audit-chain.cjs';
import { log, type Log } from './log';

export interface AuditEntry {
  readonly id: number;
  readonly taskId: string;
  readonly approvalId: string;
  readonly kind: AuditKind;
  readonly actor: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: number;
}

interface AuditRow {
  id: number;
  task_id: string;
  approval_id: string;
  kind: string;
  actor: string;
  payload: string;
  created_at: number;
}

/** 带哈希列的一行；哈希列只在写入路径内部用，不对外暴露（AuditEntry 的形状不变）。 */
interface AuditHashRow extends AuditRow {
  prev_hash: string;
  row_hash: string;
}

/** append 失败时的结果：写库/链断裂/库损坏都不抛异常，返回这个对象；id 恒为 -1 表示没落库。 */
export interface AuditAppendFailure {
  readonly ok: false;
  readonly reason: string;
  readonly eventType: string;
  readonly kind: AuditKind;
  readonly id: number;
  readonly taskId: string;
  readonly approvalId: string;
  readonly actor: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: number;
}

/** append 的结果：成功是带 ok:true 的条目，失败是带原因的 AuditAppendFailure。 */
export type AuditAppendResult = (AuditEntry & { readonly ok: true }) | AuditAppendFailure;

export interface AuditWriter {
  append(entry: AuditEntryEvent): AuditAppendResult;
  listByTask(taskId: string): readonly AuditEntry[];
  listAll(): readonly AuditEntry[];
}

function parsePayload(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toEntry(row: AuditRow): AuditEntry {
  return {
    id: Number(row.id),
    taskId: String(row.task_id),
    approvalId: String(row.approval_id),
    kind: String(row.kind) as AuditKind,
    actor: String(row.actor),
    payload: parsePayload(String(row.payload)),
    createdAt: Number(row.created_at),
  };
}

/** 按 audit-chain.cjs 的口径算一行的 row_hash。 */
function rowHashOf(row: AuditHashRow): string {
  return auditRowHash({
    prevHash: String(row.prev_hash),
    id: Number(row.id),
    createdAt: Number(row.created_at),
    taskId: String(row.task_id),
    approvalId: String(row.approval_id),
    kind: String(row.kind),
    actor: String(row.actor),
    payload: String(row.payload),
  });
}

/**
 * 审计唯一写入口：只有这个文件里的 append() 会 INSERT audit。
 * 不提供任何改写或移除记录的方法、也不暴露 db，防止插件或路由绕过 append-only。
 *
 * M13 安全补项 1：每次追加都接在哈希链的尾巴上——
 * prev_hash 取上一条的 row_hash（第一条取 64 个 0），row_hash 由 audit-chain.cjs 算。
 * id 要参与哈希，而 id 是 INSERT 时才生成的，所以这里先按下一条该用的 id 显式占号再写。
 * 假设只有一个进程写审计（唯一写入口，见模块注释）；多进程同时写会撞 id 由主键拦下。
 */
export function createAuditWriter(store: Store, logger: Log = log): AuditWriter {
  const db: DatabaseSync = store.db;
  const insert = db.prepare(
    'INSERT INTO audit (id, task_id, approval_id, kind, actor, payload, created_at, prev_hash, row_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const byTask = db.prepare(
    'SELECT id, task_id, approval_id, kind, actor, payload, created_at FROM audit WHERE task_id = ? ORDER BY id ASC',
  );
  const all = db.prepare(
    'SELECT id, task_id, approval_id, kind, actor, payload, created_at FROM audit ORDER BY id ASC',
  );
  const tail = db.prepare(
    'SELECT id, task_id, approval_id, kind, actor, payload, created_at, prev_hash, row_hash FROM audit ORDER BY id DESC LIMIT 2',
  );
  const maxId = db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit');
  const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'audit'");

  /**
   * 取链尾的 row_hash，顺带核一遍链尾两条没被动过：改动中间一条要让后面第一条的 prev_hash 对不上，
   * 删掉一条要让后一条的 prev_hash 指不回前一条。
   * 只看尾巴两条是刻意的——全量重扫由 scripts/audit-verify.mjs 负责，写入不该被表长拖慢。
   */
  function chainTailHash(): string {
    const rows = tail.all() as unknown as AuditHashRow[];
    const last = rows[0];
    if (last === undefined) {
      return GENESIS_PREV_HASH;
    }
    for (const [index, row] of rows.entries()) {
      const expected = rowHashOf(row);
      if (String(row.row_hash) !== expected) {
        throw new AppError(
          'audit-chain-broken',
          `审计哈希链断裂：第 ${Number(row.id)} 条记录的哈希与内容对不上，先跑 audit:verify`,
        );
      }
      const previous = rows[index + 1];
      // 尾巴第二条的前一条没取出来，它的 prev_hash 没法核对，交给 audit:verify 全量核；
      // 只有最后一条是最老的一条（表里没有更早记录）时，才要求它接在创世哈希后面。
      const expectPrev =
        previous !== undefined ? String(previous.row_hash) : index === 0 ? GENESIS_PREV_HASH : null;
      if (expectPrev !== null && String(row.prev_hash) !== expectPrev) {
        throw new AppError(
          'audit-chain-broken',
          `审计哈希链断裂：第 ${Number(row.id)} 条的 prev_hash 指不回上一条，先跑 audit:verify`,
        );
      }
    }
    return String(last.row_hash);
  }

  /** 下一条该用的 id：AUTOINCREMENT 的序列号和现存最大 id 取大者加一，避免复用被删过的号。 */
  function reserveId(): number {
    const seqRow = sequence.get() as { seq?: number | bigint } | undefined;
    const maxRow = maxId.get() as { max_id?: number | bigint } | undefined;
    const fromSequence = Number(seqRow?.seq ?? 0);
    const fromMax = Number(maxRow?.max_id ?? 0);
    return Math.max(fromSequence, fromMax) + 1;
  }

  return {
    append(entry) {
      const createdAt = typeof entry.at === 'number' ? Math.trunc(entry.at) : Date.now();
      const payload = JSON.stringify(entry.payload ?? {});
      try {
        const prevHash = chainTailHash();
        const id = reserveId();
        const rowHash = auditRowHash({
          prevHash,
          id,
          createdAt,
          taskId: entry.taskId,
          approvalId: entry.approvalId,
          kind: entry.kind,
          actor: entry.actor,
          payload,
        });
        insert.run(
          id,
          entry.taskId,
          entry.approvalId,
          entry.kind,
          entry.actor,
          payload,
          createdAt,
          prevHash,
          rowHash,
        );
        const row = db
          .prepare(
            'SELECT id, task_id, approval_id, kind, actor, payload, created_at FROM audit WHERE id = ?',
          )
          .get(id) as AuditRow | undefined;
        if (row === undefined) {
          throw new Error('审计写入后读不到记录');
        }
        return { ...toEntry(row), ok: true as const };
      } catch (error: unknown) {
        // 写失败不往事件总线的回调栈里抛：单独记下这条事件、返回失败结果，后续 append 照常各写各的。
        const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        const code = error instanceof AppError ? error.code : 'audit-write-failed';
        logger.error(
          'base:audit',
          `审计写入失败（${code}）[${entry.type}/${entry.kind}] ${entry.taskId}/${entry.approvalId}：${reason}`,
        );
        return {
          ok: false as const,
          reason,
          eventType: entry.type,
          kind: entry.kind,
          id: -1,
          taskId: entry.taskId,
          approvalId: entry.approvalId,
          actor: entry.actor,
          payload: entry.payload ?? {},
          createdAt,
        };
      }
    },
    listByTask(taskId) {
      return (byTask.all(taskId) as unknown as AuditRow[]).map(toEntry);
    },
    listAll() {
      return (all.all() as unknown as AuditRow[]).map(toEntry);
    },
  };
}
