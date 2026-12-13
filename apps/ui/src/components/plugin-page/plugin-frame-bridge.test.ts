import { describe, expect, it } from 'vitest';
import { bridgeEpoch } from '../PluginFrame';

describe('插件面板「重开」后的传话', () => {
  it('等太久显示出错时没有画面可接；点「重开」换上新画面后要重新接上，不能还认旧画面', () => {
    const first = bridgeEpoch(false, 0);
    const timedOut = bridgeEpoch(true, 0);
    const reopened = bridgeEpoch(false, 1);
    expect(timedOut).toBe('');
    expect(reopened).not.toBe('');
    expect(reopened).not.toBe(first);
  });
});
