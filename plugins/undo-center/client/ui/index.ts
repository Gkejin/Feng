import { definePlugin, type Disposer, type PluginHost } from '@host';
import { closeUndoCenter, openUndoCenter, UndoCenterDialog } from './UndoCenterDialog';

/** 装上：登记「打开撤回中心」命令；命令面板和右栏入口都读这一条，关插件时入口一起消失。 */
function startUndoCenter(host: PluginHost): Disposer {
  const stopCommand = host.commands.register('undo-center.open', {
    label: '打开撤回中心',
    keywords: ['撤回', '撤销', '恢复', '归档', '记忆'],
    run: () => openUndoCenter(),
  });
  return () => {
    stopCommand();
    closeUndoCenter();
  };
}

/** 撤回中心：工作副本的改动、恢复点和记忆撤回都在一个对话框里，两个撤回引擎留在各自的插件，只经命令调。 */
export default definePlugin({
  id: 'undo-center',
  title: '撤回中心',
  activate: startUndoCenter,
  contributes: [{ slot: 'app.overlay', component: UndoCenterDialog }],
});
