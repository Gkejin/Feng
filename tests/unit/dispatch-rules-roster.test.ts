import { describe, expect, it } from 'vitest';

const planUrl = new URL('../../plugins/dispatch-rules/plan.mjs', import.meta.url).href;
const serverUrl = new URL('../../plugins/dispatch-rules/server/index.mjs', import.meta.url).href;
const { normalizeRules, planDispatch, preflightDispatch } = (await import(planUrl)) as {
  normalizeRules: (data: unknown, roster?: unknown) => Rules;
  planDispatch: (rules: unknown, request: unknown, running: unknown, roster?: unknown) => Plan;
  preflightDispatch: (
    rules: unknown,
    request: unknown,
    running: unknown,
    roster?: unknown,
  ) => { plan: Plan };
};
const { default: applyDispatchRules } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

interface Member {
  memberId: string;
  tier: string;
  enabled: boolean;
  maxConcurrent: number;
  strengths: string;
  tags: string[];
}

interface Rules {
  members: Member[];
  defaultMemberOrder: string[];
  chatDefaultTarget: string;
  skipped: { id: string; reason: string }[];
}

interface Plan {
  memberId: string | null;
  queued: boolean;
  reasons: string[];
}

interface StoreRow {
  version: number;
  data: unknown;
}

const BASE_RULES = {
  members: [{ memberId: 'feng', enabled: true, maxConcurrent: 6 }],
  defaultMemberOrder: ['feng'],
};
const ROSTER = { members: { 'antigravity-claude': 3 }, removed: [], stamp: 'roster-1' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function makeHarness() {
  const listeners = new Map<string, ((payload: Record<string, unknown>) => void)[]>();
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const row: { current: StoreRow | null } = { current: null };
  let provided: Record<string, unknown> | null = null;
  const store = {
    get: () => (row.current === null ? null : { ...row.current }),
    set: (record: StoreRow) => {
      row.current = JSON.parse(JSON.stringify(record)) as StoreRow;
    },
  };
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) handler(payload);
    },
    on(event: string, handler: (payload: Record<string, unknown>) => void) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    'dispatch-rules:store': store,
  };
  const resources = {
    provide(name: string, value: unknown) {
      expect(name).toBe('service');
      provided = isRecord(value) ? value : null;
      return { dispose: () => undefined };
    },
  };
  await applyDispatchRules(ctx, resources);
  if (provided === null) throw new Error('插件没有提供派活规则服务');
  const service = provided as {
    get(): Rules;
    set(data: unknown): Rules;
    plan(request: unknown, running: unknown): Plan;
    preflight(request: unknown, running: unknown): { plan: Plan; ok: boolean };
  };
  return {
    events,
    row,
    service,
    command(op: string, payload: Record<string, unknown> = {}) {
      for (const handler of [...(listeners.get('dispatch-rules/command') ?? [])]) {
        handler({ op, ...payload });
      }
    },
  };
}

function lastState(harness: Awaited<ReturnType<typeof makeHarness>>): Record<string, unknown> {
  for (let index = harness.events.length - 1; index >= 0; index -= 1) {
    const state = harness.events[index]?.payload['state'];
    if (isRecord(state)) return state;
  }
  throw new Error('没有收到派活规则状态');
}

describe('分工规则收外壳名册', () => {
  it('名册里在、规则里没配的帮手点名能派到', () => {
    const plan = planDispatch(BASE_RULES, { memberId: 'antigravity-claude' }, {}, ROSTER);
    expect(plan.memberId).toBe('antigravity-claude');
    expect(plan.reasons.join(' ')).not.toMatch(/不在名单里/);

    const preflight = preflightDispatch(BASE_RULES, { memberId: 'antigravity-claude' }, {}, ROSTER);
    expect(preflight.plan.memberId).toBe('antigravity-claude');
  });

  it('没点名时前面的成员满了能轮到名册里的帮手', () => {
    const plan = planDispatch(BASE_RULES, {}, { feng: 6 }, ROSTER);
    expect(plan.memberId).toBe('antigravity-claude');
    expect(plan.queued).toBe(false);
  });

  it('get 的名单里有补进来的帮手，tier、开关和上限按名额补', async () => {
    const harness = await makeHarness();
    harness.command('roster', ROSTER);

    const member = harness.service
      .get()
      .members.find((item) => item.memberId === 'antigravity-claude');
    expect(member).toMatchObject({
      tier: 'swarm',
      enabled: true,
      maxConcurrent: 3,
      strengths: '',
      tags: [],
    });
    expect(harness.service.get().members.find((item) => item.memberId === 'feng')).toMatchObject({
      maxConcurrent: 6,
    });
    expect(lastState(harness)['rosterStamp']).toBe('roster-1');
  });

  it('名额上限为空时补出来的上限是 1', () => {
    const rules = normalizeRules(BASE_RULES, {
      members: { 'antigravity-claude': null },
      removed: [],
      stamp: 'r2',
    });
    expect(
      rules.members.find((item) => item.memberId === 'antigravity-claude')?.maxConcurrent,
    ).toBe(1);
  });

  it('chatDefaultTarget 选名册里的帮手，存了不被退回风', async () => {
    const harness = await makeHarness();
    harness.command('roster', ROSTER);
    harness.service.set({
      members: BASE_RULES.members,
      chatDefaultTarget: 'antigravity-claude',
    });

    const rules = harness.service.get();
    expect(rules.chatDefaultTarget).toBe('antigravity-claude');
    expect(rules.skipped.some((item) => item.id === 'chatDefaultTarget')).toBe(false);
    const stored = harness.row.current?.data;
    expect(isRecord(stored) && stored['chatDefaultTarget']).toBe('antigravity-claude');
    expect(
      isRecord(stored) && Array.isArray(stored['members'])
        ? stored['members'].some(
            (item) => isRecord(item) && item['memberId'] === 'antigravity-claude',
          )
        : true,
    ).toBe(false);
  });

  it('移出辅助蜂群的编号不派也不进名单，规则库里存着也一样', async () => {
    const harness = await makeHarness();
    harness.command('roster', { members: {}, removed: ['codex'], stamp: 'r3' });
    harness.service.set({
      members: [{ memberId: 'codex', enabled: true, maxConcurrent: 2 }],
      defaultMemberOrder: ['codex'],
    });

    expect(harness.service.get().members.map((item) => item.memberId)).not.toContain('codex');
    expect(harness.service.get().defaultMemberOrder).not.toContain('codex');
    expect(harness.service.plan({ memberId: 'codex' }, {}).memberId).toBeNull();
    const stored = harness.row.current?.data;
    expect(
      isRecord(stored) && Array.isArray(stored['members'])
        ? stored['members'].some((item) => isRecord(item) && item['memberId'] === 'codex')
        : false,
    ).toBe(true);
  });

  it('没收到名册时派活结果和现在一样', () => {
    const plain = planDispatch(BASE_RULES, { text: '改注册表' }, { feng: 1 });
    const noRoster = planDispatch(BASE_RULES, { text: '改注册表' }, { feng: 1 }, null);
    expect(noRoster).toEqual(plain);
    expect(
      planDispatch(BASE_RULES, { memberId: 'antigravity-claude' }, {}, null).memberId,
    ).toBeNull();
  });
});
