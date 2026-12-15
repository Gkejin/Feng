/** 从基座推来的群事件里逐项读出界面要用的字段：读不到就给安全默认值，后端多加字段不影响这里。 */
import {
  asDict,
  count,
  type GroupView,
  list,
  type MemberOption,
  type SessionView,
  text,
  type TimelineItem,
} from '@host';

export function parseMember(value: unknown): MemberOption | null {
  if (typeof value === 'string' && value !== '') {
    return { id: value, label: value, onDuty: true };
  }
  const record = asDict(value);
  const id = text(record['id']);
  if (id === '') {
    return null;
  }
  const label = text(record['label']) || text(record['name']) || id;
  return { id, label, onDuty: record['onDuty'] !== false && record['在岗'] !== false };
}

export function parseGroup(value: unknown): GroupView | null {
  const record = asDict(value);
  const id = text(record['id']);
  if (id === '') {
    return null;
  }
  const roster = list(record['roster']);
  const members = (roster.length > 0 ? roster : list(record['members']))
    .map(parseMember)
    .filter((member): member is MemberOption => member !== null);
  return {
    id,
    name: text(record['name'], '未命名小组'),
    members,
    roles: list(record['roles']).filter((role): role is string => typeof role === 'string'),
    createdAt: count(record['createdAt']),
  };
}

export function parseSession(value: unknown): SessionView | null {
  const record = asDict(value);
  const id = text(record['id']);
  if (id === '') {
    return null;
  }
  return {
    id,
    groupId: text(record['groupId']),
    title: text(record['title']),
    archived: record['archived'] === true,
    updatedAt: count(record['updatedAt'], count(record['createdAt'])),
    // 派活起的对话没有「你说的话」，执行条用时从建对话的时刻起算（真机复测第 2 条）。
    ...(count(record['createdAt']) > 0 ? { createdAt: count(record['createdAt']) } : {}),
    ...(record['archivedAt'] === undefined ? {} : { archivedAt: count(record['archivedAt']) }),
    ...(typeof record['deletedAt'] === 'number' ? { deletedAt: count(record['deletedAt']) } : {}),
    ...(text(record['sourceSessionId']) === ''
      ? {}
      : { sourceSessionId: text(record['sourceSessionId']) }),
  };
}

export function parseItem(value: unknown): TimelineItem | null {
  const record = asDict(value);
  const id = text(record['id']);
  const sessionId = text(record['sessionId']);
  if (id === '' || sessionId === '') {
    return null;
  }
  const at = count(record['at']);
  return {
    id,
    sessionId,
    memberId: text(record['memberId'], 'member'),
    role: text(record['role'], 'message'),
    text: text(record['text'], text(record['content'])),
    at,
    seq: count(record['seq']),
    round: count(record['round']),
    updatedAt: count(record['updatedAt'], at),
    streaming: record['streaming'] === true,
    detail: asDict(record['detail']),
    ...(text(record['askId']) === '' ? {} : { askId: text(record['askId']) }),
    ...(record['rewound'] === true ? { rewound: true } : {}),
  };
}
