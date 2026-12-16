import { definePlugin } from '@host';
import { GroupDialogs } from './GroupDialogs';
import { SessionSidebar } from './SessionSidebar';
import { startGroups } from './session';
import { StaleBar } from './StaleBar';
import { LiveStatus } from './status';
import './groups.css';

/**
 * 会话：左栏的会话列表（主会话、派出会话、已归档、已接入的产品）、会话成员对话框、消息流末尾的停滞提醒；
 * 把群工作区作为服务给对话和审批插件用（后端和数据还按群存，界面上没有小组这一层）。
 */
export default definePlugin({
  id: 'groups',
  title: '会话',
  backend: 'groups',
  activate: startGroups,
  contributes: [
    {
      slot: 'region.left',
      component: SessionSidebar,
      region: { name: '会话', tab: '会话列表' },
    },
    { slot: 'app.overlay', component: GroupDialogs },
    { slot: 'app.status', component: LiveStatus, order: 20 },
    { slot: 'timeline.footer', component: StaleBar },
  ],
});
