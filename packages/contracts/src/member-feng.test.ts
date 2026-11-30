import { describe, expect, it } from 'vitest';
import {
  MEMBER_FENG_COMMAND_EVENT,
  MEMBER_FENG_SERVICE,
  MEMBER_FENG_STATE_EVENT,
  parseMemberFengCommandPayload,
  parseMemberFengStateEvent,
} from './member-feng';
import { parsePluginEvent } from './index';

const section = {
  name: '派活固定规矩',
  path: 'D:/x/派活固定规矩.txt',
  note: '派 Marvis 也附这一份',
  text: '删东西进回收站。',
  chars: 8,
  digest: 'a1b2c3d4e5f6',
  defaultText: '删东西进回收站。',
  isDefault: true,
  previous: {
    text: '旧规矩。',
    chars: 4,
    replacedAt: '2026-11-23T04:50:00.000Z',
    replacedBy: 'set',
  },
};

const preview = {
  text: '动手就调工具。\n\n删东西进回收站。',
  chars: 17,
  digest: '0123456789ab',
  skillIndex: '',
};

describe('风成员事件名与服务名', () => {
  it('三个常量固定，事件名带命名空间', () => {
    expect(MEMBER_FENG_COMMAND_EVENT).toBe('member-feng/command');
    expect(MEMBER_FENG_STATE_EVENT).toBe('member-feng/state');
    expect(MEMBER_FENG_SERVICE).toBe('member-feng:service');
  });
});

describe('风成员命令载荷', () => {
  it('get 只带 op；set 要写明段名和正文', () => {
    expect(parseMemberFengCommandPayload({ op: 'get' })).toEqual({ op: 'get' });
    expect(parseMemberFengCommandPayload({ op: 'set', section: '甲', text: '新正文' })).toEqual({
      op: 'set',
      section: '甲',
      text: '新正文',
    });
  });

  it('恢复默认、回到上一版只要段名；三个写动作都能带 baseDigest', () => {
    expect(parseMemberFengCommandPayload({ op: 'reset', section: '甲' })).toEqual({
      op: 'reset',
      section: '甲',
    });
    expect(
      parseMemberFengCommandPayload({ op: 'restore', section: '甲', baseDigest: 'abc' }),
    ).toEqual({ op: 'restore', section: '甲', baseDigest: 'abc' });
    expect(
      parseMemberFengCommandPayload({ op: 'set', section: '甲', text: '乙', baseDigest: 'abc' }),
    ).toEqual({ op: 'set', section: '甲', text: '乙', baseDigest: 'abc' });
  });

  it('白名单外的 op、缺段名、正文不是文字、baseDigest 不是文字都不认', () => {
    expect(parseMemberFengCommandPayload({ op: 'delete' })).toBeNull();
    expect(parseMemberFengCommandPayload({ op: 'set', text: '新正文' })).toBeNull();
    expect(parseMemberFengCommandPayload({ op: 'set', section: '甲', text: 1 })).toBeNull();
    expect(parseMemberFengCommandPayload({ op: 'reset' })).toBeNull();
    expect(parseMemberFengCommandPayload({ op: 'restore', section: ' ' })).toBeNull();
    expect(parseMemberFengCommandPayload({ op: 'reset', section: '甲', baseDigest: 1 })).toBeNull();
    expect(parseMemberFengCommandPayload('get')).toBeNull();
  });

  it('MCP 服务器：mcpGet 只带 op；mcpSet 要写明哪一台、开还是关', () => {
    expect(parseMemberFengCommandPayload({ op: 'mcpGet', server: 'x' })).toEqual({ op: 'mcpGet' });
    expect(parseMemberFengCommandPayload({ op: 'mcpSet', server: 'web', enabled: true })).toEqual({
      op: 'mcpSet',
      server: 'web',
      enabled: true,
    });
    expect(parseMemberFengCommandPayload({ op: 'mcpSet', server: 'web' })).toBeNull();
    expect(parseMemberFengCommandPayload({ op: 'mcpSet', server: ' ', enabled: false })).toBeNull();
    expect(
      parseMemberFengCommandPayload({ op: 'mcpSet', server: 'web', enabled: 'on' }),
    ).toBeNull();
  });
});

describe('风成员状态事件', () => {
  it('带段落和整份预览、或带错误的状态都能解析，也能经总入口解析', () => {
    const withSections = {
      type: MEMBER_FENG_STATE_EVENT,
      pluginId: 'member-feng',
      state: { op: 'get', sections: [section], preview },
    };
    expect(parseMemberFengStateEvent(withSections)).toEqual(withSections);
    expect(parsePluginEvent(withSections)).toEqual(withSections);

    const withError = {
      type: MEMBER_FENG_STATE_EVENT,
      pluginId: 'member-feng',
      state: { op: 'set', error: '正文不能为空' },
    };
    expect(parseMemberFengStateEvent(withError)).toEqual(withError);

    const withMcp = {
      type: MEMBER_FENG_STATE_EVENT,
      pluginId: 'member-feng',
      state: {
        op: 'mcpSet',
        mcp: { servers: [{ name: 'web', url: 'http://127.0.0.1:3425/mcp', enabled: true }] },
      },
    };
    expect(parseMemberFengStateEvent(withMcp)).toEqual(withMcp);
  });

  it('段落缺字段、上一版缺字段、预览缺指纹、错误不是文字、事件名不对都不认', () => {
    const base = { type: MEMBER_FENG_STATE_EVENT, pluginId: 'member-feng' };
    expect(
      parseMemberFengStateEvent({ ...base, state: { op: 'get', sections: [{ name: '甲' }] } }),
    ).toBeNull();
    const noDigest = Object.fromEntries(
      Object.entries(section).filter(([key]) => key !== 'digest'),
    );
    expect(
      parseMemberFengStateEvent({ ...base, state: { op: 'get', sections: [noDigest] } }),
    ).toBeNull();
    expect(
      parseMemberFengStateEvent({
        ...base,
        state: { op: 'get', sections: [{ ...section, previous: { text: '旧' } }] },
      }),
    ).toBeNull();
    expect(
      parseMemberFengStateEvent({
        ...base,
        state: { op: 'get', preview: { text: '甲', chars: 1 } },
      }),
    ).toBeNull();
    expect(
      parseMemberFengStateEvent({
        ...base,
        state: { op: 'get', preview: { text: '甲', chars: 1, digest: 'x' } },
      }),
    ).toBeNull();
    expect(
      parseMemberFengStateEvent({
        ...base,
        state: { op: 'mcpGet', mcp: { servers: [{ name: 'web', enabled: 'on' }] } },
      }),
    ).toBeNull();
    expect(parseMemberFengStateEvent({ ...base, state: { op: 'set', error: 1 } })).toBeNull();
    expect(
      parseMemberFengStateEvent({ ...base, type: 'member-feng/other', state: { op: 'get' } }),
    ).toBeNull();
  });
});
