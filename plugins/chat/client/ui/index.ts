import {
  CHAT_COMPOSER,
  definePlugin,
  shownSessionId,
  WORKSPACE,
  type Disposer,
  type PluginHost,
} from '@host';
import { ChatSheet } from './ChatSheet';
import { createChatComposerService } from './composer-service';
import { resetQuoteBus } from './quote-bus';
import { exportCurrent, resetSessionTools, setAsideOpen } from './session-tools';
import './chat.css';

/** 对话：中栏那张纸，群名和成员、时间线、输入框。数据全从群插件的工作区服务来。 */
export function startChat(host: PluginHost): Disposer {
  const stopComposer = host.services.provide(CHAT_COMPOSER, createChatComposerService(host));
  // 命令面板里的两件和对话头上的按钮同名、做同一件事。
  const stopAside = host.commands.register('chat.askAside', {
    label: '开侧边会话',
    keywords: ['顺便问一句', '旁问', '顺便问', '分出新对话', '侧边'],
    run: () => setAsideOpen(true),
  });
  const stopExport = host.commands.register('chat.exportSession', {
    label: '导出对话',
    keywords: ['导出', 'Markdown', '存成文件'],
    run: () => {
      const workspace = host.services.get(WORKSPACE);
      const data = workspace?.store.getState();
      void exportCurrent(data === undefined ? '' : shownSessionId(data));
    },
  });
  return () => {
    stopComposer();
    stopAside();
    stopExport();
    resetSessionTools();
    resetQuoteBus();
  };
}

export default definePlugin({
  id: 'chat',
  title: '对话',
  requires: [WORKSPACE],
  activate: startChat,
  contributes: [
    { slot: 'region.center', component: ChatSheet, region: { name: '对话', tab: '对话' } },
  ],
});
