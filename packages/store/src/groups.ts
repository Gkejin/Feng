import type { Store } from './db.js';

/**
 * 群与消息落盘：基座按 004、008、012、015 几个迁移的表存群、会话、消息和群服务别的状态，
 * 群服务经这个服务读写，重启不丢。
 */
export const GROUPS_STORE_SERVICE = 'groups:store';

/** 群：roster 是成员名单原样（编号、显示名、状态等），roles 是群里启用的角色。时间都是毫秒时间戳。 */
export interface GroupRecord {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly string[];
  readonly roster: readonly Readonly<Record<string, unknown>>[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface GroupSessionRecord {
  readonly id: string;
  readonly groupId: string;
  readonly title: string;
  readonly titleSource: string;
  readonly archived: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** 分叉出来的会话：从哪个会话、哪条消息分出来；不是分叉的留空。 */
  readonly sourceSessionId?: string | null;
  readonly forkMessageId?: string | null;
  /** 最近一次归档的时刻；没归档过留空。 */
  readonly archivedAt?: number | null;
  /** 进「最近删除」的时刻；没删是 null。 */
  readonly deletedAt?: number | null;
}

/** 时间线上的一条：固定列之外的字段整份放进 extra，读回来原样摊开。 */
export interface GroupMessageRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly groupId: string;
  readonly text: string;
  readonly memberId: string;
  readonly role: string;
  readonly at: number;
  readonly seq: number;
  readonly extra: Readonly<Record<string, unknown>>;
}

/** 群服务别的状态（排队等发、草稿、收件箱、用量、压缩记录、预览）：按类别和编号各存一份，形状由群服务定。 */
export interface GroupExtraRecord {
  readonly kind: string;
  readonly id: string;
  readonly payload: unknown;
}

export interface GroupsSnapshot {
  readonly groups: readonly GroupRecord[];
  readonly sessions: readonly GroupSessionRecord[];
  readonly messages: readonly GroupMessageRecord[];
  readonly extras: readonly GroupExtraRecord[];
}

/**
 * 写入一律按编号覆盖。会话所属的群、消息所属的会话还不在库里时不写，返回 false：
 * 没进群的临时会话（派活等老路子）只留在内存里，跟落盘之前一样。
 */
export interface GroupsStore {
  readonly load: () => GroupsSnapshot;
  readonly putGroup: (record: GroupRecord) => boolean;
  readonly putSession: (record: GroupSessionRecord) => boolean;
  readonly putMessage: (record: GroupMessageRecord) => boolean;
  /** 存一份别的状态；payload 给 null 就删掉这一份。 */
  readonly putExtra: (kind: string, id: string, payload: unknown) => void;
  /** 彻底删掉一个会话和它的消息，找不回来。 */
  readonly deleteSession: (sessionId: string) => void;
  /** 彻底删掉一个群；群里还有会话时不删、返回 false。群里的会话由删会话路径先删。 */
  readonly deleteGroup: (groupId: string) => boolean;
  /**
   * 一批写入放进同一个事务：一次删几百个对话时只落一次盘，不是每条各提交一次（各提交一次几百条要十来秒）。
   * 可以套着用；里面出错整批退回。
   */
  readonly batch: <T>(work: () => T) => T;
}

interface GroupRow {
  readonly id: string;
  readonly name: string;
  readonly roles: string;
  readonly members: string;
  readonly created_at: number;
  readonly updated_at: number;
}

interface SessionRow {
  readonly id: string;
  readonly group_id: string;
  readonly title: string;
  readonly title_source: string;
  readonly archived: number;
  readonly created_at: number;
  readonly updated_at: number;
  readonly source_session_id: string | null;
  readonly fork_message_id: string | null;
  readonly archived_at: number | null;
  readonly deleted_at: number | null;
}

interface MessageRow {
  readonly id: string;
  readonly session_id: string;
  readonly group_id: string;
  readonly text: string;
  readonly member_id: string;
  readonly role: string;
  readonly at: number;
  readonly seq: number;
  readonly extra: string;
}

interface ExtraRow {
  readonly kind: string;
  readonly id: string;
  readonly payload: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(text: string): string[] {
  const value = parseJson(text);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function recordList(text: string): Record<string, unknown>[] {
  const value = parseJson(text);
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function timeOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

export function createGroupsStore(store: Store): GroupsStore {
  const db = store.db;
  const selectGroups = db.prepare(
    'SELECT id, name, roles, members, created_at, updated_at FROM groups ORDER BY created_at, id',
  );
  const selectSessions = db.prepare(
    'SELECT id, group_id, title, title_source, archived, created_at, updated_at, source_session_id, fork_message_id, archived_at, deleted_at FROM sessions ORDER BY created_at, id',
  );
  const selectMessages = db.prepare(
    'SELECT id, session_id, group_id, text, member_id, role, at, seq, extra FROM messages ORDER BY at, seq, id',
  );
  const selectExtras = db.prepare('SELECT kind, id, payload FROM group_extras ORDER BY kind, id');
  const hasGroup = db.prepare('SELECT 1 AS found FROM groups WHERE id = ?');
  const hasSession = db.prepare('SELECT 1 AS found FROM sessions WHERE id = ? AND group_id = ?');
  const upsertGroup = db.prepare(`
    INSERT INTO groups (id, name, roles, members, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      roles = excluded.roles,
      members = excluded.members,
      updated_at = excluded.updated_at
  `);
  const upsertSession = db.prepare(`
    INSERT INTO sessions (id, group_id, title, title_source, archived, created_at, updated_at,
      source_session_id, fork_message_id, archived_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      group_id = excluded.group_id,
      title = excluded.title,
      title_source = excluded.title_source,
      archived = excluded.archived,
      updated_at = excluded.updated_at,
      source_session_id = excluded.source_session_id,
      fork_message_id = excluded.fork_message_id,
      archived_at = excluded.archived_at,
      deleted_at = excluded.deleted_at
  `);
  const upsertMessage = db.prepare(`
    INSERT INTO messages (id, session_id, group_id, text, member_id, role, at, seq, extra)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      text = excluded.text,
      role = excluded.role,
      at = excluded.at,
      seq = excluded.seq,
      extra = excluded.extra
  `);
  const upsertExtra = db.prepare(`
    INSERT INTO group_extras (kind, id, payload, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(kind, id) DO UPDATE SET
      payload = excluded.payload,
      updated_at = excluded.updated_at
  `);
  const deleteExtra = db.prepare('DELETE FROM group_extras WHERE kind = ? AND id = ?');
  // 先删消息再删会话本身：消息的外键指向 sessions，顺序反了会删不掉。
  // 审批卡、计划、定时调度都带 session_id，属这个会话的一起删，别让它们留成孤儿。
  // 收件箱、压缩记录这些挂在 group_extras 里，群服务按内存状态同步时自己删。
  const deleteSessionStatements = [
    db.prepare('DELETE FROM messages WHERE session_id = ?'),
    db.prepare('DELETE FROM approvals WHERE session_id = ?'),
    db.prepare('DELETE FROM approval_plans WHERE session_id = ?'),
    db.prepare('DELETE FROM schedules WHERE session_id = ?'),
    db.prepare('DELETE FROM sessions WHERE id = ?'),
  ];
  /**
   * node:sqlite 没有 .transaction()，事务边界手写，用保存点：在外层 batch 里也能套着用，
   * 不在事务里时它自己就开一个。中途出错退回到保存点，不留半个会话。
   */
  function inSavepoint<T>(work: () => T): T {
    db.exec('SAVEPOINT groups_write');
    try {
      const result = work();
      db.exec('RELEASE groups_write');
      return result;
    } catch (error: unknown) {
      db.exec('ROLLBACK TO groups_write');
      db.exec('RELEASE groups_write');
      throw error;
    }
  }
  function deleteSessionRows(sessionId: string): void {
    inSavepoint(() => {
      for (const statement of deleteSessionStatements) statement.run(sessionId);
    });
  }
  const hasGroupSessions = db.prepare('SELECT 1 AS found FROM sessions WHERE group_id = ? LIMIT 1');
  const deleteGroupRow = db.prepare('DELETE FROM groups WHERE id = ?');
  /** 删群：群里还有会话就不删、回 false；会话由删会话路径先删干净，这里只摘群本身。 */
  function deleteGroupRows(groupId: string): boolean {
    return inSavepoint(() => {
      if (hasGroupSessions.get(groupId) !== undefined) return false;
      return deleteGroupRow.run(groupId).changes > 0;
    });
  }

  return {
    load() {
      const groups = (selectGroups.all() as unknown as GroupRow[]).map((row) => ({
        id: row.id,
        name: row.name,
        roles: stringList(row.roles),
        roster: recordList(row.members),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
      }));
      const sessions = (selectSessions.all() as unknown as SessionRow[]).map((row) => ({
        id: row.id,
        groupId: row.group_id,
        title: row.title,
        titleSource: row.title_source,
        archived: Number(row.archived) !== 0,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
        sourceSessionId: textOrNull(row.source_session_id),
        forkMessageId: textOrNull(row.fork_message_id),
        archivedAt: row.archived_at === null ? null : Number(row.archived_at),
        deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
      }));
      const messages = (selectMessages.all() as unknown as MessageRow[]).map((row) => {
        const extra = parseJson(row.extra);
        return {
          id: row.id,
          sessionId: row.session_id,
          groupId: row.group_id,
          text: row.text,
          memberId: row.member_id,
          role: row.role,
          at: Number(row.at),
          seq: Number(row.seq),
          extra: isRecord(extra) ? extra : {},
        };
      });
      const extras = (selectExtras.all() as unknown as ExtraRow[]).map((row) => ({
        kind: row.kind,
        id: row.id,
        payload: parseJson(row.payload),
      }));
      return { groups, sessions, messages, extras };
    },
    putGroup(record) {
      upsertGroup.run(
        record.id,
        record.name,
        JSON.stringify(record.roles),
        JSON.stringify(record.roster),
        Math.trunc(record.createdAt),
        Math.trunc(record.updatedAt),
      );
      return true;
    },
    putSession(record) {
      if (hasGroup.get(record.groupId) === undefined) {
        return false;
      }
      upsertSession.run(
        record.id,
        record.groupId,
        record.title,
        record.titleSource,
        record.archived ? 1 : 0,
        Math.trunc(record.createdAt),
        Math.trunc(record.updatedAt),
        textOrNull(record.sourceSessionId),
        textOrNull(record.forkMessageId),
        timeOrNull(record.archivedAt),
        timeOrNull(record.deletedAt),
      );
      return true;
    },
    putMessage(record) {
      if (hasSession.get(record.sessionId, record.groupId) === undefined) {
        return false;
      }
      upsertMessage.run(
        record.id,
        record.sessionId,
        record.groupId,
        record.text,
        record.memberId,
        record.role,
        Math.trunc(record.at),
        Math.trunc(record.seq),
        JSON.stringify(record.extra),
      );
      return true;
    },
    putExtra(kind, id, payload) {
      if (payload === null || payload === undefined) {
        deleteExtra.run(kind, id);
        return;
      }
      upsertExtra.run(kind, id, JSON.stringify(payload), Date.now());
    },
    deleteSession(sessionId) {
      deleteSessionRows(sessionId);
    },
    deleteGroup(groupId) {
      return deleteGroupRows(groupId);
    },
    batch(work) {
      return inSavepoint(work);
    },
  };
}
