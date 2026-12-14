/**
 * 「我的资源」存储：插件数据文件夹里的「我的资源.json」和「提醒记录.json」。
 * 不直接 import node:fs；文件动作全部走调用方传进来的 ScopedFs（ctx.fs()）。
 * 每次都现读文件（用户可能手改过、给 AI 的只读工具也读同一份），写动作排成一条队，前一笔写完才写下一笔。
 */
import { join } from 'node:path';
import { LIMITS, checkInput, resourceOf } from './model.mjs';

export const RESOURCES_FILE = '我的资源.json';
export const REMINDERS_FILE = '提醒记录.json';
export const STORE_VERSION = 1;
/** 提醒记录留多久：日子早过了的记号没用了，超过这么久就清掉，文件不会越攒越大。 */
const REMINDER_KEEP_MS = 60 * 24 * 60 * 60 * 1000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 交出去的是拷贝：调用方改了也不影响下一次读写。资源全是纯数据，走一遍 JSON 足够。 */
function cloneOf(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 整份文件解析：顶层不对抛错，单条坏了只丢这一条；缺 id 的记下来，由调用方补号后写回。 */
export function parseResources(text) {
  const parsed = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed['resources'])) {
    throw new Error('我的资源文件格式不对');
  }
  const seen = new Set();
  const resources = [];
  let missingIds = 0;
  for (const item of parsed['resources']) {
    const resource = resourceOf(item);
    if (resource === null) continue;
    if (resource.id === '' || seen.has(resource.id)) {
      missingIds += 1;
      resource.id = '';
    } else {
      seen.add(resource.id);
    }
    resources.push(resource);
    if (resources.length >= LIMITS.resources) break;
  }
  return { resources, missingIds };
}

export function serializeResources(resources) {
  return `${JSON.stringify({ version: STORE_VERSION, resources }, null, 2)}\n`;
}

/** 提醒记录：key → 发的时间。读不懂就当没发过（最多重复提醒一次，不拦正事）。 */
export function parseReminders(text) {
  try {
    const parsed = JSON.parse(text);
    const sent = isRecord(parsed) && isRecord(parsed['sent']) ? parsed['sent'] : {};
    return new Map(
      Object.entries(sent).filter(
        ([key, at]) => key !== '' && typeof at === 'number' && Number.isFinite(at),
      ),
    );
  } catch {
    return new Map();
  }
}

/**
 * 建一个存储：fs 是 ScopedFs，root 是本插件数据文件夹；now、randomId 单测注入。
 */
export function createResourceStore({ fs, root, now = Date.now, randomId, log = () => undefined }) {
  const file = join(root, RESOURCES_FILE);
  const remindersFile = join(root, REMINDERS_FILE);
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
    return `r${now().toString(36)}${counter.toString(36)}${random}`;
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

  async function writeFile(path, text) {
    await fs.mkdir(root, { recursive: true });
    if (typeof fs.writeTextAtomic === 'function') await fs.writeTextAtomic(path, text);
    else await fs.writeText(path, text);
  }

  /**
   * 读整份清单。文件不在就是空清单；读不懂就先另存一份、写回空清单，并带一句 notice 让界面告诉用户；
   * 有缺编号的就补上号写回，免得每次读出来的编号都不一样、改不了。
   */
  async function load() {
    if (!(await exists(file))) return { resources: [], notice: '' };
    const text = await fs.readText(file);
    let parsed;
    try {
      parsed = parseResources(text);
    } catch (error) {
      const backup = join(root, `我的资源.读不懂-${String(now())}.json`);
      if (typeof fs.copyFile === 'function') await fs.copyFile(file, backup);
      else await fs.writeText(backup, text);
      await writeFile(file, serializeResources([]));
      log('warn', `我的资源文件读不懂，已另存为 ${backup}，从空清单开始：${String(error)}`);
      return {
        resources: [],
        notice: `原来的「${RESOURCES_FILE}」读不懂，已另存为「我的资源.读不懂-${String(now())}.json」，现在从空清单开始`,
      };
    }
    if (parsed.missingIds > 0) {
      for (const resource of parsed.resources) {
        if (resource.id === '') resource.id = nextId();
      }
      await writeFile(file, serializeResources(parsed.resources));
    }
    return { resources: parsed.resources, notice: '' };
  }

  function enqueue(action) {
    const task = queue.then(action);
    queue = task.catch(() => undefined);
    return task;
  }

  /** 读、改、写一气呵成；change 回 { ok:true, write:true } 才写盘。 */
  function mutate(change) {
    return enqueue(async () => {
      const { resources } = await load();
      const result = change(resources);
      if (result.ok === true && result.write === true) {
        await writeFile(file, serializeResources(resources));
      }
      const rest = { ...result };
      delete rest.write;
      return rest;
    });
  }

  return {
    file,
    remindersFile,
    /** 整份清单（拷贝），加上读的时候有没有要告诉用户的事。 */
    list() {
      return enqueue(async () => {
        const { resources, notice } = await load();
        return { resources: resources.map((item) => cloneOf(item)), notice };
      });
    },
    add(input) {
      const checked = checkInput(input);
      if (!checked.ok) return Promise.resolve(checked);
      return mutate((resources) => {
        if (resources.length >= LIMITS.resources) {
          return { ok: false, error: `最多记 ${String(LIMITS.resources)} 条资源` };
        }
        const at = now();
        const resource = { id: nextId(), ...checked.fields, createdAt: at, updatedAt: at };
        resources.push(resource);
        return { ok: true, write: true, resource: cloneOf(resource) };
      });
    },
    /**
     * 整条换成新填的内容。带了 baseUpdatedAt 且和盘上的对不上，说明别处刚改过，回绝让界面刷新，
     * 不拿旧表单盖掉新内容。
     */
    update(input) {
      const record = isRecord(input) ? input : {};
      const id = typeof record['id'] === 'string' ? record['id'] : '';
      const checked = checkInput(record['fields']);
      if (!checked.ok) return Promise.resolve(checked);
      return mutate((resources) => {
        const resource = resources.find((item) => item.id === id);
        if (resource === undefined) return { ok: false, error: '这条资源找不到了，刷新一下再看' };
        const base = record['baseUpdatedAt'];
        if (typeof base === 'number' && base !== resource.updatedAt) {
          return { ok: false, error: '这条资源刚在别处改过，刷新后再改', stale: true };
        }
        Object.assign(resource, checked.fields, {
          updatedAt: Math.max(now(), resource.updatedAt + 1),
        });
        return { ok: true, write: true, resource: cloneOf(resource) };
      });
    },
    remove(input) {
      const record = isRecord(input) ? input : {};
      const id = typeof record['id'] === 'string' ? record['id'] : '';
      return mutate((resources) => {
        const at = resources.findIndex((item) => item.id === id);
        if (at === -1) return { ok: false, error: '这条资源已经不在了，刷新一下再看' };
        const [removed] = resources.splice(at, 1);
        return { ok: true, write: true, id: removed.id, name: removed.name };
      });
    },
    /** 发过的提醒 key；过期的记号顺手清掉。 */
    reminders() {
      return enqueue(async () => {
        if (!(await exists(remindersFile))) return new Map();
        const sent = parseReminders(await fs.readText(remindersFile));
        const cutoff = now() - REMINDER_KEEP_MS;
        for (const [key, at] of sent) if (at < cutoff) sent.delete(key);
        return sent;
      });
    },
    /** 记下刚发的几条提醒。 */
    markReminded(keys) {
      return enqueue(async () => {
        const sent = (await exists(remindersFile))
          ? parseReminders(await fs.readText(remindersFile))
          : new Map();
        const at = now();
        const cutoff = at - REMINDER_KEEP_MS;
        for (const [key, time] of sent) if (time < cutoff) sent.delete(key);
        for (const key of keys) sent.set(key, at);
        await writeFile(
          remindersFile,
          `${JSON.stringify({ version: STORE_VERSION, sent: Object.fromEntries(sent) }, null, 2)}\n`,
        );
      });
    },
  };
}
