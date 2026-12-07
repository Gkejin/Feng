/**
 * M12 Marvis 会话号落盘：群会话编号 → 这个会话前后用过的 Marvis 对话编号。
 * 文件放在插件自己的数据目录，重启后还在；删对话走 Marvis 自己的接口，成功后才划掉记录。
 * 文件读写走宿主给插件的文件能力（ctx.fs），不直接引 node:fs。
 */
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

export function createMarvisSessionStore(dataDir, openFs) {
  const file = fileOf(dataDir);
  const fs = file === '' || typeof openFs !== 'function' ? null : openFs([dataDir]);
  let cache = null;

  function needFs() {
    if (fs === null) {
      throw new Error(
        'Marvis 会话号存储缺少文件能力：createMarvisSessionStore 需要传入打开文件能力的函数',
      );
    }
    return fs;
  }

  async function load() {
    if (file === '') return { version: VERSION, sessions: {} };
    if (cache !== null) return cache;
    const io = needFs();
    let parsed = null;
    if (await io.exists(file)) {
      try {
        parsed = JSON.parse(await io.readText(file));
      } catch {
        parsed = null;
      }
    }
    cache = normalize(parsed);
    return cache;
  }

  async function save(record) {
    cache = normalize(record);
    if (file === '') return cache;
    const io = needFs();
    await io.mkdir(dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await io.writeText(tmp, JSON.stringify(cache, null, 2));
    await io.rename(tmp, file);
    return cache;
  }

  async function all() {
    const record = await load();
    return Object.fromEntries(Object.entries(record.sessions).map(([key, ids]) => [key, [...ids]]));
  }

  async function idsFor(sessionId) {
    return [...((await load()).sessions[text(sessionId)] ?? [])];
  }

  async function add(sessionId, conversationId) {
    const key = text(sessionId);
    const id = text(conversationId);
    if (key === '' || id === '') return all();
    const record = await load();
    const ids = record.sessions[key] ?? [];
    if (!ids.includes(id)) ids.push(id);
    record.sessions[key] = ids;
    return save(record);
  }

  /** 删除成功后划掉：只去掉这一个对话号；一个会话可能前后留过几个。 */
  async function forgetConversation(conversationId) {
    const id = text(conversationId);
    if (id === '') return all();
    const record = await load();
    for (const [key, ids] of Object.entries(record.sessions)) {
      const left = ids.filter((item) => item !== id);
      if (left.length === 0) delete record.sessions[key];
      else record.sessions[key] = left;
    }
    return save(record);
  }

  /** 群会话彻底删掉时清掉整个会话的登记。 */
  async function forgetSession(sessionId) {
    const key = text(sessionId);
    if (key === '' || !(key in (await load()).sessions)) return all();
    const record = await load();
    delete record.sessions[key];
    return save(record);
  }

  return { file, load, save, all, idsFor, add, forgetConversation, forgetSession };
}

export async function rememberConversation(dataDir, openFs, sessionId, conversationId) {
  return createMarvisSessionStore(dataDir, openFs).add(sessionId, conversationId);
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
  const store = options.store ?? createMarvisSessionStore(options.dataDir ?? '', options.openFs);
  const list = Array.isArray(items) ? items : [items];
  const results = [];
  const deleted = new Set();

  for (const item of list) {
    const resolved = itemIds(item);
    const id = itemResultId(item, resolved);
    const ids =
      resolved.conversationId !== ''
        ? [resolved.conversationId]
        : await store.idsFor(resolved.sessionId);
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
        await store.forgetConversation(conversationId);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (resolved.sessionId !== '' && (await store.idsFor(resolved.sessionId)).length === 0) {
      await store.forgetSession(resolved.sessionId);
    }
    results.push({ id, ok: errors.length === 0, error: errors.join('；') });
  }
  return results;
}
