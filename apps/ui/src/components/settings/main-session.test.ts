import { describe, expect, it } from 'vitest';
import { BUTLER_SESSION, mainSessionFrom, memberRoleText } from './main-session';

describe('主会话跟着派活规则走', () => {
  it('规则里写了谁就是谁，没写就是风的管家', () => {
    expect(mainSessionFrom({ mainSession: 'claude' })).toBe('claude');
    expect(mainSessionFrom({ mainSession: '' })).toBe(BUTLER_SESSION);
    expect(mainSessionFrom({})).toBe(BUTLER_SESSION);
  });

  it('这一帧没带规则就不改', () => {
    expect(mainSessionFrom(undefined)).toBeNull();
    expect(mainSessionFrom(null)).toBeNull();
  });
});

describe('成员名后面的身份词', () => {
  it('主会话是管家时标在风身上，风本来的「管家」身份保留', () => {
    expect(memberRoleText('feng', '', BUTLER_SESSION)).toBe('主会话');
    expect(memberRoleText('feng', '管家', BUTLER_SESSION)).toBe('管家 · 主会话');
    expect(memberRoleText('claude', '', BUTLER_SESSION)).toBe('');
  });

  it('主会话是某个主力时标在它身上，风只剩本来的身份', () => {
    expect(memberRoleText('claude', '', 'claude')).toBe('主会话');
    expect(memberRoleText('feng', '管家', 'claude')).toBe('管家');
  });
});
