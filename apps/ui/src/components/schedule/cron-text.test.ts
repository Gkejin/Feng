import { describe, expect, it } from 'vitest';
import { CRON_PRESETS, cronText, nextRunLabel } from './cron-text';

describe('下一次什么时候跑', () => {
  it('今天、明天直接说，再往后写几月几日和星期，钟点都是两位', () => {
    const now = new Date(2026, 10, 30, 9, 0).getTime();
    expect(nextRunLabel(new Date(2026, 10, 30, 18, 30).getTime(), now)).toBe('今天 18:30');
    expect(nextRunLabel(new Date(2026, 11, 1, 9, 5).getTime(), now)).toBe('明天 09:05');
    expect(nextRunLabel(new Date(2026, 11, 2, 9, 0).getTime(), now)).toBe('12月2日 周三 09:00');
  });
});

describe('cron 写法翻成人话', () => {
  it('常见的几种都翻得出来', () => {
    expect(cronText('0 9 * * *')).toBe('每天 09:00');
    expect(cronText('30 18 * * 1-5')).toBe('工作日 18:30');
    expect(cronText('0 9 * * 1')).toBe('每周一 09:00');
    expect(cronText('0 9 * * 0')).toBe('每周日 09:00');
    expect(cronText('0 9 * * 7')).toBe('每周日 09:00');
    expect(cronText('0 * * * *')).toBe('每小时整点');
    expect(cronText('15 * * * *')).toBe('每小时第 15 分');
    expect(cronText('*/10 * * * *')).toBe('每 10 分钟');
    expect(cronText('0 8 1 * *')).toBe('每月 1 日 08:00');
  });

  it('认不出的原样给出，不猜', () => {
    expect(cronText('0 9 * 1 *')).toBe('0 9 * 1 *');
    expect(cronText('0 9 1,15 * *')).toBe('0 9 1,15 * *');
    expect(cronText('99 9 * * *')).toBe('99 9 * * *');
    expect(cronText('0 9 * *')).toBe('0 9 * *');
    expect(cronText('  0 9 * * *  ')).toBe('每天 09:00');
  });

  it('常用时间按钮的写法都翻得出人话', () => {
    for (const preset of CRON_PRESETS) {
      expect(cronText(preset.cron)).toBe(preset.label);
    }
  });
});
