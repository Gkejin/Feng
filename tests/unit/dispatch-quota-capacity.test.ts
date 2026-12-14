import { describe, expect, it } from 'vitest';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';
import { preflightDispatch, type DispatchRequest } from '../../plugins/dispatch-rules/plan.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import { clockText } from '../../plugins/dispatch/concurrency.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const noop = () => undefined;
const PLENTY_BYTES = 8 * 1024 ** 3;

interface SkipEntry {
  taskId: string;
  reason: string;
  at: number;
  code?: string;
  detail?: string;
  quotaResetAt?: number;
}

/** 两个主力成员，谁都没命中专属规则：按默认先后挑有空位的。 */
const RULES = {
  version: 1 as const,
  members: [
    {
      memberId: 'a',
      tier: 'main',
      enabled: true,
      strengths: '',
      tags: [],
      maxConcurrent: 1,
      allowSameVendorSubSessions: false,
      defaultModel: null,
      defaultEffort: null,
      keepSession: true,
      modelSelectable: false,
    },
    {
      memberId: 'b',
      tier: 'main',
      enabled: true,
      strengths: '',
      tags: [],
      maxConcurrent: 1,
      allowSameVendorSubSessions: false,
      defaultModel: null,
      defaultEffort: null,
      keepSession: true,
      modelSelectable: false,
    },
  ],
  taskTags: [],
  assignmentRules: [],
  proposalRules: [],
  modelRoutes: [],
  limits: {
    cardMaxChars: 4000,
    stepLimit: 20,
    defaultMinutes: 30,
    maxMinutes: 120,
    totalMaxConcurrent: 8,
  },
  defaultMemberOrder: ['a', 'b'],
  mainSession: 'butler',
  skipped: [],
};

function setup() {
  let clock = 1_000;
  const center = createCenterService({ now: () => clock });
  /** 窗口记录：exhausted 按 clock 现算，拨过重置时刻就自动不算用完。 */
  const windows = new Map<string, { resetAt: number; exhaustedAt: number }>();
  const handlers: Record<string, ((payload: unknown) => void) | undefined> = {};
  const started: string[] = [];
  const skipped: SkipEntry[] = [];
  const dispatcher = wireCenterDispatcher({
    ctx: {
      'task-board:center': center,
      on: (event: string, handler: (payload: unknown) => void) => {
        handlers[event] = handler;
        return () => {
          delete handlers[event];
        };
      },
    },
    resources: {},
    startAndPrompt: (config: Record<string, unknown>) => {
      started.push(String(config['memberId']));
    },
    emitAcp: noop,
    emitWorktree: noop,
    promptCheckpoint: noop,
    dispatchRulesService: () => ({
      get: () => RULES,
      preflight: (request: unknown, running: unknown) =>
        preflightDispatch(RULES, request as DispatchRequest, running as Record<string, unknown>),
    }),
    runningCountsByMember: () => ({}),
    limitOf: (memberId: string) => (memberId === 'a' || memberId === 'b' ? 1 : 2),
    duty: () => ({}),
    resting: () => false,
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    // 额度窗口视图：测试里没有登录信息，currentAccount 落 unknown 那行。
    quotaView: () =>
      Object.fromEntries(
        [...windows].map(([id, row]) => [
          id,
          {
            unknown: {
              five_hour: {
                resetAt: row.resetAt,
                exhaustedAt: row.exhaustedAt,
                exhausted: clock < row.resetAt,
                source: 'auto_error',
                observedAt: row.exhaustedAt,
                remainingPercent: 0,
              },
            },
          },
        ]),
      ),
    currentAccount: () => null,
    freemem: () => PLENTY_BYTES,
    log: noop,
    recordSkipped: (entry: SkipEntry) => skipped.push(entry),
  });

  /** 体检报某个成员额度有问题；resetAt 写进去时排队原因要带得上。 */
  const reportQuota = (rows: { id: string; resetAt?: number }[]) => {
    const handler = handlers['health/report'];
    expect(handler).toBeTypeOf('function');
    handler?.({
      report: {
        rows: rows.map(({ id, resetAt }) => ({
          id,
          checks: [
            { name: 'quota', status: '有问题', ...(resetAt === undefined ? {} : { resetAt }) },
          ],
        })),
      },
    });
  };

  const publish = (title: string) => {
    const result = center.publish(scheduler, {
      dispatchNow: true,
      title,
      goal: '能照常派下去',
      repoPath: '',
      writeScope: [],
      readOnly: true,
      steps: ['看一眼现状'],
      verify: '看一眼结果',
    });
    expect(result.error).toBe('');
    return result.task!.id;
  };

  /** 把成员那一档记成耗尽，重置时刻还没到就挡派。 */
  const exhaustWindow = (rows: { id: string; resetAt: number }[]) => {
    for (const { id, resetAt } of rows) windows.set(id, { resetAt, exhaustedAt: clock });
  };
  /** 把时钟拨到某个时刻：过了重置时刻，视图里 exhausted 自动为假。 */
  const advanceTo = (value: number) => {
    clock = value;
  };

  return { center, dispatcher, publish, reportQuota, exhaustWindow, advanceTo, started, skipped };
}

describe('任务中心派活照成员额度收名额', () => {
  it('一个成员额度用完：不点名的活跳过它，只派给另一个', async () => {
    const env = setup();
    env.reportQuota([{ id: 'a' }]);
    env.publish('改甲');

    await env.dispatcher.tick();

    expect(env.started).toEqual(['b']);
    expect(env.dispatcher.skipped()).toEqual([]);
  });

  it('两个成员额度都用完：不起会话，排队原因写额度并带上重置时刻', async () => {
    const env = setup();
    const resetAt = new Date(2026, 11, 5, 10, 30).getTime();
    env.reportQuota([
      { id: 'a', resetAt },
      { id: 'b', resetAt },
    ]);
    const taskId = env.publish('改乙');

    await env.dispatcher.tick();

    expect(env.started).toEqual([]);
    const raw = env.dispatcher.skipped();
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({
      taskId,
      reason: '额度用完',
      code: 'no_member',
      quotaResetAt: resetAt,
    });
    expect(String(raw[0]?.detail)).toContain('额度用完');
    expect(env.skipped[0]).toEqual(raw[0]);
  });

  it('额度窗口记着用完：容量记 0，不点名的活跳过它，只派给另一个', async () => {
    const env = setup();
    const resetAt = Date.now() + 60_000;
    env.exhaustWindow([{ id: 'a', resetAt }]);

    env.publish('改丙');

    await env.dispatcher.tick();

    expect(env.started).toEqual(['b']);
    expect(env.dispatcher.skipped()).toEqual([]);
  });

  it('两个成员窗口都用完：不起会话，排队原因带最早的重置时刻', async () => {
    const env = setup();
    const resetA = Date.now() + 60_000;
    const resetB = Date.now() + 120_000;
    env.exhaustWindow([
      { id: 'a', resetAt: resetA },
      { id: 'b', resetAt: resetB },
    ]);
    const taskId = env.publish('改丁');

    await env.dispatcher.tick();

    expect(env.started).toEqual([]);
    const raw = env.dispatcher.skipped();
    expect(raw).toHaveLength(1);
    expect(raw[0]).toMatchObject({
      taskId,
      reason: '额度用完',
      code: 'no_member',
      quotaResetAt: resetA,
    });
    expect(String(raw[0]?.detail)).toContain(clockText(resetA));
  });

  it('过了重置时刻：窗口不再挡，照常派给原成员', async () => {
    const resetAt = Date.now() + 1_000;
    const before = setup();
    before.exhaustWindow([{ id: 'a', resetAt }]);
    before.publish('改戊-未到点');

    await before.dispatcher.tick();

    expect(before.started).toEqual(['b']);

    const after = setup();
    after.exhaustWindow([{ id: 'a', resetAt }]);
    after.advanceTo(resetAt + 1);
    after.publish('改戊-已过点');

    await after.dispatcher.tick();

    expect(after.started).toEqual(['a']);
  });
});
