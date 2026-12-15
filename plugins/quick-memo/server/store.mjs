/**
 * 「随手记」存储：条目.json 的校验、读写和状态流转。
 * 不直接 import node:fs；文件动作全部走调用方传进来的 ScopedFs（ctx.fs()）。
 * 所有写排进一条队，前一笔写完才写下一笔，速记框和整页同时改也不会交错写坏文件。
 */
import { join } from 'node:path';
import {
  QUICK_MEMO_ATTACHMENT_DIR,
  QUICK_MEMO_DIR,
  QUICK_MEMO_MAX_ATTACHMENTS,
  QUICK_MEMO_MAX_TEXT_LENGTH,
  QUICK_MEMO_STATUSES,
  quickMemoTextLength,
} from '@feng/contracts';

// 目录名、状态名、上限都取 contracts 那一份，外壳和整页用的是同一份。
export const MEMO_DIR = QUICK_MEMO_DIR;
export const ENTRIES_FILE = '条目.json';
export const ATTACHMENT_DIR = QUICK_MEMO_ATTACHMENT_DIR;
export const STORE_VERSION = 1;

export const STATUSES = QUICK_MEMO_STATUSES;
export const MAX_TEXT_LENGTH = QUICK_MEMO_MAX_TEXT_LENGTH;
export const MAX_ATTACHMENTS = QUICK_MEMO_MAX_ATTACHMENTS;
export const MAX_PROJECT_LENGTH = 40;
export const SOURCE_TITLE_MAX = 200;
export const SOURCE_APP_MAX = 80;
/** 正文和图都没有时的提示，和外壳速记小框说的一样。 */
export const EMPTY_TEXT = '先写点什么再保存';
/** 一次批量改状态、汇总最多带多少条：再多界面也勾不过来，防误传整库。 */
export const MAX_BATCH = 500;

/** 附件只认外壳起的名字：「附件/」下一层、字母数字和短横、常见图片扩展名。 */
const ATTACHMENT_PATTERN = /^附件\/[A-Za-z0-9-]{1,64}\.(png|jpe?g|webp|gif)$/u;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clip(value, max) {
  const chars = [...value];
  return chars.length > max ? chars.slice(0, max).join('') : value;
}

function oneLine(value, max) {
  return clip(value.replace(/\s+/gu, ' ').trim(), max);
}

function finiteTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 附件路径合规就原样返回，否则 null；反斜杠一律换成斜杠再判。 */
export function attachmentPathOf(value) {
  if (typeof value !== 'string') return null;
  const path = value.replaceAll('\\', '/');
  return ATTACHMENT_PATTERN.test(path) ? path : null;
}

/** 来源提示：只留标题和程序名两样文字，都空就当没有。 */
export function sourceOf(value) {
  if (!isRecord(value)) return null;
  const title = typeof value['title'] === 'string' ? oneLine(value['title'], SOURCE_TITLE_MAX) : '';
  const app = typeof value['app'] === 'string' ? oneLine(value['app'], SOURCE_APP_MAX) : '';
  return title === '' && app === '' ? null : { title, app };
}

/** 项目标签：去首尾空白、压成一行、最多 40 个字。 */
export function projectOf(value) {
  return typeof value === 'string' ? oneLine(value, MAX_PROJECT_LENGTH) : '';
}

/** 磁盘上读回的一条：缺 id、正文不是字符串的丢掉，其余字段不合格就按默认补。 */
export function entryOf(value) {
  if (!isRecord(value) || typeof value['id'] !== 'string' || value['id'] === '') return null;
  if (typeof value['text'] !== 'string') return null;
  const status = STATUSES.includes(value['status']) ? value['status'] : 'pending';
  const createdAt = finiteTime(value['createdAt']);
  const attachments = Array.isArray(value['attachments'])
    ? value['attachments'].flatMap((item) => {
        const path = attachmentPathOf(item);
        return path === null ? [] : [path];
      })
    : [];
  return {
    id: value['id'],
    text: clip(value['text'], MAX_TEXT_LENGTH),
    createdAt,
    updatedAt: finiteTime(value['updatedAt']) || createdAt,
    status,
    project: projectOf(value['project']),
    source: sourceOf(value['source']),
    attachments: attachments.slice(0, MAX_ATTACHMENTS),
    via: value['via'] === 'capture' ? 'capture' : 'page',
    dispatchedAt: finiteTime(value['dispatchedAt']),
    archivedAt: finiteTime(value['archivedAt']),
    trashedAt: finiteTime(value['trashedAt']),
  };
}

/** 解析整份 条目.json；格式不对抛错，由调用方决定先备份再重来。 */
export function parseEntries(text) {
  const parsed = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed['entries'])) {
    throw new Error('随手记文件格式不对');
  }
  const seen = new Set();
  return parsed['entries'].flatMap((item) => {
    const entry = entryOf(item);
    if (entry === null || seen.has(entry.id)) return [];
    seen.add(entry.id);
    return [entry];
  });
}

export function serializeEntries(entries) {
  return `${JSON.stringify({ version: STORE_VERSION, entries }, null, 2)}\n`;
}

/** 条目按时间倒序：新记的在最上面。 */
function newestFirst(a, b) {
  return b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** 列表筛选：状态、项目标签、关键词（正文、来源、项目都搜，不分大小写）。 */
export function filterEntries(entries, filter = {}) {
  const record = isRecord(filter) ? filter : {};
  const status = STATUSES.includes(record['status']) ? record['status'] : null;
  const project = typeof record['project'] === 'string' ? record['project'].trim() : '';
  const query = typeof record['query'] === 'string' ? record['query'].trim().toLowerCase() : '';
  return entries
    .filter((entry) => status === null || entry.status === status)
    .filter((entry) => project === '' || entry.project === project)
    .filter((entry) => {
      if (query === '') return true;
      const haystack = [
        entry.text,
        entry.project,
        entry.source?.title ?? '',
        entry.source?.app ?? '',
      ]
        .join('\n')
        .toLowerCase();
      return haystack.includes(query);
    })
    .sort(newestFirst);
}

/** 历史上用过的项目标签：按最近一次用的时间排，重名只留一个。 */
export function historyProjects(entries) {
  const lastUsed = new Map();
  for (const entry of entries) {
    if (entry.project === '' || entry.status === 'trashed') continue;
    const at = Math.max(entry.updatedAt, entry.createdAt);
    if ((lastUsed.get(entry.project) ?? -1) < at) lastUsed.set(entry.project, at);
  }
  return [...lastUsed.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/** 每种状态有几条，界面筛选页签上的数字。 */
export function countByStatus(entries) {
  const counts = { pending: 0, dispatched: 0, archived: 0, trashed: 0 };
  for (const entry of entries) counts[entry.status] += 1;
  return counts;
}

function idsOf(value) {
  if (!Array.isArray(value)) return [];
  const ids = [];
  for (const item of value) {
    if (typeof item === 'string' && item !== '' && !ids.includes(item)) ids.push(item);
    if (ids.length >= MAX_BATCH) break;
  }
  return ids;
}

/**
 * 建一个随手记存储：fs 是 ScopedFs，root 是本插件数据文件夹；now、randomId 单测注入。
 * 第一次用到时读盘，之后以内存为准；只有本插件写这份文件，外壳只往「附件/」放图。
 */
export function createMemoStore({ fs, root, now = Date.now, randomId, log = () => undefined }) {
  const dir = join(root, MEMO_DIR);
  const file = join(dir, ENTRIES_FILE);
  /** @type {null | ReturnType<typeof entryOf>[]} */
  let entries = null;
  let queue = Promise.resolve();
  let counter = 0;

  function nextId() {
    counter += 1;
    const random =
      typeof randomId === 'function'
        ? String(randomId())
            .replace(/[^A-Za-z0-9]/gu, '')
            .slice(0, 10)
        : Math.random().toString(36).slice(2, 10);
    return `m${now().toString(36)}${counter.toString(36)}${random}`;
  }

  async function exists(path) {
    if (typeof fs.exists === 'function') return fs.exists(path);
    try {
      await fs.readText(path);
      return true;
    } catch {
      return false;
    }
  }

  async function load() {
    if (entries !== null) return entries;
    if (!(await exists(file))) {
      entries = [];
      return entries;
    }
    const text = await fs.readText(file);
    try {
      entries = parseEntries(text);
    } catch (error) {
      // 坏文件不直接盖掉：先另存一份，再从空开始，日志里留一句。
      const backup = join(dir, `条目.损坏-${String(now())}.json`);
      if (typeof fs.copyFile === 'function') await fs.copyFile(file, backup);
      else await fs.writeText(backup, text);
      log('warn', `随手记文件读不懂，已另存为 ${backup}，从空列表开始：${String(error)}`);
      entries = [];
    }
    return entries;
  }

  async function persist() {
    await fs.mkdir(dir, { recursive: true });
    const text = serializeEntries(entries ?? []);
    if (typeof fs.writeTextAtomic === 'function') await fs.writeTextAtomic(file, text);
    else await fs.writeText(file, text);
  }

  /** 写动作排队：读、改、写一气呵成；写失败把内存退回改之前，下次再读盘。 */
  function mutate(change) {
    const task = queue.then(async () => {
      const current = await load();
      const before = current.map((entry) => ({ ...entry }));
      const result = change(current);
      if (result === undefined || result.ok !== true || result.changed === false) return result;
      try {
        await persist();
      } catch (error) {
        entries = before;
        throw error;
      }
      return result;
    });
    queue = task.catch(() => undefined);
    return task;
  }

  function read(action) {
    const task = queue.then(async () => action(await load()));
    queue = task.catch(() => undefined);
    return task;
  }

  return {
    dir,
    file,
    list(filter) {
      return read((current) => ({
        ok: true,
        entries: filterEntries(current, filter).map((entry) => ({ ...entry })),
        counts: countByStatus(current),
      }));
    },
    get(id) {
      return read((current) => {
        const found = current.find((entry) => entry.id === id);
        return found === undefined ? null : { ...found };
      });
    },
    history() {
      return read((current) => historyProjects(current));
    },
    add(input) {
      const record = isRecord(input) ? input : {};
      const text = typeof record['text'] === 'string' ? record['text'].trim() : '';
      if (quickMemoTextLength(text) > MAX_TEXT_LENGTH) {
        return Promise.resolve({ ok: false, error: `一条最多 ${String(MAX_TEXT_LENGTH)} 个字` });
      }
      const rawAttachments = Array.isArray(record['attachments']) ? record['attachments'] : [];
      const attachments = rawAttachments.map(attachmentPathOf);
      if (attachments.some((path) => path === null)) {
        return Promise.resolve({ ok: false, error: '图片位置不对，没有保存' });
      }
      if (attachments.length > MAX_ATTACHMENTS) {
        return Promise.resolve({ ok: false, error: `一条最多带 ${String(MAX_ATTACHMENTS)} 张图` });
      }
      // 正文和图至少有一样：速记小框只贴图不写字也能存（汇总时写「这条只有截图」），和外壳放行的规矩一致。
      if (text === '' && attachments.length === 0) {
        return Promise.resolve({ ok: false, error: EMPTY_TEXT });
      }
      return mutate((current) => {
        const at = now();
        const entry = {
          id: nextId(),
          text,
          createdAt: at,
          updatedAt: at,
          status: 'pending',
          project: projectOf(record['project']),
          source: sourceOf(record['source']),
          attachments: [...new Set(attachments)],
          via: record['via'] === 'capture' ? 'capture' : 'page',
          dispatchedAt: 0,
          archivedAt: 0,
          trashedAt: 0,
        };
        current.push(entry);
        return { ok: true, entry: { ...entry } };
      });
    },
    update(input) {
      const record = isRecord(input) ? input : {};
      const id = typeof record['id'] === 'string' ? record['id'] : '';
      return mutate((current) => {
        const entry = current.find((item) => item.id === id);
        if (entry === undefined) return { ok: false, error: '这条随手记找不到了，刷新一下再看' };
        if (record['text'] !== undefined) {
          const text = typeof record['text'] === 'string' ? record['text'].trim() : '';
          // 带图的那条可以把字删光只留图；没图的删光就什么都不剩了。
          if (text === '' && entry.attachments.length === 0) {
            return { ok: false, error: '正文不能为空；不要这条就移入回收站' };
          }
          if (quickMemoTextLength(text) > MAX_TEXT_LENGTH) {
            return { ok: false, error: `一条最多 ${String(MAX_TEXT_LENGTH)} 个字` };
          }
          entry.text = text;
        }
        if (record['project'] !== undefined) entry.project = projectOf(record['project']);
        if (record['source'] === null) entry.source = null;
        entry.updatedAt = now();
        return { ok: true, entry: { ...entry } };
      });
    },
    setStatus(input) {
      const record = isRecord(input) ? input : {};
      const ids = idsOf(record['ids']);
      const status = record['status'];
      if (!STATUSES.includes(status)) return Promise.resolve({ ok: false, error: '状态不对' });
      if (ids.length === 0) return Promise.resolve({ ok: false, error: '先勾选要改的条目' });
      return mutate((current) => {
        const at = now();
        const changed = [];
        for (const entry of current) {
          if (!ids.includes(entry.id) || entry.status === status) continue;
          entry.status = status;
          entry.updatedAt = at;
          if (status === 'dispatched') entry.dispatchedAt = at;
          if (status === 'archived') entry.archivedAt = at;
          if (status === 'trashed') entry.trashedAt = at;
          changed.push(entry.id);
        }
        return { ok: true, changed: changed.length > 0, ids: changed };
      }).then((result) => ({ ok: result.ok, ids: result.ids ?? [], error: result.error }));
    },
    /** 彻底删除：只删回收站里的；返回删掉的条目，附件由调用方送回系统回收站。 */
    purge(input) {
      const record = isRecord(input) ? input : {};
      const ids = idsOf(record['ids']);
      if (ids.length === 0) return Promise.resolve({ ok: false, error: '先勾选要删的条目' });
      return mutate((current) => {
        const removed = current.filter(
          (entry) => ids.includes(entry.id) && entry.status === 'trashed',
        );
        if (removed.length === 0) {
          return { ok: false, error: '只能彻底删除回收站里的条目，先移入回收站' };
        }
        const keep = current.filter((entry) => !removed.includes(entry));
        current.splice(0, current.length, ...keep);
        return { ok: true, removed: removed.map((entry) => ({ ...entry })) };
      });
    },
    /** 选中的几条，按传进来的顺序；找不到的跳过。 */
    pick(ids) {
      return read((current) =>
        idsOf(ids).flatMap((id) => {
          const found = current.find((entry) => entry.id === id);
          return found === undefined ? [] : [{ ...found }];
        }),
      );
    },
    /** 附件在不在别的条目里还用着：彻底删除时只回收没人用的图。 */
    attachmentInUse(path) {
      return read((current) => current.some((entry) => entry.attachments.includes(path)));
    },
  };
}
