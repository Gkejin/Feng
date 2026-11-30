import { describe, expect, it } from 'vitest';
import {
  PREVIEW_ADDRESS_EXTERNAL,
  PREVIEW_ADDRESS_INVALID,
  parseLocalAppUrl,
  previewAddressProblem,
  typedPreviewAddress,
} from './local-address';

describe('本机地址判断（主进程和界面共用）', () => {
  it('回环地址都算本机：localhost、127.x、[::1]、映射回环、localhost.', () => {
    expect(parseLocalAppUrl('http://localhost:3000/app')).toBe('http://localhost:3000/app');
    expect(parseLocalAppUrl('http://127.0.0.2:8080')).toBe('http://127.0.0.2:8080/');
    expect(parseLocalAppUrl('http://[::1]:3000')).toBe('http://[::1]:3000/');
    expect(parseLocalAppUrl('http://[::ffff:127.0.0.1]:3000')).not.toBeNull();
    expect(parseLocalAppUrl('http://localhost.:3000/')).toBe('http://localhost:3000/');
  });

  it('外网、局域网、0.0.0.0、https 回环和坏地址都不算', () => {
    for (const raw of [
      'https://example.com',
      'http://192.168.1.2:3000',
      'http://0.0.0.0:3000',
      'https://localhost:3000',
      '不是地址',
      '',
    ]) {
      expect(parseLocalAppUrl(raw)).toBeNull();
    }
  });

  it('没写协议的按 http 补上，写了协议或不像地址的原样', () => {
    expect(typedPreviewAddress(' localhost:3000 ')).toBe('http://localhost:3000');
    expect(typedPreviewAddress('127.0.0.1:8080/app?x=1')).toBe('http://127.0.0.1:8080/app?x=1');
    expect(typedPreviewAddress('[::1]:3000')).toBe('http://[::1]:3000');
    expect(typedPreviewAddress('http://localhost:3000')).toBe('http://localhost:3000');
    expect(typedPreviewAddress('ftp://localhost')).toBe('ftp://localhost');
    expect(typedPreviewAddress('不是地址')).toBe('不是地址');
  });

  it('挡下只说一句：格式不对，或不是本机地址', () => {
    expect(previewAddressProblem('http://127.0.0.1:41745/')).toBe('');
    expect(previewAddressProblem('https://example.com/')).toBe(PREVIEW_ADDRESS_EXTERNAL);
    expect(previewAddressProblem(typedPreviewAddress('example.com'))).toBe(
      PREVIEW_ADDRESS_EXTERNAL,
    );
    expect(previewAddressProblem('不是地址')).toBe(PREVIEW_ADDRESS_INVALID);
    expect(previewAddressProblem('')).toBe(PREVIEW_ADDRESS_INVALID);
  });
});
