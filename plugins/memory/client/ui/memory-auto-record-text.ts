import type { MemoryAutoRecordStatus } from './model';

/** 频率档位在界面上的说法；关着时另写「在设置里选频率」。 */
const INTERVAL_TEXT: Readonly<Record<MemoryAutoRecordStatus['interval'], string>> = {
  off: '关着',
  '15m': '每 15 分钟一次',
  '30m': '每 30 分钟一次',
  '1h': '每小时一次',
  '3h': '每 3 小时一次',
  '1d': '每天一次',
};

/** 今天的只写几点，别的日子前面带上月和日。 */
function clockOf(value: number): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return date.toDateString() === new Date().toDateString()
    ? clock
    : `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${clock}`;
}

/**
 * 「检查」里自动记录那一行：关着说在设置里选频率；开着说频率、上次几点新记几条；
 * 在跑或上次结果有一句说明（比如缺记忆文件夹）时接在后面。
 */
export function autoRecordLine(status: MemoryAutoRecordStatus | null): string {
  if (status === null) return '自动记录：还没读到状态';
  if (status.interval === 'off') return '自动记录：关着，在设置里选频率';
  const last =
    status.lastOkAt === null
      ? '还没成功跑过'
      : `上次 ${clockOf(status.lastOkAt)} 新记 ${status.added} 条`;
  const running = status.running ? '，正在跑' : '';
  const note = status.note === '' ? '' : `。${status.note}`;
  return `自动记录：${INTERVAL_TEXT[status.interval]}，${last}${running}${note}`;
}
