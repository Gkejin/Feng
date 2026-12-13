import { describe, expect, it } from 'vitest';
import { linkOf } from '../../plugins/gemini-bridge/client/ui/link';

describe('Gemini 网页版：连接状态归类 linkOf', () => {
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

  it('本机连接被占优先于连接状态：不管报已连上、断开还是空串都回 port-busy', () => {
    expect(linkOf('connected', 'port-busy')).toBe('port-busy');
    expect(linkOf('disconnected', 'port-busy')).toBe('port-busy');
    expect(linkOf('', 'port-busy')).toBe('port-busy');
    expect(linkOf('never', 'port-busy')).toBe('port-busy');
  });

  it('没登录、页面出错照旧回各自的值，不被 port-busy 顶掉', () => {
    expect(linkOf('connected', 'not-logged-in')).toBe('not-logged-in');
    expect(linkOf('connected', 'page-error')).toBe('page-error');
    expect(linkOf('', 'not-logged-in')).toBe('not-logged-in');
    expect(linkOf('', 'page-error')).toBe('page-error');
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
