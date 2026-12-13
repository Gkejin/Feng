/**
 * M7 审批绑定：原始命令 + 路径集合 + 工作副本的 SHA-256。
 * 只做纯计算，不执行命令、不读文件；测试用 M5 假成员的命令串。
 */
import { createHash } from 'node:crypto';

const PATH_SEPARATOR = /[\\/]+/g;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizePaths(paths) {
  const list = Array.isArray(paths) ? paths.filter((item) => typeof item === 'string') : [];
  const normalized = list
    .map((item) => item.trim().replace(PATH_SEPARATOR, '/'))
    .filter((item) => item !== '')
    .map((item) => (item.startsWith('./') ? item.slice(2) : item));
  return [...new Set(normalized)].sort();
}

/** 命令规范化：收起多余空白，按空白切词后对参数排序，使参数顺序与空格不影响哈希。 */
export function normalizeCommand(command) {
  const raw = typeof command === 'string' ? command.trim() : '';
  if (raw === '') {
    return '';
  }
  const parts = raw.split(/\s+/).filter((part) => part !== '');
  const head = parts[0] ?? '';
  const args = parts.slice(1).sort();
  return [head, ...args].join(' ');
}

export function normalizeWorkCopy(workCopy) {
  return typeof workCopy === 'string'
    ? workCopy.trim().replace(PATH_SEPARATOR, '/').replace(/\/$/, '')
    : '';
}

/** 计算审批绑定哈希。同一个命令、同一组路径、同一个工作副本任何时候都得到同一个值。 */
export function computeCommandHash(request) {
  const record = isRecord(request) ? request : {};
  const payload = {
    command: normalizeCommand(record['command']),
    paths: normalizePaths(record['paths']),
    workCopy: normalizeWorkCopy(record['workCopy']),
  };
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

/** 执行前重算并比对；不一致返回 false，交给审批服务打回待批。 */
export function verifyBinding(request, expectedHash) {
  return typeof expectedHash === 'string' && computeCommandHash(request) === expectedHash;
}
