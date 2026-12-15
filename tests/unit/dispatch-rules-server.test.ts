import { describe, expect, it } from 'vitest';

const serverUrl = new URL('../../plugins/dispatch-rules/server/index.mjs', import.meta.url).href;
const { default: applyDispatchRules, defaultDispatchRules } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
  defaultDispatchRules: () => Record<string, unknown>;
};

const COMMAND_EVENT = 'dispatch-rules/command';
const STATE_EVENT = 'dispatch-rules/state';
const STORE_SERVICE = 'dispatch-rules:store';

type Listener = (payload: Record<string, unknown>) => void;

interface HarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

interface FakeStore {
  row: { version: number; data: unknown } | null;
  service: {
    get(): { version: number; data: unknown } | null;
    set(record: { version: number; data: unknown }): void;
  };
}

interface Harness {
  events: HarnessEvent[];
  service: {
    get(): Record<string, unknown>;
    set(data: unknown): Record<string, unknown>;
    plan(request: unknown, running: unknown): Record<string, unknown>;
  };
  command(op: string, payload?: Record<string, unknown>): void;
  dispose: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeStore(seed?: { version: number; data: unknown }): FakeStore {
  const fake: FakeStore = {
    row: seed === undefined ? null : { ...seed },
    service: {
      get: () => (fake.row === null ? null : { ...fake.row }),
      set: (record) => {
        fake.row = { version: record.version, data: JSON.parse(JSON.stringify(record.data)) };
      },
    },
  };
  return fake;
}

async function makeHarness(store?: FakeStore): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  let provided: Record<string, unknown> | null = null;

  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) {
        handler(payload);
      }
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
  };
  if (store !== undefined) {
    ctx[STORE_SERVICE] = store.service;
  }
  const resources = {
    provide(name: string, value: unknown) {
      expect(name).toBe('service');
      provided = isRecord(value) ? value : null;
      return { dispose: () => undefined };
    },
  };

  const dispose = await applyDispatchRules(ctx, resources);
  if (provided === null) {
    throw new Error('插件没有提供派活规则服务');
  }
  const service = provided as Harness['service'];
  return {
    events,
    service,
    command(op, payload = {}) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        handler({ op, ...payload });
      }
    },
    dispose,
  };
}

function lastState(harness: Harness): Record<string, unknown> {
  for (let index = harness.events.length - 1; index >= 0; index -= 1) {
    const event = harness.events[index];
    if (event?.event === STATE_EVENT) {
      const state = event.payload['state'];
      return isRecord(state) ? state : {};
    }
  }
  throw new Error('没有收到派活规则状态事件');
}

describe('dispatch-rules/server 存档与命令', () => {
  it('默认不自动挑 Marvis：卡里写「改系统注册表」也派给风，点名才给 Marvis', async () => {
    const harness = await makeHarness(makeStore());

    const rules = harness.service.get();
    const plan = harness.service.plan({ text: '改系统注册表里这一项' }, {});

    expect(plan['memberId']).toBe('feng');
    expect(plan['queued']).toBe(false);
    expect(plan['ruleId']).toBeNull();
    expect(plan['tags']).toEqual(['sys-env']);
    expect(rules['defaultMemberOrder']).toEqual(['feng']);
    const named = harness.service.plan({ text: '改系统注册表里这一项', memberId: 'marvis' }, {});
    expect(named['memberId']).toBe('marvis');
    // 风满额时排队等，不转给 Marvis。
    expect(harness.service.plan({ text: '改一个文件' }, { feng: 99 })['memberId']).not.toBe(
      'marvis',
    );
    expect(rules['mainSession']).toBe('butler');
    expect(rules['limits']).toEqual({
      cardMaxChars: 1200,
      stepLimit: 10,
      defaultMinutes: 20,
      maxMinutes: 30,
      totalMaxConcurrent: 8,
    });
  });

  it('默认规则补齐三家主力、十个任务标签和新的并发上限', async () => {
    const harness = await makeHarness(makeStore());
    const rules = harness.service.get();
    const members = rules['members'] as Record<string, unknown>[];
    const taskTags = rules['taskTags'] as Record<string, unknown>[];
    const mainMembers = members.filter((member) => member['tier'] === 'main');

    expect(mainMembers).toHaveLength(3);
    expect(mainMembers.map((member) => member['memberId'])).toEqual(
      expect.arrayContaining(['codex', 'claude', 'antigravity']),
    );
    expect(members.find((member) => member['memberId'] === 'codex')).toMatchObject({
      tier: 'main',
      strengths: '管安全、审计和后端。',
    });
    expect(members.find((member) => member['memberId'] === 'claude')).toMatchObject({
      tier: 'main',
      strengths: '管审美、创意、前端代码、方案规划和任务调度。',
    });
    expect(members.find((member) => member['memberId'] === 'antigravity')).toMatchObject({
      tier: 'main',
      strengths: '管文案，也做创意、方案规划和调研。',
    });

    const roleTagIds = [
      'security',
      'audit',
      'backend',
      'frontend',
      'aesthetics',
      'creative',
      'plan',
      'scheduling',
      'copywriting',
      'research',
      'deep-research',
    ];
    for (const id of roleTagIds) {
      const tag = taskTags.find((item) => item['id'] === id);
      expect(tag, '缺少任务标签 ' + id).toBeDefined();
      const keywords = (tag?.['keywords'] ?? []) as string[];
      expect(keywords.length).toBeGreaterThanOrEqual(4);
      expect(keywords.some((keyword) => /[\u4e00-\u9fff]/.test(keyword))).toBe(true);
      expect(keywords.some((keyword) => /^[a-z0-9 -]+$/i.test(keyword))).toBe(true);
    }

    expect(members.find((member) => member['memberId'] === 'feng')).toMatchObject({
      tier: 'swarm',
      maxConcurrent: 6,
    });
    expect(rules['limits']).toMatchObject({ totalMaxConcurrent: 8 });
    expect(rules['mainSession']).toBe('butler');
  });

  it('默认带上关闭的方案出稿规则，未开启时照普通派活', async () => {
    const harness = await makeHarness(makeStore());
    const rules = harness.service.get();
    const plan = harness.service.plan({ tags: ['plan'] }, {});

    expect(rules['proposalRules']).toEqual([
      {
        id: 'plan-antigravity-claude',
        when: { tags: ['plan'] },
        drafters: ['antigravity', 'claude'],
        integrator: 'claude',
        enabled: false,
      },
    ]);
    expect(plan['mode']).toBe('single');
    expect(plan['memberId']).toBe('claude');
  });

  it('旧存档没有方案规则时按默认补上，仍然关闭', async () => {
    const data = defaultDispatchRules();
    delete data['proposalRules'];
    const harness = await makeHarness(makeStore({ version: 1, data }));
    const rules = harness.service.get();
    const plan = harness.service.plan({ tags: ['plan'] }, {});

    expect(rules['proposalRules']).toMatchObject([
      {
        id: 'plan-antigravity-claude',
        drafters: ['antigravity', 'claude'],
        integrator: 'claude',
        enabled: false,
      },
    ]);
    expect(plan['mode']).toBe('single');
  });

  it('十一个标签按职责派：普通调研给风，YouTube 和论文这类给 Antigravity', async () => {
    const harness = await makeHarness(makeStore());
    const cases = [
      ['security', 'codex'],
      ['audit', 'codex'],
      ['backend', 'codex'],
      ['frontend', 'claude'],
      ['aesthetics', 'claude'],
      ['scheduling', 'claude'],
      ['creative', 'claude'],
      ['plan', 'claude'],
      ['copywriting', 'antigravity'],
      ['research', 'feng'],
      ['deep-research', 'antigravity'],
    ] as const;

    for (const [tagId, expectedMemberId] of cases) {
      const plan = harness.service.plan({ tags: [tagId] }, {});
      expect(plan['memberId'], '标签 ' + tagId).toBe(expectedMemberId);
    }
  });

  it('改成员注册表插件不该打系统环境标签', async () => {
    const harness = await makeHarness(makeStore());
    const plan = harness.service.plan(
      { text: '改一下成员注册表插件 plugins/member-registry 的启动参数' },
      {},
    );

    expect(plan['tags']).toEqual([]);
    expect(plan['ruleId']).toBeNull();
  });

  it('把 node 加进系统环境变量 PATH 上该打系统环境标签', async () => {
    const harness = await makeHarness(makeStore());
    const plan = harness.service.plan(
      { text: '把 node 加进系统环境变量 PATH 上，方便全局调用' },
      {},
    );

    expect(plan['tags']).toContain('sys-env');
    expect(plan['memberId']).toBe('feng');
  });

  it('用 where.exe 查 node 装在哪该打系统环境标签', async () => {
    const harness = await makeHarness(makeStore());
    const plan = harness.service.plan({ text: '用 where.exe 查 node 装在哪' }, {});

    expect(plan['tags']).toContain('sys-env');
    expect(plan['memberId']).toBe('feng');
  });

  it('set 存进存档，重启插件后规则还在', async () => {
    const store = makeStore();
    const first = await makeHarness(store);
    const data = {
      members: [{ memberId: 'feng', enabled: true, maxConcurrent: 6 }],
      defaultMemberOrder: ['feng'],
    };

    first.command('set', { data });

    expect(lastState(first)['op']).toBe('set');
    expect(store.row).not.toBeNull();

    const restarted = await makeHarness(store);
    const rules = restarted.service.get();
    expect(rules['defaultMemberOrder']).toEqual(['feng']);
    expect(rules['members']).toMatchObject([{ memberId: 'feng', maxConcurrent: 6 }]);
  });

  it('坏条目被跳过，set 后的状态里带回原因', async () => {
    const harness = await makeHarness(makeStore());

    harness.command('set', {
      data: {
        taskTags: [null, { name: '没有编号' }, { id: 'good', keywords: ['y'] }],
        members: [{ memberId: '' }, { memberId: 'ok' }],
        assignmentRules: [{ id: 'bad-rule', when: { tags: 'not array' } }],
        modelRoutes: [{ id: 'bad-route' }],
      },
    });

    const state = lastState(harness);
    const skipped = state['skipped'];
    const reasons = state['reasons'];
    expect(Array.isArray(skipped)).toBe(true);
    expect((skipped as unknown[]).length).toBeGreaterThan(0);
    expect(Array.isArray(reasons)).toBe(true);
    expect((reasons as string[]).join(' ')).toMatch(/[\u4e00-\u9fff]/);
    expect(harness.service.get()['members']).toMatchObject([{ memberId: 'ok' }]);
  });
});
