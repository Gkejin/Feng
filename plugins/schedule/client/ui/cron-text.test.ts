import { describe, expect, it } from 'vitest';
import {
  cronOfSimple,
  cronText,
  DEFAULT_CRON,
  nextRunLabel,
  REPEAT_OPTIONS,
  simpleWhenOf,
} from './cron-text';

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
    expect(cronText('0 9 * * *')).toBe('每天 9:00');
    expect(cronText('30 18 * * 1-5')).toBe('工作日 18:30');
    expect(cronText('0 9 * * 1')).toBe('每周一 9:00');
    expect(cronText('0 9 * * 0')).toBe('每周日 9:00');
    expect(cronText('0 9 * * 7')).toBe('每周日 9:00');
    expect(cronText('0 * * * *')).toBe('每小时整点');
    expect(cronText('15 * * * *')).toBe('每小时第 15 分');
    expect(cronText('*/10 * * * *')).toBe('每 10 分钟');
    expect(cronText('0 8 1 * *')).toBe('每月 1 日 8:00');
  });

  it('认不出的原样给出，不猜', () => {
    expect(cronText('0 9 * 1 *')).toBe('0 9 * 1 *');
    expect(cronText('0 9 1,15 * *')).toBe('0 9 1,15 * *');
    expect(cronText('99 9 * * *')).toBe('99 9 * * *');
    expect(cronText('0 9 * *')).toBe('0 9 * *');
    expect(cronText('  0 9 * * *  ')).toBe('每天 9:00');
  });

  it('默认时间翻得出人话', () => {
    expect(cronText(DEFAULT_CRON)).toBe('每天 9:00');
  });
});

describe('「多久一次 + 几点」和 cron 互换', () => {
  it('每种「多久一次」拼出来再拆回去是同一个', () => {
    for (const option of REPEAT_OPTIONS) {
      const when = { repeat: option.value, time: option.value === 'hourly' ? '' : '18:30' };
      expect(simpleWhenOf(cronOfSimple(when))).toEqual(when);
    }
  });

  it('拼出来的写法和人话对得上', () => {
    expect(cronOfSimple({ repeat: '1-5', time: '08:05' })).toBe('5 8 * * 1-5');
    expect(cronText(cronOfSimple({ repeat: '5', time: '17:00' }))).toBe('每周五 17:00');
    expect(cronOfSimple({ repeat: 'hourly', time: '' })).toBe('0 * * * *');
    // 时间框清空了按 9:00 算，不拼出坏写法。
    expect(cronOfSimple({ repeat: '*', time: '' })).toBe('0 9 * * *');
  });

  it('说不清的留给「高级」：每月几号、每 10 分钟、每小时第几分、乱写的', () => {
    expect(simpleWhenOf('0 8 1 * *')).toBeNull();
    expect(simpleWhenOf('*/10 * * * *')).toBeNull();
    expect(simpleWhenOf('15 * * * *')).toBeNull();
    expect(simpleWhenOf('0 9 * * 1,3')).toBeNull();
    expect(simpleWhenOf('胡写')).toBeNull();
    expect(simpleWhenOf('0 9 * * 7')).toEqual({ repeat: '0', time: '09:00' });
  });
});
