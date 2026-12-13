/**
 * 生成 / 校验第三方依赖许可证清单：node scripts/third-party-licenses.mjs [--check]
 *
 * 数据源固定为本地依赖闭包：npx pnpm licenses list --prod --json（pnpm 自带，不联网）。
 * 默认重写仓库根 THIRD_PARTY_LICENSES.md；--check 用文件里的机器可读快照比对当前依赖，
 * 不一致就列出差异并退出 1。纯函数都导出，便于单测用假 pnpm 输出覆盖。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST_PATH = join(ROOT, 'THIRD_PARTY_LICENSES.md');
const SNAPSHOT_START = '<!-- feng-third-party-licenses:v1';
const SNAPSHOT_END = '-->';

/** 没声明许可证的写法，一律按限制分发处理。 */
const UNDECLARED = new Set([
  '',
  '-',
  'N/A',
  'NONE',
  'NULL',
  'UNKNOWN',
  'UNLICENSED',
  'UNDECLARED',
  'NOASSERTION',
]);

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * GPL / AGPL（以及 LGPL、含 GPL 的组合表达式）、SSPL、未声明许可证都要单独提醒。
 * @param {string | null | undefined} license
 * @returns {boolean}
 */
export function isRestrictive(license) {
  const value = String(license ?? '')
    .trim()
    .toUpperCase();
  if (value.includes('GPL') || value.includes('SSPL')) return true;
  return UNDECLARED.has(value);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function cell(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

/**
 * pnpm 输出形如 { "MIT": [{ name, versions: [...], license, homepage, paths, ... }], ... }。
 * 一个包可能有多个版本，拆成逐版本条目；同名同版本同许可证同主页的重复项合并。
 * @param {unknown} raw
 * @returns {Array<{name: string, version: string, license: string, homepage: string}>}
 */
export function normalizeEntries(raw) {
  /** @type {Map<string, {name: string, version: string, license: string, homepage: string}>} */
  const map = new Map();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [group, items] of Object.entries(raw)) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const record = /** @type {Record<string, unknown>} */ (item);
        const name = String(record['name'] ?? '').trim();
        if (!name) continue;
        const license = String(record['license'] ?? group ?? '').trim();
        const homepage = String(record['homepage'] ?? '').trim();
        const versions =
          Array.isArray(record['versions']) && record['versions'].length > 0
            ? record['versions']
            : [''];
        for (const rawVersion of versions) {
          const version = String(rawVersion ?? '').trim();
          const entry = { name, version, license, homepage };
          map.set(`${name}\u0000${version}\u0000${license}\u0000${homepage}`, entry);
        }
      }
    }
  }
  return [...map.values()].sort(
    (a, b) =>
      compareStrings(a.name, b.name) ||
      compareStrings(a.version, b.version) ||
      compareStrings(a.license, b.license),
  );
}

/**
 * @param {ReturnType<typeof normalizeEntries>} rows
 * @returns {string[]}
 */
function table(rows) {
  return [
    '| 包名 | 版本 | 许可证 | 主页 |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      (entry) =>
        `| ${cell(entry.name)} | ${cell(entry.version)} | ${cell(entry.license)} | ${cell(entry.homepage)} |`,
    ),
  ];
}

/**
 * 生成完整清单：开头是「要注意的」，其余按许可证分组、组内按包名排。
 * @param {ReturnType<typeof normalizeEntries>} entries
 * @returns {string}
 */
export function buildMarkdown(entries) {
  const restrictive = entries.filter((entry) => isRestrictive(entry.license));
  /** @type {Map<string, ReturnType<typeof normalizeEntries>>} */
  const groups = new Map();
  for (const entry of entries) {
    if (isRestrictive(entry.license)) continue;
    const list = groups.get(entry.license) ?? [];
    list.push(entry);
    groups.set(entry.license, list);
  }
  const lines = [
    '# 第三方依赖许可证清单',
    '',
    '本文件由 `npm run licenses:gen` 自动生成，用 `npm run licenses:check` 校验是否过期；请勿手工编辑。',
    '数据来自本地依赖闭包 `npx pnpm licenses list --prod --json`，只读本地依赖，不联网。',
    '手动整理的主要组件说明见 `THIRD_PARTY_NOTICES.md`。',
    '',
    SNAPSHOT_START,
    JSON.stringify(entries).replace(/</g, '\\u003c'),
    SNAPSHOT_END,
    '',
    '## 要注意的',
    '',
    '以下依赖的许可证限制分发或未声明许可证，公开发布前需人工核对；它们不再列入后面的按许可证分组。',
    '',
  ];
  lines.push(...(restrictive.length > 0 ? table(restrictive) : ['（无）']), '');
  for (const license of [...groups.keys()].sort(compareStrings)) {
    lines.push(`## ${license}`, '', ...table(groups.get(license) ?? []), '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * 从清单里取回机器可读快照。
 * @param {string} markdown
 * @returns {ReturnType<typeof normalizeEntries> | null}
 */
export function extractSnapshot(markdown) {
  const start = markdown.indexOf(SNAPSHOT_START);
  if (start < 0) return null;
  const bodyStart = markdown.indexOf('\n', start);
  const end = markdown.indexOf(SNAPSHOT_END, bodyStart);
  if (bodyStart < 0 || end < 0) return null;
  try {
    const parsed = JSON.parse(markdown.slice(bodyStart + 1, end).trim());
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * @param {ReturnType<typeof normalizeEntries>} oldEntries
 * @param {ReturnType<typeof normalizeEntries>} newEntries
 * @returns {string[]}
 */
export function diffEntries(oldEntries, newEntries) {
  /**
   * @param {ReturnType<typeof normalizeEntries>} list
   * @returns {Map<string, {name: string, version: string, license: string, homepage: string}>}
   */
  const index = (list) => {
    /** @type {Map<string, {name: string, version: string, license: string, homepage: string}>} */
    const map = new Map();
    for (const entry of list) map.set(`${entry.name}@${entry.version}`, entry);
    return map;
  };
  const before = index(oldEntries);
  const after = index(newEntries);
  const differences = [];
  for (const key of [...before.keys()].filter((item) => !after.has(item)).sort(compareStrings)) {
    const entry = before.get(key);
    differences.push(
      `- 清单多出（当前已无）：${entry?.name ?? ''}@${entry?.version ?? ''}（${entry?.license ?? ''}）`,
    );
  }
  for (const key of [...after.keys()].filter((item) => !before.has(item)).sort(compareStrings)) {
    const entry = after.get(key);
    differences.push(
      `+ 清单缺少（当前新增）：${entry?.name ?? ''}@${entry?.version ?? ''}（${entry?.license ?? ''}）`,
    );
  }
  for (const key of [...after.keys()].filter((item) => before.has(item)).sort(compareStrings)) {
    const oldEntry = before.get(key);
    const newEntry = after.get(key);
    if (!oldEntry || !newEntry) continue;
    const changes = [];
    if (oldEntry.license !== newEntry.license) {
      changes.push(`许可证 ${oldEntry.license} → ${newEntry.license}`);
    }
    if (oldEntry.homepage !== newEntry.homepage) {
      changes.push(`主页 ${oldEntry.homepage || '（空）'} → ${newEntry.homepage || '（空）'}`);
    }
    if (changes.length > 0) {
      differences.push(`~ 不一致：${newEntry.name}@${newEntry.version}：${changes.join('；')}`);
    }
  }
  return differences;
}

/**
 * @param {{currentEntries: ReturnType<typeof normalizeEntries>, manifestText: string}} args
 * @returns {{ok: boolean, differences: string[]}}
 */
export function checkManifest({ currentEntries, manifestText }) {
  const oldEntries = extractSnapshot(manifestText);
  if (!oldEntries) {
    return { ok: false, differences: ['清单缺少有效的机器可读快照，无法校验；请重新生成。'] };
  }
  const differences = diffEntries(oldEntries, currentEntries);
  if (differences.length > 0) return { ok: false, differences };
  if (manifestText !== buildMarkdown(currentEntries)) {
    return {
      ok: false,
      differences: [
        '清单正文与当前依赖重新生成的结果不一致（依赖未变，但文件被改过）；请重新生成。',
      ],
    };
  }
  return { ok: true, differences: [] };
}

/** @returns {string} */
function defaultRunPnpm() {
  const args = ['pnpm', 'licenses', 'list', '--prod', '--json'];
  const output =
    process.platform === 'win32'
      ? execFileSync('cmd.exe', ['/d', '/s', '/c', 'npx', ...args], {
          cwd: ROOT,
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
          windowsHide: true,
        })
      : execFileSync('npx', args, {
          cwd: ROOT,
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
        });
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('pnpm licenses list 的输出不是 JSON');
  return output.slice(start, end + 1);
}

/**
 * @param {string[]} argv
 * @param {{
 *   runPnpm?: () => string,
 *   readFile?: (path: string) => string,
 *   writeFile?: (path: string, text: string) => void,
 *   manifestPath?: string,
 *   log?: (text: string) => void,
 *   error?: (text: string) => void,
 * }} [deps]
 * @returns {number}
 */
export function run(argv = [], deps = {}) {
  const runPnpm = deps.runPnpm ?? defaultRunPnpm;
  const readFile = deps.readFile ?? ((path) => readFileSync(path, 'utf8'));
  const writeFile = deps.writeFile ?? writeFileSync;
  const manifestPath = deps.manifestPath ?? MANIFEST_PATH;
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  const checkMode = argv.includes('--check');
  try {
    const entries = normalizeEntries(JSON.parse(runPnpm()));
    const markdown = buildMarkdown(entries);
    if (!checkMode) {
      writeFile(manifestPath, markdown);
      log(`已生成 ${manifestPath}：${entries.length} 项生产依赖。`);
      return 0;
    }
    const result = checkManifest({ currentEntries: entries, manifestText: readFile(manifestPath) });
    if (!result.ok) {
      error(`清单已过期，共 ${result.differences.length} 处差异：`);
      for (const line of result.differences) error(`  ${line}`);
      error('请运行 npm run licenses:gen 重新生成。');
      return 1;
    }
    log(`清单与当前依赖一致：${entries.length} 项生产依赖。`);
    return 0;
  } catch (cause) {
    error(`许可证清单处理失败：${cause instanceof Error ? cause.message : String(cause)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = run(process.argv.slice(2));
}
