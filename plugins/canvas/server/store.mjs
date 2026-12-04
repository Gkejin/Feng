/**
 * 「画布」插件存储纯函数：画布.json 的校验、序列化、路径换算和经注入 fs 的读写。
 * 不直接 import node:fs；文件动作全部走调用方传进来的 ScopedFs（ctx.fs(scope)）。
 */
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const CANVAS_VERSION = 1;
export const CANVAS_FILE = '画布.json';
export const ASSETS_DIR = '素材';

const NODE_TYPES = new Set(['text', 'image']);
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
    if (typeof fs.rename === 'function') {
      const tmp = paths.file + '.tmp';
      await fs.writeText(tmp, text);
      await fs.rename(tmp, paths.file);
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
