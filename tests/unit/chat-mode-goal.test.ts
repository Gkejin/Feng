import { describe, expect, it } from 'vitest';
import {
  GOAL_END_TEXT,
  GOAL_ERROR_TEXT,
  GOAL_MAX_ROUNDS_SETTING_KEY,
  nextGoalStep,
  normalizeGoalMaxRounds,
  parseGoalVerdict,
  PLAN_APPROVED_PROMPT,
  PLAN_PREAMBLE,
  type GoalState,
} from '@feng/contracts';
import { createGroupState } from '../../plugins/groups/state.mjs';
import {
  modeEntries,
  planStepsFromText,
  restoreMode,
  setSessionMode,
} from '../../plugins/groups/session-mode.mjs';

/**
 * G8 会话模式：目标模式一轮轮自动推进、到轮数或达成就停；计划模式先交计划卡，
 * 批了替你回「按计划做」，要改把意见发回成员；模式和进度落盘读回。问答卡见 question-card-contract.test.ts。
 */
type Payload = Record<string, unknown>;

function goal(extra: Partial<GoalState> = {}): GoalState {
  return {
    objective: '修好测试',
    maxRounds: 3,
    rounds: 1,
    status: 'running',
    startedAt: 1,
    ...extra,
  };
}

describe('目标判定和下一步', () => {
  it('只看最后几行里最后出现的标记；没写算 unknown', () => {
    expect(parseGoalVerdict('做了一半\n[继续]')).toBe('continue');
    expect(parseGoalVerdict('[继续]\n都好了\n[目标已达成]')).toBe('achieved');
    expect(parseGoalVerdict('缺账号\n[需要你决定]')).toBe('blocked');
    expect(parseGoalVerdict('什么也没写')).toBe('unknown');
  });

  it('达成、卡住就停；到最大轮数停在 exhausted；没写标记也占一轮', () => {
    expect(nextGoalStep(goal(), 'achieved')).toEqual({ action: 'stop', status: 'achieved' });
    expect(nextGoalStep(goal(), 'blocked')).toEqual({ action: 'stop', status: 'blocked' });
    expect(nextGoalStep(goal({ rounds: 3 }), 'continue')).toEqual({
      action: 'stop',
      status: 'exhausted',
    });
    const step = nextGoalStep(goal(), 'unknown');
    expect(step).toMatchObject({ action: 'continue', rounds: 2 });
  });

  it('最大轮数收进 1 到 100；认不出用设置的默认', () => {
    expect(normalizeGoalMaxRounds(0)).toBe(1);
    expect(normalizeGoalMaxRounds(500)).toBe(100);
    expect(normalizeGoalMaxRounds('x', 7)).toBe(7);
    expect(normalizeGoalMaxRounds(undefined)).toBe(20);
  });
});

describe('模式落盘和从回话认计划', () => {
  it('从回话里认分步：数字和横杠开头的行', () => {
    expect(planStepsFromText('思路如下\n1. 读代码\n2、改测试\n- 跑一遍\n结尾')).toEqual([
      '读代码',
      '改测试',
      '跑一遍',
    ]);
  });

  it('模式和目标进度存进 extras，读回时在推进的目标记成停下', () => {
    const state = createGroupState();
    state.sessions.push({
      id: 's1',
      groupId: 'g1',
      title: '对话',
      titleSource: 'renamed',
      archived: false,
      createdAt: 1,
      updatedAt: 1,
    });
    setSessionMode(state, 's1', { mode: 'goal', objective: '修好测试', maxRounds: 5 }, {});
    const entries = modeEntries(state);
    expect(entries).toHaveLength(1);
    const restored = { id: 's1' } as Payload;
    restoreMode(restored as never, JSON.parse(JSON.stringify(entries[0]?.[1])));
    expect(restored['mode']).toBe('goal');
    expect(restored['goal']).toMatchObject({
      objective: '修好测试',
      maxRounds: 5,
      status: 'stopped',
    });
    // 普通模式不存；认不出的模式不改会话。
    expect(setSessionMode(state, 's1', { mode: 'weird' }, {})).toBeNull();
    setSessionMode(state, 's1', { mode: 'normal' }, {});
    expect(modeEntries(state)).toEqual([]);
  });
});

async function startGroups(values: Payload = {}) {
  const listeners = new Map<string, Set<(payload: Payload) => unknown>>();
  const sent: { event: string; payload: Payload }[] = [];
  const services: Record<string, unknown> = {
    'settings:service': { all: () => ({ values }) },
  };
  const ctx = {
    ...services,
    reflect: {
      get(name: string) {
        if (name in services) return services[name];
        throw new Error(`no service ${name}`);
      },
    },
    on(event: string, listener: (payload: Payload) => unknown) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => void set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      sent.push({ event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) void listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const plugin = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
    default: (context: unknown, resources: Record<string, unknown>) => Promise<unknown>;
  };
  await plugin.default(ctx, {});
  ctx.emit('member-registry/state', { members: [{ id: 'feng', label: '风' }] });
  const lastState = () =>
    sent.filter((entry) => entry.event === 'groups/state').at(-1)?.payload['state'] as
      { sessions: Payload[]; timeline?: Payload[] } | undefined;
  const prompts = () =>
    sent
      .filter((entry) => entry.event === 'acp/command' && entry.payload['op'] === 'prompt')
      .map((entry) => entry.payload);
  const timeline = (sessionId: string) =>
    sent
      .filter(
        (entry) => entry.event === 'groups/timeline' && entry.payload['sessionId'] === sessionId,
      )
      .flatMap((entry): Payload[] =>
        Array.isArray(entry.payload['items']) ? (entry.payload['items'] as Payload[]) : [],
      );
  return {
    sent,
    prompts,
    timeline,
    command(payload: Payload): void {
      ctx.emit('groups/command', payload);
    },
    emit(event: string, payload: Payload): void {
      ctx.emit(event, payload);
    },
    session(id: string): Payload | undefined {
      return lastState()?.sessions.find((item) => item['id'] === id);
    },
    /** 成员回完最近那一句：先报一段话（可带计划），再报完成。 */
    reply(text: string, options: { plan?: string[]; reason?: string } = {}): void {
      const prompt = prompts().at(-1) ?? {};
      const base = {
        memberId: prompt['memberId'],
        sessionId: prompt['sessionId'],
        conversationId: prompt['conversationId'],
        round: Number(prompt['afterRound']) + 1,
      };
      if (options.plan !== undefined) {
        ctx.emit('member/update', {
          ...base,
          kind: 'plan',
          text: JSON.stringify({ entries: options.plan.map((content) => ({ content })) }),
        });
      }
      ctx.emit('member/update', { ...base, text });
      ctx.emit('member/attention', {
        ...base,
        reason: options.reason ?? 'completed',
        title: options.reason === 'aborted' ? '已停止' : '成员已完成',
        body: '',
        taskComplete: options.reason !== 'aborted',
      });
    },
  };
}

describe('目标模式接在群服务上', () => {
  it('第一句带目标说明；成员写「继续」就自动接着发，到最大轮数停下并留一句', async () => {
    const h = await startGroups({ [GOAL_MAX_ROUNDS_SETTING_KEY]: 2 });
    h.command({ op: 'newSession', id: 'g1' });
    h.command({ op: 'setSessionMode', sessionId: 'g1', mode: 'goal' });
    h.command({ op: 'send', sessionId: 'g1', text: '把单测修绿' });
    expect(String(h.prompts().at(-1)?.['text'])).toContain('【目标模式】目标：把单测修绿');
    expect(h.session('g1')?.['goal']).toMatchObject({ rounds: 1, maxRounds: 2, status: 'running' });

    h.reply('改了一处\n[继续]');
    expect(h.prompts()).toHaveLength(2);
    expect(String(h.prompts().at(-1)?.['text'])).toContain('第 2 轮');
    const auto = h.timeline('g1').filter((item) => isAuto(item, 'goal'));
    expect(auto).toHaveLength(1);

    h.reply('又改了一处\n[继续]');
    expect(h.prompts()).toHaveLength(2);
    expect(h.session('g1')?.['goal']).toMatchObject({ status: 'exhausted', rounds: 2 });
    expect(h.timeline('g1').some((item) => item['text'] === GOAL_END_TEXT.exhausted)).toBe(true);
  });

  it('成员写达成就停；你点停止就停，不再自动发；成员出错停在要你定', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'g1' });
    h.command({ op: 'setSessionMode', sessionId: 'g1', mode: 'goal', objective: '写完文档' });
    h.command({ op: 'send', sessionId: 'g1', text: '开始' });
    expect(String(h.prompts().at(-1)?.['text'])).toContain('目标：写完文档');
    h.reply('写完了\n[目标已达成]');
    expect(h.session('g1')?.['goal']).toMatchObject({ status: 'achieved' });
    expect(h.prompts()).toHaveLength(1);

    h.command({ op: 'newSession', id: 'g2' });
    h.command({ op: 'setSessionMode', sessionId: 'g2', mode: 'goal' });
    h.command({ op: 'send', sessionId: 'g2', text: '一直做下去' });
    h.reply('做了一点', { reason: 'aborted' });
    expect(h.session('g2')?.['goal']).toMatchObject({ status: 'stopped' });
    expect(h.prompts().filter((prompt) => prompt['conversationId'] === 'g2')).toHaveLength(1);

    h.command({ op: 'newSession', id: 'g3' });
    h.command({ op: 'setSessionMode', sessionId: 'g3', mode: 'goal' });
    h.command({ op: 'send', sessionId: 'g3', text: '做' });
    const prompt = h.prompts().at(-1) ?? {};
    h.emit('member/attention', {
      memberId: prompt['memberId'],
      sessionId: prompt['sessionId'],
      conversationId: 'g3',
      round: 1,
      reason: 'aborted',
      title: '成员出错了',
      body: 'boom',
    });
    expect(h.session('g3')?.['goal']).toMatchObject({ status: 'blocked' });
    expect(h.timeline('g3').some((item) => item['text'] === GOAL_ERROR_TEXT)).toBe(true);
  });
});

describe('计划模式接在群服务上', () => {
  it('发话带计划说明；回完把计划交给审批的计划卡；批了替你回按计划做', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'p1' });
    h.command({ op: 'setSessionMode', sessionId: 'p1', mode: 'plan' });
    h.command({ op: 'send', sessionId: 'p1', text: '重构登录' });
    expect(String(h.prompts().at(-1)?.['text']).startsWith(PLAN_PREAMBLE)).toBe(true);

    h.reply('思路：先拆后合', { plan: ['读现有代码', '拆出校验', '补测试'] });
    const plan = h.sent.find(
      (entry) => entry.event === 'approvals/command' && entry.payload['op'] === 'plan',
    )?.payload;
    expect(plan).toMatchObject({
      taskId: 'p1',
      memberId: 'feng',
      steps: ['读现有代码', '拆出校验', '补测试'],
    });
    expect(h.session('p1')?.['planCard']).toMatchObject({ id: plan?.['id'] });
    expect(h.prompts()).toHaveLength(1);

    h.emit('approvals/decision', {
      approvalId: plan?.['id'],
      memberId: '',
      sessionId: plan?.['sessionId'],
      allowed: true,
      reason: '按此执行',
    });
    expect(h.prompts()).toHaveLength(2);
    expect(h.prompts().at(-1)?.['text']).toBe(PLAN_APPROVED_PROMPT);
    expect(h.session('p1')?.['planCard']).toBeUndefined();
    // 批了以后做的这一轮不再交卡。
    h.reply('做完了');
    expect(
      h.sent.filter(
        (entry) => entry.event === 'approvals/command' && entry.payload['op'] === 'plan',
      ),
    ).toHaveLength(1);
  });

  it('要改：意见发回成员，下一轮回完再交一张计划卡；成员没报计划就从回话认分步', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'p1' });
    h.command({ op: 'setSessionMode', sessionId: 'p1', mode: 'plan' });
    h.command({ op: 'send', sessionId: 'p1', text: '改首页' });
    h.reply('1. 改标题\n2. 换配色');
    const plans = () =>
      h.sent
        .filter((entry) => entry.event === 'approvals/command' && entry.payload['op'] === 'plan')
        .map((entry) => entry.payload);
    expect(plans()[0]?.['steps']).toEqual(['改标题', '换配色']);
    h.emit('approvals/decision', {
      approvalId: plans()[0]?.['id'],
      memberId: '',
      allowed: false,
      reason: '配色别动',
    });
    expect(String(h.prompts().at(-1)?.['text'])).toContain('计划要改，先别动手：配色别动');
    h.reply('1. 只改标题');
    expect(plans()).toHaveLength(2);
    expect(plans()[1]?.['steps']).toEqual(['只改标题']);
  });

  it('不做了：不叫成员重拆、不发话，计划卡收走；下一句话照计划模式再拆', async () => {
    const h = await startGroups();
    h.command({ op: 'newSession', id: 'p1' });
    h.command({ op: 'setSessionMode', sessionId: 'p1', mode: 'plan' });
    h.command({ op: 'send', sessionId: 'p1', text: '改首页' });
    h.reply('1. 改标题');
    const plan = h.sent.find(
      (entry) => entry.event === 'approvals/command' && entry.payload['op'] === 'plan',
    )?.payload;
    h.emit('approvals/decision', {
      approvalId: plan?.['id'],
      memberId: '',
      allowed: false,
      dropped: true,
      reason: '',
    });
    expect(h.prompts()).toHaveLength(1);
    expect(h.session('p1')?.['planCard']).toBeUndefined();
    expect(h.session('p1')?.['planPending']).not.toBe(true);
    h.command({ op: 'send', sessionId: 'p1', text: '换个做法' });
    expect(String(h.prompts().at(-1)?.['text']).startsWith(PLAN_PREAMBLE)).toBe(true);
  });
});

function isAuto(item: Payload, source: string): boolean {
  const detail = item['detail'];
  return typeof detail === 'object' && detail !== null && (detail as Payload)['auto'] === source;
}
