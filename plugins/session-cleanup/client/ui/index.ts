import { definePlugin } from '@host';
import { SessionCleanupPanel } from './SessionCleanup';
import { startSessionCleanup } from './session';
import './session-cleanup.css';

/** 辅助蜂群会话清理：设置页里的一节，只列风和 Marvis 的辅助蜂群会话。 */
export default definePlugin({
  id: 'session-cleanup',
  title: '辅助蜂群会话清理',
  backend: 'session-cleanup',
  activate: startSessionCleanup,
  contributes: [{ slot: 'settings.section', component: SessionCleanupPanel }],
});
