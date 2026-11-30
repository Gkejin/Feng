import { definePlugin } from '@host';
import { OverallStatus } from './OverallStatus';
import { startUiFrame } from './session';
import { TemplatesPanel } from './TemplatesPanel';
import './ui-frame.css';

/**
 * 界面框架的进程内界面：底部状态栏里成员的总体状态、设置页里的提示词模板，再把模板库交给输入框用。
 * iframe 面板的桥 SDK 在上一层的 client/index.mjs，和这里互不相干。
 */
export default definePlugin({
  id: 'ui-frame',
  title: '界面框架',
  backend: 'ui-frame',
  activate: startUiFrame,
  contributes: [
    { slot: 'app.statusbar', component: OverallStatus },
    { slot: 'settings.section', component: TemplatesPanel, order: 10 },
  ],
});
