import { useMemo } from 'react';
import { createStore, type StoreApi } from '../../host/kit/store';
import { serviceRef, useService, useStore } from '@host';

/**
 * 设置页成员那行「正在干 N 件」：内置派活自己起的会话只是一部分，点名派的、成员自己领的件
 * 只记在任务中心里（状态是在做、领的人是这个成员）。两边取大的那个，和任务中心页、资源总览对得上。
 */

/** 任务中心里一件活，只看算件数要的几项。 */
export interface CenterTaskLike {
  readonly status: string;
  readonly claimMemberId: string;
  /** 只当分组的上级不算一件。 */
  readonly container?: boolean;
}

/** 任务中心里每个成员在做几件：状态是 claimed、有人领着、不是分组上级。 */
export function runningTasksByMember(tasks: readonly CenterTaskLike[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const task of tasks) {
    if (task.status !== 'claimed' || task.claimMemberId === '' || task.container === true) continue;
    counts[task.claimMemberId] = (counts[task.claimMemberId] ?? 0) + 1;
  }
  return counts;
}

/** 会话数和任务中心件数取大的：同一件活两边都记着时不重复算。 */
export function runningCountOf(sessionCount: number, taskCount: number | undefined): number {
  return Math.max(sessionCount, taskCount ?? 0);
}

interface CenterBoardData {
  readonly center: { readonly tasks: readonly CenterTaskLike[] };
}

/** 任务中心插件经这个服务交出整份任务账（底栏用量浮层也读它）；没装、没开时当没有在做的件。 */
const TASK_BOARD = serviceRef<{ readonly store: StoreApi<CenterBoardData> }>('task-board.usage');
const EMPTY_BOARD = createStore<CenterBoardData>(() => ({ center: { tasks: [] } }));

export function useCenterRunningCounts(): Record<string, number> {
  const service = useService(TASK_BOARD);
  const tasks = useStore(service?.store ?? EMPTY_BOARD, (data) => data.center.tasks);
  return useMemo(() => runningTasksByMember(tasks), [tasks]);
}
