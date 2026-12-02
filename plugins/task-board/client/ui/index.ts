import { definePlugin } from '@host';
import { DecisionSlot } from './DecisionCard';
import { startTaskBoard } from './session';
import { TaskBoard, useWaitingBadge } from './TaskBoard';
import './task-board.css';

/** 任务清单：右栏四组，跨所有群列出要你处理的、在做的、排队的和做完的。 */
export default definePlugin({
  id: 'task-board',
  title: '任务清单',
  backend: 'task-board',
  activate: startTaskBoard,
  contributes: [
    {
      slot: 'region.right',
      component: TaskBoard,
      // 右栏第五组「后台任务」，排在本体的环境、上下文、输出文件、更改之后。
      order: 50,
      region: { name: '任务与审批', tab: '任务与审批', rail: '任务清单' },
      useBadge: useWaitingBadge,
    },
    { slot: 'timeline.decision', component: DecisionSlot },
  ],
});
