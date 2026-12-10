// t2028：定时任务里时区写本地叫法，不写「Asia/Shanghai」这种编号。
import { describe, expect, it } from 'vitest';
import { timezoneLabel } from '../../plugins/schedule/client/ui/ScheduleCenter';

describe('timezoneLabel', () => {
  it('有本地名的时区写本地名', () => {
    expect(timezoneLabel('Asia/Shanghai')).toBe('中国标准时间');
    expect(timezoneLabel('America/New_York')).toBe('北美东部时间');
  });

  it('没有本地名的写 UTC 偏移', () => {
    expect(timezoneLabel('Etc/GMT-8')).toBe('UTC+8');
    expect(timezoneLabel('UTC')).toMatch(/^(?:UTC|协调世界时)/u);
  });

  it('认不出的编号原样退回，不报错', () => {
    expect(timezoneLabel('Not/AZone')).toBe('Not/AZone');
  });
});
