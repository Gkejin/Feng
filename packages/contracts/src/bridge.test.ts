import { describe, expect, it } from 'vitest';
import {
  BRIDGE_METHODS,
  MAX_BRIDGE_BYTES,
  buildBridgeReply,
  isTrustedBridgeSource,
  parseBridgeRequest,
  pluginBridgeOrigin,
} from './bridge';

const REQUEST = {
  id: 'req-1',
  nonce: 'nonce-123',
  method: 'ui.ready',
  params: { title: '示例面板' },
};

describe('消息桥契约', () => {
  it('方法白名单只有四个，单条上限 64KB', () => {
    expect(BRIDGE_METHODS).toEqual(['ui.ready', 'ui.resize', 'ui.releaseFocus', 'ui.action']);
    expect(MAX_BRIDGE_BYTES).toBe(64 * 1024);
  });

  it('合法请求可解析', () => {
    expect(parseBridgeRequest(REQUEST)?.method).toBe('ui.ready');
  });

  it('缺 nonce 的消息被拒', () => {
    expect(parseBridgeRequest({ id: 'r', method: 'ui.ready', nonce: '', params: {} })).toBeNull();
  });

  it('白名单外方法、缺字段、参数不是对象都被拒', () => {
    expect(parseBridgeRequest({ ...REQUEST, method: 'controlPlugin' })).toBeNull();
    expect(parseBridgeRequest({ ...REQUEST, id: '' })).toBeNull();
    expect(parseBridgeRequest({ ...REQUEST, params: 'x' })).toBeNull();
    expect(parseBridgeRequest(null)).toBeNull();
  });

  it('超过 64KB 的消息被拒', () => {
    expect(parseBridgeRequest(REQUEST, 10)).toBeNull();
    expect(
      parseBridgeRequest({ ...REQUEST, params: { text: 'x'.repeat(MAX_BRIDGE_BYTES) } }),
    ).toBeNull();
  });

  it('回复形状带 id 与 ok，错误只带 code 和人话', () => {
    expect(buildBridgeReply('req-1', true, { ok: 1 })).toEqual({
      id: 'req-1',
      ok: true,
      data: { ok: 1 },
    });
    const failed = buildBridgeReply('req-1', false, undefined, 'bridge-timeout', '桥调用超时');
    expect(failed).toMatchObject({ id: 'req-1', ok: false, error: { code: 'bridge-timeout' } });
    expect(JSON.stringify(failed)).not.toContain('stack');
  });

  it('沙箱帧的 null origin 只配逐帧 nonce 才可信，绝不用星号', () => {
    const source = { marker: 'iframe' };
    expect(isTrustedBridgeSource(source, 'null', source, 'sample-panel', 'n', 'n')).toBe(true);
    expect(
      isTrustedBridgeSource(source, 'plugin://sample-panel', source, 'sample-panel', 'n', 'n'),
    ).toBe(true);
    expect(isTrustedBridgeSource(source, 'plugin://other', source, 'sample-panel', 'n', 'n')).toBe(
      false,
    );
    expect(isTrustedBridgeSource(source, 'null', source, 'sample-panel', 'wrong', 'n')).toBe(false);
    expect(isTrustedBridgeSource(source, '*', source, 'sample-panel', 'n', 'n')).toBe(false);
    expect(pluginBridgeOrigin('sample-panel')).toBe('plugin://sample-panel');
    expect(pluginBridgeOrigin('..bad')).toBeNull();
  });
});
