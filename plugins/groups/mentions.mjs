/**
 * M18 组播点名解析（纯函数）。
 *
 * members 里每个成员至少有编号、名字、状态、所在工作副本编号；这里只认文本里的
 * @all（同 @所有人 / @全部 / @全体）/ @idle / @成员名或编号（名字里的空格可以省掉，@ClaudeCode 等同 @Claude Code）/
 * @worktree:<工作副本编号>，并把识别到的点名从正文里去掉。
 * 认不出的 @xxx 一律原样留在正文里，不抛错、不改派活规则。
 */

const ID_KEYS = ['id', 'memberId', 'number', 'memberNumber', '编号'];
const NAME_KEYS = ['name', 'label', 'memberName', 'displayName', '名字', '姓名'];
const STATUS_KEYS = ['status', 'state', 'availability', '状态'];
const WORKTREE_KEYS = [
  'worktreeId',
  'worktree',
  'workCopyId',
  'worktreeNumber',
  'worktreeNo',
  '工作副本编号',
];
// 冒号必须留在 token 里，@worktree:wt-1 才能作为一个整体解析。
const MENTION_RE = /@([^\s@，。！？；、,!?;()[\]{}<>《》“”‘’"'`]+)/gu;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function firstText(record, keys) {
  for (const key of keys) {
    const value = text(record[key]);
    if (value !== '') {
      return value;
    }
  }
  return '';
}

/** 内部统一用 idle / busy / offline；中文状态与常见英文别名都收进来。 */
export function normalizeMemberStatus(value) {
  const raw = text(value).toLowerCase();
  if (['空闲', 'idle', 'available', 'ready', 'free'].includes(raw)) {
    return 'idle';
  }
  if (['忙', '忙碌', 'busy', 'running', 'working'].includes(raw)) {
    return 'busy';
  }
  if (['离线', 'offline', 'disconnected'].includes(raw)) {
    return 'offline';
  }
  return raw;
}

/** 群成员既可能是字符串编号，也可能是带状态/工作副本编号的对象；统一成解析器要的形状。 */
export function normalizeGroupMembers(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const result = [];
  const seen = new Set();
  for (const item of value) {
    let member = null;
    if (typeof item === 'string' && item.trim() !== '') {
      const id = item.trim();
      member = { id, name: id, status: 'idle', worktreeId: '' };
    } else if (isRecord(item)) {
      const id = firstText(item, ID_KEYS);
      if (id !== '') {
        member = {
          ...item,
          id,
          name: firstText(item, NAME_KEYS) || id,
          status: normalizeMemberStatus(firstText(item, STATUS_KEYS)),
          worktreeId: firstText(item, WORKTREE_KEYS),
        };
      }
    }
    if (member === null || seen.has(member.id)) {
      continue;
    }
    seen.add(member.id);
    result.push(member);
  }
  return result;
}

function equalsToken(left, right) {
  return text(left).toLowerCase() === text(right).toLowerCase();
}

/** 去掉所有空白再小写：「Claude Code」和「ClaudeCode」算同一个名字。 */
function squashedToken(value) {
  return text(value).replace(/\s+/gu, '').toLowerCase();
}

function idsForMention(raw, members) {
  const lower = raw.toLowerCase();
  if (['all', '所有人', '全部', '全体'].includes(lower)) {
    return members.filter((member) => member.status !== 'offline').map((member) => member.id);
  }
  if (lower === 'idle') {
    return members.filter((member) => member.status === 'idle').map((member) => member.id);
  }
  const worktree = /^worktree[:：](.+)$/i.exec(raw);
  if (worktree !== null) {
    const wanted = text(worktree[1]);
    if (wanted === '') {
      return null;
    }
    const matched = members
      .filter((member) => equalsToken(member.worktreeId, wanted))
      .map((member) => member.id);
    return matched.length > 0 ? matched : null;
  }
  const squashedRaw = squashedToken(raw);
  const matched = members
    .filter(
      (member) =>
        equalsToken(member.id, raw) ||
        equalsToken(member.name, raw) ||
        (squashedRaw !== '' && squashedToken(member.name) === squashedRaw),
    )
    .map((member) => member.id);
  return matched.length > 0 ? matched : null;
}

/**
 * 解析一条群消息。
 * @returns {{ memberIds: string[], text: string }} 去重后的成员编号与去掉点名后的正文。
 */
export function resolveMentions(textValue, members) {
  const list = normalizeGroupMembers(members);
  const memberIds = [];
  const seen = new Set();
  const body = (typeof textValue === 'string' ? textValue : '').replace(
    MENTION_RE,
    (match, raw) => {
      const matched = idsForMention(raw, list);
      if (matched === null) {
        return match;
      }
      for (const id of matched) {
        if (!seen.has(id)) {
          seen.add(id);
          memberIds.push(id);
        }
      }
      return '';
    },
  );

  return { memberIds, text: body.trim() };
}
