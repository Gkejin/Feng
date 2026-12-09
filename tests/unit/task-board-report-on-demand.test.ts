import { describe, expect, it } from 'vitest';

/** .mjs 源码在测试里显式写签名，免得 ESLint 把整条链当 any。 */
interface StatRow {
  name: string;
  tasks: number;
  accepted: number;
}
interface ReportStats {
  byMember: StatRow[];
  byType: StatRow[];
}
interface TaskDiary {
  date: string;
  filename: string;
  text: string;
}
interface TaskReportsLike {
  stats: ReportStats;
  handoff: string;
  changes: string;
  diary: TaskDiary;
}
interface Receipt {
  requestId: string;
  action: string;
  ok: boolean;
  error: string;
  kind?: string;
  report?: unknown;
  delivered?: boolean;
}
interface StatePayload {
  state: {
    reports: Record<string, unknown>;
    center: { lastResult: Receipt; results: Record<string, Receipt> };
  };
}
interface CenterView {
  view(): { tasks: Record<string, unknown>[] };
}
interface ReportApi {
  buildTaskReports: (
    this: void,
    center: { tasks: Record<string, unknown>[] },
    now?: number,
  ) => TaskReportsLike;
}

const { buildTaskReports } = (await import(
  new URL('../../plugins/task-board/report.mjs', import.meta.url).href
)) as unknown as ReportApi;
const { default: applyServer } = (await import(
  new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href
)) as { default: (ctx: unknown, resources: unknown) => unknown };

const NOW = 1_700_000_000_000;

/** 造一件已通过的完整任务，报告各字段都能取到；segmentStartedAt 留空让执行时长稳定可比。 */
function task(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    parentId: '',
    title: '任务 ' + id,
    goal: '做完 ' + id,
    repoPath: '',
    writeScope: [],
    readOnly: false,
    steps: [],
    verify: '',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: Number(id.slice(1)),
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '开发',
    version: 0,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    lastMemberId: 'feng',
    lastSessionId: 's1',
    status: 'accepted',
    submission: { summary: '交回说明 ' + id, changedFiles: ['src/' + id + '.ts'], artifacts: [] },
    review: { note: '通过' },
    stuckReason: '',
    cancelReason: '',
    createdAt: NOW,
    updatedAt: NOW,
    finishedAt: NOW,
    segmentStartedAt: null,
    activeMs: 60_000,
    usage: {
      input: 100,
      contextSize: 0,
      cost: 0.2,
      currency: 'CNY',
      tokenReported: true,
      costReported: true,
      estimated: false,
    },
    ...extra,
  };
}

const TASKS = [task('t1'), task('t2', { title: '任务 t2 完工改动', taskType: '文档' })];

/** 起插件：store 里放固定的件，state 事件全记下，center 服务工作副本暴露出来给全文对比。 */
function setupServer() {
  const states: StatePayload[] = [];
  let handler: (payload: unknown) => void = () => undefined;
  let exposed: CenterView | null = null;
  const ctx = {
    on(event: string, listener: (payload: unknown) => void) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: unknown) {
      if (event === 'task-board/state') states.push(payload as StatePayload);
    },
    effect(fn: () => void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': {
      load: () => ({ meta: null, tasks: TASKS, skipped: [] }),
      recentEvents: () => [],
      save: () => undefined,
    },
  };
  const resources = {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
    provide: (name: string, service: unknown) => {
      if (name === 'center') exposed = service as CenterView;
      return () => undefined;
    },
  };
  void applyServer(ctx, resources);
  return {
    states,
    command: (payload: unknown) => handler(payload),
    view: () => (exposed as unknown as CenterView).view(),
  };
}

/** 全文里只有「生成时间」行随调用时刻变，归一掉它再整串比。 */
function normalize(report: unknown): unknown {
  return typeof report === 'string' ? report.replace(/生成时间：[^\n]*/g, '生成时间：X') : report;
}

describe('任务中心报告全文按需取', () => {
  it('状态载荷的 reports 只留 stats，三份全文不再随每次广播发出', () => {
    const h = setupServer();
    const reports = h.states.at(-1)!.state.reports;
    expect(Object.keys(reports)).toEqual(['stats']);
    expect('handoff' in reports).toBe(false);
    expect('changes' in reports).toBe(false);
    expect('diary' in reports).toBe(false);
    const stats = reports['stats'] as ReportStats;
    expect(stats.byMember.find((row) => row.name === 'feng')).toMatchObject({
      tasks: 2,
      accepted: 2,
    });
  });

  it('report 命令按 kind 现算全文，和 buildTaskReports 对应字段一致', () => {
    const h = setupServer();
    const full = buildTaskReports(h.view());
    for (const kind of ['handoff', 'changes', 'diary'] as const) {
      const requestId = 'r-' + kind;
      h.command({
        op: 'center',
        action: 'report',
        requestId,
        actor: { role: 'user' },
        input: { kind },
      });
      const receipt = h.states.at(-1)!.state.center.lastResult;
      expect(receipt).toMatchObject({
        requestId,
        action: 'report',
        ok: true,
        error: '',
        kind,
      });
      // 回执里带回的正是这份全文，不是空壳，也不是别的 kind 的内容。
      expect(normalize(receipt.report)).toEqual(normalize(full[kind]));
    }
  });

  it('三种 kind 互不串台：汇总含全部任务，改动清单只收完工的', () => {
    const h = setupServer();
    h.command({
      op: 'center',
      action: 'report',
      requestId: 'h',
      actor: {},
      input: { kind: 'handoff' },
    });
    const handoff = h.states.at(-1)!.state.center.lastResult.report as string;
    h.command({
      op: 'center',
      action: 'report',
      requestId: 'c',
      actor: {},
      input: { kind: 'changes' },
    });
    const changes = h.states.at(-1)!.state.center.lastResult.report as string;
    h.command({
      op: 'center',
      action: 'report',
      requestId: 'd',
      actor: {},
      input: { kind: 'diary' },
    });
    const diary = h.states.at(-1)!.state.center.lastResult.report as TaskDiary;
    expect(handoff).toContain('# 全部任务汇总');
    expect(handoff).toContain('任务 t1');
    expect(changes).toContain('# 完工改动清单');
    expect(changes).toContain('交回说明 t1');
    expect(diary.filename).toMatch(/^风-日记-\d{4}-\d{2}-\d{2}\.md$/);
  });

  it('未知的 kind 不回全文并明确报错，回执带 requestId', () => {
    const h = setupServer();
    h.command({
      op: 'center',
      action: 'report',
      requestId: 'r-bad',
      actor: {},
      input: { kind: 'nope' },
    });
    const receipt = h.states.at(-1)!.state.center.lastResult;
    expect(receipt).toMatchObject({ requestId: 'r-bad', action: 'report', ok: false });
    expect(receipt.error).toContain('kind');
    expect('report' in receipt).toBe(false);
  });

  it('report 全文只在回执发出那一次状态里，之后的广播只留回执不带全文', () => {
    const h = setupServer();
    const before = JSON.stringify(h.states.at(-1)!.state).length;
    h.command({
      op: 'center',
      action: 'report',
      requestId: 'once',
      actor: {},
      input: { kind: 'handoff' },
    });
    const first = h.states.at(-1)!;
    const full = first.state.center.lastResult.report as string;
    expect(full).toContain('# 全部任务汇总');
    expect(first.state.center.results['once']!.report).toBe(full);
    const withFull = JSON.stringify(first.state).length;

    // 再触发一次状态广播：同一条回执还在，但全文已经不在 lastResult 和 results 槽里。
    h.command({ op: 'state' });
    const next = h.states.at(-1)!;
    const receipt = next.state.center.results['once']!;
    expect(receipt).toMatchObject({
      requestId: 'once',
      action: 'report',
      ok: true,
      kind: 'handoff',
      delivered: true,
    });
    expect('report' in receipt).toBe(false);
    const last = next.state.center.lastResult;
    expect(last).toMatchObject({
      requestId: 'once',
      action: 'report',
      ok: true,
      kind: 'handoff',
      delivered: true,
    });
    expect('report' in last).toBe(false);

    // 长度回到导出前的量级：省下的正是那份全文，只多出一条十几字节的回执。
    const after = JSON.stringify(next.state).length;
    expect(withFull - after).toBeGreaterThanOrEqual(full.length);
    expect(after).toBeLessThan(before + 300);
  });

  it('并发按 requestId 各取回自己的回执', () => {
    const h = setupServer();
    h.command({
      op: 'center',
      action: 'report',
      requestId: 'a',
      actor: {},
      input: { kind: 'handoff' },
    });
    h.command({
      op: 'center',
      action: 'report',
      requestId: 'b',
      actor: {},
      input: { kind: 'changes' },
    });
    const results = h.states.at(-1)!.state.center.results;
    expect(results['a']).toMatchObject({ requestId: 'a', kind: 'handoff', ok: true });
    expect(results['b']).toMatchObject({ requestId: 'b', kind: 'changes', ok: true });
  });
});
