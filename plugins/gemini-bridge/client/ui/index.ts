import { definePlugin } from '@host';
import { GeminiConnectPanel } from './GeminiConnect';
import { startConnection } from './connection';
import './gemini-bridge.css';

/** Gemini 网页版：设置页里的一节，引导装 Chrome 扩展、显示连接状态。 */
export default definePlugin({
  id: 'gemini-bridge',
  title: 'Gemini 网页版',
  backend: 'gemini-bridge',
  activate: startConnection,
  contributes: [{ slot: 'settings.section', component: GeminiConnectPanel }],
});
