/**
 * 群和消息落盘：基座提供的 groups:store 服务（存储包里 004、008、012、015 几个迁移的表）。
 * 装好时整份读回来；之后每次往外推群状态、推时间线之前，把变了的群和会话、这次动到的消息、
 * 别的状态（排队等发、草稿、收件箱、用量、压缩记录、预览、会话种类、收起状态）写进去。
 * 没有这个服务（单测里的假上下文）就只在内存里，跟落盘之前一样。
 */
import { draftEntries, normalizeDraft, setDraft } from './drafts.mjs';
import { queueEntries, restoreQueue } from './queue.mjs';
import { normalizeGroupRoles, upsertInbox } from './state.mjs';
import { modeEntries, restoreMode } from './session-mode.mjs';
import { restoreScope, scopeEntries } from './session-scope.mjs';
import {
  migrateSessionModel,
  renameLegacyGroups,
  restoreSessionModel,
  sessionModelEntries,
} from './session-model.mjs';

/** 和存储包的 GROUPS_STORE_SERVICE 同值；群服务的清单 requires 里写了它。 */
export const GROUPS_STORE_SERVICE = 'groups:store';

/** 重启时还挂着等你批的那一步：提它的成员那一轮已经断了，签条改成已失效，记下是重启弄的，界面照它说。 */
export const EXPIRED_BY_RESTART = 'restart';

/** 读回来最多留这么多条压缩记录：界面只看最近的。 */
const MAX_COMPACTIONS = 200;

/** 消息表的固定列；其余字段（轮次、工具调用细节、发给谁、回的是哪张审批卡）整份进 extra。 */
const FIXED_MESSAGE_FIELDS = new Set([
  'id',
  'sessionId',
  'groupId',
  'text',
  'memberId',
  'role',
  'at',
  'seq',
]);

/** 「自动建过主对话」这个标记在 group_extras 里的编号。 */
const DEFAULT_GROUP_FLAG = 'default-group';

/**
 * 群服务别的状态：类别 → 从内存里取出这一类的全部「编号、内容」。
 * 收件箱只存没读的；读过的从库里删掉，重启后也用不上。
 */
const EXTRA_KINDS = Object.freeze({
  queue: (state) => queueEntries(state),
  draft: (state) => draftEntries(state),
  inbox: (state) => state.inbox.filter((entry) => !entry.read).map((entry) => [entry.id, entry]),
  /**
   * 用量按「日期|成员|对话」各存一份：同一成员同一天在两段对话里的用量是两行，
   * 只按「日期|成员」存的话后一段会盖掉前一段，重启后只剩一份。
   */
  usage: (state) =>
    state.usage.map((row) => [
      `${row.day}|${row.memberId}|${typeof row['sessionId'] === 'string' ? row['sessionId'] : ''}`,
      row,
    ]),
  compaction: (state) => state.context.map((row) => [row.id, row]),
  /** 会话种类（侧边会话标 side）：会话表没有这一列，按会话编号各存一份。 */
  sessionKind: (state) =>
    state.sessions
      .filter((session) => typeof session.kind === 'string' && session.kind !== '')
      .map((session) => [session.id, { kind: session.kind }]),
  /** 派活对话名超长截断时留的任务全名：会话表没有这一列，按会话编号各存一份。 */
  sessionFullTitle: (state) =>
    state.sessions
      .filter((session) => typeof session.fullTitle === 'string' && session.fullTitle !== '')
      .map((session) => [session.id, { fullTitle: session.fullTitle }]),
  /**
   * 收起状态（收起时刻、这次收起几条、要补上下文的成员）：会话表同样没有这几列，
   * 按会话编号各存一份；没收起过的会话不存，收起过的一次收起一份。
   */
  sessionRewind: (state) =>
    state.sessions
      .filter(
        (session) =>
          typeof session.rewoundAt === 'number' ||
          typeof session.rewoundCount === 'number' ||
          Array.isArray(session.rewindPending),
      )
      .map((session) => [
        session.id,
        {
          rewoundAt: typeof session.rewoundAt === 'number' ? session.rewoundAt : null,
          rewoundCount: typeof session.rewoundCount === 'number' ? session.rewoundCount : null,
          rewindPending: Array.isArray(session.rewindPending) ? [...session.rewindPending] : null,
        },
      ]),
  /** 会话自己的权限档和工作区（G2）：会话表没有这两列，按会话编号各存一份；没定过的不存。 */
  sessionScope: (state) => scopeEntries(state),
  /** 会话模型（G3）：来路、成员、主成员、派出方、所属主会话、原小组名，按会话编号各存一份。 */
  sessionModel: (state) => sessionModelEntries(state),
  /** 会话模式（G8）：计划或目标模式、目标进度、在等批的计划卡；普通模式不存。 */
  sessionMode: (state) => modeEntries(state),
  preview: (state) => (state.previews.sources.length > 0 ? [['state', state.previews]] : []),
  /** 自动建过「主对话」没有：建过一次就记下，群被删光之后也不再自动建。 */
  flag: (state) =>
    state.defaultGroupCreated === true ? [[DEFAULT_GROUP_FLAG, { created: true }]] : [],
  /**
   * 被移出群的人：groups 表没有这一列，按群编号各存一份；重启后点名他也不拉回群。
   */
  removedMembers: (state) =>
    state.groups
      .filter((group) => Array.isArray(group.removedMembers) && group.removedMembers.length > 0)
      .map((group) => [group.id, { members: [...group.removedMembers] }]),
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isGroupsStore(value) {
  return (
    isRecord(value) &&
    typeof value['load'] === 'function' &&
    typeof value['putGroup'] === 'function' &&
    typeof value['putSession'] === 'function' &&
    typeof value['putMessage'] === 'function' &&
    typeof value['putExtra'] === 'function'
  );
}

function groupRecord(group) {
  const roster = Array.isArray(group.roster) ? group.roster : group.members.map((id) => ({ id }));
  return {
    id: group.id,
    name: group.name,
    roles: [...group.roles],
    roster: roster.map((member) => ({ ...member })),
    /** 被移出的人：groups 表没有这一列，另存 group_extras；这里带上好让写入痕迹跟着变。 */
    removedMembers: Array.isArray(group.removedMembers) ? [...group.removedMembers] : [],
    createdAt: group.createdAt,
    updatedAt: group.updatedAt ?? group.createdAt,
  };
}

function sessionRecord(session) {
  return {
    id: session.id,
    groupId: session.groupId,
    title: session.title,
    titleSource: session.titleSource,
    archived: session.archived === true,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    sourceSessionId: session.sourceSessionId ?? null,
    forkMessageId: session.forkMessageId ?? null,
    /** 侧边会话标 'side'：会话表没有这一列，读回时由 group_extras 的 sessionKind 补上。 */
    kind: session.kind ?? null,
    archivedAt: session.archivedAt ?? null,
    deletedAt: session.deletedAt ?? null,
    rewoundAt: session.rewoundAt ?? null,
    rewoundCount: session.rewoundCount ?? null,
    rewindPending: session.rewindPending ?? null,
  };
}

/** 库里读回的会话：空着的几项不放进内存，界面照旧当「没有」。 */
function sessionFromRecord(record) {
  const session = {
    id: record.id,
    groupId: record.groupId,
    title: record.title,
    titleSource: record.titleSource,
    archived: record.archived,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
  if (typeof record.sourceSessionId === 'string') session.sourceSessionId = record.sourceSessionId;
  if (typeof record.forkMessageId === 'string') session.forkMessageId = record.forkMessageId;
  if (typeof record.kind === 'string' && record.kind !== '') session.kind = record.kind;
  if (typeof record.archivedAt === 'number') session.archivedAt = record.archivedAt;
  if (typeof record.deletedAt === 'number') session.deletedAt = record.deletedAt;
  if (typeof record.rewoundAt === 'number') session.rewoundAt = record.rewoundAt;
  if (typeof record.rewoundCount === 'number') session.rewoundCount = record.rewoundCount;
  if (
    Array.isArray(record.rewindPending) &&
    record.rewindPending.every((id) => typeof id === 'string')
  ) {
    session.rewindPending = [...record.rewindPending];
  }
  return session;
}

function messageRecord(message) {
  const extra = {};
  for (const [key, value] of Object.entries(message)) {
    if (!FIXED_MESSAGE_FIELDS.has(key) && value !== undefined) {
      extra[key] = value;
    }
  }
  return {
    id: message.id,
    sessionId: message.sessionId,
    groupId: message.groupId,
    text: message.text,
    memberId: message.memberId,
    role: message.role,
    at: message.at,
    seq: message.seq,
    extra,
  };
}

/** 打开时停在最近有动静的群：群自己改过的时刻和它各会话的最近动静取最晚的那个。 */
function latestGroupId(state) {
  let latest = '';
  let latestAt = -Infinity;
  for (const group of state.groups) {
    let at = group.updatedAt ?? group.createdAt;
    for (const session of state.sessions) {
      if (session.groupId === group.id) {
        at = Math.max(at, session.updatedAt);
      }
    }
    if (at > latestAt) {
      latest = group.id;
      latestAt = at;
    }
  }
  return latest;
}

/** 按会话编号存的几类：读回时交给各自的模块，会话不在了就不补。 */
const SESSION_EXTRA_RESTORE = Object.freeze({
  sessionScope: restoreScope,
  sessionModel: restoreSessionModel,
  sessionMode: restoreMode,
});

/** 别的状态读回内存：只收形状对得上的；会话不在了的排队、收件箱不要。 */
function restoreExtras(state, extras) {
  const sessionIds = new Set(state.sessions.map((session) => session.id));
  const compactions = [];
  for (const extra of extras) {
    const payload = extra.payload;
    if (extra.kind === 'queue') {
      if (sessionIds.has(extra.id)) restoreQueue(state, extra.id, payload);
    } else if (extra.kind === 'draft') {
      const draft = normalizeDraft(payload);
      if (draft !== null) setDraft(state, extra.id, draft);
    } else if (extra.kind === 'inbox') {
      // 「在跑」是重启前的样子，现在没人在跑了，不读回来。
      if (
        isRecord(payload) &&
        payload['kind'] !== 'running' &&
        sessionIds.has(payload['sessionId'])
      ) {
        state.inbox.push({ ...payload, read: false });
      }
    } else if (extra.kind === 'usage') {
      // 旧格式（编号「日期|成员」）存的内容可能不带对话号：跟 recordUsage 一样补成空串，
      // 免得读回的行和之后新记的行在同一对话里认不成同一行。编号不同，下次落盘会删掉旧那条。
      if (isRecord(payload)) {
        state.usage.push({
          ...payload,
          sessionId: typeof payload['sessionId'] === 'string' ? payload['sessionId'] : '',
        });
      }
    } else if (extra.kind === 'compaction') {
      if (isRecord(payload)) compactions.push({ ...payload });
    } else if (extra.kind === 'sessionKind') {
      // 侧边会话的 kind 不在会话表里：按会话编号存一份，会话还在就补回内存。
      const session = state.sessions.find((item) => item.id === extra.id);
      if (session !== undefined && isRecord(payload) && typeof payload['kind'] === 'string') {
        session.kind = payload['kind'];
      }
    } else if (extra.kind === 'sessionFullTitle') {
      // 派活对话的任务全名：会话还在、而且没被人改过名才补回内存。
      const session = state.sessions.find((item) => item.id === extra.id);
      if (
        session !== undefined &&
        session.titleSource !== 'renamed' &&
        isRecord(payload) &&
        typeof payload['fullTitle'] === 'string'
      ) {
        session.fullTitle = payload['fullTitle'];
      }
    } else if (extra.kind === 'sessionRewind') {
      // 收起状态也不在会话表里：会话还在才补回内存，没收起过的项读回就不带。
      const session = state.sessions.find((item) => item.id === extra.id);
      if (session !== undefined && isRecord(payload)) {
        if (typeof payload['rewoundAt'] === 'number') session.rewoundAt = payload['rewoundAt'];
        if (typeof payload['rewoundCount'] === 'number') {
          session.rewoundCount = payload['rewoundCount'];
        }
        if (
          Array.isArray(payload['rewindPending']) &&
          payload['rewindPending'].every((id) => typeof id === 'string')
        ) {
          session.rewindPending = [...payload['rewindPending']];
        }
      }
    } else if (Object.hasOwn(SESSION_EXTRA_RESTORE, extra.kind)) {
      SESSION_EXTRA_RESTORE[extra.kind](
        state.sessions.find((item) => item.id === extra.id),
        payload,
      );
    } else if (extra.kind === 'flag') {
      if (extra.id === DEFAULT_GROUP_FLAG && isRecord(payload)) {
        state.defaultGroupCreated = payload['created'] === true;
      }
    } else if (extra.kind === 'preview') {
      if (isRecord(payload) && Array.isArray(payload['sources'])) {
        state.previews = {
          instanceId: typeof payload['instanceId'] === 'string' ? payload['instanceId'] : '',
          sources: payload['sources'].filter(isRecord).map((source) => ({ ...source })),
          opens: typeof payload['opens'] === 'number' ? payload['opens'] : 0,
        };
      }
    }
  }
  compactions.sort((left, right) => Number(left['at'] ?? 0) - Number(right['at'] ?? 0));
  state.context.push(...compactions.slice(-MAX_COMPACTIONS));
}

/**
 * 重启时还挂着等你批的那几步：成员进程跟着应用一起没了，没人再等这张卡。
 * 签条改成已失效、写明原因，收件箱「等你回复」里记一条你没回复的；返回改过的消息，好写回库里。
 */
function expireWaitingApprovals(state) {
  const changed = [];
  for (const message of state.messages) {
    const detail = message.detail;
    if (message.role !== 'tool_call' || !isRecord(detail) || detail['approval'] !== 'pending') {
      continue;
    }
    message.detail = {
      ...detail,
      approval: 'expired',
      approvalExpiredBy: EXPIRED_BY_RESTART,
      ...(detail['kind'] === 'question' ? { status: 'completed' } : {}),
    };
    changed.push(message);
    upsertInbox(state, {
      sessionId: message.sessionId,
      groupId: message.groupId,
      memberId: message.memberId,
      kind: 'waiting_reply',
      reason: 'missed_approval',
      message: `你没回复：${message.text}`,
      at: message.at,
    });
  }
  return changed;
}

const IN_MEMORY = Object.freeze({
  restore() {},
  sync() {},
  saveItems() {},
  deleteSession() {},
  batch(work) {
    return work();
  },
});

export function createGroupsPersistence(store) {
  if (!isGroupsStore(store)) {
    return IN_MEMORY;
  }
  /** 群和会话上次写进去的那份，没变就不再写。 */
  const written = new Map();
  /** 别的状态按类别各记一份「编号 → 上次写进去的」，没变就不再写，没了就删。 */
  const extrasWritten = new Map(Object.keys(EXTRA_KINDS).map((kind) => [kind, new Map()]));
  /** 写成了的消息；没写成的（所属会话还没进库）不记，下次同步再试。 */
  const settled = new Set();

  function syncStructure(state) {
    const liveGroupIds = new Set(state.groups.map((group) => group.id));
    for (const group of state.groups) {
      const record = groupRecord(group);
      const key = `group:${group.id}`;
      const json = JSON.stringify(record);
      if (written.get(key) !== json) {
        store.putGroup(record);
        written.set(key, json);
      }
    }
    // 内存里已经没有、上次写过的群：从库里删掉，别让删掉的群重启后又回来。
    // 群里的会话由删会话路径先删，库里还剩会话时 store.deleteGroup 会拒绝，下次同步再试。
    if (typeof store.deleteGroup === 'function') {
      for (const key of [...written.keys()]) {
        if (!key.startsWith('group:')) continue;
        const id = key.slice('group:'.length);
        if (liveGroupIds.has(id)) continue;
        if (store.deleteGroup(id)) written.delete(key);
      }
    }
    for (const session of state.sessions) {
      const record = sessionRecord(session);
      const key = `session:${session.id}`;
      const json = JSON.stringify(record);
      if (written.get(key) !== json) {
        // 没进群的临时会话写不进去（库里没有它的群）：写不成就不记，等群写进库后的下次同步再试。
        if (store.putSession(record)) {
          written.set(key, json);
        }
      }
    }
  }

  /** 别的状态：变了的写、没了的删。 */
  function syncExtras(state) {
    for (const [kind, entriesOf] of Object.entries(EXTRA_KINDS)) {
      const before = extrasWritten.get(kind);
      const seen = new Set();
      for (const [id, payload] of entriesOf(state)) {
        seen.add(id);
        const json = JSON.stringify(payload);
        if (before.get(id) !== json) {
          store.putExtra(kind, id, payload);
          before.set(id, json);
        }
      }
      for (const id of [...before.keys()]) {
        if (!seen.has(id)) {
          store.putExtra(kind, id, null);
          before.delete(id);
        }
      }
    }
  }

  function saveMessage(message) {
    // 所属会话还没进库时写不进去：写不成就不记，下次同步再试。
    if (store.putMessage(messageRecord(message))) {
      settled.add(message.id);
    }
  }

  function syncNewMessages(state) {
    for (const message of state.messages) {
      if (!settled.has(message.id)) {
        saveMessage(message);
      }
    }
  }

  /** 一批写入同一个事务；存储没给 batch（老版本、单测替身）就照旧一条条写。 */
  function batch(work) {
    return typeof store.batch === 'function' ? store.batch(work) : work();
  }

  /** 推群状态前要写的三样：结构、还没写过的消息、别的状态。一次删几百个对话也只提交一次。 */
  function syncAll(state) {
    batch(() => {
      syncStructure(state);
      syncNewMessages(state);
      syncExtras(state);
    });
  }

  return {
    /**
     * 装好时调一次：库里的群、会话、消息、别的状态放回内存。还在长的回复一律当已经说完
     * （库里的在长标记也一并改写成已说完），还在等你批的签条一律当已失效（成员那一轮跟着应用一起断了），
     * 改过的立刻同步写回库里。
     */
    restore(state) {
      const snapshot = store.load();
      // 被移出的人存在 group_extras 里（groups 表没有这一列）：先按群编号收好。
      const removedByGroup = new Map();
      for (const extra of snapshot.extras ?? []) {
        if (
          extra.kind === 'removedMembers' &&
          isRecord(extra.payload) &&
          Array.isArray(extra.payload['members']) &&
          extra.payload['members'].every((id) => typeof id === 'string')
        ) {
          removedByGroup.set(extra.id, [...extra.payload['members']]);
        }
      }
      for (const record of snapshot.groups) {
        const roster = record.roster.map((member) => ({ ...member }));
        const group = {
          id: record.id,
          name: record.name,
          members: roster.map((member) => String(member['id'] ?? '')).filter((id) => id !== ''),
          roster,
          roles: normalizeGroupRoles(record.roles),
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        };
        const removed = removedByGroup.get(record.id);
        if (removed !== undefined) group.removedMembers = removed;
        state.groups.push(group);
      }
      for (const record of snapshot.sessions) {
        state.sessions.push(sessionFromRecord(record));
      }
      for (const record of snapshot.messages) {
        state.messages.push({
          ...record.extra,
          id: record.id,
          sessionId: record.sessionId,
          groupId: record.groupId,
          text: record.text,
          memberId: record.memberId,
          role: record.role,
          at: record.at,
          seq: record.seq,
          streaming: false,
        });
        settled.add(record.id);
        // 库里还挂着在长的半截消息：内存当已说完，不记「写过」，
        // 让恢复后的第一次同步把它按已说完改写进库。
        if (record.extra?.streaming === true) {
          settled.delete(record.id);
        }
      }
      // 记下库里原样的那份（角色还是老叫法的照老叫法记），读回时换了名的下面 syncAll 会写回去。
      const storedGroups = new Map(snapshot.groups.map((record) => [record.id, record]));
      for (const group of state.groups) {
        const record = storedGroups.get(group.id);
        const stored =
          record === undefined ? group : { ...group, name: record.name, roles: [...record.roles] };
        written.set(`group:${group.id}`, JSON.stringify(groupRecord(stored)));
      }
      for (const session of state.sessions) {
        written.set(`session:${session.id}`, JSON.stringify(sessionRecord(session)));
      }
      // 库里有的先记成「写过」：读回时丢掉的（会话不在了、读过的收件箱）下一次同步会从库里删掉。
      for (const extra of snapshot.extras ?? []) {
        extrasWritten.get(extra.kind)?.set(extra.id, JSON.stringify(extra.payload));
      }
      restoreExtras(state, snapshot.extras ?? []);
      // 老数据升级成会话模型（G3）：首启群换新名，「最近删除」挪进归档、补成员和来路；改过的下面 syncAll 写回库里。
      renameLegacyGroups(state);
      migrateSessionModel(state);
      for (const message of expireWaitingApprovals(state)) {
        settled.delete(message.id);
      }
      if (state.activeGroupId === '') {
        state.activeGroupId = latestGroupId(state);
      }
      // 恢复时改过的状态（过期的签条、半截消息的定稿）立刻落盘，别等下一次推送才写。
      syncAll(state);
    },
    /** 推群状态前：变了的群和会话、还没写过的消息、别的状态写进去。 */
    sync(state) {
      syncAll(state);
    },
    /** 推时间线前：这次动到的条目（回复变长、工具调用更新、定稿）再写一遍。 */
    saveItems(state, items) {
      syncStructure(state);
      for (const item of items) {
        saveMessage(item);
      }
      syncNewMessages(state);
      syncExtras(state);
    },
    /** 删会话：库里连消息一起删，记过的写入痕迹也清掉，免得下次当成没变。 */
    batch,
    deleteSession(sessionId, messageIds) {
      if (typeof store.deleteSession === 'function') store.deleteSession(sessionId);
      written.delete(`session:${sessionId}`);
      for (const id of messageIds) settled.delete(id);
    },
  };
}
