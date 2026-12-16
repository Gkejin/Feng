/**
 * 「画布」插件存储纯函数：画布.json 的校验、序列化、路径换算和经注入 fs 的读写。
 * 不直接 import node:fs；文件动作全部走调用方传进来的 ScopedFs（ctx.fs(scope)）。
 */
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const CANVAS_VERSION = 1;
export const CANVAS_FILE = '画布.json';
export const ASSETS_DIR = '素材';

/** 认得的块：文字、图片、矢量、视频；别的读时丢掉，不让整张画布打不开。 */
const NODE_TYPES = new Set(['text', 'image', 'vector', 'video']);
const WINDOWS_RESERVED = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nowIso() {
  return new Date().toISOString();
}

function message(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 名字不合法时给出原因；合法返回 null。 */
function nameError(name) {
  if (typeof name !== 'string' || name.trim() === '') return '画布名不能为空';
  if ([...name].length > 60) return '画布名最多 60 字';
  if (name.includes('/') || name.includes('\\')) return '画布名不能包含路径分隔符';
  if (name.includes('..')) return '画布名不能包含 ..';
  if (/[ .]$/u.test(name)) return '画布名不能以空格或点结尾';
  const stem = name.split('.')[0].toUpperCase();
  if (WINDOWS_RESERVED.has(stem)) return '画布名不能用系统保留名';
  return null;
}

export function canvasNameValid(name) {
  return nameError(name) === null;
}

export function canvasPaths(root, name) {
  const dir = join(root, name);
  return {
    dir,
    file: join(dir, CANVAS_FILE),
    assets: join(dir, ASSETS_DIR),
  };
}

export function parseCanvas(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: '画布文件不是合法的 JSON' };
  }
  if (!isRecord(raw)) return { ok: false, error: '画布内容必须是对象' };
  if (raw.version !== CANVAS_VERSION) return { ok: false, error: '画布版本不支持' };
  if (typeof raw.name !== 'string' || raw.name === '') {
    return { ok: false, error: '画布名称无效' };
  }
  if (typeof raw.createdAt !== 'string' || typeof raw.updatedAt !== 'string') {
    return { ok: false, error: '画布时间字段无效' };
  }
  if (!Array.isArray(raw.nodes)) return { ok: false, error: '画布节点列表无效' };
  if (!Array.isArray(raw.edges)) return { ok: false, error: '画布连线列表无效' };

  const nodes = [];
  let droppedNodes = 0;
  for (const node of raw.nodes) {
    if (!isRecord(node)) return { ok: false, error: '节点格式无效' };
    if (!NODE_TYPES.has(node.type)) {
      droppedNodes += 1;
      continue;
    }
    if (typeof node.id !== 'string' || node.id === '') {
      return { ok: false, error: '节点 id 无效' };
    }
    const position = node.position;
    if (
      !isRecord(position) ||
      typeof position.x !== 'number' ||
      !Number.isFinite(position.x) ||
      typeof position.y !== 'number' ||
      !Number.isFinite(position.y)
    ) {
      return { ok: false, error: '节点位置无效' };
    }
    nodes.push({
      id: node.id,
      type: node.type,
      position: { x: position.x, y: position.y },
      data: isRecord(node.data) ? node.data : {},
    });
  }

  const edges = [];
  for (const edge of raw.edges) {
    if (
      !isRecord(edge) ||
      typeof edge.id !== 'string' ||
      edge.id === '' ||
      typeof edge.source !== 'string' ||
      typeof edge.target !== 'string'
    ) {
      return { ok: false, error: '连线格式无效' };
    }
    edges.push({ id: edge.id, source: edge.source, target: edge.target });
  }

  return {
    ok: true,
    canvas: {
      version: CANVAS_VERSION,
      name: raw.name,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      nodes,
      edges,
    },
    droppedNodes,
  };
}

export function serializeCanvas(canvas) {
  return JSON.stringify(canvas, null, 2);
}

function portable(path) {
  return path.split(sep).join('/');
}

function assetParts(relPath) {
  if (typeof relPath !== 'string' || relPath === '' || isAbsolute(relPath)) return null;
  const normalized = portable(relPath);
  const parts = normalized.split('/');
  if (parts.includes('..') || parts.some((part) => part === '')) return null;
  if (parts[0] !== ASSETS_DIR || parts.length < 2) return null;
  return parts;
}

export function toAssetRelative(dir, absPath) {
  if (typeof dir !== 'string' || typeof absPath !== 'string' || !isAbsolute(absPath)) {
    return null;
  }
  const rel = portable(relative(resolve(dir), resolve(absPath)));
  if (!assetParts(rel)) return null;
  return rel;
}

export function toAssetAbsolute(dir, relPath) {
  if (typeof dir !== 'string') return null;
  const parts = assetParts(relPath);
  if (!parts) return null;
  const abs = join(resolve(dir), ...parts);
  const rel = portable(relative(resolve(dir), abs));
  if (rel === '' || rel === '..' || rel.startsWith('../')) return null;
  return abs;
}

export async function listCanvases(fs, root) {
  let names;
  try {
    names = await fs.list(root);
  } catch (error) {
    return { ok: false, error: `画布目录读不出来：${message(error)}` };
  }
  const result = [];
  for (const name of names) {
    const paths = canvasPaths(root, name);
    try {
      const parsed = parseCanvas(await fs.readText(paths.file));
      if (!parsed.ok) continue;
      result.push({ name, updatedAt: parsed.canvas.updatedAt });
    } catch {
      continue;
    }
  }
  result.sort((left, right) => {
    if (left.updatedAt === right.updatedAt) return left.name.localeCompare(right.name);
    return left.updatedAt > right.updatedAt ? -1 : 1;
  });
  return result;
}

export async function loadCanvas(fs, root, name) {
  if (!canvasNameValid(name)) return { ok: false, error: nameError(name) ?? '画布名无效' };
  const paths = canvasPaths(root, name);
  try {
    return parseCanvas(await fs.readText(paths.file));
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

export async function saveCanvas(fs, root, name, canvas) {
  if (!canvasNameValid(name)) return { ok: false, error: nameError(name) ?? '画布名无效' };
  if (!isRecord(canvas)) return { ok: false, error: '画布内容必须是对象' };
  const paths = canvasPaths(root, name);
  const now = nowIso();
  const next = {
    version: CANVAS_VERSION,
    name: typeof canvas.name === 'string' && canvas.name !== '' ? canvas.name : name,
    createdAt:
      typeof canvas.createdAt === 'string' && canvas.createdAt !== '' ? canvas.createdAt : now,
    updatedAt: now,
    nodes: Array.isArray(canvas.nodes) ? canvas.nodes : [],
    edges: Array.isArray(canvas.edges) ? canvas.edges : [],
  };
  const text = serializeCanvas(next);
  try {
    await fs.mkdir(paths.dir, { recursive: true });
    await fs.mkdir(paths.assets, { recursive: true });
    if (typeof fs.writeTextAtomic === 'function') {
      await fs.writeTextAtomic(paths.file, text);
    } else {
      await fs.writeText(paths.file, text);
    }
    return { ok: true, canvas: next };
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

export async function createCanvas(fs, root, name) {
  if (!canvasNameValid(name)) return { ok: false, error: nameError(name) ?? '画布名无效' };
  const paths = canvasPaths(root, name);
  try {
    let exists = false;
    if (typeof fs.exists === 'function') {
      exists = await fs.exists(paths.file);
    } else {
      try {
        await fs.size(paths.file);
        exists = true;
      } catch {
        exists = false;
      }
    }
    if (exists) return { ok: false, error: '画布已存在' };
    const now = nowIso();
    return await saveCanvas(fs, root, name, {
      version: CANVAS_VERSION,
      name,
      createdAt: now,
      updatedAt: now,
      nodes: [],
      edges: [],
    });
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

/** 素材默认保留一小时：刚导入的先留着，撤销删除时原件还在。 */
export const ASSET_GC_OLDER_THAN_MS = 60 * 60 * 1000;

function portableName(name) {
  return String(name).replaceAll('\\', '/');
}

/**
 * 清掉画布「素材/」里没被任何节点引用、最后改动早于阈值的图片：经 fs.trash 送回收站，用户能还原。
 * keepSet 是节点 data.src 的相对路径（「素材/…」）；子目录一起看，目录本身不删。
 * 单张失败跳过并交给可选 log 留痕，原件保留；返回送走的是哪些相对路径。
 */
export async function gcAssets(
  fs,
  paths,
  keepSet,
  { olderThanMs = ASSET_GC_OLDER_THAN_MS, log } = {},
) {
  if (
    !isRecord(fs) ||
    typeof fs.list !== 'function' ||
    typeof fs.size !== 'function' ||
    typeof fs.modifiedAt !== 'function' ||
    typeof fs.trash !== 'function'
  ) {
    return [];
  }
  const keep = new Set();
  if (keepSet instanceof Set) {
    for (const item of keepSet) {
      if (typeof item === 'string') keep.add(portableName(item));
    }
  }
  const span = Number.isFinite(olderThanMs) ? olderThanMs : ASSET_GC_OLDER_THAN_MS;
  const cutoff = Date.now() - span;
  const trashed = [];
  const warn = typeof log === 'function' ? log : () => {};

  async function walk(dir, prefix, depth) {
    if (depth > 8) return;
    let names;
    try {
      names = await fs.list(dir);
    } catch (error) {
      warn('warn', `画布素材目录读不出来，跳过清理：${message(error)}`);
      return;
    }
    for (const name of names) {
      if (typeof name !== 'string' || name === '' || name === '.' || name === '..') continue;
      const abs = join(dir, name);
      const rel = prefix === '' ? portableName(name) : `${prefix}/${portableName(name)}`;
      let isFile;
      try {
        await fs.size(abs);
        isFile = true;
      } catch {
        isFile = false;
      }
      if (!isFile) {
        // 目录：只看里面的文件，不把目录本身送回收站。
        await walk(abs, rel, depth + 1);
        continue;
      }
      const relPath = `${ASSETS_DIR}/${rel}`;
      if (keep.has(relPath)) continue;
      let modified;
      try {
        modified = await fs.modifiedAt(abs);
      } catch {
        continue;
      }
      if (!Number.isFinite(modified) || modified >= cutoff) continue;
      try {
        await fs.trash(abs);
        trashed.push(relPath);
      } catch (error) {
        warn('warn', `画布素材送回收站没成，原件保留：${relPath}（${message(error)}）`);
      }
    }
  }
  await walk(paths.assets, '', 0);
  return trashed;
}

/** 列出一个目录下所有文件的相对路径（子目录一起，最多 8 层）；读不到的目录当空的。 */
async function filesUnder(fs, dir, prefix = '', depth = 0) {
  if (depth > 8) return [];
  let names;
  try {
    names = await fs.list(dir);
  } catch {
    return [];
  }
  const found = [];
  for (const name of names) {
    if (typeof name !== 'string' || name === '' || name === '.' || name === '..') continue;
    const abs = join(dir, name);
    const rel = prefix === '' ? name : `${prefix}/${name}`;
    let isFile;
    try {
      await fs.size(abs);
      isFile = true;
    } catch {
      isFile = false;
    }
    if (isFile) found.push(rel);
    else found.push(...(await filesUnder(fs, abs, rel, depth + 1)));
  }
  return found;
}

/**
 * 改名：基座的文件能力没有「移动」，照「先建新的、拷齐、写好，再把旧的送回收站」做；
 * 中途哪一步没成，新文件夹删掉、旧的原样留着，不会两头都残缺。素材相对路径不变，节点不用改。
 */
export async function renameCanvas(fs, root, from, to) {
  if (!canvasNameValid(from)) return { ok: false, error: nameError(from) ?? '画布名无效' };
  if (!canvasNameValid(to)) return { ok: false, error: nameError(to) ?? '画布名无效' };
  if (from === to) return { ok: true, name: to };
  const loaded = await loadCanvas(fs, root, from);
  if (!loaded.ok) return loaded;
  const source = canvasPaths(root, from);
  const target = canvasPaths(root, to);
  try {
    if (typeof fs.exists === 'function' && (await fs.exists(target.dir))) {
      return { ok: false, error: '已经有同名的画布了，换个名字' };
    }
  } catch (error) {
    return { ok: false, error: message(error) };
  }
  try {
    await fs.mkdir(target.assets, { recursive: true });
    for (const rel of await filesUnder(fs, source.assets)) {
      const parts = rel.split('/');
      if (parts.length > 1) {
        await fs.mkdir(join(target.assets, ...parts.slice(0, -1)), { recursive: true });
      }
      await fs.copyFile(join(source.assets, ...parts), join(target.assets, ...parts));
    }
    const saved = await saveCanvas(fs, root, to, { ...loaded.canvas, name: to });
    if (!saved.ok) throw new Error(saved.error);
  } catch (error) {
    try {
      await fs.remove(target.dir, { recursive: true, force: true });
    } catch {
      // 新文件夹删不掉只留一份多余的拷贝，旧画布还在，不算丢数据
    }
    return { ok: false, error: `没改成名，原来的画布还在：${message(error)}` };
  }
  try {
    await fs.trash(source.dir);
  } catch (error) {
    return {
      ok: true,
      name: to,
      warning: `新名字已经好了，旧文件夹没送进回收站：${message(error)}`,
    };
  }
  return { ok: true, name: to };
}

/** 删除：整个画布文件夹送进系统回收站，能从回收站还原；回收站用不了就不删、照实说。 */
export async function deleteCanvas(fs, root, name) {
  if (!canvasNameValid(name)) return { ok: false, error: nameError(name) ?? '画布名无效' };
  const paths = canvasPaths(root, name);
  try {
    if (typeof fs.exists === 'function' && !(await fs.exists(paths.dir))) {
      return { ok: false, error: 'not-found' };
    }
    await fs.trash(paths.dir);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `没删掉，画布原样留着：${message(error)}` };
  }
}
