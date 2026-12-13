/**
 * 任务中心对外的口子：别的插件（定时任务列表「看这次结果」）按编号叫任务中心整页打开、定位并展开那一件。
 * 宿主的 openPage 只能开自己插件的整页，所以由任务中心自己经宿主的服务口子提供：
 *
 *   服务名 task-board.open-task，形状
 *   { open(taskId: string): boolean; find(taskIds: readonly string[]): Promise<readonly string[]> }
 *
 * open 开整页并定位，整页开不了回 false；find 回这几个编号里任务中心还有的那些（问不到回空的），
 * 调的一方据此决定按钮出不出。调的一方照这个名字和形状写一个本地 serviceRef 去取，不引任务中心的代码；
 * 任务中心没装时取到的是 undefined。
 * 没结束的件在各组里展开；已结束的不在广播里，整页按编号取回来，放进「已结束」最上面展开（见 TaskBoard）。
 */
import { serviceRef, type Disposer, type PluginHost } from '@host';
import { lookupTasks } from './center-actions';

/** 任务中心整页接的焦点前缀：后面跟任务编号；群聊状态条和这个口子共用。 */
export const CENTER_TASK_FOCUS = 'task:';

export function taskFocusOf(taskId: string): string {
  return `${CENTER_TASK_FOCUS}${taskId}`;
}

/** 叫过来的那件按编号也找不到时，整页上写的话。 */
export const TASK_GONE = '没找到这件任务，可能已经清掉了；做完和取消的在「已结束」里按标题找';

export interface OpenTaskService {
  readonly open: (taskId: string) => boolean;
  readonly find: (taskIds: readonly string[]) => Promise<readonly string[]>;
}

export const TASK_BOARD_OPEN_TASK = serviceRef<OpenTaskService>('task-board.open-task');

/** 装上时提供口子；卸下时撤掉。 */
export function provideOpenTask(host: PluginHost): Disposer {
  return host.services.provide(TASK_BOARD_OPEN_TASK, {
    open: (taskId) => {
      if (taskId === '' || !host.layout.openPage('main')) return false;
      host.focus.request(taskFocusOf(taskId));
      return true;
    },
    find: async (taskIds) => {
      const wanted = taskIds.filter((id) => id !== '');
      if (wanted.length === 0) return [];
      const result = await lookupTasks(host, wanted);
      return result.ok ? result.tasks.map((task) => task.id) : [];
    },
  });
}
