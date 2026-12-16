/** 界面上的时间、时长、路径、成员色、印章字和错误提示：纯函数，单测直接测。 */

/**
 * 系统和 Node 常见的英文报错换成一句人话；认不出的原样留着，方便照原文报问题。
 * 只认有固定写法的错误码和短语，按先后匹配，先中的算。
 */
const PLAIN_ERRORS: readonly (readonly [RegExp, string])[] = [
  [/\bENOENT\b|no such file or directory/i, '找不到这个文件或文件夹'],
  [/\b(?:EACCES|EPERM)\b|permission denied|operation not permitted/i, '没有权限打开它'],
  [/\bEBUSY\b|resource busy or locked/i, '文件被别的程序占着，关掉那个程序再试'],
  [/\bENOSPC\b|no space left on device/i, '磁盘满了，腾出空间再试'],
  [/\bEEXIST\b|file already exists/i, '已经有同名的了'],
  [/\bETIMEDOUT\b|timed? ?out/i, '等太久没有回应，稍后再试'],
  [
    /\b(?:ECONNREFUSED|ECONNRESET|EPIPE)\b|socket hang up|fetch failed|network error/i,
    '连不上风的后台，稍后再试',
  ],
  [/No handler registered for/i, '风的后台还没准备好，稍后再试'],
  [/Unexpected token|is not valid JSON|JSON\.parse/i, '文件内容格式不对，读不出来'],
];

/** 主进程转过来的错误前面带着通道名，界面只留后面那句人话；没有中文的英文报错先换成人话。 */
export function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const text = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
  if (/[一-鿿]/.test(text)) return text;
  for (const [pattern, plain] of PLAIN_ERRORS) {
    if (pattern.test(text)) return plain;
  }
  return text;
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
 * 成员名字切段：英文按空格和小写接大写处切成词，词内不断；其余字符一个一段，中文在字间换行。
 * 时间线里名字在头像右边、只占一行；一问多答的并排卡片里名字最多两行，靠这几段决定在哪换行。
 * AlexandriaMontgomery → Alexandria、Montgomery。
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

/** 成员显示名：名单里查不到（被移走或测试注入的假编号）时写「未知成员」（跟右栏任务中心同一个说法），不露内部编号。 */
export function memberDisplayName(candidate: string, memberId = ''): string {
  const trimmed = candidate.trim();
  if (trimmed === '' || (memberId !== '' && trimmed === memberId)) {
    return '未知成员';
  }
  return trimmed;
}

/** 消息旁边的时刻：14:26。 */
export function clock(at: number): string {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 一件事发生在什么时候，全软件同一种写法：今天「今天 09:05」、昨天「昨天 23:59」、
 * 今年更早「3 月 1 日 08:00」、往年「2025 年 1 月 2 日」。汉字和数字之间留半角空格。
 * 通知、随手记、记忆、对话清理、做新版这些「什么时候」都走这一个，不再各写一套。
 */
export function whenText(at: number, now: number = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const date = new Date(at);
  const today = new Date(now);
  const time = clock(at);
  if (date.toDateString() === today.toDateString()) return `今天 ${time}`;
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${time}`;
  const monthDay = `${String(date.getMonth() + 1)} 月 ${String(date.getDate())} 日`;
  if (date.getFullYear() === today.getFullYear()) return `${monthDay} ${time}`;
  return `${String(date.getFullYear())} 年 ${monthDay}`;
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

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function startOfDay(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * 下一次什么时候跑：今天、明天直接说，再往后写「12月2日 周三」，都带 24 小时制的钟点。
 * 系统的 toLocaleString 写出来是「11/30周一 18:30」，日期和星期挤在一起。
 */
export function nextRunLabel(at: number, now: number): string {
  const when = new Date(at);
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  const day =
    days === 0
      ? '今天'
      : days === 1
        ? '明天'
        : `${when.getMonth() + 1}月${when.getDate()}日 ${WEEKDAYS[when.getDay()]}`;
  return `${day} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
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

const RESET_MINUTE = 60_000;
const RESET_HOUR = 60 * RESET_MINUTE;
const RESET_DAY = 24 * RESET_HOUR;

/**
 * 额度重置时刻：1 小时内写「47 分后重置」，24 小时内写「2 小时 13 分后重置」，再远写「12 月 11 日 17:31 重置」；
 * 没给或给错写「重置时刻未知」，已过点写「应已重置，等确认」。额度卡片和任务中心共用。
 */
export function resetText(resetAt: number | undefined, now: number): string {
  if (resetAt === undefined || !Number.isFinite(resetAt) || resetAt <= 0) return '重置时刻未知';
  const left = resetAt - now;
  if (left <= 0) return '应已重置，等确认';
  if (left < RESET_HOUR) return `${Math.max(1, Math.ceil(left / RESET_MINUTE))} 分后重置`;
  if (left < RESET_DAY) {
    const hours = Math.floor(left / RESET_HOUR);
    const minutes = Math.floor((left % RESET_HOUR) / RESET_MINUTE);
    return minutes === 0 ? `${hours} 小时后重置` : `${hours} 小时 ${minutes} 分后重置`;
  }
  const at = new Date(resetAt);
  return `${at.getMonth() + 1} 月 ${at.getDate()} 日 ${pad(at.getHours())}:${pad(at.getMinutes())} 重置`;
}
