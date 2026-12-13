import { definePlugin } from '@host';
import { DetailSwitch, ExecutionBar } from './ExecutionBar';
import { RewoundNotice, UserActions } from './S19';
import { startRenderRun } from './session';
import './render-run.css';

/** 执行条：成员一轮里的工具调用和计划折成一行，展开看每一步和证据。跟着基座的 render-run 插件开关。 */
export default definePlugin({
  id: 'render-run',
  title: '执行条',
  backend: 'render-run',
  activate: startRenderRun,
  contributes: [
    { slot: 'chat.header-actions', component: DetailSwitch },
    { slot: 'timeline.work', component: ExecutionBar },
    { slot: 'timeline.user-actions', component: UserActions },
    { slot: 'timeline.rewound-notice', component: RewoundNotice },
  ],
});
