/**
 * 项目清单的存取：整份 JSON 放在插件私有数据目录的「项目清单.json」里，经 ScopedFs 原子写。
 * 写入排队一条一条来；文件坏了先改名留底，再从空清单开始，不悄悄盖掉。
 * 清单里只放登记信息（名称、路径、远程地址、分类、开关、最近体检摘要），不放任何源码。
 * 远程地址是登记时从项目的版本库配置读来的（去掉凭据），旧清单没有这一项的读成 null，下次列清单时补上。
 */
import { join } from 'node:path';
import { sanitizeRemoteUrl } from './discover.mjs';
import { normalizeRoot, pathKey, memoryProjectNameOf } from './paths.mjs';

export const STORE_FILE = '项目清单.json';
export const STORE_VERSION = 1;
export const VISIBILITIES = Object.freeze(['open-source', 'private']);
export const MAX_NAME_LENGTH = 80;
export const MAX_NOTE_LENGTH = 200;
export const MAX_PROJECTS = 500;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChar(value) {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if ((code < 0x20 && code !== 0x09) || code === 0x7f) return true;
  }
  return false;
}

/** 开源项目默认开门禁，私人项目默认只查密钥。 */
export function defaultGateEnabled(visibility) {
  return visibility === 'open-source';
}

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > MAX_NAME_LENGTH || hasControlChar(trimmed)) return null;
  return trimmed;
}

function cleanNote(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (trimmed.length > MAX_NOTE_LENGTH || hasControlChar(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function cleanGroupId(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (trimmed.length > 80 || hasControlChar(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function cleanGate(value) {
  if (!isRecord(value)) return null;
  const at = typeof value['at'] === 'number' && Number.isFinite(value['at']) ? value['at'] : null;
  if (at === null) return null;
  return {
    at,
    ok: value['ok'] === true,
    total:
      typeof value['total'] === 'number' && value['total'] >= 0 ? Math.floor(value['total']) : 0,
    scanned:
      typeof value['scanned'] === 'number' && value['scanned'] >= 0
        ? Math.floor(value['scanned'])
        : 0,
    truncated: value['truncated'] === true,
  };
}

/** 从磁盘读来的一条记录整理成规矩的样子；缺了要紧字段的回 null，丢掉不用。 */
export function reviveProject(value) {
  if (!isRecord(value)) return null;
  const id =
    typeof value['id'] === 'string' && /^p-[a-z0-9]{4,16}$/u.test(value['id']) ? value['id'] : null;
  const name = cleanName(value['name']);
  const rootPath = normalizeRoot(value['rootPath']);
  const visibility = VISIBILITIES.includes(value['visibility']) ? value['visibility'] : null;
  if (id === null || name === null || rootPath === null || visibility === null) return null;
  const note = cleanNote(value['note']);
  const memory = memoryProjectNameOf(value['memoryProject']);
  const group = cleanGroupId(value['groupId']);
  const createdAt = typeof value['createdAt'] === 'number' ? value['createdAt'] : 0;
  const updatedAt = typeof value['updatedAt'] === 'number' ? value['updatedAt'] : createdAt;
  return {
    id,
    name,
    rootPath,
    visibility,
    memoryProject: memory.ok ? memory.value : null,
    groupId: group.ok ? group.value : null,
    gateEnabled:
      typeof value['gateEnabled'] === 'boolean'
        ? value['gateEnabled']
        : defaultGateEnabled(visibility),
    readonlyGuard: value['readonlyGuard'] === true,
    remoteUrl: sanitizeRemoteUrl(value['remoteUrl']),
    note: note.ok ? note.value : null,
    lastGate: cleanGate(value['lastGate']),
    createdAt,
    updatedAt,
  };
}

/** 生成 p- 开头的短编号；和已有的重了就再抽。 */
function newId(random, taken) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const id = `p-${random().toString(36).slice(2, 8).padEnd(6, '0')}`;
    if (/^p-[a-z0-9]{6}$/u.test(id) && !taken.has(id)) return id;
  }
  throw new Error('没能生成项目编号，再试一次');
}

/**
 * 校验一份要写进清单的字段；partial 为 true 时只校验给了的字段（改）。
 * 回 { ok: true, fields } 或 { ok: false, error }。
 */
export function validateFields(input, { partial = false } = {}) {
  if (!isRecord(input)) return { ok: false, error: '参数不对' };
  const fields = {};
  if (!partial || input['name'] !== undefined) {
    const name = cleanName(input['name']);
    if (name === null) return { ok: false, error: `项目名不能为空，最长 ${MAX_NAME_LENGTH} 个字` };
    fields.name = name;
  }
  if (!partial || input['visibility'] !== undefined) {
    if (!VISIBILITIES.includes(input['visibility']))
      return { ok: false, error: '请选「开源」或「私人」' };
    fields.visibility = input['visibility'];
  }
  if (!partial || input['rootPath'] !== undefined) {
    const rootPath = normalizeRoot(input['rootPath']);
    if (rootPath === null) return { ok: false, error: '文件夹路径不对，要用完整的路径' };
    fields.rootPath = rootPath;
  }
  if (input['note'] !== undefined) {
    const note = cleanNote(input['note']);
    if (!note.ok) return { ok: false, error: `一句话说明最长 ${MAX_NOTE_LENGTH} 个字` };
    fields.note = note.value;
  }
  if (input['memoryProject'] !== undefined) {
    const memory = memoryProjectNameOf(input['memoryProject']);
    if (!memory.ok) return { ok: false, error: '资料目录名不对，只填一层文件夹名' };
    fields.memoryProject = memory.value;
  }
  if (input['groupId'] !== undefined) {
    const group = cleanGroupId(input['groupId']);
    if (!group.ok) return { ok: false, error: '小组编号不对' };
    fields.groupId = group.value;
  }
  if (input['remoteUrl'] !== undefined) {
    // 远程地址只由后端从版本库配置读来再写，不收界面填的；这里只按同一规矩去掉凭据。
    fields.remoteUrl = input['remoteUrl'] === null ? null : sanitizeRemoteUrl(input['remoteUrl']);
  }
  for (const key of ['gateEnabled', 'readonlyGuard']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') return { ok: false, error: '开关只能是开或关' };
    fields[key] = input[key];
  }
  return { ok: true, fields };
}

/**
 * 建一个清单存储。
 * - fs：插件默认作用域的 ScopedFs（能写私有数据目录）。
 * - dataDir：插件私有数据目录。
 * - now / random：测试可注入。
 * - log：(level, message) 留痕，可省。
 */
export function createProjectStore({ fs, dataDir, now = Date.now, random = Math.random, log }) {
  const file = join(dataDir, STORE_FILE);
  /** @type {Array<Record<string, unknown>> | null} */
  let cache = null;
  let loading = null;
  let queue = Promise.resolve();

  async function readFromDisk() {
    let text;
    try {
      if (!(await fs.exists(file))) return [];
      text = await fs.readText(file);
    } catch (error) {
      // 读不到不是坏档：别改名，直接报给调用方，下次再试。
      throw new Error('项目清单读不出来，可能没有权限', { cause: error });
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!isRecord(parsed) || !Array.isArray(parsed['projects'])) {
      const backup = join(dataDir, `项目清单.损坏-${now()}.json`);
      try {
        await fs.rename(file, backup);
        log?.('warn', '项目清单文件坏了，已改名留底，从空清单重新开始');
      } catch {
        log?.('warn', '项目清单文件坏了，改名留底也没成功');
        throw new Error('项目清单文件坏了，也没能改名留底；先别登记新项目');
      }
      return [];
    }
    const seenIds = new Set();
    const seenRoots = new Set();
    const projects = [];
    for (const item of parsed['projects']) {
      const project = reviveProject(item);
      if (project === null) continue;
      const key = pathKey(project.rootPath);
      if (seenIds.has(project.id) || seenRoots.has(key)) continue;
      seenIds.add(project.id);
      seenRoots.add(key);
      projects.push(project);
    }
    return projects;
  }

  async function load() {
    if (cache !== null) return cache;
    if (loading === null) {
      loading = readFromDisk().then(
        (projects) => {
          cache = projects;
          loading = null;
          return projects;
        },
        (error) => {
          loading = null;
          throw error;
        },
      );
    }
    return loading;
  }

  async function persist(projects) {
    await fs.mkdir(dataDir, { recursive: true });
    const body = `${JSON.stringify({ version: STORE_VERSION, projects }, null, 2)}\n`;
    await fs.writeTextAtomic(file, body);
    cache = projects;
  }

  /** 改动排队：读最新的、算新的、写回；一条失败不影响后面的。 */
  function mutate(change) {
    const task = queue.then(async () => {
      const current = await load();
      const result = change(current.map((item) => ({ ...item })));
      if (!result.ok) return result;
      await persist(result.projects);
      return result;
    });
    queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  function rootTaken(projects, rootPath, exceptId) {
    const key = pathKey(rootPath);
    return projects.some((item) => item.id !== exceptId && pathKey(item.rootPath) === key);
  }

  return {
    file,
    async list() {
      return (await load()).map((item) => ({ ...item }));
    },
    async get(id) {
      const found = (await load()).find((item) => item.id === id);
      return found === undefined ? null : { ...found };
    },
    async add(input) {
      const checked = validateFields(input);
      if (!checked.ok) return checked;
      return mutate((projects) => {
        if (projects.length >= MAX_PROJECTS) {
          return { ok: false, error: `清单最多登记 ${MAX_PROJECTS} 个项目` };
        }
        if (rootTaken(projects, checked.fields.rootPath)) {
          return { ok: false, error: '这个文件夹已经登记过了', code: 'duplicate' };
        }
        const at = now();
        const visibility = checked.fields.visibility;
        const project = {
          id: newId(random, new Set(projects.map((item) => item.id))),
          name: checked.fields.name,
          rootPath: checked.fields.rootPath,
          visibility,
          memoryProject: checked.fields.memoryProject ?? null,
          groupId: checked.fields.groupId ?? null,
          gateEnabled: checked.fields.gateEnabled ?? defaultGateEnabled(visibility),
          readonlyGuard: checked.fields.readonlyGuard ?? false,
          remoteUrl: checked.fields.remoteUrl ?? null,
          note: checked.fields.note ?? null,
          lastGate: null,
          createdAt: at,
          updatedAt: at,
        };
        projects.push(project);
        return { ok: true, project: { ...project }, projects };
      });
    },
    async update(id, patch) {
      const checked = validateFields(patch, { partial: true });
      if (!checked.ok) return checked;
      return mutate((projects) => {
        const index = projects.findIndex((item) => item.id === id);
        const current = projects[index];
        if (index < 0 || current === undefined)
          return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
        const fields = checked.fields;
        if (fields.rootPath !== undefined && rootTaken(projects, fields.rootPath, id)) {
          return { ok: false, error: '这个文件夹已经登记成别的项目了', code: 'duplicate' };
        }
        const next = { ...current, ...fields, updatedAt: now() };
        // 换了分类又没指定门禁开关：门禁跟着新分类的默认走，免得私人改开源后门禁还关着。
        if (
          fields.visibility !== undefined &&
          fields.visibility !== current.visibility &&
          fields.gateEnabled === undefined
        ) {
          next.gateEnabled = defaultGateEnabled(fields.visibility);
        }
        // 换了文件夹，旧的体检结果不再算数。
        if (
          fields.rootPath !== undefined &&
          pathKey(fields.rootPath) !== pathKey(current.rootPath)
        ) {
          next.lastGate = null;
        }
        projects[index] = next;
        return { ok: true, project: { ...next }, projects };
      });
    },
    async remove(id) {
      return mutate((projects) => {
        const index = projects.findIndex((item) => item.id === id);
        if (index < 0) return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
        const [removed] = projects.splice(index, 1);
        return { ok: true, project: removed === undefined ? null : { ...removed }, projects };
      });
    },
    /** 远程地址变了（用户在项目里改了 origin）就记新的；和体检一样不算改登记信息，不动 updatedAt。 */
    async setRemote(id, remoteUrl) {
      const next = remoteUrl === null ? null : sanitizeRemoteUrl(remoteUrl);
      return mutate((projects) => {
        const index = projects.findIndex((item) => item.id === id);
        const current = projects[index];
        if (index < 0 || current === undefined)
          return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
        if ((current.remoteUrl ?? null) === next) return { ok: false, code: 'unchanged' };
        projects[index] = { ...current, remoteUrl: next };
        return { ok: true, project: { ...projects[index] }, projects };
      });
    },
    async setLastGate(id, summary) {
      return mutate((projects) => {
        const index = projects.findIndex((item) => item.id === id);
        const current = projects[index];
        if (index < 0 || current === undefined)
          return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
        // 体检不算改登记信息，不动 updatedAt。
        const next = { ...current, lastGate: cleanGate(summary) };
        projects[index] = next;
        return { ok: true, project: { ...next }, projects };
      });
    },
  };
}
