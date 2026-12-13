/** iframe 入口留空：群的界面（群列表、新建群和群设置对话框）是进程内界面插件，在 client/ui/。 */
export function mount() {
  return () => undefined;
}
