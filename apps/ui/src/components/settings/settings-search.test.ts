import { describe, expect, it } from 'vitest';
import { DISPATCH_INDEX, searchHits } from './SettingsPage';
import { requestOpenUsage, takeUsageOpen } from '../status/UsageCard';

describe('设置里搜额度', () => {
  it('搜「额度」这几种说法，第一项落到「订阅额度」', () => {
    for (const term of ['额度', '5 小时额度', '周额度', '还剩多少', '额度用完']) {
      expect(searchHits(DISPATCH_INDEX, term)[0]?.key).toBe('usage.quota');
    }
  });

  it('「额度」不再落到模型服务；搜「添加服务」仍落到模型服务', () => {
    const quota = searchHits(DISPATCH_INDEX, '额度').map((item) => item.key);
    expect(quota).not.toContain('models.services');
    expect(searchHits(DISPATCH_INDEX, '添加服务')[0]?.key).toBe('models.services');
  });
});

describe('点「订阅额度」打开用量浮层', () => {
  it('发一次请求，用量按钮接走一次；接走后不再重复打开', () => {
    expect(takeUsageOpen()).toBe(false);
    requestOpenUsage();
    expect(takeUsageOpen()).toBe(true);
    expect(takeUsageOpen()).toBe(false);
  });

  it('当时没有按钮接，过了几秒不再突然弹出来', () => {
    requestOpenUsage(1000);
    expect(takeUsageOpen(5000)).toBe(false);
    expect(takeUsageOpen(5001)).toBe(false);
  });
});
