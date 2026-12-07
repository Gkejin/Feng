import { definePlugin } from '@host';
import { SessionCleanupPanel } from './SessionCleanup';
import { startSessionCleanup } from './session';
import './session-cleanup.css';

/** 辅助蜂群对话清理：设置页里的一节，只列派活时风、Antigravity、Marvis 开的对话。 */
export default definePlugin({
  id: 'session-cleanup',
  title: '清理帮手对话',
  backend: 'session-cleanup',
  activate: startSessionCleanup,
  contributes: [{ slot: 'settings.section', component: SessionCleanupPanel }],
});
