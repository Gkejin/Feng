/** 定时任务的 cron 写法翻成一句人话：只认常见的几种，认不出的原样给出，不猜。 */

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 新建表单默认的时间：每天 9:00。 */
export const DEFAULT_CRON = '0 9 * * *';

/**
 * 新建表单「多久一次」的几种：每天、工作日、每周几、每小时整点。
 * 值就是 cron 里星期那一格（每小时单列），选好再配上「几点」拼成 cron。
 */
export const REPEAT_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: '*', label: '每天' },
  { value: '1-5', label: '工作日（周一到周五）' },
  { value: '1', label: '每周一' },
  { value: '2', label: '每周二' },
  { value: '3', label: '每周三' },
  { value: '4', label: '每周四' },
  { value: '5', label: '每周五' },
  { value: '6', label: '每周六' },
  { value: '0', label: '每周日' },
  { value: 'hourly', label: '每小时整点' },
];

function two(value: string): string {
  return value.padStart(2, '0');
}

/** 「今天/明天/12月2日 周三」这句由宿主统一写，右栏也要用同一套说法。 */
export { nextRunLabel } from '@host';

function isNumber(value: string, max: number): boolean {
  return /^\d{1,2}$/.test(value) && Number(value) <= max;
}

export function cronText(cron: string): string {
  const raw = cron.trim();
  const parts = raw.split(/\s+/);
  if (parts.length !== 5) return raw;
  const [minute = '', hour = '', day = '', month = '', week = ''] = parts;
  const everyDay = day === '*' && month === '*';
  if (/^\*\/\d{1,2}$/.test(minute) && hour === '*' && everyDay && week === '*') {
    return `每 ${minute.slice(2)} 分钟`;
  }
  if (isNumber(minute, 59) && hour === '*' && everyDay && week === '*') {
    return minute === '0' ? '每小时整点' : `每小时第 ${Number(minute)} 分`;
  }
  if (!isNumber(minute, 59) || !isNumber(hour, 23) || month !== '*') return raw;
  // 钟点照平常说法写「9:00」「18:30」，小时不补零。
  const at = `${Number(hour)}:${two(minute)}`;
  if (day === '*' && week === '*') return `每天 ${at}`;
  if (day === '*' && week === '1-5') return `工作日 ${at}`;
  if (day === '*' && /^[0-7]$/.test(week)) return `每${WEEKDAYS[Number(week)] ?? ''} ${at}`;
  if (isNumber(day, 31) && Number(day) > 0 && week === '*') return `每月 ${Number(day)} 日 ${at}`;
  return raw;
}

/** 表单上「多久一次 + 几点」能说清的时间；说不清的（每月几号、每 10 分钟这类）只能在「高级」里写。 */
export interface SimpleWhen {
  readonly repeat: string;
  /** 「HH:MM」，每小时整点时不用。 */
  readonly time: string;
}

/** 这条 cron 能不能用「多久一次 + 几点」表达：能就回那两项，不能回 null。 */
export function simpleWhenOf(cron: string): SimpleWhen | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute = '', hour = '', day = '', month = '', week = ''] = parts;
  if (day !== '*' || month !== '*') return null;
  if (minute === '0' && hour === '*' && week === '*') return { repeat: 'hourly', time: '' };
  if (!isNumber(minute, 59) || !isNumber(hour, 23)) return null;
  const repeat = week === '7' ? '0' : week;
  if (!REPEAT_OPTIONS.some((option) => option.value === repeat && repeat !== 'hourly')) {
    return null;
  }
  return { repeat, time: `${two(hour)}:${two(minute)}` };
}

/** 「多久一次 + 几点」拼回 cron；时间没写好就按 9:00。 */
export function cronOfSimple(when: SimpleWhen): string {
  if (when.repeat === 'hourly') return '0 * * * *';
  const match = /^(\d{1,2}):(\d{2})$/u.exec(when.time);
  const hour = match === null ? 9 : Math.min(23, Number(match[1]));
  const minute = match === null ? 0 : Math.min(59, Number(match[2]));
  return `${String(minute)} ${String(hour)} * * ${when.repeat}`;
}
