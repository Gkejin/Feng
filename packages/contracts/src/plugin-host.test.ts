import { describe, expect, it } from 'vitest';
import {
  AppError,
  HOST_ERROR_CODES,
  HOST_ERROR_GONE,
  HOST_ERROR_NO_SERVICE,
  HOST_ERROR_START_FAILED,
  HOST_ERROR_TIMEOUT,
  HOST_EVENT,
  HOST_READY,
  HOST_REQUEST,
  HOST_RESPONSE,
  HOST_RPC_TIMEOUT_MS,
  isHostFailure,
  parseHostEvent,
  parseHostReady,
  parseHostRequest,
  parseHostResponse,
  type PluginHost,
  type PluginManifestLike,
} from './index';

const manifest: PluginManifestLike = {
  id: 'probe',
  server: 'server/index.mjs',
  requires: [],
  provides: [],
};

function fakeHost(pluginId: string): PluginHost {
  return {
    pluginId,
    start: () => Promise.resolve(),
    invoke: () => Promise.resolve({ pluginId }),
    dispose: () => Promise.resolve(),
    onCrash: () => () => undefined,
  };
}

describe('PluginHost 四方法形状', () => {
  it('start / invoke / dispose / onCrash 都在，且 onCrash 返回退订函数', async () => {
    const host = fakeHost('probe');
    expect(host.pluginId).toBe('probe');
    await expect(host.start(manifest)).resolves.toBeUndefined();
    await expect(host.invoke('ping')).resolves.toEqual({ pluginId: 'probe' });
    const off = host.onCrash(() => undefined);
    expect(typeof off).toBe('function');
    off();
    await expect(host.dispose()).resolves.toBeUndefined();
  });
});

describe('宿主消息守卫', () => {
  it('请求：合法带 payload、合法无 payload、缺字段各一例', () => {
    expect(
      parseHostRequest({
        type: HOST_REQUEST,
        pluginId: 'p',
        requestId: 'r',
        channel: 'ping',
        payload: 1,
      }),
    ).toMatchObject({
      type: HOST_REQUEST,
      pluginId: 'p',
      channel: 'ping',
      payload: 1,
    });
    expect(
      parseHostRequest({ type: HOST_REQUEST, pluginId: 'p', requestId: 'r', channel: 'start' }),
    ).toMatchObject({
      channel: 'start',
    });
    expect(
      parseHostRequest({ type: HOST_REQUEST, pluginId: '', requestId: 'r', channel: 'x' }),
    ).toBeNull();
    expect(
      parseHostRequest({ type: 'other', pluginId: 'p', requestId: 'r', channel: 'x' }),
    ).toBeNull();
  });

  it('响应：成功带 result、失败带 error，成功带 error / 失败缺 error 都拒绝', () => {
    expect(
      parseHostResponse({
        type: HOST_RESPONSE,
        pluginId: 'p',
        requestId: 'r',
        ok: true,
        payload: 7,
      }),
    ).toMatchObject({
      ok: true,
      result: 7,
    });
    expect(
      parseHostResponse({
        type: HOST_RESPONSE,
        pluginId: 'p',
        requestId: 'r',
        ok: false,
        error: { code: HOST_ERROR_NO_SERVICE, message: '没有这个服务' },
      }),
    ).toMatchObject({ ok: false, error: { code: HOST_ERROR_NO_SERVICE } });
    expect(
      parseHostResponse({
        type: HOST_RESPONSE,
        pluginId: 'p',
        requestId: 'r',
        ok: true,
        error: { code: 'x', message: 'y' },
      }),
    ).toBeNull();
    expect(
      parseHostResponse({ type: HOST_RESPONSE, pluginId: 'p', requestId: 'r', ok: false }),
    ).toBeNull();
    expect(
      parseHostResponse({
        type: HOST_RESPONSE,
        pluginId: 'p',
        requestId: 'r',
        ok: false,
        error: { code: 'x' },
      }),
    ).toBeNull();
  });

  it('ready：pid 必须是整数', () => {
    expect(parseHostReady({ type: HOST_READY, pluginId: 'p', pid: 123 })).toEqual({
      type: HOST_READY,
      pluginId: 'p',
      pid: 123,
    });
    expect(parseHostReady({ type: HOST_READY, pluginId: 'p', pid: 1.5 })).toBeNull();
    expect(parseHostReady({ type: 'x', pluginId: 'p', pid: 1 })).toBeNull();
  });

  it('事件：seq 从 1 起单调，payload 必须有', () => {
    expect(
      parseHostEvent({
        type: HOST_EVENT,
        pluginId: 'p',
        seq: 1,
        event: 'notify/test',
        payload: { a: 1 },
      }),
    ).toMatchObject({
      seq: 1,
      event: 'notify/test',
      payload: { a: 1 },
    });
    expect(
      parseHostEvent({ type: HOST_EVENT, pluginId: 'p', seq: 0, event: 'e', payload: null }),
    ).toBeNull();
    expect(parseHostEvent({ type: HOST_EVENT, pluginId: 'p', seq: 1, event: 'e' })).toBeNull();
  });

  it('错误对象守卫', () => {
    expect(isHostFailure({ code: 'x', message: 'y' })).toBe(true);
    expect(isHostFailure({ code: 'x' })).toBe(false);
    expect(isHostFailure(null)).toBe(false);
  });
});

describe('错误码表与超时常量', () => {
  it('错误码表覆盖超时／已退出／无服务，且超时取 spike 之上、2 秒之内', () => {
    expect(HOST_ERROR_CODES).toEqual(
      expect.arrayContaining([HOST_ERROR_TIMEOUT, HOST_ERROR_GONE, HOST_ERROR_NO_SERVICE]),
    );
    expect(HOST_ERROR_CODES).toContain(HOST_ERROR_START_FAILED);
    expect(HOST_RPC_TIMEOUT_MS).toBeGreaterThan(281);
    expect(HOST_RPC_TIMEOUT_MS).toBeLessThanOrEqual(2000);
  });

  it('AppError 带码，界面按码显示', () => {
    const error = new AppError(HOST_ERROR_TIMEOUT, '调用超时');
    expect(error.code).toBe(HOST_ERROR_TIMEOUT);
    expect(error.isOperational).toBe(true);
  });
});
