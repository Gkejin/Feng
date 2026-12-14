import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { planRequest } from '../../plugins/dispatch/center-wiring.mjs';
import { planDispatch } from '../../plugins/dispatch-rules/plan.mjs';
import { taskCard, type CenterTask } from '../../plugins/task-board/center.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

/** 跟默认规则一样：「方案」标签认「步骤」这个词，方案类的活先给 Claude；没命中就按先后派给 Marvis。 */
const RULES = {
  version: 1,
  members: [
    {
      memberId: 'claude',
      enabled: true,
      tags: [],
      maxConcurrent: 2,
      keepSession: true,
      modelSelectable: false,
    },
    {
      memberId: 'marvis',
      enabled: true,
      tags: [],
      maxConcurrent: 2,
      keepSession: true,
      modelSelectable: false,
    },
  ],
  taskTags: [
    { id: 'plan', name: '方案', keywords: ['方案', '规划', '计划', 'plan', 'roadmap', '步骤'] },
  ],
  assignmentRules: [
    {
      id: 'plan-to-claude',
      when: { tags: ['plan'] },
      prefer: ['claude'],
      exclusive: false,
      enabled: true,
    },
  ],
  proposalRules: [],
  modelRoutes: [],
  defaultMemberOrder: ['marvis'],
};

function makeTask(extra: Partial<CenterTask> = {}): CenterTask {
  return {
    id: 't1',
    parentId: '',
    title: '把 README 里的错字改掉',
    goal: '错字没了',
    repoPath: 'D:/仓库',
    writeScope: ['README.md'],
    readOnly: false,
    steps: ['找错字', '改掉'],
    verify: '人看一眼',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: 0,
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '',
    status: 'open',
    version: 1,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    lastMemberId: '',
    lastSessionId: '',
    submission: null,
    review: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: 0,
    updatedAt: 0,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    ...extra,
  } as CenterTask;
}

describe('任务中心交给派活规则的请求', () => {
  it('打标签只看任务自己写的内容：卡片模板里的「步骤：」不再把每件活都打成「方案」', () => {
    const task = makeTask();
    const card = taskCard(task);
    expect(card).toContain('步骤：');
    // 旧做法：整张卡拿去打标签，模板字样「步骤」误中「方案」，派给了 Claude。
    expect(planDispatch(RULES, { text: card, duty: {} }, {}).memberId).toBe('claude');
    const request = planRequest(card, task, { duty: {} });
    expect(request['tagText']).toBe('把 README 里的错字改掉\n错字没了\n找错字\n改掉');
    expect(request['steps']).toEqual(['找错字', '改掉']);
    expect(request['text']).toBe(card);
    const plan = planDispatch(RULES, request, {});
    expect(plan.tags).not.toContain('plan');
    expect(plan.memberId).toBe('marvis');
  });

  it('任务自己写了「方案」才打成方案；点名、在岗和名额照带', () => {
    const task = makeTask({ title: '出一份重构方案', steps: ['看现状', '写出做法'] });
    const request = planRequest(taskCard(task), task, {
      memberId: 'marvis',
      duty: { claude: true },
      capacities: { marvis: 2 },
    });
    expect(request).toMatchObject({
      memberId: 'marvis',
      duty: { claude: true },
      capacities: { marvis: 2 },
    });
    const { memberId: _pinned, ...free } = request;
    void _pinned;
    expect(planDispatch(RULES, free, {}).tags).toContain('plan');
  });

  it('没给任务（老调用）就照全文打标签', () => {
    expect(planRequest('卡片全文', undefined, { duty: {} })).toEqual({
      text: '卡片全文',
      duty: {},
    });
  });
});

/**
 * 自动派跳过写范围撞车的件：跳过原因要写明被哪件占着、撞的是哪个文件（和派满风 logSkipped、hitOf 一套说法），
 * 同一件同一原因 10 分钟内日志只写一行、状态表照常每轮更新。
 */
describe('自动派跳过写范围撞车的件', () => {
  const CENTER_SCHEDULER = { role: 'scheduler', memberId: 'main-brain' } as const;

  interface SkipRow {
    taskId: string;
    reason: string;
    at: number;
    collideTask?: string;
    collidePath?: string;
  }

  function setup() {
    let clock = 1_000;
    const center = createCenterService({ now: () => clock });
    const logs: string[] = [];
    const recorded: SkipRow[] = [];
    const started: string[] = [];
    const dispatcher = createCenterDispatcher({
      // 一拍起多件的既有断言与错开无关，这里关掉错开。
      staggerMs: 0,
      center: () => center,
      plan: (request: { memberId?: string }) => ({
        memberId: request.memberId ?? 'feng',
        model: 'm-main',
        fallbacks: [],
      }),
      freeSlots: () => 3,
      limitOf: () => 3,
      newSessionId: (memberId: string, taskId: string) =>
        taskId + '-' + memberId + '-' + String(started.length),
      prepareWorkspace: (task: { id: string }) => Promise.resolve({ cwd: 'D:/副本/' + task.id }),
      start: (config: Record<string, unknown>) => started.push(String(config['sessionId'])),
      close: () => undefined,
      prompt: () => undefined,
      collectChanges: () => Promise.resolve({ changedFiles: [] }),
      merge: () => Promise.resolve({ ok: true }),
      headOf: () => Promise.resolve('head-1'),
      snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
      labelOf: (memberId: string) => memberId,
      paused: () => false,
      now: () => clock,
      magpieReachable: () => true,
      recordSkipped: (entry: SkipRow) => recorded.push(entry),
      log: (message: string) => logs.push(message),
    });
    return {
      center,
      dispatcher,
      started,
      logs,
      recorded,
      rows: () => dispatcher.skipped() as SkipRow[],
      advanceClock: (ms: number) => {
        clock += ms;
      },
    };
  }

  function publish(env: ReturnType<typeof setup>, title: string, writeScope: string[]): string {
    const result = env.center.publish(CENTER_SCHEDULER, {
      dispatchNow: true,
      title,
      goal: '能用',
      repoPath: 'D:/仓库',
      writeScope,
      steps: ['改文件'],
      verify: '看结果',
    });
    expect(result.error).toBe('');
    return result.task!.id;
  }

  /** 起来一件占着 src/a.ts，再排一件写 src 的：后一件被前一件的写范围挡住。 */
  function clashSetup(env: ReturnType<typeof setup>) {
    const holder = publish(env, '改甲', ['src/a.ts']);
    const blocked = publish(env, '改乙', ['src']);
    return { holder, blocked };
  }

  function skipLines(env: ReturnType<typeof setup>, taskId: string): string[] {
    return env.logs.filter((line) => line.includes(taskId) && line.includes('没派'));
  }

  it('撞车跳过原因写明被哪件占着、撞的是哪个文件', async () => {
    const env = setup();
    const { holder, blocked } = clashSetup(env);
    await env.dispatcher.tick();
    // 甲起来了占住 src/a.ts；乙撞着它没派成，日志和状态表里都写清撞的是谁、哪个文件。
    expect(env.started).toHaveLength(1);
    expect(skipLines(env, blocked)).toEqual([
      '任务中心：' + blocked + ' 没派，写范围撞（撞 ' + holder + ' 的 src/a.ts）',
    ]);
    expect(env.rows()).toMatchObject([
      { taskId: blocked, reason: 'scope_clash', collideTask: holder, collidePath: 'src/a.ts' },
    ]);
    // 报给派活状态的那份照旧只有任务、原因代码和时刻：停摆计数和状态里的原因代码不跟着详情分家。
    expect(env.recorded).toEqual([{ taskId: blocked, reason: 'scope_clash', at: 1_000 }]);
  });

  it('同件同因 10 分钟内日志只写一行、状态表照常每轮更新，过了 10 分钟再记一行', async () => {
    const env = setup();
    const { blocked } = clashSetup(env);
    await env.dispatcher.tick();
    expect(skipLines(env, blocked)).toHaveLength(1);
    const firstAt = env.rows()[0]!.at;

    // 5 分钟后连着两拍：同一个原因还卡着，日志一行都不再写，状态表按这一轮刷新时刻。
    env.advanceClock(5 * 60_000);
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    expect(skipLines(env, blocked)).toHaveLength(1);
    const rows = env.rows().filter((row) => row.taskId === blocked);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.at).toBeGreaterThan(firstAt);

    // 过了 10 分钟还卡着：新的一行说明确实还是同一个原因。
    env.advanceClock(6 * 60_000);
    await env.dispatcher.tick();
    expect(skipLines(env, blocked)).toHaveLength(2);
    expect(env.rows().filter((row) => row.taskId === blocked)).toHaveLength(1);
  });
});
