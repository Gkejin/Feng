/** 界面上的时间、时长、路径、成员色、印章字和错误提示：纯函数，单测直接测。 */

/** 主进程转过来的错误前面带着通道名，界面只留后面那句人话。 */
export function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
}

const MEMBER_COLORS = [
  'var(--c-member-1)',
  'var(--c-member-2)',
  'var(--c-member-3)',
  'var(--c-member-4)',
  'var(--c-member-5)',
  'var(--c-member-6)',
  'var(--c-member-7)',
  'var(--c-member-8)',
] as const;

/**
 * 成员色跟着成员走，不跟着群走：按成员在注册表里的先后取色，同一个成员在哪个群、哪一栏都是同一个颜色；
 * 注册表里没有的（比如老消息里的成员）按编号散列取色。
 */
export function memberColor(memberId: string, catalog: readonly string[] = []): string {
  const index = catalog.indexOf(memberId);
  if (index >= 0) {
    return MEMBER_COLORS[index % MEMBER_COLORS.length] ?? MEMBER_COLORS[0];
  }
  let hash = 0;
  for (const char of memberId) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  }
  return MEMBER_COLORS[hash % MEMBER_COLORS.length] ?? MEMBER_COLORS[0];
}

/** 印章上的字：中文取第一个字；英文多词取各词首字母（Claude Code → CC），单词取前两个字母。 */
export function sealText(label: string): string {
  const name = label.trim();
  const first = name.charAt(0);
  if (first === '' || !/[A-Za-z]/.test(first)) {
    return first;
  }
  const words = name.split(/\s+/).filter((word) => /^[A-Za-z]/.test(word));
  if (words.length > 1) {
    return words
      .slice(0, 2)
      .map((word) => word.charAt(0).toUpperCase())
      .join('');
  }
  return first.toUpperCase() + name.charAt(1).toLowerCase();
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 时间线左栏那一小格放不下长名字：去掉末尾括号里的注释（假成员（M5） → 假成员），全名放在提示里。 */
export function shortName(label: string): string {
  const short = label.replace(/\s*[（(][^（）()]*[）)]\s*$/, '').trim();
  return short === '' ? label : short;
}

/**
 * 时间线左栏名字切段（规格 03 第 44 行）：英文按空格和小写接大写处切成词，词内不断；
 * 其余字符一个一段，中文在字间换行。AlexandriaMontgomery → Alexandria、Montgomery。
 */
export function senderNameParts(name: string): { readonly text: string; readonly word: boolean }[] {
  const parts: { text: string; word: boolean }[] = [];
  for (const match of name.matchAll(/\s+|[A-Za-z0-9'._-]+|[^\sA-Za-z0-9'._-]/g)) {
    const chunk = match[0];
    if (/^\s+$/.test(chunk)) parts.push({ text: ' ', word: false });
    else if (/^[A-Za-z0-9'._-]+$/.test(chunk)) {
      for (const word of chunk.split(/(?<=[a-z0-9])(?=[A-Z])/))
        parts.push({ text: word, word: true });
    } else parts.push({ text: chunk, word: false });
  }
  return parts;
}

/** 成员显示名：名单里查不到（被移走或测试注入的假编号）时写「已移走的成员」，不露内部编号。 */
export function memberDisplayName(candidate: string, memberId = ''): string {
  const trimmed = candidate.trim();
  if (trimmed === '' || (memberId !== '' && trimmed === memberId)) {
    return '已移走的成员';
  }
  return trimmed;
}

/** 消息旁边的时刻：14:26。 */
export function clock(at: number): string {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 列表里的日子：今天写时刻，昨天写「昨天」，今年写月-日，更早写年-月-日。 */
export function dayLabel(at: number, now: number): string {
  if (at <= 0) {
    return '';
  }
  const date = new Date(at);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (at >= startOfToday) {
    return clock(at);
  }
  if (at >= startOfToday - 24 * 60 * 60 * 1000) {
    return '昨天';
  }
  const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return date.getFullYear() === today.getFullYear()
    ? monthDay
    : `${date.getFullYear()}-${monthDay}`;
}

/** 用时：12 秒、2 分 14 秒、1 小时 5 分。 */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) {
    return `${seconds} 秒`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} 分 ${seconds % 60} 秒`;
  }
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/** 路径太长时留最后三段，前面用「…/」代替；完整路径放提示和读屏文案里。 */
export function shortPath(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part !== '');
  if (parts.length <= 3) {
    return path;
  }
  return `…/${parts.slice(-3).join('/')}`;
}

/** 路径的最后一段：工作副本、文件名只显示名字。 */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part !== '');
  return parts.at(-1) ?? path;
}
