/**
 * 项目路径的纯函数：规范化、比对归属、数据文件夹推算。
 * 登记表里存的是规范化后的本机绝对路径；比对时 Windows 盘符路径不分大小写、正反斜杠一样。
 */
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { MEMORY_PROJECTS_DIR_NAME } from '@feng/contracts';

/** 一条路径最长多少字；再长多半是粘错了。 */
export const MAX_PATH_LENGTH = 1024;

/** 看起来像 Windows 盘符路径（C:\ 或 C:/）。 */
function isDrivePath(value) {
  return /^[A-Za-z]:[\\/]/u.test(value);
}

/**
 * 把用户给的路径整理成登记用的样子：去掉首尾空白和结尾的分隔符，按本机规则解析成绝对路径。
 * 不是字符串、空串、相对路径、带控制字符、太长的一律回 null。
 */
export function normalizeRoot(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > MAX_PATH_LENGTH) return null;
  // eslint 的 no-control-regex 拦字面量控制字符，这里按码点判。
  for (const char of trimmed) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return null;
  }
  if (!isAbsolute(trimmed) && !isDrivePath(trimmed)) return null;
  const resolved = resolve(trimmed);
  // 盘符根（C:\）和系统根（/）保留分隔符，别的去掉结尾的分隔符。
  if (/^[A-Za-z]:[\\/]?$/u.test(resolved)) return `${resolved.slice(0, 2)}${resolved[2] ?? '\\'}`;
  if (resolved === '/') return resolved;
  return resolved.replace(/[\\/]+$/u, '');
}

/** 比对用的键：分隔符统一成 /，盘符路径和 Windows 上一律转小写。 */
export function pathKey(value, platform = process.platform) {
  const unified = value.replaceAll('\\', '/').replace(/\/+$/u, '');
  return platform === 'win32' || isDrivePath(value) ? unified.toLowerCase() : unified;
}

/** target 是不是 root 本身或在 root 里面。 */
export function isInsideRoot(root, target, platform = process.platform) {
  const rootKey = pathKey(root, platform);
  const targetKey = pathKey(target, platform);
  if (rootKey === '' || targetKey === '') return false;
  if (targetKey === rootKey) return true;
  return targetKey.startsWith(rootKey.endsWith('/') ? rootKey : `${rootKey}/`);
}

/** target 相对 root 的路径，统一用 /；不在里面回 null。 */
export function relativeInRoot(root, target, platform = process.platform) {
  if (!isInsideRoot(root, target, platform)) return null;
  const rootUnified = root.replaceAll('\\', '/').replace(/\/+$/u, '');
  const targetUnified = target.replaceAll('\\', '/').replace(/\/+$/u, '');
  return targetUnified.slice(rootUnified.length).replace(/^\/+/u, '');
}

/** 文件夹名当项目名的默认值。 */
export function folderName(root) {
  const name = basename(root);
  return name === '' ? root : name;
}

/**
 * 从插件私有数据目录推出风的数据文件夹：插件数据放在「数据/设置/插件数据/<插件>」，
 * 往上三层就是「数据」。目录名对不上（测试、改过位置）就回 null，不瞎猜。
 */
export function fengDataRootOf(pluginDataDir) {
  if (typeof pluginDataDir !== 'string' || pluginDataDir === '') return null;
  const pluginData = dirname(pluginDataDir);
  const settings = dirname(pluginData);
  if (basename(pluginData) !== '插件数据' || basename(settings) !== '设置') return null;
  return dirname(settings);
}

/** 本机私人词表默认放在「数据/设置/私人词.txt」，不进任何 Git 仓库。 */
export function defaultPrivateWordsFile(pluginDataDir) {
  const root = fengDataRootOf(pluginDataDir);
  return root === null ? null : join(root, '设置', '私人词.txt');
}

/** 风数据文件夹里放用户自己东西的那一格：没在设置里选别处的记忆文件夹时，记忆文件夹就是它。 */
export const MY_DIR_NAME = '我的';

/** 没选别处记忆文件夹时，各项目资料的上一层：「数据/我的/项目」。 */
export function memoryProjectsRoot(pluginDataDir) {
  const root = fengDataRootOf(pluginDataDir);
  return root === null ? null : join(root, MY_DIR_NAME, MEMORY_PROJECTS_DIR_NAME);
}

/**
 * 设置里选了记忆文件夹（memory.rulesPath，完整路径）时，项目资料的上一层可能在哪：
 * 选的是文件夹就是「它/项目」，选的是其中一份文件就是「它所在的文件夹/项目」，两个都列，按先后找。
 * 没选或不是完整路径回空数组，调用方退回 memoryProjectsRoot。
 */
export function memoryProjectsRootsFromRules(rulesPath) {
  if (typeof rulesPath !== 'string') return [];
  const trimmed = rulesPath.trim();
  if (trimmed === '' || !isAbsolute(trimmed)) return [];
  return [
    join(trimmed, MEMORY_PROJECTS_DIR_NAME),
    join(dirname(trimmed), MEMORY_PROJECTS_DIR_NAME),
  ];
}

/** 记忆仓库里的项目子目录名：一层、不带路径符和 ..，最长 80 字；空串当没填。 */
export function memoryProjectNameOf(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (trimmed.length > 80 || /[\\/:*?"<>|]/u.test(trimmed) || trimmed === '.' || trimmed === '..') {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}
