import { describe, expect, it } from 'vitest';
import { linkOf } from '../../plugins/gemini-bridge/client/ui/connection';

describe('连接你的 Gemini：连接状态归类 linkOf', () => {
  it('没登录优先于连接状态：即使报已连上或断开也先说没登录', () => {
    expect(linkOf('connected', 'not-logged-in')).toBe('not-logged-in');
    expect(linkOf('disconnected', 'not-logged-in')).toBe('not-logged-in');
    expect(linkOf('never', 'not-logged-in')).toBe('not-logged-in');
  });

  it('页面出错优先于连接状态：即使报已连上或断开也先说页面出错', () => {
    expect(linkOf('connected', 'page-error')).toBe('page-error');
    expect(linkOf('disconnected', 'page-error')).toBe('page-error');
    expect(linkOf('never', 'page-error')).toBe('page-error');
  });

  it('没问题按连没连上分', () => {
    expect(linkOf('connected', '')).toBe('connected');
    expect(linkOf('disconnected', '')).toBe('disconnected');
  });

  it('其余一律回 never', () => {
    expect(linkOf('never', '')).toBe('never');
    expect(linkOf('', '')).toBe('never');
    expect(linkOf('checking', '')).toBe('never');
    expect(linkOf('something-else', '')).toBe('never');
    expect(linkOf('', 'other-problem')).toBe('never');
  });
});
