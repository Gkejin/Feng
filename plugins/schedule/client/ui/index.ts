import { definePlugin, type Disposer, type PluginHost } from '@host';
import { closeSchedule, openSchedule, ScheduleDialog } from './ScheduleDialog';

/** 装上：登记「打开定时任务」命令；命令面板和左栏入口都读这一条，关插件时入口一起消失。 */
function startSchedule(host: PluginHost): Disposer {
  const stopCommand = host.commands.register('schedule.open', {
    label: '打开定时任务',
    keywords: ['定时', '计划', '每天', '每周', '自动派活', 'cron'],
    run: () => openSchedule(),
  });
  return () => {
    stopCommand();
    closeSchedule();
  };
}

/** 定时任务中心：到点自动把一件活派给选定的成员。条目由派活后端存，这里只发命令、看状态。 */
export default definePlugin({
  id: 'schedule',
  title: '定时任务',
  backend: 'schedule',
  dispatchCommands: [
    'schedule-list',
    'schedule-add',
    'schedule-remove',
    'schedule-pause',
    'schedule-resume',
  ],
  activate: startSchedule,
  contributes: [{ slot: 'app.overlay', component: ScheduleDialog }],
});
