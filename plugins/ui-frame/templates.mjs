/**
 * M17-B4 提示词模板库：数据落在插件自己的 dataDir，文件读写集中在这里。
 * 只走插件入口注入的 ctx.fs(scope) 受控接口，不在模块顶层导入 node:fs。
 * 每次操作都重新读盘，坏文件留档后按空列表继续，不把半成品写回原文件。
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const FILE_NAME = '提示词模板.json';
const MAX_RESULTS = 20;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function num(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeTemplate(raw) {
  const record = isRecord(raw) ? raw : {};
  const id = str(record['id']);
  const name = str(record['name']);
  const body = str(record['body']);
  if (id === '' || name === '') {
    return null;
  }
  return {
    id,
    name,
    body,
    createdAt: num(record['createdAt']),
    updatedAt: num(record['updatedAt']),
    useCount: Math.max(0, Math.trunc(num(record['useCount']))),
  };
}

function badFileName() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `${FILE_NAME}.坏-${stamp}`;
}

function tempFileName() {
  return `${FILE_NAME}.tmp-${randomUUID()}`;
}

/** 读整份文档；文件坏了用受控 rename 改名留档，返回空列表和一句说明。 */
async function readDoc(fs, dataDir) {
  const path = join(dataDir, FILE_NAME);
  if (!(await fs.exists(path))) {
    return { templates: [], notice: undefined };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(await fs.readText(path));
  } catch {
    // 读不出来或不是 JSON：parsed 保持 null，走下面的坏文件留档分支。
  }
  if (!isRecord(parsed) || !Array.isArray(parsed['templates'])) {
    // 受控接口有 rename：同盘改名把坏文件留档，避免删掉唯一原稿。
    let keptAs = '';
    try {
      const backup = badFileName();
      await fs.rename(path, join(dataDir, backup));
      keptAs = backup;
    } catch {
      /* 留档失败就保留原文件 */
    }
    return {
      templates: [],
      notice:
        keptAs === ''
          ? `${FILE_NAME} 读不出来，已按空列表开始（坏文件留档失败，原文件保留）。`
          : `${FILE_NAME} 读不出来，已改名为 ${keptAs} 留档，本次按空列表开始。`,
    };
  }
  const templates = parsed['templates'].map(normalizeTemplate).filter((item) => item !== null);
  return { templates, notice: undefined };
}

/** 先写同目录临时文件，再用受控 rename 覆盖，读的人不会看到写了一半的 JSON。 */
async function writeDoc(fs, dataDir, templates) {
  await fs.mkdir(dataDir);
  const path = join(dataDir, FILE_NAME);
  const temp = join(dataDir, tempFileName());
  try {
    await fs.writeText(temp, `${JSON.stringify({ version: 1, templates }, null, 2)}\n`);
    await fs.rename(temp, path);
  } catch (error) {
    try {
      await fs.remove(temp, { force: true });
    } catch {
      /* 临时文件清不掉也不能盖掉真正的错误。 */
    }
    throw error;
  }
}

function copy(template) {
  return { ...template };
}

function sortForSearch(templates, keyword) {
  const needle = keyword.trim().toLocaleLowerCase();
  return templates
    .map((template) => {
      const name = template.name.toLocaleLowerCase();
      const body = template.body.toLocaleLowerCase();
      let tier;
      if (needle === '' || name.startsWith(needle)) {
        tier = 0;
      } else if (name.includes(needle)) {
        tier = 1;
      } else if (body.includes(needle)) {
        tier = 2;
      } else {
        tier = -1;
      }
      return { template, tier };
    })
    .filter((entry) => entry.tier >= 0)
    .sort((left, right) => {
      if (left.tier !== right.tier) {
        return left.tier - right.tier;
      }
      if (left.template.useCount !== right.template.useCount) {
        return right.template.useCount - left.template.useCount;
      }
      if (left.template.updatedAt !== right.template.updatedAt) {
        return right.template.updatedAt - left.template.updatedAt;
      }
      return left.template.name.localeCompare(right.template.name, 'zh');
    })
    .slice(0, MAX_RESULTS)
    .map((entry) => copy(entry.template));
}

/**
 * 建一个模板库实例。所有方法都返回带 notice 的对象，坏文件留档的说明不会丢。
 * fs 是插件入口注入的受控文件接口（ctx.fs(scope)），readDoc/writeDoc 都走它。
 */
export function createTemplateStore(dataDir, fs) {
  async function list() {
    const { templates, notice } = await readDoc(fs, dataDir);
    return { templates: templates.map(copy), notice };
  }

  async function create(name, body) {
    const { templates, notice } = await readDoc(fs, dataDir);
    const trimmed = str(name).trim();
    if (trimmed === '') {
      return { ok: false, error: '模板名字不能为空', notice };
    }
    const now = Date.now();
    const template = {
      id: randomUUID(),
      name: trimmed,
      body: str(body),
      createdAt: now,
      updatedAt: now,
      useCount: 0,
    };
    await writeDoc(fs, dataDir, [...templates, template]);
    return { ok: true, template: copy(template), notice };
  }

  async function rename(id, name) {
    const { templates, notice } = await readDoc(fs, dataDir);
    const trimmed = str(name).trim();
    if (trimmed === '') {
      return { ok: false, error: '模板名字不能为空', notice };
    }
    const index = templates.findIndex((item) => item.id === id);
    if (index < 0) {
      return { ok: false, error: `找不到模板：${str(id)}`, notice };
    }
    const updated = { ...templates[index], name: trimmed, updatedAt: Date.now() };
    const next = [...templates];
    next[index] = updated;
    await writeDoc(fs, dataDir, next);
    return { ok: true, template: copy(updated), notice };
  }

  async function updateBody(id, body) {
    const { templates, notice } = await readDoc(fs, dataDir);
    const index = templates.findIndex((item) => item.id === id);
    if (index < 0) {
      return { ok: false, error: `找不到模板：${str(id)}`, notice };
    }
    const updated = { ...templates[index], body: str(body), updatedAt: Date.now() };
    const next = [...templates];
    next[index] = updated;
    await writeDoc(fs, dataDir, next);
    return { ok: true, template: copy(updated), notice };
  }

  async function remove(id) {
    const { templates, notice } = await readDoc(fs, dataDir);
    const next = templates.filter((item) => item.id !== id);
    if (next.length === templates.length) {
      return { ok: true, removed: false, notice };
    }
    await writeDoc(fs, dataDir, next);
    return { ok: true, removed: true, notice };
  }

  async function searchTemplates(keyword) {
    const { templates, notice } = await readDoc(fs, dataDir);
    return { templates: sortForSearch(templates, str(keyword)), notice };
  }

  async function useTemplate(id) {
    const { templates, notice } = await readDoc(fs, dataDir);
    const index = templates.findIndex((item) => item.id === id);
    if (index < 0) {
      return { ok: false, error: `找不到模板：${str(id)}`, notice };
    }
    const updated = {
      ...templates[index],
      useCount: templates[index].useCount + 1,
      updatedAt: Date.now(),
    };
    const next = [...templates];
    next[index] = updated;
    await writeDoc(fs, dataDir, next);
    return { ok: true, body: updated.body, useCount: updated.useCount, notice };
  }

  return {
    list,
    create,
    rename,
    updateBody,
    remove,
    delete: remove,
    searchTemplates,
    useTemplate,
  };
}

export const TEMPLATES_FILE_NAME = FILE_NAME;
