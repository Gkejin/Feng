import { describe, expect, it } from 'vitest';
import { isAllowedAppUrl, isAllowedFrameUrl, openExternalIfAllowed } from './navigation';

describe('导航白名单', () => {
  it('顶层只放行 app://local', () => {
    expect(isAllowedAppUrl('app://local/')).toBe(true);
    expect(isAllowedAppUrl('app://local/index.html?x=1')).toBe(true);
    expect(isAllowedAppUrl('https://example.com')).toBe(false);
    expect(isAllowedAppUrl('plugin://sample-panel/client/index.mjs')).toBe(false);
    expect(isAllowedAppUrl('about:blank')).toBe(false);
    expect(isAllowedAppUrl('not a url')).toBe(false);
  });

  it('子帧额外放行插件自己的资源地址', () => {
    expect(isAllowedFrameUrl('app://local/')).toBe(true);
    expect(isAllowedFrameUrl('plugin://sample-panel/client/index.mjs?pa=0')).toBe(true);
    expect(isAllowedFrameUrl('plugin://sample-panel/../../secret')).toBe(false);
    expect(isAllowedFrameUrl('https://example.com')).toBe(false);
    expect(isAllowedFrameUrl('file:///C:/Windows/win.ini')).toBe(false);
    expect(isAllowedFrameUrl('FILE:///C:/Windows/win.ini')).toBe(false);
  });

  it('外链默认全拒，白名单空时不调用系统浏览器', () => {
    expect(openExternalIfAllowed('https://example.com')).toBe(false);
    expect(openExternalIfAllowed('http://example.com')).toBe(false);
    expect(openExternalIfAllowed('javascript:alert(1)')).toBe(false);
  });
});
