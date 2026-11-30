import { resolve } from 'node:path';

export const IGNORED_CONCLUSIONS_FILE = '复查忽略结论.json';

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function ignoredPath(dataDir) {
  return resolve(dataDir, IGNORED_CONCLUSIONS_FILE);
}

/** 坏文件按空清单处理：忽略记录只是偏好，不能让复查因它崩掉。 */
export function parseIgnoredConclusions(text) {
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter(isNonEmptyString))];
  } catch {
    return [];
  }
}

export async function readIgnoredConclusions(fs, dataDir) {
  const path = ignoredPath(dataDir);
  try {
    if (!(await fs.exists(path))) return [];
    return parseIgnoredConclusions(await fs.readText(path));
  } catch {
    return [];
  }
}

export async function ignoreConclusions(fs, dataDir, ids) {
  const additions = (Array.isArray(ids) ? ids : [ids]).filter(isNonEmptyString);
  const existing = await readIgnoredConclusions(fs, dataDir);
  const merged = [...new Set([...existing, ...additions])].sort((left, right) =>
    left.localeCompare(right, 'zh-CN'),
  );
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeTextAtomic(ignoredPath(dataDir), JSON.stringify(merged, null, 2) + '\n');
  return merged;
}

export function filterIgnoredSuggestions(suggestions, ignoredIds) {
  const ignored = new Set(ignoredIds.filter(isNonEmptyString));
  return suggestions.filter((suggestion) => !ignored.has(suggestion.id));
}
