import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOKEN_HEADER } from '@feng/contracts';

const { handle } = vi.hoisted(() => ({
  handle: vi.fn((scheme: string, callback: unknown) => {
    void scheme;
    void callback;
  }),
}));
vi.mock('electron', () => ({
  protocol: {
    handle: (scheme: string, callback: unknown) => handle(scheme, callback),
    registerSchemesAsPrivileged: () => undefined,
  },
}));

import { DATA_BLOCKER_PAGE_CSP, type DataBlock } from './data-blocker-page';
import {
  attachUiProtocol,
  isAllowedOrigin,
  toBaseRequestUrl,
  toLocalReadonlyRequestUrl,
} from './ui-protocol';

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('toBaseRequestUrl', () => {
  it('根地址映射到 index.html', () => {
    expect(toBaseRequestUrl('app://local/', 52134)).toBe('http://127.0.0.1:52134/index.html');
  });

  it('资源地址保留路径与 query', () => {
    expect(toBaseRequestUrl('app://local/assets/app.js?v=1', 52134)).toBe(
      'http://127.0.0.1:52134/assets/app.js?v=1',
    );
  });

  it.each([
    ['首页', 'app://local/index.html', 'http://127.0.0.1:52134/index.html'],
    [
      '插件客户端资源',
      'app://local/plugins/sample-panel/client/index.mjs?v=2',
      'http://127.0.0.1:52134/plugins/sample-panel/client/index.mjs?v=2',
    ],
  ])('白名单放行：%s', (_label, requestUrl, expected) => {
    expect(toBaseRequestUrl(requestUrl, 52134)).toBe(expected);
  });

  it.each([
    'app://local/../secret',
    'app://local/%2e%2e/secret',
    'app://local/%252e%252e/secret',
    'app://local/%2fsecret',
    'app://local/\\secret',
    'app://local/%5csecret',
    'not a url',
    'app://local/settings',
    'app://local/settings/declarations',
    'app://local/version',
    'app://local/plugins/sample-panel/server/index.mjs',
    'app://local/plugins/sample-panel/client/C:/Windows/win.ini',
    'app://local/plugins/sample-panel/client//index.mjs',
    'app://local/plugins/bad.id/client/index.mjs',
    'app://local/assets/../index.html',
  ])('非法地址返回 null：%s', (requestUrl) => {
    expect(toBaseRequestUrl(requestUrl, 52134)).toBeNull();
  });
});

describe('isAllowedOrigin', () => {
  it('只允许 app://local', () => {
    expect(isAllowedOrigin('app://local')).toBe(true);
  });

  it.each(['null', 'file:///', 'about:blank', 'https://evil.example', 'app://evil'])(
    '其他来源一律拒绝：%s',
    (origin) => {
      expect(isAllowedOrigin(origin)).toBe(false);
    },
  );

  it('没有来源时拒绝', () => {
    expect(isAllowedOrigin(null)).toBe(false);
  });
});

describe('attachUiProtocol 的界面兼容端点', () => {
  function appHandlerWithBlock(
    block: DataBlock | null,
  ): (request: { url: string }) => Promise<Response> {
    attachUiProtocol(
      () => 52134,
      () => 'secret-token',
      () => block,
    );
    const registered = handle.mock.calls.find((call) => call[0] === 'app')?.[1] as
      ((request: { url: string }) => Promise<Response>) | undefined;
    if (registered === undefined) {
      throw new Error('app 协议没有注册');
    }
    return registered;
  }

  function appHandler(): (request: { url: string }) => Promise<Response> {
    attachUiProtocol(
      () => 52134,
      () => 'secret-token',
    );
    const registered = handle.mock.calls.find((call) => call[0] === 'app')?.[1] as
      ((request: { url: string }) => Promise<Response>) | undefined;
    if (registered === undefined) {
      throw new Error('app 协议没有注册');
    }
    return registered;
  }

  it.each(['/slots', '/plugins', '/settings/declarations'])(
    '%s 只在主进程带口令取，不进通用转发白名单',
    async (path) => {
      const fetchSpy = vi.fn().mockResolvedValue(new Response('[]'));
      vi.stubGlobal('fetch', fetchSpy);
      const handler = appHandler();

      const response = await handler({ url: `app://local${path}` });
      expect(await response.text()).toBe('[]');
      expect(fetchSpy.mock.calls[0]?.[0]).toBe(`http://127.0.0.1:52134${path}`);
      expect((fetchSpy.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({
        [TOKEN_HEADER]: 'secret-token',
      });
      expect(toBaseRequestUrl(`app://local${path}`, 52134)).toBeNull();
      expect(toLocalReadonlyRequestUrl(`app://local${path}?x=1`, 52134)).toBeNull();
    },
  );

  it('握手没到（端口为 0）时界面文档给启动页并告诉主进程；连上后不再报（复审 R12）', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('<html>真界面</html>'));
    vi.stubGlobal('fetch', fetchSpy);
    let port = 0;
    const onStartupPage = vi.fn();
    attachUiProtocol(
      () => port,
      () => 'secret-token',
      () => null,
      onStartupPage,
    );
    const handler = handle.mock.calls.find((call) => call[0] === 'app')?.[1] as (request: {
      url: string;
    }) => Promise<Response>;

    // 基座重启期间点了「重新加载」：拿到启动页，主进程得知窗口停在启动页。
    const startup = await handler({ url: 'app://local/' });
    expect(startup.status).toBe(200);
    expect(onStartupPage).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 新握手到了：界面文档转给基座，不再报启动页。
    port = 52134;
    await handler({ url: 'app://local/' });
    expect(onStartupPage).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('数据目录写不进去时界面文档只回挡板页，不打基座', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const handler = appHandlerWithBlock({ path: 'E:\\数据', reason: '盘满了' });

    const response = await handler({ url: 'app://local/' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('content-security-policy')).toBe(DATA_BLOCKER_PAGE_CSP);
    expect(await response.text()).toContain('数据存不进去');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('挡板时只换界面文档，资源照旧走原路', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('console.log(1)'));
    vi.stubGlobal('fetch', fetchSpy);
    const handler = appHandlerWithBlock({ path: 'E:\\数据', reason: '盘满了' });

    const response = await handler({ url: 'app://local/assets/app.js' });

    expect(await response.text()).toBe('console.log(1)');
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('http://127.0.0.1:52134/assets/app.js');
  });

  it('没有挡板时界面文档走原路', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('<html></html>'));
    vi.stubGlobal('fetch', fetchSpy);
    const handler = appHandlerWithBlock(null);

    const response = await handler({ url: 'app://local/' });

    expect(fetchSpy.mock.calls[0]?.[0]).toBe('http://127.0.0.1:52134/index.html');
    expect(await response.text()).toBe('<html></html>');
  });

  it('同源其他路径仍回 403，不带口令打基座', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const handler = appHandler();
    const response = await handler({ url: 'app://local/settings' });
    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
