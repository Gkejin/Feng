import { definePlugin } from '@host';
import { DecisionSlot } from './DecisionCard';
import { OutputsSection } from './OutputsSection';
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
    // 右栏第三组「输出文件」：数据在任务中心的交付里，所以由本插件贡献，不让本体去读插件内部。
    { slot: 'region.right', component: OutputsSection, order: 30 },
    { slot: 'timeline.decision', component: DecisionSlot },
  ],
});
