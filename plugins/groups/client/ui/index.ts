import { definePlugin } from '@host';
import { GroupDialogs } from './GroupDialogs';
import { GroupList } from './GroupList';
import { startGroups } from './session';
import { StaleBar } from './StaleBar';
import { LiveStatus } from './status';
import './groups.css';

/**
 * 群：左栏的群列表和成员、新建群和群设置两个对话框、消息流末尾的停滞提醒；
 * 把群工作区作为服务给对话和审批插件用。
 */
export default definePlugin({
  id: 'groups',
  title: '帮手小组',
  backend: 'groups',
  activate: startGroups,
  contributes: [
    {
      slot: 'region.left',
      component: GroupList,
      region: { name: '帮手小组与对话', tab: '小组列表' },
    },
    { slot: 'app.overlay', component: GroupDialogs },
    { slot: 'app.status', component: LiveStatus, order: 20 },
    { slot: 'timeline.footer', component: StaleBar },
  ],
});
