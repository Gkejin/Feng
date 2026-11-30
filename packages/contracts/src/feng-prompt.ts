/**
 * 风的系统提示词怎么拼：风新开会话时拼、设置页预览时拼，用的是这同一份，预览和风实际发出去的才一字不差。
 * 只管文字，不读文件：风和风成员插件各自读清单、各段正文和技能目录，再交给这里。
 */

/** 技能目录在风的根目录（FENG_HOME）下；每个技能一个子目录，正文是里面的 SKILL.md。 */
export const FENG_SKILLS_DIR = '技能';
export const FENG_SKILL_FILE = 'SKILL.md';

/** 技能索引里的一条：名字、描述、正文在哪（模型要用时自己去读）。 */
export interface FengSkillEntry {
  readonly name: string;
  readonly description: string;
  readonly path: string;
}

const BOM = String.fromCharCode(0xfeff);

/** 同样的文字拼出同样的字节：去掉 BOM、换行统一成 LF、去掉首尾空白；编辑器存成 CRLF 也不会打掉缓存。 */
export function normalizePromptText(raw: string): string {
  const text = raw.startsWith(BOM) ? raw.slice(1) : raw;
  return text.replace(/\r\n?/g, '\n').trim();
}

/**
 * 技能正文开头两行「---」之间的 name 和 description；description 写成「|」「>」接多行的也认。
 * 缺一样就不算技能，返回 undefined。
 */
export function parseSkillFrontMatter(
  raw: string,
): { readonly name: string; readonly description: string } | undefined {
  const lines = normalizePromptText(raw).split('\n');
  const start = lines.findIndex((line) => line.trim() === '---');
  if (start < 0) return undefined;
  const end = lines.findIndex((line, index) => index > start && line.trim() === '---');
  if (end < 0) return undefined;
  const head = lines.slice(start + 1, end);
  const nameLine = head.find((line) => /^name\s*:/.test(line.trim()));
  const descAt = head.findIndex((line) => /^description\s*:/.test(line.trim()));
  if (nameLine === undefined || descAt < 0) return undefined;
  const name = nameLine
    .trim()
    .replace(/^name\s*:\s*/, '')
    .trim();
  const first = (head[descAt] ?? '')
    .trim()
    .replace(/^description\s*:\s*/, '')
    .trim();
  const description =
    first === '|' || first === '>'
      ? head
          .slice(descAt + 1)
          .filter((line) => /^\s+/.test(line))
          .map((line) => line.trim())
          .join(' ')
          .trim()
      : first;
  if (name === '' || description === '') return undefined;
  return { name, description };
}

/** 技能索引那一段：只列名字和描述，不把正文拼进去；一个技能都没有就是空串。 */
export function skillIndexText(skills: readonly FengSkillEntry[]): string {
  if (skills.length === 0) return '';
  return [
    '可用技能：判断用得上时，用 read 工具读它的正文和正文指到的文件；平时只读这里的名字和描述。',
    ...skills.map((item) => `- ${item.name}：${item.description}（正文：${item.path}）`),
  ].join('\n');
}

/** 整份提示词：各段正文按清单顺序，技能索引放最后；空的跳过，段间空一行。 */
export function joinSystemPrompt(sections: readonly string[], skillIndex: string): string {
  return [...sections, skillIndex]
    .map((text) => normalizePromptText(text))
    .filter((text) => text !== '')
    .join('\n\n');
}
