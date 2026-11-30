import { describe, expect, it } from 'vitest';
import {
  DISPATCH_RULES_COMMAND_EVENT,
  DISPATCH_RULES_STATE_EVENT,
  DISPATCH_RULES_SERVICE,
  DISPATCH_RULES_STORE_SERVICE,
  parseDispatchRulesCommandPayload,
  parseDispatchRulesStateEvent,
} from './dispatch-rules';

describe('派活规则事件名与服务名', () => {
  it('四个常量固定，事件名带命名空间', () => {
    expect(DISPATCH_RULES_COMMAND_EVENT).toBe('dispatch-rules/command');
    expect(DISPATCH_RULES_STATE_EVENT).toBe('dispatch-rules/state');
    expect(DISPATCH_RULES_SERVICE).toBe('dispatch-rules:service');
    expect(DISPATCH_RULES_STORE_SERVICE).toBe('dispatch-rules:store');
  });

  it('三种操作正好是白名单 op，与派活规则插件对上', () => {
    for (const op of ['get', 'set', 'plan']) {
      expect(parseDispatchRulesCommandPayload({ op })?.op).toBe(op);
    }
    expect(parseDispatchRulesCommandPayload({ op: 'purge' })).toBeNull();
  });
});

describe('派活规则命令载荷守卫', () => {
  it('只带 op 的最小命令可解析', () => {
    expect(parseDispatchRulesCommandPayload({ op: 'get' })).toEqual({ op: 'get' });
  });

  it('data / request / running 可选字段原样保留', () => {
    const payload = {
      op: 'set',
      data: { members: [] },
      request: 'req-1',
      running: true,
    };
    expect(parseDispatchRulesCommandPayload(payload)).toEqual(payload);
  });

  it('缺字段的字段不进结果，避免把 undefined 写进事件', () => {
    const parsed = parseDispatchRulesCommandPayload({
      op: 'plan',
      data: undefined,
      request: undefined,
      running: undefined,
    });
    expect(parsed).toEqual({ op: 'plan' });
    expect('data' in (parsed ?? {})).toBe(false);
  });

  it('非对象、数组、缺 op、op 非三种之一都被拒', () => {
    expect(parseDispatchRulesCommandPayload(null)).toBeNull();
    expect(parseDispatchRulesCommandPayload(undefined)).toBeNull();
    expect(parseDispatchRulesCommandPayload('get')).toBeNull();
    expect(parseDispatchRulesCommandPayload([])).toBeNull();
    expect(parseDispatchRulesCommandPayload({})).toBeNull();
    expect(parseDispatchRulesCommandPayload({ op: '' })).toBeNull();
    expect(parseDispatchRulesCommandPayload({ op: 'export' })).toBeNull();
  });
});

describe('派活规则状态事件守卫', () => {
  const base = {
    type: DISPATCH_RULES_STATE_EVENT,
    pluginId: 'dispatch-rules',
    state: { op: 'get' },
  };

  it('只带 op 的最小状态事件可解析，字段不凭空多出来', () => {
    expect(parseDispatchRulesStateEvent(base)).toEqual({
      type: DISPATCH_RULES_STATE_EVENT,
      pluginId: 'dispatch-rules',
      state: { op: 'get' },
    });
  });

  it('rules / plan / skipped / reasons / error 全部带上时原样保留', () => {
    const event = {
      type: DISPATCH_RULES_STATE_EVENT,
      pluginId: 'dispatch-rules',
      state: {
        op: 'set',
        rules: { members: [] },
        plan: { members: [] },
        skipped: [{ id: 'a', reason: '超时' }],
        reasons: ['成员没响应'],
        error: '写盘失败',
      },
    };
    expect(parseDispatchRulesStateEvent(event)).toEqual(event);
  });

  it('字段值是 undefined 时不写进结果，状态里只留下真实内容', () => {
    const event = {
      type: DISPATCH_RULES_STATE_EVENT,
      pluginId: 'dispatch-rules',
      state: {
        op: 'get',
        rules: undefined,
        plan: undefined,
        skipped: undefined,
        reasons: undefined,
        error: undefined,
      },
    };
    const parsed = parseDispatchRulesStateEvent(event);
    expect(parsed?.state).toEqual({ op: 'get' });
    expect(Object.keys(parsed?.state ?? {})).toEqual(['op']);
  });

  it('type 不对、pluginId 空、state 缺失、op 空都拒', () => {
    expect(parseDispatchRulesStateEvent({ ...base, type: 'dispatch-rules/state2' })).toBeNull();
    expect(
      parseDispatchRulesStateEvent({ ...base, type: DISPATCH_RULES_STATE_EVENT + 'x' }),
    ).toBeNull();
    expect(parseDispatchRulesStateEvent({ ...base, pluginId: '' })).toBeNull();
    expect(parseDispatchRulesStateEvent({ ...base, state: null })).toBeNull();
    expect(parseDispatchRulesStateEvent({ ...base, state: {} })).toBeNull();
    expect(parseDispatchRulesStateEvent({ ...base, state: { op: '' } })).toBeNull();
  });

  it('非对象输入一律拒', () => {
    expect(parseDispatchRulesStateEvent(null)).toBeNull();
    expect(parseDispatchRulesStateEvent(undefined)).toBeNull();
    expect(parseDispatchRulesStateEvent('state')).toBeNull();
    expect(parseDispatchRulesStateEvent([])).toBeNull();
    expect(parseDispatchRulesStateEvent(42)).toBeNull();
  });

  it('rules / plan 必须是对象且不能是数组', () => {
    expect(
      parseDispatchRulesStateEvent({ ...base, state: { op: 'get', rules: {} } }),
    ).not.toBeNull();
    expect(parseDispatchRulesStateEvent({ ...base, state: { op: 'get', rules: [] } })).toBeNull();
    expect(parseDispatchRulesStateEvent({ ...base, state: { op: 'get', rules: 'x' } })).toBeNull();
    expect(parseDispatchRulesStateEvent({ ...base, state: { op: 'get', plan: [] } })).toBeNull();
  });

  it('skipped 逐项要求 id 与 reason 都是非空字符串', () => {
    expect(
      parseDispatchRulesStateEvent({
        ...base,
        state: { op: 'get', skipped: [{ id: 'a', reason: '超时' }] },
      }),
    ).not.toBeNull();
    expect(
      parseDispatchRulesStateEvent({
        ...base,
        state: { op: 'get', skipped: [{ id: 'a' }] },
      }),
    ).toBeNull();
    expect(
      parseDispatchRulesStateEvent({
        ...base,
        state: { op: 'get', skipped: [{ id: 'a', reason: '' }] },
      }),
    ).toBeNull();
    expect(
      parseDispatchRulesStateEvent({
        ...base,
        state: { op: 'get', skipped: ['a'] },
      }),
    ).toBeNull();
  });

  it('reasons 要求全是字符串，error 要求是字符串', () => {
    expect(
      parseDispatchRulesStateEvent({ ...base, state: { op: 'get', reasons: ['a', 'b'] } }),
    ).not.toBeNull();
    expect(
      parseDispatchRulesStateEvent({ ...base, state: { op: 'get', reasons: [1] } }),
    ).toBeNull();
    expect(
      parseDispatchRulesStateEvent({ ...base, state: { op: 'get', error: 'x' } }),
    ).not.toBeNull();
    expect(parseDispatchRulesStateEvent({ ...base, state: { op: 'get', error: 1 } })).toBeNull();
  });
});
