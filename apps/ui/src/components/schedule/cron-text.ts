/** 定时派活的 cron 写法翻成一句人话：只认常见的几种，认不出的原样给出，不猜。 */

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 新建表单里点一下就填好的几种常用时间。 */
export const CRON_PRESETS: readonly { readonly label: string; readonly cron: string }[] = [
  { label: '每天 09:00', cron: '0 9 * * *' },
  { label: '工作日 09:00', cron: '0 9 * * 1-5' },
  { label: '每周一 09:00', cron: '0 9 * * 1' },
  { label: '每小时整点', cron: '0 * * * *' },
];

function two(value: string): string {
  return value.padStart(2, '0');
}

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/**
 * 下一次什么时候跑：今天、明天直接说，再往后写「12月2日 周二」，都带 24 小时制的钟点。
 * 系统的 toLocaleString 写出来是「11/30周一 18:30」，日期和星期挤在一起。
 */
export function nextRunLabel(at: number, now: number): string {
  const when = new Date(at);
  const days = Math.round((startOfDay(when) - startOfDay(new Date(now))) / 86_400_000);
  const day =
    days === 0
      ? '今天'
      : days === 1
        ? '明天'
        : `${when.getMonth() + 1}月${when.getDate()}日 ${WEEKDAYS[when.getDay()]}`;
  return `${day} ${two(String(when.getHours()))}:${two(String(when.getMinutes()))}`;
}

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
  const at = `${two(hour)}:${two(minute)}`;
  if (day === '*' && week === '*') return `每天 ${at}`;
  if (day === '*' && week === '1-5') return `工作日 ${at}`;
  if (day === '*' && /^[0-7]$/.test(week)) return `每${WEEKDAYS[Number(week)] ?? ''} ${at}`;
  if (isNumber(day, 31) && Number(day) > 0 && week === '*') return `每月 ${Number(day)} 日 ${at}`;
  return raw;
}
