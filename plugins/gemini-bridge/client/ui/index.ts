import { definePlugin } from '@host';
import { GeminiConnectPanel } from './GeminiConnect';
import { startConnection } from './connection';
import './gemini-bridge.css';

/** 连接你的 Gemini：设置页里的一节，引导装 Chrome 扩展、显示连接状态。 */
export default definePlugin({
  id: 'gemini-bridge',
  title: '连接你的 Gemini',
  backend: 'gemini-bridge',
  activate: startConnection,
  contributes: [{ slot: 'settings.section', component: GeminiConnectPanel }],
});
