import { describe, expect, it } from 'vitest';
import {
  isReadingRangeKey,
  rangeFill,
  rangeSpecOf,
  rangeValueOf,
  SCALE_LADDER,
  snapRange,
} from './range';

describe('阅读三项的滑杆（走查 34、57）', () => {
  it('只认阅读的三个数字键', () => {
    expect(isReadingRangeKey('reading.fontSize')).toBe(true);
    expect(isReadingRangeKey('reading.lineHeight')).toBe(true);
    expect(isReadingRangeKey('reading.maxWidth')).toBe(true);
    expect(isReadingRangeKey('reading.lineFocus')).toBe(false);
  });

  it('旁边的数带单位：缩放写百分数，行高写倍数，行宽按对话正文写每行约几个字', () => {
    expect(rangeSpecOf('reading.fontSize').show(125)).toBe('125 %');
    expect(rangeSpecOf('reading.lineHeight').show(160)).toBe('1.6 倍');
    expect(rangeSpecOf('reading.maxWidth').show(600)).toBe('对话每行约 60 字');
  });

  it('界面缩放只停在阶梯上：往大拖取上一档，往小拖取下一档，方向键一步也能跨档', () => {
    expect(snapRange('reading.fontSize', 100, 105)).toBe(110);
    expect(snapRange('reading.fontSize', 110, 115)).toBe(125);
    expect(snapRange('reading.fontSize', 125, 120)).toBe(110);
    expect(snapRange('reading.fontSize', 150, 300)).toBe(200);
    expect(snapRange('reading.fontSize', 110, 50)).toBe(100);
    for (const step of SCALE_LADDER) {
      expect(step).toBeGreaterThanOrEqual(rangeSpecOf('reading.fontSize').min);
      expect(step).toBeLessThanOrEqual(rangeSpecOf('reading.fontSize').max);
    }
  });

  it('没有阶梯的两项只夹在范围里', () => {
    expect(snapRange('reading.lineHeight', 160, 170)).toBe(170);
    expect(snapRange('reading.lineHeight', 160, 999)).toBe(rangeSpecOf('reading.lineHeight').max);
    expect(snapRange('reading.maxWidth', 600, 100)).toBe(rangeSpecOf('reading.maxWidth').min);
  });

  it('旧设置里不在档上的数照样显示；没设过、坏值按默认画', () => {
    expect(rangeValueOf('reading.fontSize', 130)).toBe(130);
    expect(rangeValueOf('reading.fontSize', undefined)).toBe(100);
    expect(rangeValueOf('reading.maxWidth', 'x')).toBe(600);
  });

  it('走过的那段占轨道的比例', () => {
    expect(rangeFill('reading.fontSize', 100)).toBe('0%');
    expect(rangeFill('reading.fontSize', 150)).toBe('50%');
    expect(rangeFill('reading.fontSize', 200)).toBe('100%');
  });
});
