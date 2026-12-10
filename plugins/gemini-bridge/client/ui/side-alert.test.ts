import { describe, expect, it } from 'vitest';
import type { ConnectionState } from './connection';
import { sideAlertOf } from './side-alert';

function state(overrides: Partial<ConnectionState> = {}): ConnectionState {
  return {
    link: 'checking',
    host: '',
    launch: null,
    error: '',
    copied: '',
    extensionReady: null,
    bootstrapReady: null,
    oldConnector: false,
    connectorVersion: '',
    rechecking: false,
    keepChats: false,
    keepPending: '',
    keepBefore: null,
    keepError: '',
    ...overrides,
  };
}

describe('左栏 Gemini 入口的警示小点', () => {
  it('断线、没登录、页面出错、端口被占都出点', () => {
    for (const link of ['disconnected', 'not-logged-in', 'page-error', 'port-busy'] as const) {
      expect(sideAlertOf(state({ link }))).toBe('连接有问题');
    }
  });

  it('扩展文件夹没备好也出点', () => {
    expect(sideAlertOf(state({ link: 'never', extensionReady: false }))).toBe('连接有问题');
  });

  it('连上了、还在看、还没装过都不出', () => {
    for (const link of ['connected', 'checking', 'never'] as const) {
      expect(sideAlertOf(state({ link }))).toBe('');
    }
  });
});
