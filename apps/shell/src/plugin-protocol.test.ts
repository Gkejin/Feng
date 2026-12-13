import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_IFRAME_CSP, TOKEN_HEADER } from '@feng/contracts';

const handle = vi.fn((scheme: string, callback: unknown) => {
  void scheme;
  void callback;
});
const register = vi.fn((schemes: unknown) => {
  void schemes;
});

vi.mock('electron', () => ({
  protocol: {
    handle: (scheme: string, callback: unknown) => {
      handle(scheme, callback);
    },
    registerSchemesAsPrivileged: (schemes: unknown) => {
      register(schemes);
    },
  },
}));

import { attachPluginProtocol, registerAppScheme } from './ui-protocol';

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('plugin:// 协议接线', () => {
  it('同时注册 app、plugin 与 preview 三个 scheme', () => {
    registerAppScheme();
    const registered = register.mock.calls[0]?.[0] as { scheme: string }[];
    expect(registered.map((item) => item.scheme)).toEqual(['app', 'plugin', 'preview']);
  });

  it('合法插件资源请求转成带口令的基座请求', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', fetchSpy);
    attachPluginProtocol(
      () => 52134,
      () => 'secret-token',
    );

    const registerHandler = handle.mock.calls.find(
      (call) => call[0] === 'plugin',
    )?.[1] as (request: { url: string }) => Promise<Response>;
    expect(registerHandler).toBeTypeOf('function');

    const response = await registerHandler({ url: 'plugin://sample-panel/client/index.mjs?v=1' });
    expect(await response.text()).toBe('ok');
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:52134/plugins/sample-panel/client/index.mjs?v=1');
    expect((init.headers as Record<string, string>)[TOKEN_HEADER]).toBe('secret-token');
  });

  it('越界请求回 403，且不发基座请求', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    attachPluginProtocol(
      () => 52134,
      () => 'secret-token',
    );
    const registerHandler = handle.mock.calls.find(
      (call) => call[0] === 'plugin',
    )?.[1] as (request: { url: string }) => Promise<Response>;

    const response = await registerHandler({ url: 'plugin://sample-panel/../../secret' });
    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('插件资源响应带 CSP 头，不靠 iframe 自己写 meta', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', fetchSpy);
    attachPluginProtocol(
      () => 52134,
      () => 'secret-token',
    );
    const registerHandler = handle.mock.calls.find(
      (call) => call[0] === 'plugin',
    )?.[1] as (request: { url: string }) => Promise<Response>;

    const response = await registerHandler({ url: 'plugin://sample-panel/client/index.mjs' });
    expect(response.headers.get('content-security-policy')).toBe(PLUGIN_IFRAME_CSP);
  });
});
