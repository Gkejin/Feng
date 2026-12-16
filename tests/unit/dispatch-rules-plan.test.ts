import { describe, expect, it } from 'vitest';

import {
  normalizeRules,
  planDispatch,
  preflightDispatch,
} from '../../plugins/dispatch-rules/plan.mjs';

function makeRules() {
  return normalizeRules({
    taskTags: [
      { id: 'sys-env', name: '系统环境', keywords: ['注册表', 'HKEY', 'PATH'], note: '系统活' },
      { id: 'repair', name: '修复', keywords: ['FIX'], note: '' },
    ],
    members: [
      {
        memberId: 'feng',
        enabled: true,
        strengths: '写代码跑命令',
        tags: ['repo'],
        maxConcurrent: 6,
        defaultModel: 'group/group',
        defaultEffort: 'low',
      },
      {
        memberId: 'marvis',
        enabled: true,
        strengths: '熟悉系统环境',
        tags: ['sys-env'],
        maxConcurrent: 2,
        defaultModel: 'marvis-default',
        defaultEffort: 'medium',
        keepSession: true,
      },
    ],
    assignmentRules: [
      {
        id: 'system-to-marvis',
        when: { tags: ['sys-env'] },
        prefer: ['marvis'],
        exclusive: true,
        enabled: true,
      },
    ],
    modelRoutes: [
      {
        id: 'sys-route',
        when: { tags: ['sys-env'] },
        model: 'route-model',
        effort: 'high',
        fallbacks: ['fallback-1', 'fallback-2'],
        enabled: true,
      },
    ],
    limits: {
      cardMaxChars: 1200,
      stepLimit: 10,
      defaultMinutes: 20,
      maxMinutes: 30,
      totalMaxConcurrent: 4,
    },
    defaultMemberOrder: ['feng', 'marvis'],
  });
}

describe('dispatch-rules/plan 打标签和挑成员', () => {
  it('预检区分排队和不能派，设置页并发上限优先于规则备用值', () => {
    const rules = makeRules();
    const queued = preflightDispatch(
      rules,
      { text: '普通活', memberId: 'feng', capacities: { feng: 2 } },
      { feng: 2 },
    );
    expect(queued.ok).toBe(true);
    expect(queued.plan.queued).toBe(true);
    expect(queued.problems.join('')).toContain('排队');
    const blocked = preflightDispatch(rules, { text: '普通活' }, { feng: 2, marvis: 2 });
    expect(blocked.ok).toBe(false);
    expect(blocked.blockers.join('')).toContain('总并发');
    const none = preflightDispatch(
      rules,
      { text: '普通活', duty: { feng: false, marvis: false } },
      {},
    );
    expect(none.ok).toBe(false);
    expect(none.blockers.join('')).toContain('没有在岗成员');
  });

  it('不在岗的成员即使被点名也不派活', () => {
    const plan = planDispatch(
      makeRules(),
      { text: '普通活', memberId: 'feng', duty: { feng: false } },
      {},
    );
    expect(plan.memberId).toBeNull();
    expect(plan.reasons.join(' ')).toMatch(/不在岗/);
  });

  it('默认选人跳过不在岗的成员', () => {
    const plan = planDispatch(makeRules(), { text: '普通活', duty: { feng: false } }, {});
    expect(plan.memberId).toBe('marvis');
  });

  it('专属规则候选不在岗时不转给别人', () => {
    const plan = planDispatch(makeRules(), { text: '改注册表', duty: { marvis: false } }, {});
    expect(plan.memberId).toBeNull();
    expect(plan.reasons.join(' ')).not.toContain('marvis');
  });

  it('所有成员都不在岗时不派活也不排队', () => {
    const plan = planDispatch(
      makeRules(),
      { text: '普通活', duty: { feng: false, marvis: false } },
      {},
    );
    expect(plan.memberId).toBeNull();
    expect(plan.queued).toBe(false);
    expect(plan.reasons.join(' ')).toMatch(/没有在岗成员/);
  });
  it('卡里提到注册表会自动打上系统环境标签并派给 Marvis', () => {
    const plan = planDispatch(makeRules(), { text: '帮我看看注册表里这一项' }, {});

    expect(plan.tags).toContain('sys-env');
    expect(plan.memberId).toBe('marvis');
    expect(plan.ruleId).toBe('system-to-marvis');
    expect(plan.queued).toBe(false);
  });

  it('关键词不分大小写，同一张卡命中多个标签全都打上', () => {
    const plan = planDispatch(makeRules(), { text: '用 hkey 做一次 FIX' }, {});

    expect(plan.tags).toEqual(expect.arrayContaining(['sys-env', 'repair']));
  });

  it('exclusive 规则的候选都满时排队，不转给别的成员', () => {
    const plan = planDispatch(makeRules(), { text: '改注册表' }, { marvis: 2, feng: 0 });

    expect(plan.memberId).toBe('marvis');
    expect(plan.queued).toBe(true);
    expect(plan.reasons.join(' ')).toMatch(/不转给别的成员/);
  });

  it('调用方点名成员优先于规则', () => {
    const plan = planDispatch(makeRules(), { text: '改注册表', memberId: 'feng' }, {});

    expect(plan.memberId).toBe('feng');
    expect(plan.ruleId).toBeNull();
    expect(plan.queued).toBe(false);
  });

  it('调用方点名不在名单里的成员时不派活', () => {
    const plan = planDispatch(makeRules(), { text: '改注册表', memberId: 'no-such-member' }, {});

    expect(plan.memberId).toBeNull();
    expect(plan.queued).toBe(false);
    expect(plan.reasons.join(' ')).toMatch(/点名的成员不在名单里：no-such-member/);
  });

  it('调用方点名在名单里的成员时照旧派给它', () => {
    const plan = planDispatch(makeRules(), { text: '改注册表', memberId: 'marvis' }, {});

    expect(plan.memberId).toBe('marvis');
    expect(plan.ruleId).toBeNull();
    expect(plan.queued).toBe(false);
  });

  it('调用方点名的成员已停用时也不派活', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'marvis', enabled: false, maxConcurrent: 2 },
        { memberId: 'feng', enabled: true, maxConcurrent: 6 },
      ],
    });
    const plan = planDispatch(rules, { text: '改注册表', memberId: 'marvis' }, {});

    expect(plan.memberId).toBeNull();
    expect(plan.queued).toBe(false);
    expect(plan.reasons.join(' ')).toMatch(/已停用/);
  });
});

describe('dispatch-rules/plan 挑模型', () => {
  it('本次指定的模型优先于路由规则，路由规则优先于成员默认', () => {
    const routed = planDispatch(makeRules(), { text: '改注册表' }, {});
    const requested = planDispatch(makeRules(), { text: '改注册表', model: 'request-model' }, {});
    const fromMember = planDispatch(makeRules(), { text: '普通活', memberId: 'feng' }, {});

    expect(routed.modelSource).toBe('route');
    expect(routed.model).toBe('route-model');
    expect(routed.effort).toBe('high');
    expect(requested.modelSource).toBe('request');
    expect(requested.model).toBe('request-model');
    expect(fromMember.modelSource).toBe('member');
    expect(fromMember.model).toBe('group/group');
    expect(fromMember.effort).toBe('low');
  });

  it('路由规则带备用模型时原样返回', () => {
    const plan = planDispatch(makeRules(), { text: '改注册表' }, {});

    expect(plan.routeId).toBe('sys-route');
    expect(plan.fallbacks).toEqual(['fallback-1', 'fallback-2']);
  });

  it('成员不支持换模型时不加模型和强度，并在理由里写明', () => {
    const rules = normalizeRules({
      members: [
        {
          memberId: 'legacy',
          enabled: true,
          maxConcurrent: 1,
          defaultModel: 'member-model',
          defaultEffort: 'high',
          modelSelectable: false,
        },
      ],
    });
    const plan = planDispatch(
      rules,
      { text: '随便一件活', memberId: 'legacy', model: 'request-model', effort: 'low' },
      {},
    );

    expect(plan.memberId).toBe('legacy');
    expect(plan.model).toBeNull();
    expect(plan.effort).toBeNull();
    expect(plan.modelSource).toBe('none');
    expect(plan.fallbacks).toEqual([]);
    expect(plan.reasons.join(' ')).toMatch(/不支持换模型/);
  });
});

describe('dispatch-rules/plan 归一化', () => {
  it('坏条目被跳过并记下编号和中文原因', () => {
    const rules = normalizeRules({
      taskTags: [null, { name: '没有 id', keywords: ['x'] }, { id: 'good', keywords: ['y'] }],
      members: [{ memberId: '' }, { memberId: 'm', maxConcurrent: 0 }, { memberId: 'ok' }],
      assignmentRules: [{ id: 'bad-rule', when: { tags: 'not array' }, prefer: ['ok'] }],
      modelRoutes: [{ id: 'bad-route' }],
      limits: { cardMaxChars: -1 },
    });

    expect(rules.version).toBe(1);
    expect(rules.taskTags.map((tag) => tag.id)).toEqual(['good']);
    expect(rules.taskTags[0]?.name).toBe('good');
    expect(rules.members.map((member) => member.memberId)).toEqual(['ok']);
    expect(rules.members[0]?.maxConcurrent).toBe(1);
    expect(rules.members[0]?.keepSession).toBe(true);
    expect(rules.assignmentRules).toEqual([]);
    expect(rules.modelRoutes).toEqual([]);
    expect(rules.limits.cardMaxChars).toBe(1200);
    expect(rules.limits.totalMaxConcurrent).toBe(4);
    expect(rules.skipped.length).toBe(7);
    for (const item of rules.skipped) {
      expect(item.id).not.toBe('');
      expect(item.reason).toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it('整份数据不是对象时返回全默认值', () => {
    const rules = normalizeRules('不是对象');

    expect(rules.version).toBe(1);
    expect(rules.taskTags).toEqual([]);
    expect(rules.members).toEqual([]);
    expect(rules.assignmentRules).toEqual([]);
    expect(rules.modelRoutes).toEqual([]);
    expect(rules.limits).toEqual({
      cardMaxChars: 1200,
      stepLimit: 10,
      defaultMinutes: 20,
      maxMinutes: 30,
      totalMaxConcurrent: 4,
    });
    expect(rules.mainSession).toBe('butler');
    expect(rules.skipped).toEqual([]);
  });
});

describe('dispatch-rules/plan 成员分工和主会话', () => {
  it('tier 没写时按成员编号定，写了就照写的', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'claude' },
        { memberId: 'codex' },
        { memberId: 'antigravity' },
        { memberId: 'feng' },
        { memberId: 'marvis' },
        { memberId: 'claude-helper', tier: 'main' },
        { memberId: 'custom-main', tier: 'swarm' },
      ],
    });

    expect(rules.members.map((member) => [member.memberId, member.tier])).toEqual([
      ['claude', 'main'],
      ['codex', 'main'],
      ['antigravity', 'main'],
      ['feng', 'swarm'],
      ['marvis', 'swarm'],
      ['claude-helper', 'main'],
      ['custom-main', 'swarm'],
    ]);
  });

  it('tier 填错时按编号退回默认并记进 skipped', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'claude', tier: '主力' },
        { memberId: 'feng', tier: 42 },
      ],
    });

    expect(rules.members.map((member) => member.tier)).toEqual(['main', 'swarm']);
    expect(rules.skipped.map((entry) => entry.id)).toEqual(['claude', 'feng']);
  });

  it('allowSameVendorSubSessions 默认 false，蜂群成员忽略这一项', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'claude' },
        { memberId: 'codex', allowSameVendorSubSessions: true },
        { memberId: 'feng', allowSameVendorSubSessions: true },
      ],
    });

    expect(rules.members[0]?.allowSameVendorSubSessions).toBe(false);
    expect(rules.members[1]?.allowSameVendorSubSessions).toBe(true);
    expect(rules.members[2]?.allowSameVendorSubSessions).toBe(false);
  });

  it('派活方案带出所派成员的开关，主力开着才为 true', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'claude', tier: 'main', allowSameVendorSubSessions: true },
        { memberId: 'codex', tier: 'main' },
        { memberId: 'feng', tier: 'swarm', allowSameVendorSubSessions: true },
      ],
      defaultMemberOrder: ['claude', 'codex', 'feng'],
    });

    expect(planDispatch(rules, { text: '普通活', memberId: 'claude' }, {})).toMatchObject({
      memberId: 'claude',
      allowSameVendorSubSessions: true,
    });
    expect(planDispatch(rules, { text: '普通活', memberId: 'codex' }, {})).toMatchObject({
      memberId: 'codex',
      allowSameVendorSubSessions: false,
    });
    expect(planDispatch(rules, { text: '普通活', memberId: 'feng' }, {})).toMatchObject({
      memberId: 'feng',
      allowSameVendorSubSessions: false,
    });
    expect(
      planDispatch(
        rules,
        { text: '普通活', duty: { claude: false, codex: false, feng: false } },
        {},
      ),
    ).toMatchObject({ memberId: null, allowSameVendorSubSessions: false });
  });

  it('mainSession 指向成员或 butler 时照用，没写时默认 butler', () => {
    const byMember = normalizeRules({
      members: [{ memberId: 'claude' }],
      mainSession: 'claude',
    });
    const butler = normalizeRules({ members: [], mainSession: 'butler' });
    const missing = normalizeRules({ members: [{ memberId: 'claude' }] });
    const nonRecord = normalizeRules('旧存档');

    expect(byMember.mainSession).toBe('claude');
    expect(butler.mainSession).toBe('butler');
    expect(missing.mainSession).toBe('butler');
    expect(nonRecord.mainSession).toBe('butler');
    expect(byMember.skipped).toEqual([]);
    expect(butler.skipped).toEqual([]);
    expect(missing.skipped).toEqual([]);
    expect(nonRecord.skipped).toEqual([]);
  });

  it('mainSession 填错退回默认并记进 skipped', () => {
    const rules = normalizeRules({
      members: [{ memberId: 'claude' }],
      mainSession: 'no-such-member',
    });

    expect(rules.mainSession).toBe('butler');
    expect(rules.skipped).toHaveLength(1);
    expect(rules.skipped[0]?.id).toBe('mainSession');
    expect(rules.skipped[0]?.reason).toMatch(/butler/);
  });

  it('旧存档没有新字段时照默认补齐、不报错', () => {
    const rules = normalizeRules({
      members: [{ memberId: 'marvis', maxConcurrent: 2 }],
      limits: { totalMaxConcurrent: 4 },
    });

    expect(rules.members[0]?.tier).toBe('swarm');
    expect(rules.members[0]?.allowSameVendorSubSessions).toBe(false);
    expect(rules.mainSession).toBe('butler');
    expect(rules.skipped).toEqual([]);
  });

  it('标签命中的主力被关掉时落到主会话成员，并写明原因', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'feng', tier: 'swarm' },
        { memberId: 'marvis', tier: 'swarm' },
        { memberId: 'claude', tier: 'main', enabled: false },
      ],
      assignmentRules: [
        { id: 'frontend-to-claude', when: { tags: ['frontend'] }, prefer: ['claude'] },
      ],
      defaultMemberOrder: ['feng', 'marvis', 'claude'],
      mainSession: 'marvis',
    });

    const plan = planDispatch(rules, { text: '改前端', tags: ['frontend'] }, {});

    expect(plan.memberId).toBe('marvis');
    expect(plan.queued).toBe(false);
    expect(plan.reasons.join(' ')).toContain('claude 没装，归主会话里的 marvis');
  });

  it('标签命中的主力不在成员里时落到主会话成员，并写明原因', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'feng', tier: 'swarm' },
        { memberId: 'marvis', tier: 'swarm' },
      ],
      assignmentRules: [
        { id: 'frontend-to-claude', when: { tags: ['frontend'] }, prefer: ['claude'] },
      ],
      defaultMemberOrder: ['feng', 'marvis'],
      mainSession: 'marvis',
    });

    const plan = planDispatch(rules, { text: '改前端', tags: ['frontend'] }, {});

    expect(plan.memberId).toBe('marvis');
    expect(plan.queued).toBe(false);
    expect(plan.reasons.join(' ')).toContain('claude 没装，归主会话里的 marvis');
  });

  it('mainSession 是 butler 时，不可用的主力落到当管家的风', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'feng', tier: 'swarm' },
        { memberId: 'codex', tier: 'main', enabled: false },
      ],
      assignmentRules: [{ id: 'backend-to-codex', when: { tags: ['backend'] }, prefer: ['codex'] }],
      defaultMemberOrder: ['feng', 'codex'],
      mainSession: 'butler',
    });

    const plan = planDispatch(rules, { text: '改后端', tags: ['backend'] }, {});

    expect(plan.memberId).toBe('feng');
    expect(plan.queued).toBe(false);
    expect(plan.reasons.join(' ')).toContain('codex 没装，归主会话里的 风');
  });

  it('标签命中蜂群成员时照旧派给蜂群，不落到主会话', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'feng', tier: 'swarm' },
        { memberId: 'marvis', tier: 'swarm' },
      ],
      assignmentRules: [
        { id: 'system-to-marvis', when: { tags: ['sys-env'] }, prefer: ['marvis'] },
      ],
      defaultMemberOrder: ['feng', 'marvis'],
      mainSession: 'feng',
    });

    const plan = planDispatch(rules, { text: '改注册表', tags: ['sys-env'] }, {});

    expect(plan.memberId).toBe('marvis');
    expect(plan.reasons.join(' ')).not.toContain('归主会话');
  });
});

describe('dispatch-rules/plan 蜂群卡重量', () => {
  function weightRules() {
    return normalizeRules({
      members: [
        { memberId: 'feng', tier: 'swarm', enabled: true, maxConcurrent: 6 },
        { memberId: 'claude', tier: 'main', enabled: true, maxConcurrent: 6 },
      ],
      defaultMemberOrder: ['feng', 'claude'],
      limits: {
        cardMaxChars: 20,
        stepLimit: 2,
        defaultMinutes: 20,
        maxMinutes: 30,
        totalMaxConcurrent: 4,
      },
    });
  }

  it('蜂群卡超字数时拦下并写明实际值和上限', () => {
    const checked = preflightDispatch(
      weightRules(),
      { text: '一'.repeat(21), memberId: 'feng' },
      {},
    );

    expect(checked.ok).toBe(false);
    expect(checked.blockers).toContain('活太重，拆成几轮再派：卡片字数 21 超过上限 20');
  });

  it('蜂群卡超步骤时拦下并写明实际值和上限', () => {
    const checked = preflightDispatch(
      weightRules(),
      { text: '轻活', steps: ['一', '二', '三'], memberId: 'feng' },
      {},
    );

    expect(checked.ok).toBe(false);
    expect(checked.blockers).toContain('活太重，拆成几轮再派：步骤数 3 超过上限 2');
  });

  it('蜂群卡超时长时拦下并写明实际值和上限', () => {
    const checked = preflightDispatch(
      weightRules(),
      { text: '轻活', estimateMinutes: 31, memberId: 'feng' },
      {},
    );

    expect(checked.ok).toBe(false);
    expect(checked.blockers).toContain('活太重，拆成几轮再派：预计分钟数 31 超过上限 30');
  });

  it('同样超三项的卡派给主力时不按蜂群上限拦', () => {
    const request = {
      text: '一'.repeat(21),
      steps: ['一', '二', '三'],
      estimateMinutes: 31,
      memberId: 'claude',
    };
    const checked = preflightDispatch(weightRules(), request, {});

    expect(checked.plan.memberId).toBe('claude');
    expect(checked.blockers).toEqual([]);
    expect(checked.ok).toBe(true);
  });

  it('没超上限的蜂群卡照常放行', () => {
    const checked = preflightDispatch(
      weightRules(),
      { text: '轻活', steps: ['一', '二'], estimateMinutes: 30, memberId: 'feng' },
      {},
    );

    expect(checked.blockers).toEqual([]);
    expect(checked.ok).toBe(true);
  });
});

describe('dispatch-rules/plan 方案出稿规则', () => {
  function proposalRules(overrides: Record<string, unknown> = {}) {
    return normalizeRules({
      members: [
        { memberId: 'antigravity', tier: 'main' },
        { memberId: 'claude', tier: 'main' },
        { memberId: 'codex', tier: 'main' },
        { memberId: 'feng', tier: 'swarm' },
      ],
      defaultMemberOrder: ['claude', 'antigravity', 'codex', 'feng'],
      mainSession: 'codex',
      proposalRules: [
        {
          id: 'proposal',
          when: { tags: ['plan'] },
          drafters: ['antigravity', 'claude'],
          integrator: 'claude',
          enabled: true,
          ...overrides,
        },
      ],
    });
  }

  it('开着时交出 proposal、两家 drafters 和 integrator', () => {
    const plan = planDispatch(proposalRules(), { tags: ['plan'] }, {});

    expect(plan).toMatchObject({
      mode: 'proposal',
      memberId: 'claude',
      drafters: ['antigravity', 'claude'],
      integrator: 'claude',
      ruleId: 'proposal',
    });
    expect(plan.reasons.join(' ')).toContain('antigravity、claude 各出一份');
  });

  it('关着时照普通派活，返回 single', () => {
    const plan = planDispatch(proposalRules({ enabled: false }), { tags: ['plan'] }, {});

    expect(plan.mode).toBe('single');
    expect(plan.memberId).toBe('claude');
    expect(plan.drafters).toBeUndefined();
    expect(plan.integrator).toBeUndefined();
  });

  it('一家没装就退回普通派活并写明原因', () => {
    const rules = proposalRules();
    rules.members = rules.members.filter((member) => member.memberId !== 'antigravity');
    const plan = planDispatch(
      {
        ...rules,
        members: [
          { memberId: 'claude', tier: 'main', enabled: true },
          { memberId: 'codex', tier: 'main', enabled: true },
          { memberId: 'feng', tier: 'swarm', enabled: true },
        ],
        proposalRules: [
          {
            id: 'proposal',
            when: { tags: ['plan'] },
            drafters: ['antigravity', 'claude'],
            integrator: 'claude',
            enabled: true,
          },
        ],
      },
      { tags: ['plan'] },
      {},
    );

    expect(plan.mode).toBe('single');
    expect(plan.memberId).toBe('claude');
    expect(plan.reasons.join(' ')).toContain('只剩 1 家可用出稿成员（claude），退回普通派活');
  });

  it('一家被关掉也会退回普通派活', () => {
    const rules = proposalRules();
    const antigravity = rules.members.find((member) => member.memberId === 'antigravity');
    if (antigravity) antigravity.enabled = false;
    const plan = planDispatch(rules, { tags: ['plan'] }, {});

    expect(plan.mode).toBe('single');
    expect(plan.reasons.join(' ')).toContain('antigravity 已关掉');
    expect(plan.reasons.join(' ')).toContain('退回普通派活');
  });

  it('drafters 过滤蜂群成员，蜂群 integrator 退回主力主会话', () => {
    const rules = proposalRules({
      drafters: ['feng', 'antigravity', 'claude'],
      integrator: 'feng',
    });

    expect(rules.proposalRules[0]?.drafters).toEqual(['antigravity', 'claude']);
    expect(rules.proposalRules[0]?.integrator).toBe('codex');
  });

  it('主会话不是主力时 integrator 退回第一个 drafter', () => {
    const rules = normalizeRules({
      members: [
        { memberId: 'antigravity', tier: 'main' },
        { memberId: 'claude', tier: 'main' },
        { memberId: 'feng', tier: 'swarm' },
      ],
      mainSession: 'feng',
      proposalRules: [
        {
          id: 'proposal',
          when: { tags: ['plan'] },
          drafters: ['antigravity', 'claude'],
          integrator: 'feng',
        },
      ],
    });

    expect(rules.proposalRules[0]?.integrator).toBe('antigravity');
  });

  it('坏条目跳过并记入 skipped', () => {
    const rules = normalizeRules({
      members: [{ memberId: 'claude', tier: 'main' }],
      proposalRules: [
        null,
        { id: 'bad-when', when: 'plan', drafters: ['claude'] },
        { id: 'bad-drafters', when: { tags: ['plan'] }, drafters: 'claude' },
        { id: 'swarm-only', when: { tags: ['plan'] }, drafters: ['feng'] },
      ],
    });

    expect(rules.proposalRules).toEqual([]);
    expect(rules.skipped.map((entry) => entry.id)).toEqual([
      '方案出稿规则[1]',
      'bad-when',
      'bad-drafters',
      'swarm-only',
    ]);
  });
});
