import { describe, expect, it } from 'vitest';
import { createCenter, viewCenter, type CenterTask } from '../../plugins/task-board/center.mjs';

const NOW = 1_700_000_000_000;

/** 造一件任务的快照：状态机要用的字段给全，缺的就按默认，够 viewCenter 展示就行。 */
function record(
  id: string,
  status: CenterTask['status'],
  extra: Partial<CenterTask> = {},
): CenterTask {
  return {
    id,
    parentId: '',
    title: `任务 ${id}`,
    goal: `做完 ${id}`,
    repoPath: '',
    writeScope: [],
    readOnly: false,
    steps: [`改 ${id}`],
    verify: '跑相关单测',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: Number(id.replace('t', '')),
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '功能',
    version: 0,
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
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
    status,
    ...extra,
  };
}

/** 组装成 center-service.view() 的样子：视图 + 事件 + 存档问题。 */
function viewWith(center: ReturnType<typeof createCenter>, events: { at: number }[] = []) {
  return { ...viewCenter(center, NOW), events, storeProblem: '' };
}

type View = ReturnType<typeof viewWith>;
type Handler = (payload: unknown) => void;

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const waitUrl = new URL('../../plugins/dispatch/mcp/wait.mjs', import.meta.url).href;
const { pollTask } = (await import(waitUrl)) as {
  pollTask: (options: Record<string, unknown>) => Promise<unknown>;
};
const { default: applyServer } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

/** 发出去的和回执都从真实的 task-board/state 里看：这一段测的是插件的 emitState 和 centerCommand。 */
interface EmittedState {
  state: {
    center: {
      tasks: { id: string }[];
      events: { at: number }[];
      finishedTotal: number;
      lastResult: Record<string, unknown>;
    };
  };
}

interface ServerHarness {
  handler: Handler;
  states: EmittedState[];
}

/** 起插件，存档里放给定的件和事件；界面上能看到的就只有它发出去的东西。 */
function setupServer(tasks: CenterTask[], events: Record<string, unknown>[] = []): ServerHarness {
  const states: EmittedState[] = [];
  let handler: Handler = () => undefined;
  const ctx = {
    on(event: string, listener: Handler) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'task-board/state') states.push(payload as unknown as EmittedState);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': {
      load: () => ({ meta: null, tasks, skipped: [] }),
      recentEvents: () => events,
      save: () => undefined,
    },
  };
  const resources = {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  };
  void applyServer(ctx, resources);
  return { handler: (payload) => handler(payload), states };
}

/** 发一条任务中心命令，取它自己这次的回执。 */
function lastResultOf(h: ServerHarness): Record<string, unknown> {
  return h.states.at(-1)!.state.center.lastResult;
}
/** 载荷层是 .mjs，测试里显式写一份签名，免得 ESLint 把整条链当 any。 */
interface PayloadApi {
  ACTIVE_EVENT_LIMIT: number;
  buildCenterState: (
    this: void,
    view: View,
    extra?: Record<string, unknown>,
  ) => View & { events: { at: number }[] };
  finishedPageOf: (
    this: void,
    view: View,
    page?: number,
    pageSize?: number,
  ) => { page: number; pageSize: number; total: number; tasks: { id: string }[] };
}
const { ACTIVE_EVENT_LIMIT, buildCenterState, finishedPageOf } = (await import(
  new URL('../../plugins/task-board/state-payload.mjs', import.meta.url).href
)) as unknown as PayloadApi;

describe('任务中心状态只发未结束的件', () => {
  it('载荷只含未结束的件，另带已结束件数；事件只留最近 20 条', () => {
    const events = Array.from({ length: 25 }, (_, index) => ({
      taskId: 't1',
      actor: '调度',
      kind: 'note',
      text: `第 ${index} 条`,
      at: NOW + index,
    }));
    const h = setupServer(
      [
        record('t1', 'open'),
        record('t2', 'claimed'),
        // 验收通过但还没并回去的，界面还要看，算没结束。
        record('t7', 'accepted', { merge: { status: 'pending', error: '', at: NOW } }),
        record('t9', 'accepted', {
          merge: { status: 'merged', error: '', at: NOW },
          finishedAt: NOW + 5,
        }),
        record('t11', 'cancelled', { finishedAt: NOW + 3 }),
      ],
      events,
    );

    const center = h.states.at(-1)!.state.center;
    expect(center.tasks.map((task) => task.id)).toEqual(['t1', 't2', 't7']);
    expect(center.finishedTotal).toBe(2);
    expect(center.events).toHaveLength(20);
    expect(center.events.at(-1)?.at).toBe(NOW + 24);
  });

  it('已结束的件不进状态载荷，翻页命令才拿得到', () => {
    const h = setupServer([
      record('t1', 'open'),
      record('t9', 'accepted', {
        merge: { status: 'merged', error: '', at: NOW },
        finishedAt: NOW + 5,
      }),
    ]);
    expect(h.states.at(-1)!.state.center.tasks.map((task) => task.id)).toEqual(['t1']);
    expect(h.states.at(-1)!.state.center.finishedTotal).toBe(1);
  });
});

describe('已结束件按页取', () => {
  /** 三件已结束的：结束时间新的在前，没有结束时间的按更新时间。 */
  function finishedHarness(): ServerHarness {
    return setupServer([
      record('t30', 'cancelled', { finishedAt: NOW + 10 }),
      record('t31', 'accepted', {
        merge: { status: 'merged', error: '', at: NOW },
        updatedAt: NOW + 20,
      }),
      record('t32', 'accepted', {
        merge: { status: 'merged', error: '', at: NOW },
        finishedAt: NOW + 30,
      }),
      record('t33', 'open'),
    ]);
  }

  interface PageResult {
    page: number;
    pageSize: number;
    total: number;
    tasks: { id: string }[];
  }

  it('第 1、2 页内容和对得上，回执带 requestId、走 task-board/state 同一条路', () => {
    const h = finishedHarness();
    const before = h.states.length;

    h.handler({
      op: 'center',
      action: 'finishedPage',
      requestId: 'r-page-1',
      actor: { role: 'user' },
      input: { page: 1, pageSize: 2 },
    });
    expect(h.states.length).toBe(before + 1);
    const first = lastResultOf(h);
    expect(first).toMatchObject({
      requestId: 'r-page-1',
      action: 'finishedPage',
      ok: true,
      error: '',
    });
    const page1 = first['page'] as PageResult;
    expect(page1.page).toBe(1);
    expect(page1.pageSize).toBe(2);
    expect(page1.total).toBe(3);
    expect(page1.tasks.map((task) => task.id)).toEqual(['t32', 't31']);
    // 已结束的件不进状态载荷。
    expect(h.states.at(-1)!.state.center.tasks.map((task) => task.id)).toEqual(['t33']);

    h.handler({
      op: 'center',
      action: 'finishedPage',
      requestId: 'r-page-2',
      actor: { role: 'user' },
      input: { page: 2, pageSize: 2 },
    });
    const second = lastResultOf(h);
    expect(second).toMatchObject({ requestId: 'r-page-2', action: 'finishedPage', ok: true });
    const page2 = second['page'] as PageResult;
    expect(page2.page).toBe(2);
    expect(page2.tasks.map((task) => task.id)).toEqual(['t30']);
  });

  it('不给页号和页大小时按第 1 页、一页 20 条；越界页返回空', () => {
    const h = finishedHarness();
    h.handler({
      op: 'center',
      action: 'finishedPage',
      requestId: 'r-page-default',
      actor: { role: 'user' },
    });
    const page = lastResultOf(h)['page'] as PageResult;
    expect(page.page).toBe(1);
    expect(page.pageSize).toBe(20);
    expect(page.total).toBe(3);
    expect(page.tasks.map((task) => task.id)).toEqual(['t32', 't31', 't30']);

    h.handler({
      op: 'center',
      action: 'finishedPage',
      requestId: 'r-page-far',
      actor: { role: 'user' },
      input: { page: 9, pageSize: 20 },
    });
    const far = lastResultOf(h);
    expect(far).toMatchObject({ requestId: 'r-page-far', ok: true });
    expect((far['page'] as PageResult).tasks).toEqual([]);
  });
});

describe('按编号取已结束的件', () => {
  /** 两件已结束、一件验收完还没并回去、一件在做的：广播里只有后两件。 */
  function lookupHarness(): ServerHarness {
    return setupServer([
      record('t1', 'open'),
      record('t30', 'cancelled', { finishedAt: NOW + 10 }),
      record('t32', 'accepted', {
        merge: { status: 'merged', error: '', at: NOW },
        finishedAt: NOW + 30,
      }),
      record('t33', 'accepted', { merge: { status: 'pending', error: '', at: NOW } }),
    ]);
  }

  interface LookupTask {
    id: string;
    title: string;
    status: string;
    finishedAt?: number;
  }

  it('给编号只回这几件的全量字段，回执带 requestId、和 finishedPage 同一条路', () => {
    const h = lookupHarness();
    const before = h.states.length;
    h.handler({
      op: 'center',
      action: 'lookup',
      requestId: 'r-lookup-1',
      actor: { role: 'scheduler' },
      input: { taskIds: ['t30'] },
    });
    expect(h.states.length).toBe(before + 1);
    const result = lastResultOf(h);
    // 按编号取时 total 是要了几件，不是整张板的件数；整张板多少件另由 finishedTotal 报。
    expect(result).toMatchObject({
      requestId: 'r-lookup-1',
      action: 'lookup',
      ok: true,
      error: '',
      total: 1,
      finishedTotal: 2,
    });
    const tasks = result['tasks'] as LookupTask[];
    expect(tasks.map((task) => task.id)).toEqual(['t30']);
    // 全量字段：标题、状态、什么时候结束的都在，不是只给编号和状态。
    expect(tasks[0]).toMatchObject({
      title: '任务 t30',
      status: 'cancelled',
      finishedAt: NOW + 10,
    });
  });

  it('不给编号按页回摘要：未结束的在前，已结束的按结束时刻新的在前，只带判断要用的几样', () => {
    const h = lookupHarness();
    h.handler({ op: 'center', action: 'lookup', requestId: 'r-lookup-all' });
    const result = lastResultOf(h);
    const tasks = result['tasks'] as LookupTask[];
    // t32 并完了、t30 作废的按结束时刻新的在前；t33 还没并回去，算没结束排在后面。
    expect(tasks.map((task) => task.id)).toEqual(['t1', 't32', 't30', 't33']);
    expect(result['total']).toBe(4);
    expect(result['finishedTotal']).toBe(2);
    // 摘要档不带正文、交回、验收这些大字段，几千件也不会把回包撑大。
    expect(tasks[0]).not.toHaveProperty('goal');
    expect(tasks[0]).not.toHaveProperty('submission');
    expect(tasks[0]).not.toHaveProperty('review');
  });

  it('lookup 只回到请求方，不进广播：已经结束的件还是不在状态载荷里', () => {
    const h = lookupHarness();
    h.handler({
      op: 'center',
      action: 'lookup',
      requestId: 'r-lookup-quiet',
      input: { taskIds: ['t32'] },
    });
    expect((lastResultOf(h)['tasks'] as LookupTask[]).map((task) => task.id)).toEqual(['t32']);
    // 广播那一份照旧只有未结束的件，条数没变。
    expect(h.states.at(-1)!.state.center.tasks.map((task) => task.id)).toEqual(['t1', 't33']);
    expect(h.states.at(-1)!.state.center.finishedTotal).toBe(2);
  });
});

describe('dispatch_task 派的活验收通过后等交回当场认得出（旧队列那件停在 queued）', () => {
  it('pollTask 和 query_task 一样：广播里只剩旧队列的 queued，按编号去任务中心取已验收的那份', async () => {
    // dispatch_task 那条路两边都记：任务中心里那件已验收并回（不在广播里），旧任务队列同编号那件永远是 queued。
    const h = setupServer([
      record('t1', 'open'),
      record('mcp-1-2', 'accepted', {
        merge: { status: 'merged', error: '', at: NOW },
        finishedAt: NOW + 5,
        submission: {
          at: NOW,
          version: 0,
          summary: '成员做完，提交号 abc1234',
          changedFiles: [],
          commit: 'abc1234',
          branch: '',
          memberId: 'fake-member',
        },
      }),
    ]);
    h.handler({ op: 'queue', taskId: 'mcp-1-2', title: '派出去的活', groupId: 'g1' });
    // sendCommand 走真插件：op state / lookup 都由 task-board 服务端的真动作表答，回包形状照管道。
    const sendCommand = (command: { payload: Record<string, unknown> }) => {
      h.handler(command.payload);
      return Promise.resolve({ states: { 'task-board/state': h.states.at(-1) } });
    };
    const broadcast = h.states.at(-1)!.state as unknown as {
      tasks: { id: string; status: string }[];
      center: { tasks: { id: string }[] };
    };
    expect(broadcast.center.tasks.map((task) => task.id)).toEqual(['t1']);
    expect(broadcast.tasks.find((task) => task.id === 'mcp-1-2')?.status).toBe('queued');
    // 假时钟：每等一拍往后拨 15 秒，改前那样认不出时会一路等到「可能卡住」（15 分钟没动静）才回。
    let clock = NOW + 60_000;
    const result = (await pollTask({
      taskId: 'mcp-1-2',
      timeoutMs: 20 * 60_000,
      everyMs: 15_000,
      quietMs: 15 * 60_000,
      sendCommand,
      sleep: (ms: number) => {
        clock += ms;
        return Promise.resolve();
      },
      now: () => clock,
    })) as { kind: string; status: string; waitedMs: number };
    expect(result.kind).toBe('settled');
    expect(result.status).toBe('accepted');
    // 第一拍就认出来，不白等。
    expect(result.waitedMs).toBe(0);
  });
});

describe('任务中心状态载荷', () => {
  it('状态里只有未结束的件：排队中、进行中、待验收、卡住、待重排、失联都在；取消和并完的收进已结束', () => {
    const center = createCenter({
      tasks: [
        record('t1', 'open'),
        record('t2', 'claimed'),
        record('t3', 'submitted'),
        record('t4', 'stuck'),
        record('t5', 'replan'),
        record('t6', 'lost'),
        // 验收通过但改动还没并回去的，界面还要看并回去的结果，算没结束。
        record('t7', 'accepted', { merge: { status: 'pending', error: '', at: NOW } }),
        record('t8', 'accepted', { merge: { status: 'blocked', error: '有冲突', at: NOW } }),
        // 并完了的、老存档里没有 merge 记录的（不用并）、作废的，算已结束。
        record('t9', 'accepted', { merge: { status: 'merged', error: '', at: NOW } }),
        record('t10', 'accepted'),
        record('t11', 'cancelled'),
      ],
    });
    const state = buildCenterState(viewWith(center));
    const ids = state.tasks.map((task) => task.id);
    expect(ids).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8']);
    expect(ids).not.toContain('t9');
    expect(ids).not.toContain('t10');
    expect(ids).not.toContain('t11');
  });

  it('老存档里没有 claim 字段的件不报错：续租还剩多久按没领算', () => {
    const old = record('t1', 'open');
    delete (old as { claim?: CenterTask['claim'] }).claim;
    const center = createCenter({ tasks: [old, record('t2', 'claimed')] });
    const view = viewCenter(center, NOW);
    expect(view.tasks[0]?.leaseLeftMs).toBe(null);
  });

  it('事件只留最近 20 条，按时间顺序保留最新一段', () => {
    const events = Array.from({ length: 30 }, (_, index) => ({
      taskId: 't1',
      actor: '调度',
      kind: 'note',
      text: `第 ${index} 条`,
      at: NOW + index,
    }));
    const center = createCenter({ tasks: [record('t1', 'open')] });
    const state = buildCenterState(viewWith(center, events));
    expect(state.events).toHaveLength(ACTIVE_EVENT_LIMIT);
    expect(state.events[0]?.at).toBe(NOW + 10);
    expect(state.events.at(-1)?.at).toBe(NOW + 29);
  });

  it('已结束件按页拉：总件数、每一页的条数、越界页返回空', () => {
    const center = createCenter({
      tasks: [
        record('t9', 'accepted', { merge: { status: 'merged', error: '', at: NOW } }),
        record('t10', 'accepted'),
        record('t11', 'cancelled'),
        record('t1', 'open'),
        record('t2', 'claimed'),
      ],
    });
    const view = viewWith(center);
    const page1 = finishedPageOf(view, 1, 2);
    expect(page1.total).toBe(3);
    expect(page1.tasks.map((task) => task.id)).toEqual(['t9', 't10']);
    const page2 = finishedPageOf(view, 2, 2);
    expect(page2.tasks.map((task) => task.id)).toEqual(['t11']);
    expect(finishedPageOf(view, 3, 2).tasks).toEqual([]);
    // 页号从 1 起：给 0 按第 1 页处理，不给页号用默认页大小。
    expect(finishedPageOf(view, 0, 2).tasks.map((task) => task.id)).toEqual(['t9', 't10']);
    expect(finishedPageOf(view, 1).tasks.length).toBeGreaterThan(0);
  });
});

describe('视图一次建好上级索引和状态计数', () => {
  /**
   * 三层：上级 t1，下面 t2（自己还带着下级）和 t3；t2 下面是叶子 t4 和作废的 t5，
   * t4 下面只有一件作废的 t6——作废的下级不算下级，t4 还是叶子。
   */
  function treeCenter() {
    return createCenter({
      tasks: [
        record('t1', 'open'),
        record('t2', 'open', { parentId: 't1' }),
        record('t3', 'claimed', { parentId: 't1' }),
        record('t4', 'open', { parentId: 't2' }),
        record('t5', 'cancelled', { parentId: 't2' }),
        record('t6', 'cancelled', { parentId: 't4' }),
      ],
    });
  }

  it('下级列表、叶子标记、各状态计数逐项对得上', () => {
    const view = viewCenter(treeCenter(), NOW);
    const byId = new Map(view.tasks.map((task) => [task.id, task]));
    expect(view.tasks.map((task) => task.id)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6']);

    // 下级列表：按上级分好，一件不落也不多给。
    expect(byId.get('t1')?.children).toEqual(['t2', 't3']);
    expect(byId.get('t2')?.children).toEqual(['t4', 't5']);
    expect(byId.get('t4')?.children).toEqual(['t6']);
    expect(byId.get('t3')?.children).toEqual([]);
    expect(byId.get('t5')?.children).toEqual([]);
    expect(byId.get('t6')?.children).toEqual([]);

    // 叶子标记：有下级的算分组，挡住它被领；作废的下级不算下级，t4 还是叶子。
    expect(byId.get('t1')).toMatchObject({ blockedKind: 'container', blocked: '有下级，领下级' });
    expect(byId.get('t2')).toMatchObject({ blockedKind: 'container', blocked: '有下级，领下级' });
    expect(byId.get('t4')).toMatchObject({ blockedKind: '', blocked: '' });
    expect(byId.get('t5')).toMatchObject({ blockedKind: '', blocked: '' });

    // 计数一遍数完：8 个状态齐全，各状态件数对，加总等于任务总件数。
    expect(view.counts).toEqual({
      open: 3,
      claimed: 1,
      submitted: 0,
      accepted: 0,
      stuck: 0,
      replan: 0,
      lost: 0,
      cancelled: 2,
    });
  });
});
