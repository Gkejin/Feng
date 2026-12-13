import { definePlugin } from '@host';
import { DecisionSlot } from './DecisionCard';
import { OutputsSection } from './OutputsSection';
import { TaskProgressSlot } from './TaskProgress';
import { startTaskBoard } from './session';
import { provideOpenTask } from './open-task';
import { TaskBoard, useWaitingBadge } from './TaskBoard';
import './task-board.css';
import './tc-page.css';
import './center-detail.css';
import './tc-compose.css';
import './decision-card.css';

/** 任务中心：一张整页，左栏底和命令面板进，跨所有群列出要你处理的、卡住的、在做的、排队的和做完的。 */
export default definePlugin({
  id: 'task-board',
  title: '任务中心',
  backend: 'task-board',
  // 装上：接状态、提供审批定位和用量口子，再提供「打开整页并定位到一件」的口子（见 open-task.ts）。
  activate: (host) => {
    const stopBoard = startTaskBoard(host);
    const stopOpenTask = provideOpenTask(host);
    return () => {
      stopOpenTask();
      stopBoard();
    };
  },
  contributes: [
    {
      slot: 'app.page',
      component: TaskBoard,
      page: {
        id: 'main',
        label: '任务中心',
        icon: 'list',
        // 旧叫法留作别名，搜「任务清单」也找得到。
        keywords: ['等你处理', '审批', '待验收', '进行中', '任务清单'],
      },
      // 左栏底入口上的件数：等你处理有几件。
      useBadge: useWaitingBadge,
    },
    // 右栏「输出文件」：数据在任务中心的交付里，所以由本插件贡献，不让本体去读插件内部。
    { slot: 'region.right', component: OutputsSection, order: 30 },
    // 时间线末尾先看本段对话交代的任务进度，再看等你定。
    { slot: 'timeline.decision', component: TaskProgressSlot, order: -10 },
    { slot: 'timeline.decision', component: DecisionSlot },
  ],
});
