import type { DatabaseSync } from 'node:sqlite';
import type { Store } from '@feng/store';
import { AppError, type AuditEntryEvent, type AuditKind } from '@feng/contracts';
import { GENESIS_PREV_HASH, auditRowHash } from '../../../packages/store/audit-chain.cjs';
import { log, type Log } from './log';

/**
 * 链断标记：链断时写一条这种记录，声明「链从这里重新起头」。
 * kind 与 prev_hash 这两个值 scripts/audit-verify.mjs 也要认，改这里必须同步改那边。
 */
const CHAIN_BREAK_KIND = 'chain_break_marker';
const CHAIN_RESTART_PREV_HASH = 'chain-restart';

/** 链断错误带上出问题的记录 id，写标记时要指明断在哪一条。 */
class AuditChainBrokenError extends AppError {
  constructor(
    readonly brokenId: number,
    message: string,
  ) {
    super('audit-chain-broken', message);
  }
}

function isRestartMarker(row: AuditRow): boolean {
  return String(row.kind) === CHAIN_BREAK_KIND;
}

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
    if (isRestartMarker(last)) {
      // 标记是链的新起点：它自己的 row_hash 照常算，但 prev_hash 故意不接上一条。
      // 只校 row_hash，不往下核 prev_hash，直接把它当新链头。
      if (String(last.row_hash) !== rowHashOf(last)) {
        throw new AuditChainBrokenError(
          Number(last.id),
          `审计哈希链断裂：第 ${Number(last.id)} 条重新起头标记的哈希与内容对不上，先跑 audit:verify`,
        );
      }
      return String(last.row_hash);
    }
    for (const [index, row] of rows.entries()) {
      const expected = rowHashOf(row);
      if (String(row.row_hash) !== expected) {
        throw new AuditChainBrokenError(
          Number(row.id),
          `审计哈希链断裂：第 ${Number(row.id)} 条记录的哈希与内容对不上，先跑 audit:verify`,
        );
      }
      if (isRestartMarker(row)) {
        continue; // 倒数第二条若是标记，它的 prev_hash 本来就不接上一条
      }
      const previous = rows[index + 1];
      // 尾巴第二条的前一条没取出来，它的 prev_hash 没法核对，交给 audit:verify 全量核；
      // 只有最后一条是最老的一条（表里没有更早记录）时，才要求它接在创世哈希后面。
      const expectPrev =
        previous !== undefined ? String(previous.row_hash) : index === 0 ? GENESIS_PREV_HASH : null;
      if (expectPrev !== null && String(row.prev_hash) !== expectPrev) {
        throw new AuditChainBrokenError(
          Number(row.id),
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

  /** 链断时写一条「链从这里重新起头」的标记，返回它的 row_hash 供本次审计接链。 */
  function writeRestartMarker(brokenId: number, createdAt: number): string {
    const id = reserveId();
    const payload = JSON.stringify({ note: '链从这里重新起头', brokenAtId: brokenId });
    const rowHash = auditRowHash({
      prevHash: CHAIN_RESTART_PREV_HASH,
      id,
      createdAt,
      taskId: '',
      approvalId: '',
      kind: CHAIN_BREAK_KIND,
      actor: 'audit',
      payload,
    });
    insert.run(
      id,
      '',
      '',
      CHAIN_BREAK_KIND,
      'audit',
      payload,
      createdAt,
      CHAIN_RESTART_PREV_HASH,
      rowHash,
    );
    return rowHash;
  }

  return {
    append(entry) {
      const createdAt = typeof entry.at === 'number' ? Math.trunc(entry.at) : Date.now();
      const payload = JSON.stringify(entry.payload ?? {});
      try {
        let prevHash: string;
        try {
          prevHash = chainTailHash();
        } catch (error: unknown) {
          if (!(error instanceof AuditChainBrokenError)) throw error;
          // 第一次碰到这条断链：写一条重新起头标记，本次审计接在标记后面继续写。
          // 标记之后的链头正常，后续 append 不会再进到这里，同一处断只记一次 log.error。
          prevHash = writeRestartMarker(error.brokenId, createdAt);
          logger.error(
            'base:audit',
            `审计链断裂（audit-chain-broken）：第 ${error.brokenId} 条对不上，已写「链从这里重新起头」标记，后续审计从新链继续：${error.message}`,
          );
        }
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
        // 写失败不往事件总线的回调栈里抛：单独记下这条事件、返回失败结果。
        // 链断已在上面就地重新起头，不会走到这里；这里只处理 insert 失败、读回失败等。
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
