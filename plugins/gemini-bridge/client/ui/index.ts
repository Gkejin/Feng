import { definePlugin } from '@host';
import { GeminiPage } from './GeminiConnect';
import { startConnection } from './connection';
import './gemini-bridge.css';

/** Gemini 网页版：左栏底部一个入口，打开是一整页：连接状态、装 Chrome 扩展、「用完删掉会话」开关。 */
export default definePlugin({
  id: 'gemini-bridge',
  title: 'Gemini 网页版',
  backend: 'gemini-bridge',
  activate: startConnection,
  contributes: [
    {
      slot: 'app.page',
      component: GeminiPage,
      page: {
        id: 'main',
        label: 'Gemini 网页版',
        icon: 'globe',
        keywords: ['Gemini', '谷歌', '深度研究', 'Chrome 扩展', '连接器', '删会话'],
      },
    },
  ],
});
