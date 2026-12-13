import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOKEN_HEADER, type SettingsView } from '@feng/contracts';
import {
  getSettings,
  patchSettings,
  restoreSetting,
  restoreSettings,
  restoreSettingsGroup,
} from './settings-client';

const TOKEN = 'unit-test-token';
const VIEW: SettingsView = {
  values: { theme: 'dark' },
  origins: { theme: 'local' },
  changedDefaults: [],
  problems: [],
};

function stubFetch(body: unknown, ok = true, status = 200) {
  const spy = vi.fn().mockResolvedValue({
    ok,
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('设置 HTTP 客户端', () => {
  it('getSettings 带口令头读回视图，口令不进 URL', async () => {
    const spy = stubFetch(VIEW);
    expect(await getSettings(12345, TOKEN)).toEqual(VIEW);
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:12345/settings');
    expect(url).not.toContain(TOKEN);
    expect((init.headers as Record<string, string>)[TOKEN_HEADER]).toBe(TOKEN);
  });

  it('patchSettings 发 PATCH 并把结果带回来', async () => {
    const spy = stubFetch({ view: VIEW, applied: ['theme'], rejected: [] });
    const result = await patchSettings(12345, TOKEN, { theme: 'dark' });
    expect(result.applied).toEqual(['theme']);
    expect(result.view.values['theme']).toBe('dark');
    const [, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string) as Record<string, string>).toEqual({ theme: 'dark' });
  });

  it('restoreSettings 带 from 时 POST 到恢复接口', async () => {
    const spy = stubFetch({ view: VIEW, snapshotPath: 'C:\\data\\snapshots\\s.json' });
    const result = await restoreSettings(12345, TOKEN, 'C:\\data\\snapshots\\s.json');
    expect(result.snapshotPath).toContain('s.json');
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:12345/settings/restore');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string) as Record<string, string>).toHaveProperty('from');
  });

  it('分级恢复按单项与分组发不同目标', async () => {
    const spy = stubFetch({ view: VIEW, snapshotPath: 'x.json' });
    await restoreSetting(12345, TOKEN, 'theme');
    let [, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string) as Record<string, string>).toEqual({
      scope: 'key',
      key: 'theme',
    });

    spy.mockClear();
    await restoreSettingsGroup(12345, TOKEN, '外观');
    [, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string) as Record<string, string>).toEqual({
      scope: 'group',
      group: '外观',
    });
  });

  it('恢复默认不发 body', async () => {
    const spy = stubFetch({ view: VIEW, snapshotPath: 'x.json' });
    await restoreSettings(12345, TOKEN);
    const [, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBeUndefined();
  });

  it('HTTP 失败抛错，错误信息里不漏口令', async () => {
    stubFetch({ error: 'no' }, false, 401);
    await expect(getSettings(12345, TOKEN)).rejects.toThrow('HTTP 401');
    await expect(getSettings(12345, TOKEN)).rejects.not.toThrow(TOKEN);
  });

  it('返回内容不是设置视图就报错', async () => {
    stubFetch({ nope: true });
    await expect(getSettings(12345, TOKEN)).rejects.toThrow('设置视图');
  });
});
