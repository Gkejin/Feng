import { definePlugin, type Disposer, type PluginHost } from '@host';
import { SchedulePage } from './SchedulePage';

/**
 * 装上：登记「打开定时任务」命令（插件中心「去看看」、设置搜索按名字找它），开的是自己那张整页。
 * 左栏入口和命令面板由整页贡献自己出；关插件时命令、整页和入口一起收回。
 */
function startSchedule(host: PluginHost): Disposer {
  return host.commands.register('schedule.open', {
    label: '打开定时任务',
    keywords: ['定时', '计划', '每天', '每周', '自动派活', '立即跑一次', '历次结果', 'cron'],
    run: () => {
      host.layout.openPage('main');
    },
  });
}

/** 定时任务：到点自动把一件活派给选定的成员。一张中栏整页；条目由定时任务后端存，这里只发命令、看状态。 */
export default definePlugin({
  id: 'schedule',
  title: '定时任务',
  backend: 'schedule',
  activate: startSchedule,
  contributes: [
    {
      slot: 'app.page',
      component: SchedulePage,
      page: {
        id: 'main',
        label: '定时任务',
        icon: 'clock',
        keywords: ['定时', '计划', '每天', '每周', '自动派活'],
      },
    },
  ],
});
