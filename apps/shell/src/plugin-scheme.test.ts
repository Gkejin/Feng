import { describe, expect, it } from 'vitest';
import {
  PLUGIN_SCHEME,
  isPluginOrigin,
  parsePluginResourcePath,
  pluginOrigin,
  pluginSchemePrivileges,
} from './plugin-scheme';

describe('plugin:// scheme', () => {
  it('注册为 standard＋secure＋支持 fetch', () => {
    expect(PLUGIN_SCHEME).toBe('plugin');
    expect(pluginSchemePrivileges()).toEqual([
      {
        scheme: 'plugin',
        privileges: { standard: true, secure: true, supportFetchAPI: true },
      },
    ]);
  });

  it('每个插件不同 host，形成不同 origin', () => {
    expect(pluginOrigin('sample-panel')).toBe('plugin://sample-panel');
    expect(pluginOrigin('ui-frame')).toBe('plugin://ui-frame');
    expect(isPluginOrigin('plugin://sample-panel', 'sample-panel')).toBe(true);
    expect(isPluginOrigin('plugin://other-panel', 'sample-panel')).toBe(false);
    expect(isPluginOrigin('app://local', 'sample-panel')).toBe(false);
  });

  it('非法插件 id 不成 origin', () => {
    expect(pluginOrigin('../bad')).toBeNull();
    expect(isPluginOrigin('plugin://../bad', 'sample-panel')).toBe(false);
  });
});

describe('插件资源路径解析', () => {
  it('plugin://<id>/client/... 映射到基座白名单路径', () => {
    expect(parsePluginResourcePath('plugin://sample-panel/client/index.mjs')).toBe(
      '/plugins/sample-panel/client/index.mjs',
    );
  });

  it('保留 query，给热重载的 cache-bust 用', () => {
    expect(parsePluginResourcePath('plugin://sample-panel/client/panel.json?v=1')).toBe(
      '/plugins/sample-panel/client/panel.json?v=1',
    );
  });

  it('越界路径、别的 scheme、错 host 都被拒', () => {
    expect(parsePluginResourcePath('plugin://sample-panel/../../etc/passwd')).toBeNull();
    expect(parsePluginResourcePath('app://local/plugins/sample-panel/client/index.mjs')).toBeNull();
    expect(
      parsePluginResourcePath('plugin://sample-panel/../secret.txt', 'sample-panel'),
    ).toBeNull();
    expect(parsePluginResourcePath('plugin://other/client/index.mjs', 'sample-panel')).toBeNull();
    expect(parsePluginResourcePath('plugin://sample-panel/client/C:/Windows/win.ini')).toBeNull();
  });
});
