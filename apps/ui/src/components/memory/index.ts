import { definePlugin } from '@host';

/** 面板由宿主从命令面板打开；这里只登记插件身份，不重复挂设置页或左栏。 */
export default definePlugin({
  id: 'memory',
  title: '记忆管理',
  backend: 'memory',
  contributes: [],
});
