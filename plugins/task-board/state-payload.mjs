/** 任务中心发给界面的状态载荷：只带未结束的件和最近 20 条事件；已结束的件按页拉。
 * 插件后端（server/index.mjs 的 emitState）在这里组装；状态机本身的 viewCenter 保持全量，
 * 日记、导出、资料包这些要用整份的地方不受影响。
 */
import { isFinishedTask } from './center.mjs';

/** 状态里只带最近多少条事件：响应的主要开销在事件表，心跳这类高频动作不把它撑大。 */
export const ACTIVE_EVENT_LIMIT = 20;
/** 已结束件一页多少条。 */
export const FINISHED_PAGE_SIZE = 20;

/** 从整份视图里挑未结束的件。 */
export function activeTasksOf(view) {
  return Array.isArray(view?.tasks) ? view.tasks.filter((task) => !isFinishedTask(task)) : [];
}

/** 从整份视图里挑已结束的件，按结束时刻新的在前排好再按页切。返回 { page, pageSize, total, tasks }。 */
export function finishedPageOf(view, page = 1, pageSize = FINISHED_PAGE_SIZE) {
  const tasks = (Array.isArray(view?.tasks) ? view.tasks.filter(isFinishedTask) : []).sort(
    (a, b) => (b.finishedAt || b.updatedAt) - (a.finishedAt || a.updatedAt),
  );
  const size = Math.max(1, Math.floor(pageSize) || FINISHED_PAGE_SIZE);
  const index = Math.max(0, Math.floor(page) - 1);
  return {
    page: index + 1,
    pageSize: size,
    total: tasks.length,
    tasks: tasks.slice(index * size, index * size + size),
  };
}

/** 组装随 task-board/state 发出去的中心部分：tasks 只带未结束的件、events 只留最近一批。 */
export function buildCenterState(view, extra = {}) {
  const events = Array.isArray(view?.events) ? view.events.slice(-ACTIVE_EVENT_LIMIT) : [];
  return {
    ...(view ?? {}),
    tasks: activeTasksOf(view),
    events,
    ...extra,
  };
}
