/**
 * M12 Marvis 会话号落盘：群会话编号 → 这个会话前后用过的 Marvis 对话编号。
 * 文件放在插件自己的数据目录，重启后还在；删对话走 Marvis 自己的接口，成功后才划掉记录。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SESSION_FILE = 'sessions.json';
const VERSION = 1;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' && value !== '' ? value : '';
}

function fileOf(dataDir) {
  return text(dataDir) === '' ? '' : join(dataDir, SESSION_FILE);
}

function normalize(value) {
  const raw = isRecord(value) ? value : {};
  const source = isRecord(raw['sessions']) ? raw['sessions'] : raw;
  const sessions = {};
  for (const [key, ids] of Object.entries(source)) {
    if (key === '' || key === 'version') continue;
    const list = Array.isArray(ids) ? ids : typeof ids === 'string' ? [ids] : [];
    const unique = [];
    for (const id of list) {
      const one = text(id);
      if (one !== '' && !unique.includes(one)) unique.push(one);
    }
    if (unique.length > 0) sessions[key] = unique;
  }
  return { version: VERSION, sessions };
}

export function createMarvisSessionStore(dataDir) {
  const file = fileOf(dataDir);
  let cache = null;

  function load() {
    if (file === '') return { version: VERSION, sessions: {} };
    if (cache !== null) return cache;
    let parsed = null;
    if (existsSync(file)) {
      try {
        parsed = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        parsed = null;
      }
    }
    cache = normalize(parsed);
    return cache;
  }

  function save(record) {
    cache = normalize(record);
    if (file === '') return cache;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
    renameSync(tmp, file);
    return cache;
  }

  function all() {
    const record = load();
    return Object.fromEntries(Object.entries(record.sessions).map(([key, ids]) => [key, [...ids]]));
  }

  function idsFor(sessionId) {
    return [...(load().sessions[text(sessionId)] ?? [])];
  }

  function add(sessionId, conversationId) {
    const key = text(sessionId);
    const id = text(conversationId);
    if (key === '' || id === '') return all();
    const record = load();
    const ids = record.sessions[key] ?? [];
    if (!ids.includes(id)) ids.push(id);
    record.sessions[key] = ids;
    return save(record);
  }

  /** 删除成功后划掉：只去掉这一个对话号；一个会话可能前后留过几个。 */
  function forgetConversation(conversationId) {
    const id = text(conversationId);
    if (id === '') return all();
    const record = load();
    for (const [key, ids] of Object.entries(record.sessions)) {
      const left = ids.filter((item) => item !== id);
      if (left.length === 0) delete record.sessions[key];
      else record.sessions[key] = left;
    }
    return save(record);
  }

  /** 群会话彻底删掉时清掉整个会话的登记。 */
  function forgetSession(sessionId) {
    const key = text(sessionId);
    if (key === '' || !(key in load().sessions)) return all();
    const record = load();
    delete record.sessions[key];
    return save(record);
  }

  return { file, load, save, all, idsFor, add, forgetConversation, forgetSession };
}

export function rememberConversation(dataDir, sessionId, conversationId) {
  return createMarvisSessionStore(dataDir).add(sessionId, conversationId);
}

function itemIds(item) {
  if (typeof item === 'string') {
    return item.startsWith('conv_')
      ? { conversationId: item, sessionId: '' }
      : { conversationId: '', sessionId: item };
  }
  if (!isRecord(item)) return { conversationId: '', sessionId: '' };
  const kind = text(item['kind']);
  const id = text(item['id']);
  const conversationId =
    text(item['conversationId']) ||
    text(item['marvisConversationId']) ||
    (id.startsWith('conv_') || kind === 'conversation' ? id : '');
  const sessionId =
    text(item['sessionId']) || text(item['groupSessionId']) || (conversationId === '' ? id : '');
  return { conversationId, sessionId };
}

function itemResultId(item, resolved) {
  if (typeof item === 'string') return item;
  if (isRecord(item)) {
    const explicit = text(item['id']);
    if (explicit !== '') return explicit;
  }
  return resolved.conversationId || resolved.sessionId;
}

/**
 * 按群会话号或 Marvis 对话号删对话。逐条回 { id, ok, error }；
 * 正在跑的对话由驱动拒绝并写明原因，失败的那条留在落盘记录里下次还能再删。
 */
export async function deleteMarvisSessions(items, options = {}) {
  const driver = options.driver;
  const store = options.store ?? createMarvisSessionStore(options.dataDir ?? '');
  const list = Array.isArray(items) ? items : [items];
  const results = [];
  const deleted = new Set();

  for (const item of list) {
    const resolved = itemIds(item);
    const id = itemResultId(item, resolved);
    const ids =
      resolved.conversationId !== '' ? [resolved.conversationId] : store.idsFor(resolved.sessionId);
    if (ids.length === 0) {
      results.push({ id, ok: true, error: '' });
      continue;
    }
    const errors = [];
    for (const conversationId of ids) {
      if (deleted.has(conversationId)) continue;
      deleted.add(conversationId);
      if (driver === undefined || typeof driver.deleteConversation !== 'function') {
        errors.push('Marvis 驱动不支持删对话');
        continue;
      }
      try {
        await driver.deleteConversation(conversationId);
        store.forgetConversation(conversationId);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (resolved.sessionId !== '' && store.idsFor(resolved.sessionId).length === 0) {
      store.forgetSession(resolved.sessionId);
    }
    results.push({ id, ok: errors.length === 0, error: errors.join('；') });
  }
  return results;
}
