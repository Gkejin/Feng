import { describe, expect, it } from 'vitest';
import { deliveryActions, EMPTY_DELIVERY, type DeliveryState } from './delivery-actions';

describe('交回文件那几个按钮', () => {
  it('同一个文件等回执时再点不再发；别的文件照常能点', () => {
    const first = deliveryActions(EMPTY_DELIVERY, { type: 'start', file: 'a.ts', action: 'open' });
    expect(first.busy['a.ts']).toBe('open');
    expect(deliveryActions(first, { type: 'start', file: 'a.ts', action: 'reveal' })).toBe(first);
    const other = deliveryActions(first, { type: 'start', file: 'b.ts', action: 'reveal' });
    expect(other.busy['b.ts']).toBe('reveal');
  });

  it('回执回来放开按钮；没成就把原因写在这个文件下', () => {
    const busy: DeliveryState = { ...EMPTY_DELIVERY, busy: { 'a.ts': 'open' } };
    const done = deliveryActions(busy, {
      type: 'finish',
      file: 'a.ts',
      action: 'open',
      problem: '文件不在了',
    });
    expect(done.busy['a.ts']).toBeUndefined();
    expect(done.errors['a.ts']).toBe('没能打开：文件不在了。点「复制位置」核对文件还在不在');
  });

  it('复制位置没成要说出来，不再悄悄什么都不写', () => {
    const failed = deliveryActions(EMPTY_DELIVERY, { type: 'copyFailed', file: 'a.ts' });
    expect(failed.errors['a.ts']).toBe('没能复制位置：剪贴板暂时用不了，手动选中上面的位置复制');
    expect(failed.copied).toBe('');
  });

  it('复制成了先写「已复制位置」，过一会儿换回「复制位置」', () => {
    const copied = deliveryActions(EMPTY_DELIVERY, { type: 'copied', file: 'a.ts' });
    expect(copied.copied).toBe('a.ts');
    expect(deliveryActions(copied, { type: 'copiedExpired', file: 'a.ts' }).copied).toBe('');
    // 期间又复制了别的文件，旧的到点不清掉新的。
    const next = deliveryActions(copied, { type: 'copied', file: 'b.ts' });
    expect(deliveryActions(next, { type: 'copiedExpired', file: 'a.ts' }).copied).toBe('b.ts');
  });
});
