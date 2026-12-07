'use strict';
// 成员组的并发上限与休息只认 派活配置.json（派活脚本、巡检、钩子读的同一份），应用不另存一份。
// 写前校验 JSON 能解析、数字是正整数；先写同目录临时文件再改名替换，避免派活脚本读到写了一半的文件。

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { dispatchQuotaStamp, isValidRestRule } from '@feng/contracts';
import type {
  DispatchConfigView,
  DispatchMemberPatch,
  DispatchMemberView,
  DispatchQuota,
  DispatchRestPatch,
  MemberHealthReportView,
  MemberQuota,
  MemberRestRule,
} from '@feng/contracts';

/** 配置文件「说明」字段的口径：谁写、怎么读、并发上限怎么写。 */
export const DISPATCH_CONFIG_DESCRIPTION =
  '谁写：成员设置页会写这个文件；怎么读：派活照这里的并发上限、休息时段和在岗挡活；并发上限：范围 1 到 8，只限同时派活，不改已经跑起来的会话。';

export const DEFAULT_DISPATCH_CONFIG_PATH = '派活配置.json';

export const DISPATCH_MEMBER_NAMES = ['风', 'Marvis'] as const;
export const MEMBER_REGISTRY_NAMES = [
  'Claude Code',
  'Codex',
  'Antigravity',
  '风',
  'Marvis',
] as const;
export const MEMBER_REGISTRY_KEYS = ['claude', 'codex', 'antigravity', 'feng', 'marvis'] as const;

function registryKeyOf(name: string): string {
  const index = MEMBER_REGISTRY_NAMES.indexOf(name as (typeof MEMBER_REGISTRY_NAMES)[number]);
  return MEMBER_REGISTRY_KEYS[index] ?? name;
}

function executionIdOf(name: string, raw: unknown): string {
  if (typeof raw === 'string' && raw.trim() !== '') return raw;
  return registryKeyOf(name);
}

export function dispatchConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  defaultPath: string = DEFAULT_DISPATCH_CONFIG_PATH,
): string {
  const override = env['FENG_DISPATCH_CONFIG'];
  return override !== undefined && override.trim() !== '' ? override : defaultPath;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function clockText(ts: number, now: number): string {
  const d = new Date(ts);
  const n = new Date(now);
  const hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  const sameDay =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate();
  return sameDay ? hm : pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + hm;
}

function parseLocalMinute(value: string): number {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) throw new Error(`「首次」要写成 YYYY-MM-DD HH:MM，收到：${value}`);
  return new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!).getTime();
}

/** 下次休息的起止文案，算法与派活名额.cjs 的 restStatus/clockText 一致。 */
export function nextRestText(
  first: string,
  every: number,
  duration: number,
  now = Date.now(),
): string {
  if (!(every > 0) || !(duration > 0) || duration >= every) {
    throw new Error('休息分钟要为正且短于每隔分钟');
  }
  const firstMs = parseLocalMinute(first);
  let start = firstMs;
  if (now >= firstMs) {
    start = firstMs + (Math.floor((now - firstMs) / (every * 60000)) + 1) * every * 60000;
  }
  return clockText(start, now) + ' 到 ' + clockText(start + duration * 60000, now);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function restView(
  raw: unknown,
  now: number,
): Pick<
  DispatchMemberView,
  'restEnabled' | 'restFirst' | 'restEvery' | 'restDuration' | 'nextRest'
> {
  const blank = {
    restEnabled: false,
    restFirst: '',
    restEvery: null,
    restDuration: null,
    nextRest: '',
  };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return blank;
  const r = raw as Record<string, unknown>;
  const first = typeof r['首次'] === 'string' ? r['首次'] : '';
  const every = r['每隔分钟'];
  const duration = r['休息分钟'];
  if (!first || !isPositiveInteger(every) || !isPositiveInteger(duration) || duration >= every) {
    return blank;
  }
  const clock = /(\d{1,2}):(\d{2})$/.exec(first);
  let nextRest = '';
  try {
    nextRest = nextRestText(first, every, duration, now);
  } catch {
    // 算不出下次就留空，不影响其余字段
  }
  return {
    restEnabled: true,
    restFirst: clock ? pad2(Number(clock[1])) + ':' + clock[2] : first,
    restEvery: every,
    restDuration: duration,
    nextRest,
  };
}

function defaultDuty(): Record<string, boolean> {
  return Object.fromEntries(MEMBER_REGISTRY_KEYS.map((key) => [key, true]));
}

/** 派活配置里「移出辅助蜂群」的编号；推名册和读名额都按这里挡。 */
export function removedExecutionOf(root: Record<string, unknown>): ReadonlySet<string> {
  const registry = root['成员注册表'];
  if (typeof registry !== 'object' || registry === null || Array.isArray(registry))
    return new Set();
  const list = (registry as Record<string, unknown>)['移出辅助蜂群'];
  return new Set(
    Array.isArray(list)
      ? list.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
      : [],
  );
}

/** 从派活配置里读「移出辅助蜂群」；文件不在或读坏了给空集，不让外壳因此起不来。 */
export function readRemovedExecutions(filePath: string): ReadonlySet<string> {
  try {
    const data: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return new Set();
    return removedExecutionOf(data as Record<string, unknown>);
  } catch {
    return new Set();
  }
}

function dutyOf(root: Record<string, unknown>): Record<string, boolean> {
  const duty = defaultDuty();
  const registry = root['成员注册表'];
  if (typeof registry !== 'object' || registry === null || Array.isArray(registry)) return duty;
  const saved = (registry as Record<string, unknown>)['在岗'];
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return duty;
  for (const [index, key] of MEMBER_REGISTRY_KEYS.entries()) {
    const value =
      (saved as Record<string, unknown>)[key] ??
      (saved as Record<string, unknown>)[MEMBER_REGISTRY_NAMES[index]!];
    if (typeof value === 'boolean') duty[key] = value;
  }
  for (const [key, value] of Object.entries(saved)) {
    if (typeof value === 'boolean') duty[key] = value;
  }
  return duty;
}

/** 读配置。文件不在或读坏了返回 error，members 为空，绝不填并发默认值。 */
export function readDispatchConfig(
  filePath: string,
  now = Date.now(),
  health: MemberHealthReportView | null = null,
  runningCounts: Readonly<Record<string, number>> = {},
): DispatchConfigView {
  if (!existsSync(filePath)) {
    return {
      path: filePath,
      members: [],
      duty: null,
      health,
      error: `文件不在（${filePath}）`,
    };
  }
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    return {
      path: filePath,
      members: [],
      duty: null,
      health,
      error: messageOf(error),
    };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return {
      path: filePath,
      members: [],
      duty: null,
      health,
      error: `派活配置读坏了：${messageOf(error)}`,
    };
  }
  const root = data as Record<string, unknown>;
  const section = root['派活名额'] as Record<string, unknown> | undefined;
  const members = section && Array.isArray(section['成员']) ? section['成员'] : null;
  if (!members) {
    return {
      path: filePath,
      members: [],
      duty: dutyOf(root),
      health,
      error: '派活配置读坏了：没有「派活名额.成员」',
    };
  }
  const views: DispatchMemberView[] = DISPATCH_MEMBER_NAMES.map((name) => {
    const found = members.find(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        (entry as Record<string, unknown>)['名称'] === name,
    ) as Record<string, unknown> | undefined;
    if (!found) {
      return {
        name,
        id: registryKeyOf(name),
        runningCount: runningCounts[registryKeyOf(name)] ?? 0,
        limit: null,
        ...restView(undefined, now),
        note: '配置里没有这家成员',
      };
    }
    const limit = isPositiveInteger(found['上限']) ? found['上限'] : null;
    return {
      name,
      id: executionIdOf(name, found['编号']),
      runningCount: runningCounts[executionIdOf(name, found['编号'])] ?? 0,
      limit,
      ...restView(found['休息'], now),
      note: limit === null ? '上限不是正整数' : '',
    };
  });
  for (const entry of members) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const name = record['名称'];
    if (typeof name !== 'string' || DISPATCH_MEMBER_NAMES.includes(name as '风' | 'Marvis'))
      continue;
    const id = executionIdOf(name, record['编号']);
    const limit = isPositiveInteger(record['上限']) ? record['上限'] : null;
    views.push({
      name,
      id,
      runningCount: runningCounts[id] ?? 0,
      limit,
      ...restView(record['休息'], now),
      note: limit === null ? '上限不是正整数' : '',
    });
  }
  const removed = removedExecutionOf(root);
  return {
    path: filePath,
    members: views.filter((member) => !removed.has(member.id)),
    duty: dutyOf(root),
    health,
    error: '',
  };
}

function restRuleOf(raw: unknown): MemberRestRule | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const rule = {
    first: typeof record['首次'] === 'string' ? record['首次'] : '',
    everyMinutes: record['每隔分钟'] as number,
    restMinutes: record['休息分钟'] as number,
  };
  return isValidRestRule(rule) ? rule : null;
}

/**
 * 派活要的名额：每个成员的并发上限和休息时段、谁在岗。文件不在或读坏了给 null，派活照默认上限派，
 * 设置页照常写原因；移出辅助蜂群的成员不交，单个成员写坏的那一项按没写处理。
 */
export function readDispatchQuota(filePath: string): DispatchQuota | null {
  let root: Record<string, unknown>;
  try {
    const data: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
    root = data as Record<string, unknown>;
  } catch {
    return null;
  }
  const section = root['派活名额'];
  const list =
    typeof section === 'object' && section !== null && !Array.isArray(section)
      ? (section as Record<string, unknown>)['成员']
      : null;
  if (!Array.isArray(list)) return null;
  const removed = removedExecutionOf(root);
  const members: Record<string, MemberQuota> = {};
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const name = record['名称'];
    if (typeof name !== 'string' || name === '') continue;
    const id = executionIdOf(name, record['编号']);
    if (removed.has(id)) continue;
    members[id] = {
      limit: isPositiveInteger(record['上限']) ? record['上限'] : null,
      rest: restRuleOf(record['休息']),
    };
  }
  const duty = dutyOf(root);
  return { members, duty, stamp: dispatchQuotaStamp(members, duty) };
}

/** 第一次打开时的派活配置：风和 Marvis 各最多 2 个会话、不设休息、都在岗；之后在设置的成员组里改。 */
export function defaultDispatchConfigText(): string {
  const root = {
    说明: DISPATCH_CONFIG_DESCRIPTION,
    派活名额: {
      成员: [
        { 名称: '风', 上限: 2 },
        { 名称: 'Marvis', 上限: 2 },
      ],
    },
    成员注册表: { 在岗: {}, 移出辅助蜂群: [] },
  };
  return JSON.stringify(root, null, 2) + '\n';
}

/** 在文本里定位某个成员对象的字节范围（跳过字符串里的括号）。 */
function memberBlock(text: string, name: string): { lineStart: number; end: number } {
  const re = new RegExp('"名称"\\s*:\\s*"' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"');
  const match = re.exec(text);
  if (!match) throw new Error(`派活配置里找不到成员「${name}」`);
  const open = text.lastIndexOf('{', match.index);
  if (open < 0) throw new Error('派活配置的成员对象缺左括号');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { lineStart: text.lastIndexOf('\n', open) + 1, end: i + 1 };
      }
    }
  }
  throw new Error('派活配置的成员对象括号不配对');
}

interface TextRange {
  readonly open: number;
  readonly end: number;
}

function scanBalanced(text: string, open: number, left: string, right: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = open; index < text.length; index++) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === left) depth++;
    else if (char === right) {
      depth--;
      if (depth === 0) return index;
    }
  }
  throw new Error('派活配置的括号不配对');
}

function rootObjectRange(text: string): TextRange {
  const open = text.indexOf('{');
  if (open < 0) throw new Error('派活配置缺根对象');
  return { open, end: scanBalanced(text, open, '{', '}') + 1 };
}

function objectRange(text: string, key: string, start = 0, end = text.length): TextRange | null {
  const escaped = key.replace(/[.*+?^{}()|[\]\\]/g, '\\$&');
  const match = new RegExp('"' + escaped + '"\\s*:\\s*\\{').exec(text.slice(start, end));
  if (match === null) return null;
  const open = start + match.index + match[0].lastIndexOf('{');
  return { open, end: scanBalanced(text, open, '{', '}') + 1 };
}

function lineIndent(text: string, index: number): string {
  const start = text.lastIndexOf('\n', index) + 1;
  return /^[ \t]*/.exec(text.slice(start, index))?.[0] ?? '';
}

/** 按行尾统计多数派，不用全文 includes；混合行尾也不会把少见的一侧整体改掉。 */
function newlineOf(text: string): string {
  let crlf = 0;
  let lf = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '\n') continue;
    if (index > 0 && text[index - 1] === '\r') crlf += 1;
    else lf += 1;
  }
  return crlf > lf ? '\r\n' : '\n';
}

function serializedAtIndent(value: unknown, indent: string, newline: string): string {
  return JSON.stringify(value, null, 2)
    .split('\n')
    .map((line, index) => (index === 0 ? line : indent + line))
    .join(newline);
}

function insertObjectProperty(
  text: string,
  range: TextRange,
  key: string,
  value: unknown,
  newline: string,
): string {
  const indent = lineIndent(text, range.open) + '  ';
  const serialized = serializedAtIndent(value, indent, newline);
  const closeLineStart = text.lastIndexOf('\n', range.end - 1) + 1;
  const closeIndent = text.slice(closeLineStart, range.end - 1);
  const body = text.slice(range.open + 1, closeLineStart);
  if (body.trim() === '') {
    return (
      text.slice(0, range.open + 1) +
      newline +
      indent +
      JSON.stringify(key) +
      ': ' +
      serialized +
      newline +
      closeIndent +
      text.slice(range.end - 1)
    );
  }
  let last = closeLineStart - 1;
  while (last > range.open + 1 && /[ \t\r\n]/.test(text[last]!)) last--;
  const comma = text[last] === ',' ? '' : ',';
  return (
    text.slice(0, last + 1) +
    comma +
    newline +
    indent +
    JSON.stringify(key) +
    ': ' +
    serialized +
    text.slice(last + 1)
  );
}

function patchDutyText(raw: string, patch: DispatchMemberPatch): string {
  if (typeof patch.duty !== 'boolean') throw new Error('在岗状态必须是开或关');
  const name = patch.name.trim();
  if (name === '' || name.toLowerCase() === 'haiku') throw new Error('不支持的成员：' + patch.name);
  const root = JSON.parse(raw) as Record<string, unknown>;
  const sectionValue = root['派活名额'];
  const section =
    typeof sectionValue === 'object' && sectionValue !== null && !Array.isArray(sectionValue)
      ? (sectionValue as Record<string, unknown>)
      : undefined;
  const configured: readonly unknown[] = Array.isArray(section?.['成员'])
    ? (section['成员'] as readonly unknown[])
    : [];
  const fixed = (MEMBER_REGISTRY_NAMES as readonly string[]).includes(name);
  const record = configured.find((entry) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const candidate = entry as Record<string, unknown>;
    return candidate['名称'] === name || candidate['编号'] === (patch.id ?? name);
  });
  if (!fixed && record === undefined) throw new Error('不支持的成员：' + patch.name);
  const recordedId =
    record !== undefined && typeof (record as Record<string, unknown>)['编号'] === 'string'
      ? ((record as Record<string, unknown>)['编号'] as string)
      : undefined;
  const key = fixed ? registryKeyOf(name) : (patch.id ?? recordedId ?? name);
  const newline = newlineOf(raw);
  const dutyRoot = JSON.parse(raw) as Record<string, unknown>;
  const registryValue = dutyRoot['成员注册表'];
  const registry =
    typeof registryValue === 'object' && registryValue !== null && !Array.isArray(registryValue)
      ? { ...(registryValue as Record<string, unknown>) }
      : {};
  const saved = registry['在岗'];
  registry['在岗'] = {
    ...(typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {}),
    [key]: patch.duty,
  };
  if (!raw.includes('\n')) {
    dutyRoot['成员注册表'] = registry;
    return JSON.stringify(dutyRoot);
  }
  const rootRange = rootObjectRange(raw);
  const registryRange = objectRange(raw, '成员注册表', rootRange.open, rootRange.end);
  if (registryRange !== null) {
    const indent = lineIndent(raw, registryRange.open);
    return (
      raw.slice(0, registryRange.open) +
      serializedAtIndent(registry, indent, newline) +
      raw.slice(registryRange.end)
    );
  }
  return insertObjectProperty(raw, rootRange, '成员注册表', registry, newline);
}

function insertArrayItem(text: string, range: TextRange, value: unknown): string {
  if (!text.includes('\n')) {
    const root = JSON.parse(text) as Record<string, unknown>;
    const section = root['派活名额'];
    if (typeof section === 'object' && section !== null && !Array.isArray(section)) {
      const list = (section as Record<string, unknown>)['成员'];
      if (Array.isArray(list)) list.push(value);
    }
    return JSON.stringify(root);
  }
  const newline = newlineOf(text);
  const parentIndent = lineIndent(text, range.open);
  const closeLineStart = text.lastIndexOf('\n', range.end - 1) + 1;
  const closeIndent = text.slice(closeLineStart, range.end - 1);
  const body = text.slice(range.open + 1, closeLineStart);
  const childMatch = /(?:^|\r?\n)([ \t]+)\{/.exec(body);
  const childIndent = childMatch?.[1] ?? parentIndent + '  ';
  const serialized = JSON.stringify(value, null, 2)
    .split('\n')
    .map((line) => childIndent + line)
    .join(newline);
  if (body.trim() === '') {
    return (
      text.slice(0, range.open + 1) +
      newline +
      serialized +
      newline +
      closeIndent +
      text.slice(range.end - 1)
    );
  }
  let last = closeLineStart - 1;
  while (last > range.open + 1 && /[ \t\r\n]/.test(text[last]!)) last--;
  const comma = text[last] === ',' ? '' : ',';
  return text.slice(0, last + 1) + comma + newline + serialized + text.slice(last + 1);
}

function patchExecutionMembershipText(
  raw: string,
  patch: DispatchMemberPatch,
  remove: boolean,
): string {
  const name = patch.name.trim();
  if (name === '' || name.toLowerCase() === 'haiku') throw new Error('不支持的成员：' + patch.name);
  const root = JSON.parse(raw) as Record<string, unknown>;
  const section = root['派活名额'];
  const members =
    typeof section === 'object' && section !== null && !Array.isArray(section)
      ? (section as Record<string, unknown>)['成员']
      : null;
  if (!Array.isArray(members)) throw new Error('派活配置里没有「派活名额.成员」');
  const record = (members as readonly unknown[]).find((entry) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const candidate = entry as Record<string, unknown>;
    return candidate['名称'] === name || candidate['编号'] === (patch.id ?? name);
  });
  const fixed = (MEMBER_REGISTRY_NAMES as readonly string[]).includes(name);
  if (!fixed && record === undefined) throw new Error('不支持的成员：' + patch.name);
  const recordedId =
    record !== undefined && typeof (record as Record<string, unknown>)['编号'] === 'string'
      ? ((record as Record<string, unknown>)['编号'] as string)
      : undefined;
  const id = fixed ? registryKeyOf(name) : (patch.id ?? recordedId ?? name);
  const registryValue = root['成员注册表'];
  const registry =
    typeof registryValue === 'object' && registryValue !== null && !Array.isArray(registryValue)
      ? { ...(registryValue as Record<string, unknown>) }
      : {};
  const previous = registry['移出辅助蜂群'];
  const list = Array.isArray(previous)
    ? previous.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const next = remove ? [...new Set([...list, id])] : list.filter((entry) => entry !== id);
  registry['移出辅助蜂群'] = next;
  root['成员注册表'] = registry;
  const newline = newlineOf(raw);
  const serialized = JSON.stringify(root, null, 2).split('\n').join(newline);
  return raw.endsWith(newline) || raw.endsWith('\n') ? serialized + newline : serialized;
}

function patchAddExecutionText(raw: string, patch: DispatchMemberPatch): string {
  const addition = patch.addExecutionMember;
  if (addition === undefined) throw new Error('缺少要加入的执行成员');
  if (addition.id.trim() === '' || addition.label.trim() === '')
    throw new Error('成员编号和名字不能为空');
  if (addition.id.toLowerCase() === 'haiku' || addition.label.toLowerCase() === 'haiku') {
    throw new Error('Haiku 不加入辅助蜂群');
  }
  if (removedExecutionOf(JSON.parse(raw) as Record<string, unknown>).has(addition.id)) {
    return patchExecutionMembershipText(raw, { ...patch, id: addition.id }, false);
  }
  const root = JSON.parse(raw) as Record<string, unknown>;
  const section = root['派活名额'] as Record<string, unknown> | undefined;
  const members = section?.['成员'];
  if (!Array.isArray(members)) throw new Error('派活配置里没有「派活名额.成员」');
  if (
    members.some((entry) => {
      if (typeof entry !== 'object' || entry === null) return false;
      const record = entry as Record<string, unknown>;
      return record['编号'] === addition.id || record['名称'] === addition.label;
    })
  )
    throw new Error('这个成员已经在辅助蜂群');
  const rootRange = rootObjectRange(raw);
  const sectionRange = objectRange(raw, '派活名额', rootRange.open, rootRange.end);
  if (sectionRange === null) throw new Error('派活配置里没有「派活名额」');
  const keyPattern = new RegExp('"成员"\\s*:\\s*\\[');
  const local = raw.slice(sectionRange.open, sectionRange.end);
  const match = keyPattern.exec(local);
  if (match === null) throw new Error('派活配置里没有「派活名额.成员」');
  const open = sectionRange.open + match.index + match[0].lastIndexOf('[');
  const range = { open, end: scanBalanced(raw, open, '[', ']') + 1 };
  return insertArrayItem(raw, range, {
    名称: addition.label,
    编号: addition.id,
    上限: 1,
    锁前缀: 'pai-' + addition.id + '-',
  });
}

function replaceNumericField(
  raw: string,
  memberName: string,
  key: string,
  value: number,
): string | null {
  const memberMatch = new RegExp(
    '"名称"\\s*:\\s*"' + memberName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"',
  ).exec(raw);
  if (memberMatch === null) return null;
  const objectOpen = raw.lastIndexOf('{', memberMatch.index);
  const objectEnd = scanBalanced(raw, objectOpen, '{', '}');
  const fieldMatch = new RegExp('("' + key + '"\\s*:\\s*)(\\d+)').exec(
    raw.slice(objectOpen, objectEnd + 1),
  );
  if (fieldMatch === null) return null;
  const start = objectOpen + fieldMatch.index + fieldMatch[1]!.length;
  const end = start + fieldMatch[2]!.length;
  return raw.slice(0, start) + String(value) + raw.slice(end);
}

/** 只改目标字段，其余字段、键顺序、缩进和行尾原样。 */
function patchText(raw: string, patch: DispatchMemberPatch, now: number): string {
  raw = ensureDescriptionText(raw); // 缺口径时补上，已有说明一字不动
  JSON.parse(raw); // 先确认能解析
  if (patch.duty !== undefined) return patchDutyText(raw, patch);
  if (patch.removeExecutionMember === true) {
    return patchExecutionMembershipText(raw, patch, true);
  }
  if (patch.restoreExecutionMember === true) {
    return patchExecutionMembershipText(raw, patch, false);
  }
  if (patch.addExecutionMember !== undefined) return patchAddExecutionText(raw, patch);
  if (patch.limit !== undefined && (!isPositiveInteger(patch.limit) || patch.limit > 8)) {
    throw new Error('并发上限必须是 1 到 8 的正整数');
  }
  if (patch.limit !== undefined && patch.rest === undefined) {
    const upper = replaceNumericField(raw, patch.name, '上限', patch.limit);
    if (upper !== null) return upper;
  }
  const { lineStart, end } = memberBlock(raw, patch.name);
  const objectOpen = raw.indexOf('{', lineStart);
  const objectIndent = /^[ \t]*/.exec(raw.slice(lineStart, objectOpen))?.[0] ?? '';
  const block = raw.slice(objectOpen, end);
  const parsed = JSON.parse(block) as Record<string, unknown>;
  if (patch.limit !== undefined) parsed['上限'] = patch.limit;
  if (patch.rest !== undefined) {
    const rest: DispatchRestPatch = patch.rest;
    if (!rest.enabled) {
      delete parsed['休息'];
    } else {
      const every =
        rest.every ?? (parsed['休息'] as Record<string, unknown> | undefined)?.['每隔分钟'];
      const duration =
        rest.duration ?? (parsed['休息'] as Record<string, unknown> | undefined)?.['休息分钟'];
      const previous = parsed['休息'] as Record<string, unknown> | undefined;
      const existing = typeof previous?.['首次'] === 'string' ? previous['首次'] : '';
      const datePart = existing.split(' ')[0];
      const today = new Date(now);
      const date =
        typeof datePart === 'string' && datePart !== ''
          ? datePart
          : `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
      const first = /^\d{1,2}:\d{2}$/.test(rest.first ?? '')
        ? date + ' ' + rest.first
        : (rest.first ?? existing);
      if (!/^\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2}$/.test(first)) {
        throw new Error('「从几点起」要写成 HH:MM');
      }
      if (!isPositiveInteger(every) || !isPositiveInteger(duration) || duration >= every) {
        throw new Error('休息分钟要为正且短于每隔分钟');
      }
      parsed['休息'] = { 首次: first, 每隔分钟: every, 休息分钟: duration };
    }
  }
  const newline = newlineOf(raw);
  const serialized = JSON.stringify(parsed, null, 2)
    .split('\n')
    .map((line) => objectIndent + line)
    .join(newline);
  return raw.slice(0, lineStart) + serialized + raw.slice(end);
}

export interface DispatchWriteFs {
  readonly openSync: (path: string, flags: string) => number;
  readonly writeFileSync: (fd: number, text: string, encoding: string) => void;
  readonly fsyncSync: (fd: number) => void;
  readonly closeSync: (fd: number) => void;
  readonly renameSync: (from: string, to: string) => void;
  readonly existsSync: (path: string) => boolean;
  readonly unlinkSync: (path: string) => void;
  readonly now: () => number;
  readonly pid: number;
}

const DEFAULT_WRITE_FS: DispatchWriteFs = {
  openSync: (path, flags) => openSync(path, flags),
  writeFileSync: (fd, text) => writeFileSync(fd, text),
  fsyncSync: (fd) => fsyncSync(fd),
  closeSync: (fd) => closeSync(fd),
  renameSync: (from, to) => renameSync(from, to),
  existsSync: (path) => existsSync(path),
  unlinkSync: (path) => unlinkSync(path),
  now: Date.now,
  pid: process.pid,
};

/** 临时文件写完后先 fsync 再改名；失败时只清自己刚建的 .tmp。 */
export function writeDispatchSnapshot(
  filePath: string,
  text: string,
  deps: DispatchWriteFs = DEFAULT_WRITE_FS,
): void {
  const temp = join(dirname(filePath), '.派活配置.' + deps.pid + '.' + deps.now() + '.tmp');
  let fd: number | null = null;
  try {
    fd = deps.openSync(temp, 'w');
    deps.writeFileSync(fd, text, 'utf8');
    deps.fsyncSync(fd);
    deps.closeSync(fd);
    fd = null;
    deps.renameSync(temp, filePath);
  } catch (error) {
    if (fd !== null) deps.closeSync(fd);
    if (deps.existsSync(temp)) deps.unlinkSync(temp);
    throw error;
  }
}

/** 默认位置还没有派活配置就照默认建一份（先写临时文件再改名）；已经有的一个字不动。返回这次建没建。 */
export function ensureDispatchConfig(
  filePath: string,
  deps: DispatchWriteFs = DEFAULT_WRITE_FS,
): boolean {
  if (deps.existsSync(filePath)) return false;
  writeDispatchSnapshot(filePath, defaultDispatchConfigText(), deps);
  return true;
}

/** 启动时只清本应用留下的派活配置临时文件，不碰别的 .tmp。 */
export function cleanupDispatchTempFiles(dir: string): number {
  let count = 0;
  for (const name of readdirSync(dir)) {
    if (!/^\.派活配置\..*\.tmp$/.test(name)) continue;
    unlinkSync(join(dir, name));
    count += 1;
  }
  return count;
}

export interface DispatchLockFs {
  readonly openSync: (path: string, flags: string) => number;
  readonly closeSync: (fd: number) => void;
  readonly unlinkSync: (path: string) => void;
  readonly sleep: (ms: number) => void;
  readonly attempts: number;
}

const DEFAULT_LOCK_FS: DispatchLockFs = {
  openSync: (path, flags) => openSync(path, flags),
  closeSync: (fd) => closeSync(fd),
  unlinkSync: (path) => unlinkSync(path),
  sleep: (ms) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  },
  attempts: 2,
};

/** 跨进程写锁：拿不到就重试一次；仍被占用返回 null，绝不在锁外覆盖。 */
export function acquireDispatchLock(
  filePath: string,
  deps: Partial<DispatchLockFs> = {},
): number | null {
  const lock = { ...DEFAULT_LOCK_FS, ...deps };
  const lockPath = filePath + '.lock';
  for (let attempt = 0; attempt < lock.attempts; attempt += 1) {
    try {
      return lock.openSync(lockPath, 'wx');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      if (attempt + 1 < lock.attempts) lock.sleep(20);
    }
  }
  return null;
}

export function releaseDispatchLock(filePath: string, fd: number): void {
  closeSync(fd);
  try {
    unlinkSync(filePath + '.lock');
  } catch {
    /* 锁文件已被别人接管，不影响本次释放 */
  }
}

function ensureDescriptionText(raw: string): string {
  const root = JSON.parse(raw) as Record<string, unknown>;
  const existing = root['说明'];
  if (typeof existing === 'string' && existing !== '') return raw;
  root['说明'] = DISPATCH_CONFIG_DESCRIPTION;
  if (!raw.includes('\n')) return JSON.stringify(root);
  return insertObjectProperty(
    raw,
    rootObjectRange(raw),
    '说明',
    DISPATCH_CONFIG_DESCRIPTION,
    newlineOf(raw),
  );
}

function failureView(
  filePath: string,
  now: number,
  health: MemberHealthReportView | null,
  runningCounts: Readonly<Record<string, number>>,
  error: string,
): DispatchConfigView {
  const current = readDispatchConfig(filePath, now, health, runningCounts);
  return { ...current, error };
}

/** 写前重读比对；外部改过就在最新文本上重做，仍冲突则让人重试。 */
export function patchDispatchMember(
  filePath: string,
  patch: DispatchMemberPatch,
  now = Date.now(),
  health: MemberHealthReportView | null = null,
  runningCounts: Readonly<Record<string, number>> = {},
  readForCompare: () => string = () => readFileSync(filePath, 'utf8'),
): DispatchConfigView {
  if (
    patch.duty === undefined &&
    patch.removeExecutionMember === undefined &&
    patch.restoreExecutionMember === undefined &&
    patch.addExecutionMember === undefined &&
    !DISPATCH_MEMBER_NAMES.includes(patch.name as (typeof DISPATCH_MEMBER_NAMES)[number])
  ) {
    return failureView(filePath, now, health, runningCounts, '不支持的成员：' + patch.name);
  }
  const lockFd = acquireDispatchLock(filePath);
  if (lockFd === null) {
    return failureView(filePath, now, health, runningCounts, '配置正被别处写，请重试');
  }
  try {
    let raw: string;
    try {
      raw = readFileSync(filePath, 'utf8');
    } catch (error) {
      return failureView(filePath, now, health, runningCounts, messageOf(error));
    }
    let next: string;
    try {
      next = patchText(raw, patch, now);
      JSON.parse(next);
      const latest = readForCompare();
      if (latest !== raw) {
        raw = latest;
        next = patchText(raw, patch, now);
        JSON.parse(next);
        if (readForCompare() !== raw) {
          return failureView(filePath, now, health, runningCounts, '配置刚被别处改过，请重试');
        }
      }
    } catch (error) {
      return failureView(filePath, now, health, runningCounts, '没写：' + messageOf(error));
    }
    try {
      writeDispatchSnapshot(filePath, next);
    } catch (error) {
      return failureView(filePath, now, health, runningCounts, '写不进去：' + messageOf(error));
    }
    return readDispatchConfig(filePath, now, health, runningCounts);
  } finally {
    releaseDispatchLock(filePath, lockFd);
  }
}
