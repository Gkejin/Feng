import { describe, expect, it } from 'vitest';
import { createCenter, viewCenter } from '../../plugins/task-board/center.mjs';
import * as payloadModule from '../../plugins/task-board/state-payload.mjs';

const NOW = 1_700_000_000_000;

/** 造一件任务的快照：状态机要用的字段给全，缺的就按默认，够 viewCenter 展示就行。 */
function record(id: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `任务 ${id}`,
    status,
    order: Number(id.replace('t', '')),
    createdAt: NOW,
    parentId: '',
    container: false,
    pinnedMember: '',
    dependsOn: [],
    writeScope: [],
    repoPath: '',
    readOnly: false,
    claim: null,
    ...extra,
  };
}

/** 组装成 center-service.view() 的样子：视图 + 事件 + 存档问题。 */
function viewWith(center: ReturnType<typeof createCenter>, events: unknown[] = []) {
  return { ...viewCenter(center, NOW), events, storeProblem: '' };
}

type View = ReturnType<typeof viewWith>;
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
const { ACTIVE_EVENT_LIMIT, buildCenterState, finishedPageOf } =
  payloadModule as unknown as PayloadApi;

describe('任务中心状态载荷', () => {
  it('状态里只有未结束的件：待接手、进行中、待验收、遇到问题、待重排、无响应都在；取消和并完的收进已结束', () => {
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
    const center = createCenter({
      tasks: [{ ...record('t1', 'open'), claim: undefined }, record('t2', 'claimed')],
    });
    const view = viewCenter(center, NOW);
    expect(view.tasks[0].leaseLeftMs).toBe(null);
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
    expect(state.events[0].at).toBe(NOW + 10);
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
