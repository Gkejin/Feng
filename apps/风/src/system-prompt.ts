// 风的系统提示词：新开会话时照清单把几段文件拼成一份，放进会话开头那条系统消息。
// 续接的会话沿用开头那份（agent-core 见到会话以系统消息开头就不再换），请求开头逐字节不变，
// 上游缓存才接得上；改了文件从下一次新开的会话起生效。
// 怎么拼由契约包的 feng-prompt 定，设置页预览用的是同一份；这里只管读文件。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import {
  EXTRA_SKILL_DIRS_ENV,
  FENG_SKILL_FILE,
  FENG_SKILLS_DIR,
  joinSystemPrompt,
  normalizePromptText,
  parseSkillFrontMatter,
  skillIndexText as joinSkillIndex,
  type FengSkillEntry,
} from '@feng/contracts';
import type { ProjectRules } from '@feng/agent-core';

/** 技能目录：风的根目录下 技能/；没有就不列。 */
export const SKILLS_DIR = FENG_SKILLS_DIR;

/**
 * 派活起风时交来的额外技能文件夹（用户「我的\技能」这类），几个之间用系统的路径分隔符隔开；
 * 只认绝对路径，没交就是空的。
 */
export function extraSkillDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env[EXTRA_SKILL_DIRS_ENV];
  if (raw === undefined) return [];
  return raw
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir !== '' && isAbsolute(dir));
}

/**
 * 只读技能的名字和描述，不把正文拼进系统提示词；模型要用时自己用 read 工具读正文。
 * 风的家里的排前面，再接额外文件夹里的；名字重了只留先列的那份，自带的「改风」不会被顶掉。
 */
export function readSkillIndex(
  home: string,
  extraDirs: readonly string[] = extraSkillDirs(),
): FengSkillEntry[] {
  const seen = new Set<string>();
  const out: FengSkillEntry[] = [];
  for (const dir of [join(home, SKILLS_DIR), ...extraDirs]) {
    for (const skill of readSkillsIn(dir)) {
      if (seen.has(skill.name)) continue;
      seen.add(skill.name);
      out.push(skill);
    }
  }
  return out;
}

/** 一个技能文件夹下每个技能的 SKILL.md：没有这个文件夹就是空的。 */
function readSkillsIn(dir: string): FengSkillEntry[] {
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
  const out: FengSkillEntry[] = [];
  for (const name of names.sort()) {
    const file = join(dir, name, FENG_SKILL_FILE);
    if (!existsSync(file)) continue;
    const meta = parseSkillFrontMatter(readFileSync(file, 'utf8'));
    if (!meta) continue;
    out.push({ name: meta.name, description: meta.description, path: file });
  }
  return out;
}

export function skillIndexText(home: string): string {
  return joinSkillIndex(readSkillIndex(home));
}
/** 清单文件名，放在风的根目录（FENG_HOME）；不放进设置.json，读写提示词不用碰带密钥的那份。 */
export const SYSTEM_PROMPT_MANIFEST = '系统提示词.json';

/** 清单里的一段：名称给人看，文件是正文所在；相对路径按风的根目录算。 */
export interface SystemPromptSection {
  名称: string;
  文件: string;
  /** 给设置页看的一句话，比如「Marvis 派活也附这一份」；不进提示词。 */
  说明?: string;
  /** 只给某个角色拼这一段，比如「scheduler」；不写就所有会话都拼。 */
  仅角色?: string;
}

export interface LoadedSystemPrompt {
  /** 拼好的整份提示词；没有清单时是空串，风照旧不发系统提示词。 */
  text: string;
  /** 每段的名称、实际路径和字数，写进会话开头那行日志。 */
  sections: { 名称: string; 文件: string; 字数: number }[];
  /** 整份提示词的 sha256 前 12 位；同一版提示词开的会话这一项相同。 */
  digest: string;
}

export const EMPTY_SYSTEM_PROMPT: LoadedSystemPrompt = { text: '', sections: [], digest: '' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读清单；没有清单返回 undefined，清单坏了直接报错，不带着半份规矩开工。 */
export function readSystemPromptManifest(home: string): SystemPromptSection[] | undefined {
  const file = join(home, SYSTEM_PROMPT_MANIFEST);
  if (!existsSync(file)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(normalizeSectionText(readFileSync(file, 'utf8')));
  } catch (error) {
    throw new Error(
      `系统提示词清单不是合法 JSON：${file}：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const list = isRecord(parsed) ? parsed['段落'] : undefined;
  if (!Array.isArray(list)) throw new Error(`系统提示词清单缺「段落」数组：${file}`);
  return list.map((item, index) => {
    const name = isRecord(item) ? item['名称'] : undefined;
    const path = isRecord(item) ? item['文件'] : undefined;
    const note = isRecord(item) ? item['说明'] : undefined;
    const onlyRole = isRecord(item) ? item['仅角色'] : undefined;
    if (
      typeof name !== 'string' ||
      name.trim() === '' ||
      typeof path !== 'string' ||
      path.trim() === ''
    ) {
      throw new Error(`系统提示词清单第 ${index + 1} 段要有「名称」和「文件」：${file}`);
    }
    if (onlyRole !== undefined && (typeof onlyRole !== 'string' || onlyRole.trim() === '')) {
      throw new Error(`系统提示词清单第 ${index + 1} 段的「仅角色」要写成非空字符串：${file}`);
    }
    return {
      名称: name.trim(),
      文件: path.trim(),
      ...(typeof note === 'string' ? { 说明: note } : {}),
      ...(typeof onlyRole === 'string' ? { 仅角色: onlyRole.trim() } : {}),
    };
  });
}

/** 段落文件的实际路径：绝对路径原样用，相对路径按风的根目录算。 */
export function resolveSectionPath(home: string, path: string): string {
  return isAbsolute(path) ? path : join(home, path);
}

/** 同样的文字拼出同样的字节：去掉 BOM、换行统一成 \n、去掉首尾空白（契约包那一份）。 */
export const normalizeSectionText = normalizePromptText;

/** 照清单拼整份提示词；缺文件就报错，空段跳过。 */
export function loadSystemPrompt(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): LoadedSystemPrompt {
  const manifest = readSystemPromptManifest(home);
  if (manifest === undefined) return EMPTY_SYSTEM_PROMPT;
  const parts: string[] = [];
  const sections: LoadedSystemPrompt['sections'] = [];
  for (const section of manifest) {
    if (section.仅角色 !== undefined && env['FENG_TASK_ROLE'] !== section.仅角色) continue;
    const file = resolveSectionPath(home, section.文件);
    if (!existsSync(file)) {
      throw new Error(`系统提示词缺一段：「${section.名称}」的文件不存在：${file}`);
    }
    const text = normalizeSectionText(readFileSync(file, 'utf8'));
    sections.push({ 名称: section.名称, 文件: file, 字数: text.length });
    parts.push(text);
  }
  const text = joinSystemPrompt(parts, skillIndexText(home));
  return { text, sections, digest: digestOf(text) };
}

/**
 * 把工作目录沿路的项目规则（AGENTS.md）接到提示词后面：风的规矩在前，项目规则在后，具体项目说了算。
 * 没有清单也照接：风成员在一个项目里干活时，规则不用派活卡提醒，开会话就带进去。
 * 每份规则前加一行出处（文件路径），会话日志里能看出这次依据的是哪几份。
 */
export function withProjectRules(
  prompt: LoadedSystemPrompt,
  rules: ProjectRules,
): LoadedSystemPrompt {
  if (rules.files.length === 0 || rules.text === '') return prompt;
  const text = [prompt.text, rules.text].filter((part) => part !== '').join('\n\n');
  return {
    text,
    sections: [
      ...prompt.sections,
      ...rules.files.map((file) => ({
        名称: '项目规则',
        文件: file.path,
        字数: file.text.length,
      })),
    ],
    digest: digestOf(text),
  };
}

/** 提示词版本号：sha256 前 12 位；空提示词记空串。 */
export function digestOf(text: string): string {
  return text === '' ? '' : createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}
