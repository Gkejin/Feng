// 项目规则：开会话时把工作目录沿路的 AGENTS.md 读进系统提示，像 Codex、Claude Code 那样。
// 沿路指 git 仓库根 → 当前目录（不在仓库里就只看当前目录这一层）；根在前、近的在后，近的说了算。
// 只在开会话时读一次：会话中途切目录不重读，下次开会话再读。
import type { Buffer } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { normalizePromptText } from '@feng/contracts';

/** 沿路认的项目规则文件名，和 Codex、Claude Code 一样叫 AGENTS.md。 */
export const PROJECT_RULES_FILE = 'AGENTS.md';

/** 单个规则文件最多读这么多字节：再长会挤掉真正要干活的上下文，超出部分截断并注明。 */
export const PROJECT_RULES_MAX_BYTES = 32 * 1024;

/** 沿路读到的一份规则文件。 */
export interface ProjectRuleFile {
  /** 规则文件的实际路径；拼进系统提示时作为出处那一行。 */
  readonly path: string;
  /** 读进来的正文（去 BOM、换行统一成 \n、去掉首尾空白）。 */
  readonly text: string;
  /** 原文超过上限，只读了前面一段。 */
  readonly truncated: boolean;
  /** 原文的字节数，截断时写进注记。 */
  readonly bytes: number;
}

/** 一次开会话读到的全部项目规则。 */
export interface ProjectRules {
  /** 从仓库根到当前目录的顺序；一份都没有就是空数组。 */
  readonly files: ProjectRuleFile[];
  /** 拼进系统提示的整段（开头一句说明顺序，每份带一行出处）；一份都没有就是空串。 */
  readonly text: string;
}

export const EMPTY_PROJECT_RULES: ProjectRules = { files: [], text: '' };

/** 从工作目录往上找 git 仓库根（`.git` 是目录，worktree 里是文件）；找不到返回 undefined。 */
export function findRepoRoot(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** 沿路要看的目录：仓库根 → 当前目录；不在仓库里就只看当前目录这一层。 */
export function projectRuleDirs(cwd: string): string[] {
  const dir = resolve(cwd);
  const root = findRepoRoot(dir);
  if (root === undefined) return [dir];
  const dirs: string[] = [];
  let current = dir;
  for (;;) {
    dirs.unshift(current);
    if (current === root) break;
    const parent = dirname(current);
    // 兜底：真到盘符根还没碰到仓库根（路径被解析成别的写法时），就停在这里。
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

/** 按 UTF-8 边界往前退：切在汉字中间会读出乱码。 */
function utf8SafeEnd(buffer: Buffer, max: number): number {
  let end = max;
  while (end > 0 && ((buffer[end] ?? 0) & 0b1100_0000) === 0b1000_0000) end -= 1;
  return end;
}

/** 读一份规则文件；读不了就当没有，不拦任务。超过上限只读前 32KB。 */
function readRuleFile(file: string): ProjectRuleFile | undefined {
  let raw: Buffer;
  try {
    raw = readFileSync(file);
  } catch {
    return undefined;
  }
  const truncated = raw.length > PROJECT_RULES_MAX_BYTES;
  const head = truncated ? raw.subarray(0, utf8SafeEnd(raw, PROJECT_RULES_MAX_BYTES)) : raw;
  const text = normalizePromptText(head.toString('utf8'));
  return { path: file, text, truncated, bytes: raw.length };
}

/** 出处那一行：文件路径，截断了再注明原文多长。 */
function sourceLine(file: ProjectRuleFile): string {
  const note = file.truncated
    ? `（已截断：原文 ${file.bytes} 字节，只读前 ${PROJECT_RULES_MAX_BYTES / 1024}KB）`
    : '';
  return `出处：${file.path}${note}`;
}

/**
 * 读工作目录沿路的项目规则：仓库根在前、近的在后，每份前面一行出处。
 * 一份都没有就返回空串，不报错。
 */
export function collectProjectRules(cwd: string): ProjectRules {
  const files = projectRuleDirs(cwd)
    .map((dir) => join(dir, PROJECT_RULES_FILE))
    .filter((file) => existsSync(file))
    .map((file) => readRuleFile(file))
    .filter((file): file is ProjectRuleFile => file !== undefined && file.text !== '');
  if (files.length === 0) return EMPTY_PROJECT_RULES;
  const header =
    '项目规则（工作目录沿路的 AGENTS.md：从 git 仓库根到当前目录，后面的覆盖前面的）：';
  const blocks = files.map((file) => `${sourceLine(file)}\n${file.text}`);
  return { files, text: [header, ...blocks].join('\n\n') };
}
