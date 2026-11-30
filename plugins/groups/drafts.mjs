/**
 * 输入框里还没发的话：按会话各存一份，界面每停一下手就交过来；发出去或删空了就清掉，重启后还在。
 * 键是群会话号；还没发第一句的新会话没有会话号，用「new:群编号」。
 * 纯逻辑：不发事件，服务端存完不推状态（界面手里就是最新的那份）。
 */

/** 一份草稿最多存这么多字、这么多个附件：再多就截掉，免得一份草稿撑大整张表。 */
const MAX_DRAFT_CHARS = 100_000;
const MAX_DRAFT_ATTACHMENTS = 50;

function drafts(state) {
  if (!(state.drafts instanceof Map)) {
    state.drafts = new Map();
  }
  return state.drafts;
}

/** 草稿的键：有会话号用会话号，新会话用群编号；两个都没有返回空串（不存）。 */
export function draftKey(sessionId, groupId) {
  if (typeof sessionId === 'string' && sessionId !== '') return sessionId;
  return typeof groupId === 'string' && groupId !== '' ? `new:${groupId}` : '';
}

function attachmentsOf(value) {
  return (Array.isArray(value) ? value : [])
    .filter((item) => typeof item?.name === 'string' && item.name !== '')
    .slice(0, MAX_DRAFT_ATTACHMENTS)
    .map((item) => ({
      name: item.name,
      // 拿不到本机位置的附件也留着：界面照旧标红，提醒你移除它再发。
      path: typeof item.path === 'string' ? item.path : '',
      ...(typeof item.size === 'number' && Number.isFinite(item.size) ? { size: item.size } : {}),
    }));
}

/** 整理成能存的样子；没字也没附件返回 null。 */
export function normalizeDraft(value) {
  const text = typeof value?.text === 'string' ? value.text.slice(0, MAX_DRAFT_CHARS) : '';
  const attachments = attachmentsOf(value?.attachments);
  if (text.trim() === '' && attachments.length === 0) return null;
  return { text, attachments };
}

export function draftOf(state, key) {
  return drafts(state).get(key) ?? null;
}

/** 存一份；删空了等于清掉。 */
export function setDraft(state, key, value) {
  if (key === '') return;
  const draft = normalizeDraft(value);
  if (draft === null) {
    drafts(state).delete(key);
  } else {
    drafts(state).set(key, draft);
  }
}

export function clearDraft(state, key) {
  drafts(state).delete(key);
}

/** 全部草稿：落盘按键一份份存。 */
export function draftEntries(state) {
  return [...drafts(state).entries()];
}
