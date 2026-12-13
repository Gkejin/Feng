import { describe, expect, it } from 'vitest';
import { isClientPluginFile, isServerPluginFile, pluginChangeKind } from './hmr';

describe('插件热重载分流', () => {
  it('server 与 dist/server 都算服务端', () => {
    expect(pluginChangeKind('server/index.mjs')).toBe('server');
    expect(pluginChangeKind('dist/server/index.js')).toBe('server');
    expect(isServerPluginFile('dist/server/index.js')).toBe(true);
    expect(isClientPluginFile('dist/server/index.js')).toBe(false);
  });

  it('client、dist/client 与纯数据探针都算客户端', () => {
    expect(pluginChangeKind('client/index.mjs')).toBe('client');
    expect(pluginChangeKind('dist/client/index.js')).toBe('client');
    expect(pluginChangeKind('client/panel.json')).toBe('client');
    expect(isClientPluginFile('client/panel.json')).toBe(true);
    expect(isServerPluginFile('client/panel.json')).toBe(false);
  });

  it('插件日志和其它目录不参与重载判定', () => {
    expect(pluginChangeKind('panel.log')).toBeNull();
    expect(pluginChangeKind('package.json')).toBeNull();
    expect(pluginChangeKind('README.md')).toBeNull();
  });
});
